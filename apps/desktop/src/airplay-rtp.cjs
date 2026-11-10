// RFC 4571 framing and RFC 6184 H.264 depacketization for UxPlay's local TCP output.
const start = Buffer.from([0, 0, 0, 1]);
function rtpVideo(emit) {
	let pending = Buffer.alloc(0),
		timestamp,
		first,
		units = [],
		size = 0,
		fragment = [],
		fragmentBytes = 0,
		sps,
		pps;
	function reset() {
		units = [];
		size = 0;
		fragment = [];
		fragmentBytes = 0;
	}
	function nal(data) {
		if (!data.length) return;
		const type = data[0] & 31;
		if (type === 7) sps = Buffer.from(data);
		else if (type === 8) pps = Buffer.from(data);
		else if (type >= 1 && type <= 5) {
			units.push(start, Buffer.from(data));
			size += 4 + data.length;
		}
	}
	function framed(data, flags, pts) {
		const header = Buffer.alloc(24);
		header.writeUInt32BE(data.length);
		header.writeBigUInt64BE(BigInt(Math.round(pts)), 4);
		header.writeUInt32BE(flags, 12);
		header.writeUInt32BE(1, 16);
		header.writeUInt32BE(1, 20);
		emit(Buffer.concat([header, data]));
	}
	function packet(data) {
		if (data.length < 12 || data[0] >> 6 !== 2)
			throw new Error("Invalid AirPlay RTP packet");
		let offset = 12 + (data[0] & 15) * 4;
		if (offset > data.length) throw new Error("Invalid RTP sources");
		if (data[0] & 16) {
			if (offset + 4 > data.length) throw new Error("Invalid RTP extension");
			offset += 4 + data.readUInt16BE(offset + 2) * 4;
		}
		let end = data.length;
		if (data[0] & 32) end -= data[data.length - 1];
		if (end <= offset || end > data.length) return;
		const ts = data.readUInt32BE(4);
		if (timestamp !== ts) {
			reset();
			timestamp = ts;
		}
		first ??= ts;
		const payload = data.subarray(offset, end),
			type = payload[0] & 31;
		if (type >= 1 && type <= 23) nal(payload);
		else if (type === 24) {
			for (let i = 1; i + 2 <= payload.length; ) {
				const n = payload.readUInt16BE(i);
				i += 2;
				if (!n || i + n > payload.length)
					throw new Error("Invalid H.264 aggregate");
				nal(payload.subarray(i, i + n));
				i += n;
			}
		} else if (type === 28) {
			if (payload.length < 3) throw new Error("Invalid H.264 fragment");
			if (payload[1] & 128) {
				fragment = [Buffer.from([(payload[0] & 224) | (payload[1] & 31)])];
				fragmentBytes = 1;
			}
			if (!fragment.length) return;
			fragment.push(payload.subarray(2));
			fragmentBytes += payload.length - 2;
			if (fragmentBytes > 4 * 1024 * 1024)
				throw new Error("AirPlay frame too large");
			if (payload[1] & 64) {
				nal(Buffer.concat(fragment));
				fragment = [];
				fragmentBytes = 0;
			}
		}
		if (size > 4 * 1024 * 1024) throw new Error("AirPlay frame too large");
		if (data[1] & 128) {
			if (units.length && sps && pps) {
				const pts = (((ts - first) >>> 0) * 1000000) / 90000;
				const key = units.some(
					(unit, i) => i % 2 === 1 && (unit[0] & 31) === 5,
				);
				if (key) framed(Buffer.concat([start, sps, start, pps]), 2, pts);
				framed(Buffer.concat(units), key ? 1 : 0, pts);
			}
			reset();
		}
	}
	return {
		push(data) {
			pending = Buffer.concat([pending, data]);
			while (pending.length >= 2) {
				const length = pending.readUInt16BE();
				if (pending.length < length + 2) break;
				if (length) packet(pending.subarray(2, 2 + length));
				pending = pending.subarray(2 + length);
			}
		},
	};
}
module.exports = { rtpVideo };
