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
			if (cmd.action === "snapshot")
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
			if (cmd.action === "snapshot")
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
