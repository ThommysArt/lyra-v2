import assert from "node:assert/strict";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { performance } from "node:perf_hooks";
import {
	EngineProcess,
	pair,
	until,
	settlePeerEndpoints,
} from "./engine-process.mjs";
import { shapedLink } from "./shaped-link.mjs";
const root = await mkdtemp(join(tmpdir(), "lyra-slow-"));
const binary = resolve(
	process.env.LYRA_ENGINE_BINARY ||
		`target/debug/lyra-engine${process.platform === "win32" ? ".exe" : ""}`,
);
const make = (name) =>
	new EngineProcess({
		root: join(root, name, "state"),
		downloads: join(root, name, "downloads"),
		name,
		binary,
	});
const a = make("sender"),
	b = make("receiver");
let link;
try {
	await pair(a, b);
	await settlePeerEndpoints(a, b);
	await b.command({ action: "setAutoAccept", enabled: true });
	link = await shapedLink(b.initial.device.address, {
		rttMs: 20,
		mibPerSecond: 0.375,
	});
	await a.command({
		action: "setPeerAddress",
		peerId: b.initial.device.id,
		address: link.address,
	});
	const bytes = randomBytes(16 * 1048576 + 65536),
		path = join(root, "slow.bin");
	await writeFile(path, bytes);
	const start = performance.now();
	const { id } = await a.command({
		action: "send",
		peerId: b.initial.device.id,
		path,
	});
	const state = await until(
		() => a.command({ action: "snapshot" }),
		(s) =>
			s.transfers.some(
				(t) =>
					t.id === id && ["complete", "paused", "cancelled"].includes(t.state),
			),
		{ timeout: 180000, interval: 200 },
	);
	const sent = state.transfers.find((t) => t.id === id);
	assert.equal(sent.state, "complete", sent.error);
	const elapsedMs = performance.now() - start;
	assert(elapsedMs > 30000, "Test must cross the old total timeout");
	assert(link.bytes[0] >= bytes.length, "Slow upload bypassed the shaped link");
	const received = (await b.command({ action: "snapshot" })).transfers.find(
		(t) => t.id === id,
	);
	const hash = (b) => createHash("sha256").update(b).digest("hex");
	assert.equal(hash(await readFile(received.destination)), hash(bytes));
	const cases = [
		{
			case: "progressing TLS upload exceeds 30 seconds",
			bytes: bytes.length,
			elapsedMs,
			retries: sent.metrics?.retries ?? 0,
			integrity: "SHA256 matched",
		},
	];
	await link.close();
	link = await shapedLink(b.initial.device.address, {
		rttMs: 20,
		mibPerSecond: 2,
	});
	await a.command({
		action: "setPeerAddress",
		peerId: b.initial.device.id,
		address: link.address,
	});
	const interrupted = await a.command({
		action: "send",
		peerId: b.initial.device.id,
		path,
		name: "interrupted.bin",
	});
	await until(
		async () => link.bytes,
		(v) => v[0] >= 1048576,
		{ timeout: 15000, interval: 50 },
	);
	link.disconnect();
	const recovered = await until(
		() => a.command({ action: "snapshot" }),
		(s) =>
			s.transfers.some(
				(t) =>
					t.id === interrupted.id &&
					["complete", "paused", "cancelled"].includes(t.state),
			),
		{ timeout: 90000, interval: 200 },
	);
	const retry = recovered.transfers.find((t) => t.id === interrupted.id);
	assert.equal(retry.state, "complete", retry.error);
	assert(retry.metrics.retries >= 1);
	const restored = (await b.command({ action: "snapshot" })).transfers.find(
		(t) => t.id === interrupted.id,
	);
	assert.equal(hash(await readFile(restored.destination)), hash(bytes));
	cases.push({
		case: "connection dropped during first chunk; automatic retry, no Resume",
		retries: retry.metrics.retries,
		integrity: "SHA256 matched",
	});
	console.log(
		JSON.stringify(
			{
				cases,
				environment: "two local native processes, shaped link; not Pixel Wi-Fi",
			},
			null,
			2,
		),
	);
} finally {
	await link?.close();
	a.stop();
	b.stop();
	await rm(root, { recursive: true, force: true });
}
