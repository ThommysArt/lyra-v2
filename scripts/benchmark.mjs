import { createReadStream, readFileSync } from "node:fs";
import {
	mkdtemp,
	mkdir,
	open,
	readFile,
	rm,
	writeFile,
} from "node:fs/promises";
import { tmpdir, cpus, loadavg } from "node:os";
import { join, resolve } from "node:path";
import { randomBytes, createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { performance } from "node:perf_hooks";
import { once } from "node:events";
import {
	EngineProcess,
	pair,
	until,
	settlePeerEndpoints,
} from "./engine-process.mjs";

import { shapedLink } from "./shaped-link.mjs";
const links = [];
const rttMs = Number(process.env.LYRA_BENCH_RTT_MS || 0);
const linkRate = Number(process.env.LYRA_BENCH_LINK_MIB || 25);
const binary = resolve(
	process.env.LYRA_ENGINE_BINARY || "target/release/lyra-engine",
);
const mib = Number(process.env.LYRA_BENCH_MB || 128);
const runs = Number(process.env.LYRA_BENCH_RUNS || 3);
if (
	!Number.isSafeInteger(mib) ||
	mib < 1 ||
	!Number.isSafeInteger(runs) ||
	runs < 1
)
	throw new Error(
		"LYRA_BENCH_MB and LYRA_BENCH_RUNS must be positive integers",
	);
const root = await mkdtemp(join(tmpdir(), "lyra-benchmark-"));
const devices = [];
const report = {
	link: rttMs ? { rttMs, mibPerSecond: linkRate } : null,
	startedAt: new Date().toISOString(),
	environment: rttMs
		? "Two native processes behind bounded TLS-transparent link shapers. Synthetic latency/rate, not physical Wi-Fi or Android."
		: "Two native release processes on one Ubuntu host over loopback. No Wi-Fi, Android, or physical screen latency is measured.",
	revision: execFileSync("git", ["rev-parse", "HEAD"], {
		encoding: "utf8",
	}).trim(),
	workingTree: execFileSync("git", ["status", "--porcelain"], {
		encoding: "utf8",
	}).trim()
		? "modified"
		: "clean",
	binarySha256: createHash("sha256")
		.update(await readFile(binary))
		.digest("hex"),
	cpu: cpus()[0]?.model,
	platform: process.platform,
	loadAtStart: loadavg(),
	sizeBytes: mib * 1048576,
	cases: [],
	peakRssBytes: {},
};
let sampler;
try {
	const source = join(root, "corpus.bin");
	const file = await open(source, "w");
	const hash = createHash("sha256");
	try {
		for (let i = 0; i < mib; i++) {
			const block = randomBytes(1048576);
			hash.update(block);
			await file.write(block);
		}
		await file.sync();
	} finally {
		await file.close();
	}
	const expected = hash.digest("hex");
	const start = performance.now();
	for (const name of ["A", "B"]) {
		const engine = new EngineProcess({
			root: join(root, name, "state"),
			downloads: join(root, name, "downloads"),
			name,
			binary,
		});
		devices.push(engine);
	}
	await Promise.all(devices.map((d) => d.ready));
	report.startupMs = performance.now() - start;
	const pairingStart = performance.now();
	await pair(devices[0], devices[1]);
	if (rttMs) await settlePeerEndpoints(devices[0], devices[1]);
	if (rttMs) {
		for (const [local, remote] of [
			[devices[0], devices[1]],
			[devices[1], devices[0]],
		]) {
			const peer = (await remote.ready).device;
			const link = await shapedLink(peer.address, {
				rttMs,
				mibPerSecond: linkRate,
			});
			links.push(link);
			await local.command({
				action: "setPeerAddress",
				peerId: peer.id,
				address: link.address,
			});
		}
	}
	report.pairingMs = performance.now() - pairingStart;
	for (const d of devices)
		await d.command({ action: "setAutoAccept", enabled: true });
	sampler = setInterval(() => {
		for (const [i, d] of devices.entries()) {
			try {
				const rss =
					Number(
						readFileSync(`/proc/${d.child.pid}/status`, "utf8").match(
							/^VmRSS:\s+(\d+)/m,
						)?.[1],
					) * 1024;
				report.peakRssBytes[i === 0 ? "A" : "B"] = Math.max(
					report.peakRssBytes[i === 0 ? "A" : "B"] || 0,
					rss || 0,
				);
			} catch {
				/* RSS sampling is available on Linux only. */
			}
		}
	}, 50);
	for (let run = 0; run < runs; run++) {
		for (const [sender, receiver] of [
			[devices[0], devices[1]],
			[devices[1], devices[0]],
		]) {
			const linkIndex = sender === devices[0] ? 0 : 1;
			const forwardedBefore = links[linkIndex]?.bytes[0] || 0;
			const before = performance.now();
			const sent = await sender.command({
				action: "send",
				peerId: receiver.initial.device.id,
				path: source,
				name: `benchmark-${run}.bin`,
			});
			const snapshot = await until(
				() => sender.command({ action: "snapshot" }),
				(s) =>
					s.transfers.some(
						(t) =>
							t.id === sent.id &&
							["complete", "paused", "cancelled"].includes(t.state),
					),
				{ timeout: 300000, interval: 20 },
			);
			const local = snapshot.transfers.find((t) => t.id === sent.id);
			if (local.state !== "complete")
				throw new Error(local.error || local.state);
			const transferMs = performance.now() - before;
			if (rttMs && links[linkIndex].bytes[0] - forwardedBefore < mib * 1048576)
				throw new Error(
					"Transfer bypassed the shaped link through a recovered endpoint; benchmark result is invalid",
				);
			const remote = (
				await receiver.command({ action: "snapshot" })
			).transfers.find((t) => t.id === sent.id);
			const verifyStart = performance.now();
			const actual = createHash("sha256");
			for await (const block of createReadStream(remote.destination))
				actual.update(block);
			if (actual.digest("hex") !== expected)
				throw new Error("Saved destination checksum mismatch");
			report.cases.push({
				run,
				direction: sender.config.name + " to " + receiver.config.name,
				transferMs,
				verificationMs: performance.now() - verifyStart,
				metrics: local.metrics || {},
				mebibytesPerSecond: mib / (transferMs / 1000),
				sha256: expected,
			});
			await rm(remote.destination);
		}
	}
	const speeds = report.cases
		.map((c) => c.mebibytesPerSecond)
		.sort((a, b) => a - b);
	report.medianMebibytesPerSecond =
		(speeds[Math.floor((speeds.length - 1) / 2)] +
			speeds[Math.floor(speeds.length / 2)]) /
		2;
	report.passed = true;
} catch (e) {
	report.passed = false;
	report.error = e.stack;
	process.exitCode = 1;
} finally {
	clearInterval(sampler);
	for (const link of links) await link.close();
	for (const d of devices) {
		const exited =
			d.child.exitCode === null ? once(d.child, "exit") : Promise.resolve();
		d.stop();
		await exited;
	}
	await mkdir("artifacts", { recursive: true });
	await writeFile(
		"artifacts/release-benchmark.json",
		JSON.stringify(report, null, 2),
	);
	await rm(root, { recursive: true, force: true });
	console.log(JSON.stringify(report, null, 2));
}
