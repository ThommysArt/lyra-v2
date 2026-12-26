const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const { join } = require("node:path");

// Never run a shell, take an executable from a peer, log a status document,
// supply login credentials, or change the user's existing Tailscale options.
function createConnector(
	run = promisify(execFile),
	executable = process.platform === "win32"
		? join(
				process.env.ProgramFiles || "C:\\Program Files",
				"Tailscale",
				"tailscale.exe",
			)
		: "/usr/bin/tailscale",
) {
	let active;
	async function connect() {
		const options = {
			timeout: 5000,
			windowsHide: true,
			maxBuffer: 8 * 1024 * 1024,
		};
		let state;
		try {
			const { stdout } = await run(executable, ["status", "--json"], options);
			state = JSON.parse(stdout).BackendState;
		} catch (error) {
			throw Error(
				error.code === "ENOENT"
					? "Install Tailscale to connect remotely."
					: "Check that the Tailscale service is running and accessible.",
			);
		}
		if (state === "Running" || state === "Starting") return;
		if (state !== "Stopped")
			throw Error("Open Tailscale to sign in or approve this device.");
		try {
			await run(executable, ["up"], { ...options, timeout: 15000 });
		} catch {
			throw Error(
				"Open Tailscale to finish connecting or check operator permissions.",
			);
		}
	}
	return () =>
		(active ??= connect().finally(() => {
			active = undefined;
		}));
}
module.exports = { createConnector };
