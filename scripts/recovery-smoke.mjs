// Run from the root of a built Lyra checkout with node scripts/recovery-smoke.mjs.
// Uses disposable engine profiles, loopback and generated files only.
// Check delivery, integrity and recovery from an interrupted journal update.
import { mkdtemp, writeFile, readFile, rm, stat } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";

import { once } from "node:events";
import { randomBytes, createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { execFileSync } from "node:child_process";
import {
	EngineProcess,
	pair,
	until,
	settlePeerEndpoints,
} from "./engine-process.mjs";
import { shapedLink } from "./shaped-link.mjs";
const root = await mkdtemp(join(tmpdir(), "lyra-probe-"));
const binary = resolve(
	process.env.LYRA_ENGINE_BINARY || "target/release/lyra-engine",
);
const hash = (data) => createHash("sha256").update(data).digest("hex");
const results = {
	dirty: !!execFileSync("git", ["status", "--porcelain"], {encoding:"utf8"}).trim(),
	revision: execFileSync("git", ["rev-parse", "HEAD"], {
		encoding: "utf8",
	}).trim(),
	binary: binary.split("/").slice(-2).join("/"),
	binarySha256: hash(await readFile(binary)),
	context:
		"Linux processes, discovery off, loopback with an additional TLS-transparent TCP tunnel. Android finalization simulated by command.",
	cases: [],
};
function record(test, pass, details) {
	results.cases.push({ test, pass, ...details });
	if (!pass) process.exitCode = 1;
}
const peers = [];
const make = (name, platform = "test") => {
	const d = new EngineProcess({
		name,
		platform,
		binary,
		root: join(root, name, "state"),
		downloads: join(root, name, "downloads"),
	});
	peers.push(d);
	return d;
};
async function stop(d) {
	if (d.child.exitCode !== null) return;
	const done = once(d.child, "exit");
	d.stop();
	await done;
}
const a = make("computer"),
	b = make("phone", "android");
const details = (d, id) => d.command({ action: "transferDetails", id });
const waitState = (d, id, states) =>
	until(
		() => details(d, id),
		(t) => states.includes(t?.state),
		{ timeout: 20000, interval: 25 },
	);
const terminal = (d, id) =>
	waitState(d, id, ["complete", "paused", "cancelled"]);
const tunnel = async (d, remote, rate = 10) => {
	const link = await shapedLink(remote.initial.device.address, {
		rttMs: 10,
		mibPerSecond: rate,
	});
	links.add(link);
	await d.command({
		action: "setTemporaryRoute",
		peerId: remote.initial.device.id,
		address: link.address,
	});
	return link;
};
const drop = async (link) => {
	await link.close();
	links.delete(link);
};
const links = new Set();
try {
	await pair(a, b);
	await settlePeerEndpoints(a, b);
	const peerId = a.initial.device.id;
	const path = join(root, "computer", "test.bin"),
		data = randomBytes(4 * 1048576);
	await writeFile(path, data);
	const send = () => b.command({ action: "send", peerId, path });
	const verify = async (id) => {
		const t = await details(a, id);
		return (
			t?.state === "complete" &&
			hash(await readFile(t.destination)) === hash(data)
		);
	};
	const check = async () =>
		(await b.command({ action: "checkPeerConnection", peerId })).ok;
	await a.command({ action: "setAutoAccept", enabled: true });
	let link = await tunnel(b, a);
	await drop(link);
	let { id } = await send();
	let t = await terminal(b, id);
	record(
		"tunnel disappears before offer",
		t.state === "complete" && (await verify(id)),
		{ sender: t.state, error: t.error, alternatePing: await check() },
	);
	await a.command({ action: "setAutoAccept", enabled: false });
	link = await tunnel(b, a);
	({ id } = await send());
	await waitState(a, id, ["offered"]);
	await drop(link);
	await a.command({ action: "acceptTransfer", id });
	t = await terminal(b, id);
	record(
		"tunnel disappears during approval",
		t.state === "complete" && (await verify(id)),
		{
			sender: t.state,
			receiver: (await details(a, id)).state,
			error: t.error,
			alternatePing: await check(),
		},
	);
	await a.command({ action: "setAutoAccept", enabled: true });
	link = await tunnel(b, a, 1);
	({ id } = await send());
	await until(
		async () => link.bytes[0],
		(x) => x > 524288,
		{ interval: 20, timeout: 10000 },
	);
	await drop(link);
	t = await terminal(b, id);
	const matched = await verify(id);
	record("tunnel disappears mid-chunk", t.state === "complete" && matched, {
		sender: t.state,
		channel: t.channel,
		retries: t.metrics?.retries,
		sha256Matched: matched,
	});
	await b.command({ action: "setAutoAccept", enabled: true });
	link = await tunnel(a, b);
	({ id } = await a.command({
		action: "send",
		peerId: b.initial.device.id,
		path,
	}));
	const staged = await waitState(b, id, ["finalizing"]);
	const valid = hash(await readFile(staged.destination)) === hash(data);
	await drop(link);
	await b.command({
		action: "finalizeReceive",
		id,
		destination: staged.destination,
	});
	t = await terminal(a, id);
	record(
		"tunnel disappears while receiver finalizes",
		valid && t.state === "complete",
		{
			sender: t.state,
			receiver: (await details(b, id)).state,
			stagedSha256Matched: valid,
			error: t.error,
		},
	);
	link = await tunnel(b, a, 1);
	const listing = await b.command({
		action: "listRemoteFiles",
		peerId,
		path: [],
	});
	const resumedPath = join(root, "resumed.bin");
	const pulling = b.command({
		action: "fetchRemoteFile",
		peerId,
		path: ["test.bin"],
		grant: listing.grant,
		destination: resumedPath,
	});
	await until(
		async () => link.bytes[1],
		(x) => x > 1048576,
		{ interval: 20, timeout: 10000 },
	);
	await drop(link);
	const recovered = await pulling;
	record(
		"Files download switches routes and resumes",
		recovered.channel === "wifi" &&
			hash(await readFile(resumedPath)) === hash(data),
		{ channel: recovered.channel },
	);
	link = await tunnel(b, a, 0.1);
	const { grant } = await b.command({
		action: "listRemoteFiles",
		peerId,
		path: [],
		channel: "usb",
	});
	const destination = join(root, "pull.bin");
	const start = performance.now(),
		before = link.bytes[1];
	let error,
		recentSize = 0;
	const sampling = setInterval(async () => {
		try {
			recentSize = (await stat(destination)).size;
		} catch {}
	}, 250);
	try {
		await b.command({
			action: "fetchRemoteFile",
			peerId,
			path: ["test.bin"],
			channel: "usb",
			grant,
			destination,
		});
	} catch (e) {
		error = e.message;
	} finally {
		clearInterval(sampling);
	}
	const elapsedMs = Math.round(performance.now() - start);
	const present = existsSync(destination);
	const success = present && hash(await readFile(destination)) === hash(data);
	record(
		"progressing 4 MiB Files download at 0.1 MiB/s",
		success && elapsedMs > 30000,
		{
			elapsedMs,
			forwardedTlsBytes: link.bytes[1] - before,
			lastSampleBytes: recentSize,
			destinationPresent: present,
			sha256Matched: success,
			error,
		},
	);
	await drop(link);
	await Promise.all([stop(a), stop(b)]);
	const p = make("recovery");
	await p.ready;
	const config = { ...p.config, binary, masterKey: p.masterKey };
	await stop(p);
	const journalPath = join(config.root, "journal.json");
	const previous = await readFile(journalPath);
	JSON.parse(previous);
	await writeFile(join(config.root, "journal.new"), '{"peers":');
	const restarted = new EngineProcess(config);
	peers.push(restarted);
	let booted = false;
	try {
		await restarted.ready;
		booted = true;
	} catch {}
	record("incomplete journal.new beside parseable journal.json", booted, {
		booted,
		previousStillIntact: (await readFile(journalPath)).equals(previous),
	});
	console.log(JSON.stringify(results, null, 2));
} finally {
	for (const link of links) await drop(link);
	await Promise.all(peers.map(stop));
	await rm(root, { recursive: true, force: true });
}
