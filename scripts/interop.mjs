import { mkdtemp, writeFile, readFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { randomBytes, createHash } from "node:crypto";
import { performance } from "node:perf_hooks";
import { execFileSync } from "node:child_process";
import { EngineProcess, pair, until } from "./engine-process.mjs";
const digest = (b) => createHash("sha256").update(b).digest("hex");
const root = await mkdtemp(join(tmpdir(), "lyra-interop-"));
const binary = resolve(
	process.env.LYRA_ENGINE_BINARY || "target/debug/lyra-engine",
);
const devices = [];
const make = (name) => {
	const e = new EngineProcess({
		root: join(root, name, "state"),
		downloads: join(root, name, "downloads"),
		name,
		binary,
	});
	devices.push(e);
	return e;
};
const a = make("A"),
	b = make("B");
const report = {
	startedAt: new Date().toISOString(),
	revision: execFileSync("git", ["rev-parse", "HEAD"], {
		encoding: "utf8",
	}).trim(),
	workingTree: execFileSync("git", ["status", "--porcelain"], {
		encoding: "utf8",
	}).trim()
		? "modified"
		: "clean",
	binary,
	binarySha256: digest(await readFile(binary)),
	profile: binary.includes("/release/") ? "release" : "debug",
	platform: process.platform,
	environment:
		"two native desktop processes over loopback; not Android or Wi-Fi",
	cases: [],
};
try {
	await pair(a, b);
	await a.command({ action: "setAutoAccept", enabled: true });
	await b.command({ action: "setAutoAccept", enabled: true });
	async function transfer(sender, receiver, size, name) {
		const input = randomBytes(size);
		const path = join(root, `${name}.source`);
		await writeFile(path, input);
		const before = performance.now();
		const result = await sender.command({
			action: "send",
			peerId: receiver.initial.device.id,
			path,
			name,
		});
		const s = await until(
			() => sender.command({ action: "snapshot" }),
			(s) =>
				s.transfers.some(
					(t) =>
						t.id === result.id &&
						["complete", "paused", "cancelled"].includes(t.state),
				),
		);
		const local = s.transfers.find((t) => t.id === result.id);
		if (local.state !== "complete") throw new Error(local.error || local.state);
		const r = await receiver.command({ action: "snapshot" });
		const t = r.transfers.find((t) => t.id === result.id);
		const actual = digest(await readFile(t.destination));
		const expected = digest(input);
		if (actual !== expected) throw new Error("Digest mismatch");
		const milliseconds = performance.now() - before;
		report.cases.push({
			name,
			size,
			milliseconds,
			megabytesPerSecond: size / 1048576 / (milliseconds / 1000),
			sha256: actual,
			destinationSaved: true,
		});
	}
	await transfer(a, b, 0, "empty.bin");
	await transfer(a, b, 1024, "small.bin");
	await transfer(b, a, 2 * 1024 * 1024 + 13, "binary.bin");
	await transfer(a, b, 20 * 1024 * 1024, "large.bin");
	const before = await a.command({ action: "snapshot" });
	b.stop();
	await new Promise((r) => setTimeout(r, 1000));
	const after = await a.command({ action: "snapshot" });
	if (before.peers.length !== after.peers.length)
		throw new Error("Offline peer lost trust");
	report.trustSurvivesDisconnect = true;
	report.passed = true;
} catch (e) {
	report.passed = false;
	report.error = e.stack;
	process.exitCode = 1;
} finally {
	devices.forEach((d) => d.stop());
	await mkdir("artifacts", { recursive: true });
	await writeFile(
		"artifacts/native-interop.json",
		JSON.stringify(report, null, 2),
	);
	console.log(JSON.stringify(report, null, 2));
}
