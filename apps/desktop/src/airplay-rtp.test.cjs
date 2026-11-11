const { test } = require("node:test");
const assert = require("node:assert/strict");
const { rtpVideo } = require("./airplay-rtp.cjs");
function packet(payload, marker = false, ts = 1000) {
	const rtp = Buffer.alloc(12);
	rtp[0] = 128;
	rtp[1] = 96 | (marker ? 128 : 0);
	rtp.writeUInt32BE(ts, 4);
	const frame = Buffer.concat([rtp, Buffer.from(payload)]);
	const prefix = Buffer.alloc(2);
	prefix.writeUInt16BE(frame.length);
	return Buffer.concat([prefix, frame]);
}
test("fragmented RTP TCP framing preserves SPS/PPS and reconstructs an IDR frame", () => {
	const frames = [];
	const parser = rtpVideo((f) => frames.push(f));
	const packets = Buffer.concat([
		packet([0x67, 0x42, 0, 0x1f]),
		packet([0x68, 0x01]),
		packet([0x7c, 0x85, 0xaa]),
		packet([0x7c, 0x45, 0xbb], true),
	]);
	for (let i = 0; i < packets.length; i += 3)
		parser.push(packets.subarray(i, i + 3));
	assert.equal(frames.length, 2);
	assert.equal(frames[0].readUInt32BE(12), 2);
	assert.equal(frames[1].readUInt32BE(12), 1);
	assert.deepEqual([...frames[1].subarray(24)], [0, 0, 0, 1, 0x65, 0xaa, 0xbb]);
});
test("frames without configuration do not reach the viewer and malformed aggregates fail", () => {
	const frames = [];
	const parser = rtpVideo((f) => frames.push(f));
	parser.push(packet([0x65, 0xaa], true));
	assert.equal(frames.length, 0);
	assert.throws(
		() => parser.push(packet([24, 0, 5, 0x67])),
		/Invalid H.264 aggregate/,
	);
});
