import { spawn, execFileSync } from "node:child_process";
import { mkdtemp, writeFile, readFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { randomBytes, createHash } from "node:crypto";
import { EngineProcess, until } from "./engine-process.mjs";
const serial = process.env.ANDROID_SERIAL;
if (!serial)
	throw new Error(
		"Set ANDROID_SERIAL to the emulator opened in the Device panel",
	);
const adb =
	process.env.ADB ||
	`${process.env.ANDROID_HOME || process.env.HOME + "/Android/Sdk"}/platform-tools/adb`;
const args = ["-s", serial];
const root = await mkdtemp(join(tmpdir(), "lyra-android-"));
const host = new EngineProcess({
	root: join(root, "state"),
	downloads: join(root, "downloads"),
	name: "Interop host",
	port: 53330,
	host: "10.0.2.2",
});
const initial = await host.ready;
await host.command({ action: "setAutoAccept", enabled: false });
execFileSync(adb, [...args, "forward", "tcp:53331", "tcp:53328"]);
let instrumentation;
let fail;
const installedApk = execFileSync(
	adb,
	[...args, "shell", "pm", "path", "app.lyra.share"],
	{ encoding: "utf8" },
)
	.split("\n")
	.find((line) => line.startsWith("package:"))
	?.slice(8)
	.trim();
if (
	!installedApk ||
	!/^\/data\/app\/[a-zA-Z0-9_./+=~-]+\.apk$/.test(installedApk)
)
	throw new Error("Cannot identify installed APK");
const installedHash = execFileSync(
	adb,
	[...args, "shell", "sha256sum", installedApk],
	{ encoding: "utf8" },
)
	.trim()
	.split(/\s+/)[0];
if (!/^[a-f0-9]{64}$/.test(installedHash))
	throw new Error("Cannot hash installed APK");
const report = {
	artifactSha256: installedHash,
	environment:
		"Android emulator + native host; NAT and adb forwarding, not physical Wi-Fi",
	startedAt: new Date().toISOString(),
};
try {
	instrumentation = spawn(
		adb,
		[
			...args,
			"shell",
			"am",
			"instrument",
			"-w",
			"-e",
			"peerInvite",
			initial.invite,
			"app.lyra.share.test/androidx.test.runner.AndroidJUnitRunner",
		],
		{ stdio: ["ignore", "pipe", "pipe"] },
	);
	let output = "";
	instrumentation.stdout.on("data", (b) => {
		output += b;
		process.stdout.write(b);
	});
	instrumentation.stderr.on("data", (b) => process.stderr.write(b));
	const ended = new Promise((resolve, reject) => {
		instrumentation.on("exit", (code) =>
			code === 0 &&
			output.includes("OK (") &&
			!output.includes("Process crashed") &&
			!output.includes("FAILURES") &&
			!output.includes("INSTRUMENTATION_FAILED")
				? resolve()
				: reject(new Error(output)),
		);
	});
	const pending = await Promise.race([
		until(
			() => host.command({ action: "snapshot" }),
			(s) => s.pairings.some((p) => !p.outbound),
			{ timeout: 120000 },
		),
		ended.then(() => {
			throw new Error("Android test exited before pairing");
		}),
	]);
	const p = pending.pairings.find((p) => !p.outbound); // Forwarding changes reachability only. The certificate and signing identity remain pinned.
	p.device.address = "https://127.0.0.1:53331";
	// Update the native host's remembered endpoint before committing by connecting back using the received pairing link is unnecessary: use an address command scoped to that peer.
	await host.command({
		action: "setPeerAddress",
		peerId: p.device.id,
		address: p.device.address,
	});
	await host.command({ action: "approvePair", id: p.id });
	await until(
		() => host.command({ action: "snapshot" }),
		(s) => s.peers.some((p) => p.confirmed),
	);
	await until(
		() => host.command({ action: "snapshot" }),
		(s) =>
			s.transfers.some(
				(t) => t.name === "notification-probe.bin" && t.state === "cancelled",
			),
		{ timeout: 30000 },
	);
	const offered = await until(
		() => host.command({ action: "snapshot" }),
		(s) =>
			s.transfers.some(
				(t) => t.name === "android-20mb.bin" && t.state === "offered",
			),
		{ timeout: 30000 },
	);
	await host.command({
		action: "acceptTransfer",
		id: offered.transfers.find((t) => t.name === "android-20mb.bin").id,
	});
	const source = join(root, "host-source.bin");
	const bytes = randomBytes(20 * 1024 * 1024);
	await writeFile(source, bytes);
	const send = await host.command({
		action: "send",
		peerId: p.device.id,
		path: source,
		name: "host-20mb.bin",
	});
	await until(
		() => host.command({ action: "snapshot" }),
		(s) =>
			s.transfers.some(
				(t) => t.id === send.id && ["complete", "paused"].includes(t.state),
			),
		{ timeout: 180000 },
	);
	await ended;
	const snapshot = await host.command({ action: "snapshot" });
	const sent = snapshot.transfers.find((t) => t.id === send.id);
	if (sent.state !== "complete") throw new Error(sent.error || sent.state);
	const received = snapshot.transfers.find(
		(t) => t.name === "android-20mb.bin" && t.state === "complete",
	);
	if (!received) throw new Error("Android send did not complete");
	const data = await readFile(received.destination);
	if (data.length !== 20 * 1024 * 1024) throw new Error("Wrong received size");
	for (let i = 0; i < data.length; i++)
		if (data[i] !== (i % (1024 * 1024)) % 251)
			throw new Error(`Incorrect received byte ${i}`);
	report.passed = true;
	report.nativeSnapshot = snapshot;
	report.hostFileSha256 = createHash("sha256").update(bytes).digest("hex");
} catch (e) {
	report.passed = false;
	report.error = e.stack;
	fail = e;
} finally {
	instrumentation?.kill();
	host.stop();
	execFileSync(adb, [...args, "forward", "--remove", "tcp:53331"]);
	await mkdir("artifacts", { recursive: true });
	await writeFile(
		"artifacts/android-interop.json",
		JSON.stringify(report, null, 2),
	);
}
if (fail) throw fail;
