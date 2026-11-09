import { test } from "node:test";
import assert from "node:assert/strict";
import {
	orderedTransfers,
	transferSpeed,
	transferDiagnostics,
	type Snapshot,
	type Transfer,
} from "./index";
const transfer = (
	id: string,
	state: string,
	direction: "send" | "receive",
	startedAt: number,
): Transfer => ({
	id,
	state,
	direction,
	startedAt,
	peerId: "peer",
	name: id,
	size: 100,
	hash: "hash",
	offset: 0,
});
test("incoming offers precede active transfers and completed history", () => {
	const complete = transfer("complete", "complete", "send", 100),
		active = transfer("active", "sending", "send", 50),
		incoming = transfer("incoming", "offered", "receive", 1);
	assert.deepEqual(
		orderedTransfers([complete, active, incoming]).map((t) => t.id),
		["incoming", "active", "complete"],
	);
});
test("speed labels distinguish current throughput and completed averages", () => {
	const t = transfer("file", "receiving", "receive", 1);
	t.bytesPerSecond = 1024 * 1024;
	assert.equal(transferSpeed(t), "1.0 MB/s");
	t.state = "complete";
	assert.equal(transferSpeed(t), "Avg 1.0 MB/s");
 t.bytesPerSecond=771.254744084;assert.equal(transferSpeed(t),"Avg 771 B/s");
	t.state = "offered";
	assert.equal(transferSpeed(t), "");
});

test("shared diagnostics keep timing evidence without pairing credentials or file paths", () => {
	const t = {
		...transfer("id", "complete", "send", 1),
		source: "/private/source.bin",
		destination: "/private/received.bin",
		name: "private-file",
		metrics: { sourceReadMs: 123, receiverSyncMs: 45 },
		bytesPerSecond: 5000,
	};
	const snapshot = {
		device: { platform: "android", key: "secret-key" },
		invite: "secret-invite",
		transfers: [t],
	} as unknown as Snapshot;
	const result = transferDiagnostics(snapshot, "dev0.0.5");
	for (const secret of [
		"secret-key",
		"secret-invite",
		"/private/",
		"private-file",
	])
		assert.equal(result.includes(secret), false);
	assert.equal(JSON.parse(result).transfers[0].metrics.sourceReadMs, 123);
});
