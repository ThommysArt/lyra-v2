const { test } = require("node:test");
const assert = require("node:assert/strict");
const net = require("node:net");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { request, createAirPlay } = require("./airplay.cjs");

test("control client handles fragmented replies and sends credentials over the socket", async () => {
	const dir = await fs.mkdtemp(path.join(os.tmpdir(), "lyra-ap-test-"));
	const socketPath = path.join(dir, "control.sock");
	const server = net.createServer((socket) => {
		let buffer = "";
		socket.on("data", (data) => {
			buffer += data;
			if (!buffer.includes("\n")) return;
			assert.deepEqual(JSON.parse(buffer), {
				cmd: "connect",
				target: "127.0.0.1",
				pin: "test-code",
			});
			socket.write('{"ok":true,');
			setImmediate(() => socket.end('"state":"connecting"}\n'));
		});
	});
	await new Promise((resolve) => server.listen(socketPath, resolve));
	try {
		assert.deepEqual(
			await request(socketPath, {
				cmd: "connect",
				target: "127.0.0.1",
				pin: "test-code",
			}),
			{ ok: true, state: "connecting" },
		);
	} finally {
		await new Promise((resolve) => server.close(resolve));
		await fs.rm(dir, { recursive: true, force: true });
	}
});

test("IPC rejects invalid commands and receiver parameters before spawning", async () => {
	const helper = createAirPlay({
		directory: "/unused",
		executable: "/does-not-exist",
	});
	await assert.rejects(
		helper.command({ cmd: "shell" }),
		/Invalid AirPlay command/,
	);
	await assert.rejects(helper.command({ cmd: "connect" }), /receiver IP/);
	await assert.rejects(
		helper.command({ cmd: "connect", target: "127.0.0.1", port: 0 }),
		/Invalid receiver port/,
	);
	await assert.rejects(
		helper.command({ cmd: "connect", target: "127.0.0.1", pin: 123 }),
		/Invalid receiver credential/,
	);
});

test("unsupported platforms report availability", async () => {
	const helper = createAirPlay({
		directory: "/unused",
		executable: "/unused",
		platform: "win32",
	});
	await assert.rejects(
		helper.command({ cmd: "status" }),
		/currently available on Linux/,
	);
});
