const { test } = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter, once } = require("node:events");
const net = require("node:net");
const { createAccessory } = require("./accessory.cjs");
const packet = (type, id, data = Buffer.alloc(0)) => {
	const header = Buffer.alloc(9);
	header[0] = type;
	header.writeUInt32BE(id, 1);
	header.writeUInt32BE(data.length, 5);
	return Buffer.concat([header, data]);
};
test("accessory reconnect drains stale close frames and preserves fragmented media", async () => {
	const input = new EventEmitter();
	let closed = false;
	let forward;
	const commands = [];
	const outgoing = new EventEmitter();
	const writes = [];
	const feed = (bytes) => {
		input.emit("data", bytes.subarray(0, 4));
		input.emit("data", bytes.subarray(4));
	};
	input.direction = "in";
	input.startPoll = () =>
		queueMicrotask(() =>
			feed(
				Buffer.concat([
					packet(2, 42),
					packet(3, 0),
					packet(
						4,
						0,
						Buffer.from(JSON.stringify({ version: 1, reversePort: 40001 })),
					),
				]),
			),
		);
	input.stopPoll = (callback) => callback();
	const output = {
		direction: "out",
		makeTransfer: (timeout, callback) => ({
			submit: (bytes) => {
				assert.equal(timeout, 3000);
				writes.push(bytes);
				const type = bytes[0],
					id = bytes.readUInt32BE(1),
					data = bytes.subarray(9);
				if (type === 1 && id < 0x80000000)
					queueMicrotask(() => feed(packet(1, id, data)));
				if (type === 1 && id >= 0x80000000) outgoing.emit("reverse", data);
				queueMicrotask(() => callback(null, bytes, bytes.length));
			},
			cancel() {
				throw Error("No active transfer");
			},
		}),
	};
	const device = {
		busNumber: 1,
		portNumbers: [2],
		deviceDescriptor: { idVendor: 0x18d1, idProduct: 0x2d00 },
		open: () => {},
		close: () => (closed = true),
		interface: () => ({
			claim: () => {},
			endpoints: [input, output],
			release: (_close, callback) => callback(),
		}),
	};
	const server = net.createServer((socket) =>
		socket.on("data", (data) => socket.end(data)),
	);
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	const bridge = createAccessory({
		library: () => ({ getDeviceList: () => [device] }),
		command: async (cmd) => {
			commands.push(cmd);
			if (cmd.action === "dashboard")
				return {
					device: { address: `https://127.0.0.1:${server.address().port}` },
					peers: [
						{ confirmed: true, device: { id: "phone", platform: "android" } },
					],
				};
			if (cmd.action === "setTemporaryRoute" && cmd.address)
				forward = Number(new URL(cmd.address).port);
			return {};
		},
	});
	let socket;
	try {
		await bridge.connect("phone", "1:2");
		assert.ok(
			commands.some(
				(c) =>
					c.action === "tunnelPeerRoute" &&
					c.address === "https://127.0.0.1:40001",
			),
		);
		socket = net.connect({ host: "127.0.0.1", port: forward });
		await once(socket, "connect");
		const expected = Buffer.from("original media bytes\0\xff", "latin1");
		const received = once(socket, "data");
		socket.write(expected);
		assert.deepEqual((await received)[0], expected);
		const large = Buffer.alloc(256 * 1024, 0xa7);
		const chunks = [];
		let total = 0;
		const echoed = new Promise((resolve) =>
			socket.on("data", (data) => {
				chunks.push(data);
				total += data.length;
				if (total === large.length) resolve();
			}),
		);
		socket.write(large);
		await echoed;
		assert.deepEqual(Buffer.concat(chunks), large);
		assert.ok(writes.every((bytes) => bytes.length <= 16384));
		const reversed = once(outgoing, "reverse");
		feed(packet(0, 0x80000001));
		feed(packet(1, 0x80000001, Buffer.from("paired control")));
		assert.equal((await reversed)[0].toString(), "paired control");
	} finally {
		socket?.destroy();
		await bridge.disconnect();
		server.close();
	}
	assert.equal(bridge.status(), null);
	assert.equal(closed, true);
	assert.ok(
		commands.some(
			(c) => c.action === "setTemporaryRoute" && c.address === null,
		),
	);
});

test("accessory cancels a pending write before releasing the USB interface", async () => {
	const input = new EventEmitter();
	let forward,
		pending,
		canceled = false,
		released = false,
		deviceClosed = false;
	input.direction = "in";
	input.startPoll = () =>
		queueMicrotask(() =>
			input.emit(
				"data",
				packet(
					4,
					0,
					Buffer.from(JSON.stringify({ version: 1, reversePort: 40001 })),
				),
			),
		);
	input.stopPoll = (callback) => queueMicrotask(callback);
	const output = {
		direction: "out",
		makeTransfer: (_timeout, callback) => ({
			submit(bytes) {
				if (bytes[0] === 1) {
					pending = () => callback(Error("canceled"), bytes, 0);
				} else queueMicrotask(() => callback(null, bytes, bytes.length));
			},
			cancel() {
				canceled = true;
				queueMicrotask(() => {
					pending?.();
					pending = undefined;
				});
			},
		}),
	};
	const device = {
		busNumber: 1,
		portNumbers: [2],
		deviceDescriptor: { idVendor: 0x18d1, idProduct: 0x2d00 },
		open() {},
		close() {
			deviceClosed = true;
		},
		interface: () => ({
			claim() {},
			endpoints: [input, output],
			release(_close, callback) {
				assert.ok(canceled);
				assert.equal(pending, undefined);
				released = true;
				callback();
			},
		}),
	};
	const bridge = createAccessory({
		library: () => ({ getDeviceList: () => [device] }),
		command: async (cmd) => {
			if (cmd.action === "dashboard")
				return {
					device: { address: "https://127.0.0.1:40002" },
					peers: [
						{ confirmed: true, device: { id: "phone", platform: "android" } },
					],
				};
			if (cmd.action === "setTemporaryRoute" && cmd.address)
				forward = Number(new URL(cmd.address).port);
			return {};
		},
	});
	await bridge.connect("phone", "1:2");
	const socket = net.connect({ host: "127.0.0.1", port: forward });
	await once(socket, "connect");
	socket.on("error", () => {});
	socket.write(Buffer.alloc(65536));
	await new Promise((resolve, reject) => {
		let attempts = 0;
		const timer = setInterval(() => {
			if (pending) {
				clearInterval(timer);
				resolve();
			} else if (++attempts > 100) {
				clearInterval(timer);
				reject(Error("No pending write"));
			}
		}, 5);
	});
	input.emit("error", Error("Cable removed"));
	await new Promise((resolve) => setImmediate(resolve));
	await new Promise((resolve) => setImmediate(resolve));
	assert.ok(released);
	assert.ok(deviceClosed);
	assert.equal(bridge.status(), null);
	socket.destroy();
});

test("malformed accessory handshakes and control frames close without leaving a route", async () => {
	const invalid = [
		packet(255, 1),
		packet(0, 1),
		packet(0, 0x80000001, Buffer.from("x")),
		packet(2, 1, Buffer.from("x")),
		packet(1, 0),
		packet(4, 1, Buffer.from("{}")),
	];
	for (const reversePort of [0, -1, 65536, 1.5, "40000", null])
		invalid.push(
			packet(4, 0, Buffer.from(JSON.stringify({ version: 1, reversePort }))),
		);
	invalid.push(packet(4, 0, Buffer.from("{broken")));
	const oversized = packet(1, 1);
	oversized.writeUInt32BE(65537, 5);
	invalid.push(oversized);
	for (let repetition = 0; repetition < 8; repetition++)
		for (const malformed of invalid) {
			const input = new EventEmitter();
			let released = false,
				closed = false,
				activated = false;
			input.direction = "in";
			input.startPoll = () =>
				queueMicrotask(() => input.emit("data", malformed));
			input.stopPoll = (callback) => callback();
			const device = {
				busNumber: 1,
				portNumbers: [2],
				deviceDescriptor: { idVendor: 0x18d1, idProduct: 0x2d00 },
				open() {},
				close() {
					closed = true;
				},
				interface: () => ({
					claim() {},
					endpoints: [input, { direction: "out" }],
					release(_close, callback) {
						released = true;
						callback();
					},
				}),
			};
			const bridge = createAccessory({
				library: () => ({ getDeviceList: () => [device] }),
				command: async (cmd) => {
					if (cmd.action === "dashboard")
						return {
							device: { address: "https://127.0.0.1:40000" },
							peers: [
								{
									confirmed: true,
									device: { id: "phone", platform: "android" },
								},
							],
						};
					if (cmd.action === "setTemporaryRoute" && cmd.address)
						activated = true;
					return {};
				},
			});
			await assert.rejects(bridge.connect("phone", "1:2"));
			assert.ok(released);
			assert.ok(closed);
			assert.equal(activated, false);
			assert.equal(bridge.status(), null);
		}
});

test("accessory detach during pin verification cannot publish a connected route", async () => {
	const input = new EventEmitter();
	input.direction = "in";
	input.startPoll = () =>
		queueMicrotask(() =>
			input.emit(
				"data",
				packet(
					4,
					0,
					Buffer.from(JSON.stringify({ version: 1, reversePort: 40001 })),
				),
			),
		);
	input.stopPoll = (callback) => callback();
	let closed = false;
	const changes = [];
	const device = {
		busNumber: 1,
		portNumbers: [2],
		deviceDescriptor: { idVendor: 0x18d1, idProduct: 0x2d00 },
		open() {},
		close() {
			closed = true;
		},
		interface: () => ({
			claim() {},
			endpoints: [input, { direction: "out" }],
			release(_close, callback) {
				callback();
			},
		}),
	};
	const bridge = createAccessory({
		library: () => ({ getDeviceList: () => [device] }),
		command: async (cmd) => {
			if (cmd.action === "dashboard")
				return {
					device: { address: "https://127.0.0.1:40000" },
					peers: [
						{ confirmed: true, device: { id: "phone", platform: "android" } },
					],
				};
			changes.push(cmd);
			if (cmd.action === "setTemporaryRoute" && cmd.address)
				queueMicrotask(() =>
					input.emit("error", Error("Cable removed during pin check")),
				);
			return {};
		},
	});
	await assert.rejects(bridge.connect("phone", "1:2"), /disconnected/);
	assert.equal(bridge.status(), null);
	assert.ok(closed);
	assert.ok(
		changes.some((c) => c.action === "setTemporaryRoute" && c.address === null),
	);
});
