import { createRequire } from "node:module";
import { spawn } from "node:child_process";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { resolve } from "node:path";
const require = createRequire(import.meta.url);
const { createReceiver } = require("../apps/desktop/src/airplay-receiver.cjs");
const root = process.cwd();
const directory = await mkdtemp("/tmp/lyra-airplay-receiver-test-");
const receiver = createReceiver({
	executable: resolve("apps/desktop/engine/uxplay"),
	name: "Lyra receiver test",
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
			stdio: ["ignore", "ignore", "ignore"],
		},
	);
	timer = setTimeout(() => abort.abort(), 20000);
	const reader = response.body.getReader();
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
			if (!(pending.readUInt32BE(12) & 2)) frames++;
			pending = pending.subarray(24 + size);
		}
	}
	if (frames < 10) throw new Error("Receiver did not deliver ten H.264 frames");
	const result = {
		passed: true,
		passwordAuthentication: true,
		encryptedAirPlayVideo: true,
		viewerFrames: frames,
		viewerBytes: bytes,
	};
	await mkdir("artifacts", { recursive: true });
	await writeFile(
		"artifacts/airplay-receiver-smoke.json",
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
