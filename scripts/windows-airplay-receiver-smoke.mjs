import { createRequire } from "node:module";
import { spawn, spawnSync } from "node:child_process";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { resolve } from "node:path";
const require = createRequire(import.meta.url);
const { createReceiver } = require("../apps/desktop/src/airplay-receiver.cjs");
const root = process.cwd();
const directory = await mkdtemp("/tmp/lyra-airplay-receiver-test-");
const receiver = createReceiver({
	executable:
		process.env.LYRA_WINDOWS_RECEIVER_TEST_BINARY ||
		resolve(".cache/airplay-windows/lyra-receiver-native"),
	platform: "win32",
	name: "Lyra receiver test",
	onDiagnostic: (line) => {
		if (/error|fail/i.test(line))
			console.log(line.replace(/[a-f0-9]{32,}/gi, "<hex>"));
	},
});
let sender, timer;
const abort = new AbortController();
try {
	const state = await receiver.start();
	const response = await fetch(state.url, { signal: abort.signal });
	if (!response.ok) throw new Error("Viewer bridge did not open");
	sender = spawn(
		resolve("apps/desktop/engine/doubletake"),
		[
			"-target",
			"127.0.0.1",
			"-port",
			"7101",
			"-creds",
			directory + "/credentials.json",
			"-test",
			"-no-audio",
			"-hwaccel",
			"none",
		],
		{
			cwd: root,
			env: { ...process.env, DOUBLETAKE_CODE: state.password },
			stdio: ["ignore", "ignore", "pipe"],
		},
	);
	sender.stderr.on("data", (b) => {
		for (const l of b.toString().split("\n"))
			if (/error|fail|rejected/i.test(l))
				console.log(
					l
						.replaceAll(state.password, "<code>")
						.replace(/[a-f0-9]{32,}/gi, "<hex>"),
				);
	});
	timer = setTimeout(() => abort.abort(), 20000);
	const reader = response.body.getReader();
	const video = [];
	let bytes = 0,
		frames = 0,
		pending = Buffer.alloc(0);
	while (frames < 10) {
		const { value, done } = await reader.read();
		if (done) break;
		bytes += value.length;
		pending = Buffer.concat([pending, value]);
		while (pending.length >= 24) {
			const size = pending.readUInt32BE();
			if (size > 4 * 1024 * 1024) throw new Error("Invalid viewer packet size");
			if (pending.length < 24 + size) break;
			video.push(pending.subarray(24, 24 + size));
			if (!(pending.readUInt32BE(12) & 2)) frames++;
			pending = pending.subarray(24 + size);
		}
	}
	if (frames < 10) throw new Error("Receiver did not deliver ten H.264 frames");
	await mkdir("artifacts", { recursive: true });
	const decoded = spawnSync(
		"ffmpeg",
		[
			"-hide_banner",
			"-loglevel",
			"error",
			"-f",
			"h264",
			"-i",
			"pipe:0",
			"-frames:v",
			"1",
			"-c:v",
			"png",
			"-y",
			"artifacts/windows-airplay-decoded.png",
		],
		{ input: Buffer.concat(video) },
	);
	if (decoded.status !== 0)
		throw Error("Decrypted H264 did not decode: " + decoded.stderr.toString());
	sender.kill("SIGTERM");
	for (let i = 0; i < 60 && receiver.status().state !== "listening"; i++)
		await new Promise((resolve) => setTimeout(resolve, 100));
	if (receiver.status().state !== "listening")
		throw Error("Receiver did not reset after sender stop");
	const result = {
		decodedH264: true,
		senderStopDetected: true,
		environment:
			"Windows receiver implementation compiled for Linux; not a Windows desktop capture test",
		passed: true,
		passwordAuthentication: true,
		encryptedAirPlayVideo: true,
		viewerFrames: frames,
		viewerBytes: bytes,
	};
	await mkdir("artifacts", { recursive: true });
	await writeFile(
		"artifacts/windows-airplay-receiver-smoke.json",
		JSON.stringify(result, null, 2) + "\n",
	);
	console.log(JSON.stringify(result, null, 2));
} finally {
	clearTimeout(timer);
	abort.abort();
	sender?.kill("SIGTERM");
	receiver.stop();
	await rm(directory, { recursive: true, force: true });
}
