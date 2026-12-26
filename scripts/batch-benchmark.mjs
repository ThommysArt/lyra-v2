// From a built Lyra checkout on Linux. Requires Node 24, workspace dependencies and unzip.
// Exercises the desktop ZIP helper and checks every extracted file.
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { selectionStore } from "../apps/desktop/src/selection.cjs";
import { once } from "node:events";
import { randomBytes, createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import {
	EngineProcess,
	pair,
	until,
	settlePeerEndpoints,
} from "./engine-process.mjs";
import { shapedLink } from "./shaped-link.mjs";
const root = await mkdtemp(join(tmpdir(), "lyra-batch-"));
const binary = resolve(
	process.env.LYRA_ENGINE_BINARY || "target/release/lyra-engine",
);
const hash = (data) => createHash("sha256").update(data).digest("hex");
const shape = { rttMs: Number(process.env.RTT_MS ?? 100), mibPerSecond: 8 };
const files = 64,
	size = 32768;
const results = {
	dirty: !!execFileSync("git", ["status", "--porcelain"], {encoding:"utf8"}).trim(),
	revision: execFileSync("git", ["rev-parse", "HEAD"], {
		encoding: "utf8",
	}).trim(),
	binary: binary.split("/").slice(-2).join("/"),
	binarySha256: hash(await readFile(binary)),
	context:
		"Two Linux processes, discovery off, loopback tunnel, receiver auto-accepts. Single direction. Generated files only.",
	shape,
	files,
	size,
	cases: [],
};
const make = (name) =>
	new EngineProcess({
		name,
		binary,
		root: join(root, name, "state"),
		downloads: join(root, name, "downloads"),
	});
const a = make("a"),
	b = make("b");
const links = [];
try {
	await pair(a, b);
	await settlePeerEndpoints(a, b);
	await b.command({ action: "setAutoAccept", enabled: true });
	for (const [d, peer] of [
		[a, b],
		[b, a],
	]) {
		const link = await shapedLink(peer.initial.device.address, shape);
		links.push(link);
		await d.command({
			action: "setTemporaryRoute",
			peerId: peer.initial.device.id,
			address: link.address,
		});
		await d.command({
			action: "checkPeerConnection",
			peerId: peer.initial.device.id,
		});
	}
	const source = join(root, "src");
	await mkdir(source);
	const expected = new Map();
	for (let i = 0; i < files; i++) {
		const name = "part-" + i + ".bin",
			bytes = randomBytes(size);
		await writeFile(join(source, name), bytes);
		expected.set(name, hash(bytes));
	}
	const startIdle = performance.now();
	const startBytes = links.map((l) => l.bytes);
	const bursts = links.map(() => []);
	const last = links.map((l) => l.bytes[0]);
	while (performance.now() - startIdle < 20000) {
		await delay(50);
		links.forEach((l, i) => {
			if (l.bytes[0] !== last[i])
				bursts[i].push(Math.round(performance.now() - startIdle));
			last[i] = l.bytes[0];
		});
	}
	results.idle = {
		durationMs: Math.round(performance.now() - startIdle),
		requestActivityMs: bursts,
		tlsBytesByTunnel: links.map((l, i) =>
			l.bytes.map((n, j) => n - startBytes[i][j]),
		),
	};
	for (const [run, zipped] of [false, true, true, false].entries()) {
		const before = links[0].bytes[0];
		const start = performance.now();
		const items = [...expected.keys()].map((name) => ({
			name,
			path: join(source, name),
		}));
		const paths = zipped
			? [(await selectionStore(join(root, "archives")).batch(items)).path]
			: items.map((item) => item.path);
		const ids = new Set();
		for (const path of paths) {
			const { id } = await a.command({
				action: "send",
				peerId: b.initial.device.id,
				path,
			});
			ids.add(id);
		}
		await until(
			() => a.command({ action: "snapshot" }),
			(s) => {
				const pending = s.transfers.filter((t) => ids.has(t.id));
				for (const t of pending)
					assert(!["cancelled", "paused"].includes(t.state), t.error);
				return (
					pending.length === ids.size &&
					pending.every((t) => t.state === "complete")
				);
			},
			{ interval: 40, timeout: 120000 },
		);
		const saved = (await b.command({ action: "snapshot" })).transfers.filter(
			(t) => ids.has(t.id),
		);
		assert.equal(saved.length, paths.length);
		const out = join(root, "out-" + run);
		if (zipped) execFileSync("unzip", ["-q", saved[0].destination, "-d", out]);
		const elapsedMs = Math.round(performance.now() - start);
		const forwardedTlsBytes = links[0].bytes[0] - before;
		assert(forwardedTlsBytes >= files * size, "Payload bypassed shaper");
		const destinations = new Map(saved.map((t) => [t.name, t.destination]));
		for (const [name, digest] of expected)
			assert.equal(
				hash(await readFile(zipped ? join(out, name) : destinations.get(name))),
				digest,
			);
		results.cases.push({
			run,
			mode: zipped ? "zip-store" : "individual",
			elapsedMs,
			forwardedTlsBytes,
			verifiedFiles: expected.size,
		});
	}
	const total = (mode) =>
		results.cases
			.filter((c) => c.mode === mode)
			.reduce((s, c) => s + c.elapsedMs, 0);
	results.speedup = total("individual") / total("zip-store");
	console.log(JSON.stringify(results, null, 2));
} finally {
	for (const link of links) await link.close();
	await Promise.all(
		[a, b].map(async (d) => {
			if (d.child.exitCode !== null) return;
			const done = once(d.child, "exit");
			d.stop();
			await done;
		}),
	);
	await rm(root, { recursive: true, force: true });
}
