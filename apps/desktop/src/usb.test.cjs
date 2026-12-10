const { test } = require("node:test");
const assert = require("node:assert/strict");
const { devices, createUsb } = require("./usb.cjs");
test("USB discovery distinguishes emulator, unauthorized and physical devices", () => {
	assert.deepEqual(
		devices(
			"List of devices attached\nphone device usb:1-2 product:p model:Pixel_6\nemulator-5554 device model:sdk\nlocked unauthorized usb:1-3\n",
		).map((d) => [d.serial, d.state, d.usb]),
		[
			["phone", "device", true],
			["emulator-5554", "device", false],
			["locked", "unauthorized", true],
		],
	);
});
test("USB tunnel pins the paired identity and removes only its own mappings", async () => {
	const calls = [],
		commands = [];
	const usb = createUsb({
		run: async (_file, args) => {
			calls.push(args);
			return {
				stdout:
					args[0] === "devices"
						? "List of devices attached\nphone device usb:1-2 model:Pixel_6\n"
						: args.includes("forward") && !args.includes("--remove")
							? "34567"
							: "45678",
			};
		},
		command: async (cmd) => {
			commands.push(cmd);
			if (cmd.action === "dashboard")
				return {
					device: { address: "https://192.168.0.2:53328" },
					peers: [
						{
							confirmed: true,
							device: {
								id: "peer",
								platform: "android",
								address: "https://192.168.0.3:53328",
							},
						},
					],
				};
			return {};
		},
	});
	await usb.connect("peer", "phone");
	assert.deepEqual(
		commands.filter((c) => c.action === "setTemporaryRoute"),
		[
			{
				action: "setTemporaryRoute",
				peerId: "peer",
				address: "https://127.0.0.1:34567",
			},
		],
	);
	assert.ok(
		commands.some(
			(c) =>
				c.action === "tunnelPeerRoute" &&
				c.address === "https://127.0.0.1:45678",
		),
	);
	await usb.disconnect("peer");
	assert.ok(
		calls.some((a) => a.join(" ") === "-s phone forward --remove tcp:34567"),
	);
	assert.ok(
		calls.some((a) => a.join(" ") === "-s phone reverse --remove tcp:45678"),
	);
	assert.ok(!calls.some((a) => a.includes("--remove-all")));
});
test("a pin rejection rolls back both mappings without saving a route", async () => {
	const calls = [];
	const usb = createUsb({
		run: async (_file, args) => {
			calls.push(args);
			return {
				stdout:
					args[0] === "devices"
						? "List of devices attached\nphone device usb:1-2\n"
						: "34567",
			};
		},
		command: async (cmd) => {
			if (cmd.action === "dashboard")
				return {
					device: { address: "https://127.0.0.1:1" },
					peers: [
						{
							confirmed: true,
							device: {
								id: "peer",
								platform: "android",
								address: "https://127.0.0.1:2",
							},
						},
					],
				};
			if (cmd.action === "setTemporaryRoute" && cmd.address)
				throw Error("Certificate mismatch");
			return {};
		},
	});
	await assert.rejects(usb.connect("peer", "phone"), /Certificate mismatch/);
	assert.equal(usb.status().routes.length, 0);
	assert.equal(calls.filter((a) => a.includes("--remove")).length, 2);
});

test("USB burst queue bounds requests, serializes mutations and recovers after failure", async () => {
	const { createQueue } = require("./usb.cjs");
	const queue = createQueue(8);
	let active = 0,
		peak = 0,
		done = 0;
	const results = await Promise.allSettled(
		Array.from({ length: 200 }, (_, i) =>
			queue(async () => {
				active++;
				peak = Math.max(peak, active);
				try {
					await new Promise((resolve) => setImmediate(resolve));
					if (i === 3) throw Error("USB cable removed");
					done++;
					return i;
				} finally {
					active--;
				}
			}),
		),
	);
	assert.equal(peak, 1);
	assert.equal(done, 7);
	assert.equal(results.filter((x) => x.status === "rejected").length, 193);
	assert.equal(await queue(async () => 42), 42);
});

test("queued concurrent USB reconnects never leak owned tunnel mappings", async () => {
	const { createQueue } = require("./usb.cjs");
	const queue = createQueue(128);
	const mappings = new Set();
	let port = 20000;
	const usb = createUsb({
		run: async (_file, args) => {
			await new Promise((resolve) => setImmediate(resolve));
			if (args[0] === "devices")
				return { stdout: "List of devices attached\nphone device usb:1-2\n" };
			if (args.includes("--remove")) {
				assert.ok(mappings.delete(args.at(-1)));
				return { stdout: "" };
			}
			const value = String(++port);
			mappings.add("tcp:" + value);
			return { stdout: value };
		},
		command: async (cmd) =>
			cmd.action === "dashboard"
				? {
						device: { address: "https://127.0.0.1:53328" },
						peers: [
							{
								confirmed: true,
								device: {
									id: "peer",
									platform: "android",
									address: "https://127.0.0.1:53329",
								},
							},
						],
					}
				: {},
	});
	await Promise.all(
		Array.from({ length: 100 }, () =>
			queue(() => usb.connect("peer", "phone")),
		),
	);
	assert.equal(mappings.size, 2);
	await queue(() => usb.disconnect("peer"));
	assert.equal(mappings.size, 0);
	assert.equal(usb.status().routes.length, 0);
});
test("shutdown removes owned ADB mappings when the engine stops replying", async () => {
	const removed = [];
	let frozen = false;
	const usb = createUsb({
		cleanupTimeoutMs: 25,
		command: async (cmd) => {
			if (frozen) return new Promise(() => {});
			if (cmd.action === "dashboard")
				return {
					device: { address: "https://127.0.0.1:1" },
					peers: [
						{
							confirmed: true,
							device: {
								id: "peer",
								platform: "android",
								address: "https://127.0.0.1:2",
							},
						},
					],
				};
			return {};
		},
		run: async (_file, args) => {
			if (args.includes("--remove")) removed.push(args.join(" "));
			return {
				stdout:
					args[0] === "devices"
						? "List of devices attached\nphone device usb:1-2\n"
						: args.includes("forward")
							? "34567"
							: "45678",
			};
		},
	});
	await usb.connect("peer", "phone");
	frozen = true;
	await usb.close();
	assert.deepEqual(usb.status().routes, []);
	assert.deepEqual(removed.sort(), [
		"-s phone forward --remove tcp:34567",
		"-s phone reverse --remove tcp:45678",
	]);
});

for (const missing of ["device", "forward", "reverse"]) {
	test(`USB refresh clears stale routes after losing ${missing} and allows reconnect`, async () => {
		let lost = false;
		let listingFailed = false;
		const commands = [];
		const removed = [];
		const usb = createUsb({
			run: async (_file, args) => {
				if (args[0] === "devices")
					return {
						stdout:
							"List of devices attached\n" +
							(lost && missing === "device" ? "" : "phone device usb:1-2\n"),
					};
				if (args.includes("--list")) {
					if (listingFailed) throw Error("ADB unavailable");
					const direction = args.includes("forward") ? "forward" : "reverse";
					return {
						stdout:
							lost && missing === direction
								? ""
								: direction === "forward"
									? "phone tcp:34567 tcp:53329\nother tcp:1234 tcp:5555\n"
									: "UsbFfs tcp:45678 tcp:53328\nUsbFfs tcp:8766 tcp:8766\n",
					};
				}
				if (args.includes("--remove")) removed.push(args);
				return { stdout: args.includes("forward") ? "34567" : "45678" };
			},
			command: async (cmd) => {
				commands.push(cmd);
				return cmd.action === "dashboard"
					? {
							device: { address: "https://127.0.0.1:53328" },
							peers: [
								{
									confirmed: true,
									device: {
										id: "peer",
										platform: "android",
										address: "https://127.0.0.1:53329",
									},
								},
							],
						}
					: {};
			},
		});
		await usb.connect("peer", "phone");
		await usb.refresh();
		assert.equal(usb.status().routes.length, 1);
		listingFailed = true;
		await assert.rejects(usb.refresh(), /ADB unavailable/);
		assert.equal(usb.status().routes.length, 1);
		listingFailed = false;
		lost = true;
		await usb.refresh();
		assert.equal(usb.status().routes.length, 0);
		assert.ok(
			commands.some(
				(c) => c.action === "setTemporaryRoute" && c.address === null,
			),
		);
		assert.ok(
			commands.some(
				(c) => c.action === "tunnelPeerRoute" && c.address === null,
			),
		);
		assert.deepEqual(removed.map((a) => a.at(-1)).sort(), [
			"tcp:34567",
			"tcp:45678",
		]);
		lost = false;
		await usb.connect("peer", "phone");
		assert.equal(usb.status().routes.length, 1);
		await usb.close();
	});
}

test("USB auto-discovery pins the paired identity, repairs lost mappings and respects disconnect until unplug", async () => {
	let attached = true,
		nextPort = 41000;
	const mappings = new Map();
	const verified = [];
	const activePeers = new Set();
	const phoneRoutes = new Set();
	const usb = createUsb({
		run: async (_file, args) => {
			if (args[0] === "devices")
				return {
					stdout:
						"List of devices attached\n" +
						(attached
							? "phone device usb:1-5 model:Pixel_6\nlocked unauthorized usb:1-6\nemulator-5554 device model:sdk\n"
							: ""),
				};
			const kind = args.includes("forward") ? "forward" : "reverse";
			if (args.includes("--list"))
				return {
					stdout: [...mappings]
						.filter(([key]) => key.startsWith(kind + ":"))
						.map(
							([key, value]) =>
								`${kind === "forward" ? "phone" : "UsbFfs"} ${key.slice(kind.length + 1)} ${value}`,
						)
						.join("\n"),
				};
			if (args.includes("--remove")) {
				mappings.delete(kind + ":" + args.at(-1));
				return { stdout: "" };
			}
			const port = String(++nextPort);
			mappings.set(kind + ":tcp:" + port, args.at(-1));
			return { stdout: port };
		},
		command: async (cmd) => {
			if (cmd.action === "dashboard")
				return {
					device: { address: "https://192.168.1.2:53328" },
					usbPeers: [...activePeers],
					peers: [
						{
							confirmed: true,
							device: {
								id: "wrong",
								platform: "android",
								address: "https://192.168.1.3:53328",
							},
						},
						{
							confirmed: true,
							device: {
								id: "pixel",
								platform: "android",
								address: "https://192.168.1.4:53328",
							},
						},
						{
							confirmed: false,
							device: {
								id: "unpaired",
								platform: "android",
								address: "https://192.168.1.5:53328",
							},
						},
					],
				};
			if (cmd.action === "setTemporaryRoute" && cmd.address) {
				verified.push(cmd.peerId);
				if (cmd.peerId !== "pixel") throw Error("Certificate mismatch");
				activePeers.add(cmd.peerId);
			}
			if (cmd.action === "setTemporaryRoute" && !cmd.address)
				activePeers.delete(cmd.peerId);
			if (cmd.action === "tunnelPeerRoute") {
				if (cmd.address) phoneRoutes.add(cmd.peerId);
				else phoneRoutes.delete(cmd.peerId);
			}
			return {};
		},
	});
	await usb.autoConnect();
	assert.deepEqual(verified, ["wrong", "pixel"]);
	assert.equal(usb.status().routes[0].peerId, "pixel");
	assert.equal(mappings.size, 2);
	phoneRoutes.clear(); // A phone engine restart loses only its reverse route.
	await usb.autoConnect();
	assert.deepEqual(verified, ["wrong", "pixel"]);
	assert.equal(phoneRoutes.has("pixel"), true);
	assert.equal(mappings.size, 2);
	await usb.suspend("pixel");
	await usb.autoConnect();
	assert.equal(usb.status().routes.length, 0);
	await usb.autoConnect("pixel");
	assert.equal(usb.status().routes[0].peerId, "pixel");
	await usb.suspend("pixel");
	attached = false;
	await usb.autoConnect();
	attached = true;
	await usb.autoConnect();
	assert.equal(usb.status().routes[0].peerId, "pixel");
	// The engine can reject a route even while both ADB mappings survive.
	activePeers.delete("pixel");
	await usb.autoConnect();
	assert.equal(activePeers.has("pixel"), true);
	assert.equal(mappings.size, 2);
	// Simulate loss of a forward mapping while the cable remains connected.
	mappings.delete("forward:tcp:" + usb.status().routes[0].forward);
	await usb.autoConnect();
	assert.equal(usb.status().routes[0].peerId, "pixel");
	assert.equal(mappings.size, 2);
	await usb.close();
	assert.equal(mappings.size, 0);
});
