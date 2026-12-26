const test = require("node:test");
const assert = require("node:assert/strict");
const { createConnector } = require("./tailscale.cjs");
test("only a stopped client is started, with no preference flags", async () => {
	for (const state of [
		"Running",
		"Starting",
		"Stopped",
		"NeedsLogin",
		"NeedsMachineAuth",
	]) {
		const calls = [];
		const connect = createConnector(async (file, args, options) => {
			assert.equal(file, "/trusted/tailscale");
			assert(options.timeout > 0);
			calls.push(args);
			return { stdout: JSON.stringify({ BackendState: state }) };
		}, "/trusted/tailscale");
		if (state.startsWith("Needs")) await assert.rejects(connect(), /sign in/);
		else await Promise.all([connect(), connect()]);
		assert.deepEqual(calls, [
			["status", "--json"],
			...(state === "Stopped" ? [["up"]] : []),
		]);
	}
});
test("CLI failures never include login URLs or tailnet details", async () => {
	const connect = createConnector(async () => {
		throw Error("sensitive details");
	});
	await assert.rejects(connect(), (e) => !e.message.includes("sensitive"));
});
