import { test } from "node:test";
import assert from "node:assert/strict";
import { orderedTransfers, transferSpeed, type Transfer } from "./index";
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
	t.state = "offered";
	assert.equal(transferSpeed(t), "");
});
