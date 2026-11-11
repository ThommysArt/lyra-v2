const net = require("node:net");
const fs = require("node:fs");
const path = require("node:path");
const { spawn } = require("node:child_process");

function request(socketPath, value) {
	return new Promise((resolve, reject) => {
		const socket = net.createConnection(socketPath);
		let data = "";
		const fail = (error) => {
			socket.destroy();
			reject(error);
		};
		socket.setTimeout(30000, () =>
			fail(new Error("AirPlay request timed out")),
		);
		socket.once("error", fail);
		socket.once("connect", () => socket.write(JSON.stringify(value) + "\n"));
		socket.on("data", (chunk) => {
			data += chunk;
			if (data.length > 1024 * 1024)
				return fail(new Error("AirPlay response too large"));
			if (!data.includes("\n")) return;
			socket.destroy();
			try {
				resolve(JSON.parse(data.split("\n")[0]));
			} catch (error) {
				reject(error);
			}
		});
		socket.once("end", () => {
			if (!data.includes("\n"))
				fail(new Error("AirPlay helper closed the connection"));
		});
	});
}

function createAirPlay({
	directory,
	executable,
	platform = process.platform,
	extraArgs = [],
	environment = {},
}) {
	let child, starting, failure;
	// Unix sockets have a short path limit. Use a private runtime directory.
	const crypto = require("node:crypto");
	const os = require("node:os");
	const runtime = path.join(
		process.env.XDG_RUNTIME_DIR || os.tmpdir(),
		`lyra-airplay-${process.getuid?.() ?? "user"}-${crypto.createHash("sha256").update(directory).digest("hex").slice(0, 12)}`,
	);
	let socketPath = path.join(runtime, "control.sock");
	const controlToken = crypto.randomBytes(32).toString("hex");
	async function ensure() {
		if (!["linux", "win32"].includes(platform))
			throw new Error(
				"AirPlay screen sharing is available on Linux and Windows.",
			);
		if (starting) return starting;
		if (child) return;
		starting = (async () => {
			if (!fs.existsSync(executable))
				throw new Error(
					"AirPlay helper is missing. Rebuild Lyra with scripts/build-desktop.sh.",
				);
			fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
			fs.mkdirSync(runtime, { recursive: true, mode: 0o700 });
			fs.chmodSync(runtime, 0o700);
			failure = undefined;
			child = spawn(
				executable,
				[
					"-daemonize",
					"-socket",
					socketPath,
					"-creds",
					path.join(directory, "credentials.json"),
					"-video-codec",
					"h264",
					"-no-audio",
					...extraArgs,
				],
				{
					windowsHide: true,
					env: {
						...process.env,
						...environment,
						LYRA_AIRPLAY_CONTROL_TOKEN: controlToken,
					},
					stdio: [
						platform === "win32" ? "pipe" : "ignore",
						platform === "win32" ? "pipe" : "ignore",
						"pipe",
					],
				},
			);
			if (platform === "win32") {
				const lines = require("node:readline").createInterface({
					input: child.stdout,
				});
				lines.on("line", (line) => {
					try {
						const v = JSON.parse(line);
						const match = /^127\.0\.0\.1:(\d+)$/.exec(
							v.lyraControlAddress || "",
						);
						if (match && Number(match[1]) > 0 && Number(match[1]) <= 65535)
							socketPath = { host: "127.0.0.1", port: Number(match[1]) };
					} catch {}
				});
			}
			// Do not log protocol output: it can contain pairing material.
			child.stderr.resume();
			child.stdin?.on("error", () => {});
			const current = child;
			current.once("error", (error) => {
				failure = error;
				if (child === current) child = undefined;
			});
			current.once("exit", () => {
				failure ||= new Error("AirPlay helper stopped. Try again.");
				if (child === current) child = undefined;
			});
			for (let attempt = 0; attempt < 100; attempt++) {
				if (failure) throw failure;
				try {
					await request(socketPath, { cmd: "status", token: controlToken });
					return;
				} catch {}
				await new Promise((resolve) => setTimeout(resolve, 50));
			}
			current.kill();
			throw new Error("AirPlay helper did not start.");
		})();
		try {
			await starting;
		} finally {
			starting = undefined;
		}
	}
	return {
		async command(value) {
			if (
				!value ||
				!["status", "discover", "devices", "connect", "disconnect"].includes(
					value.cmd,
				)
			)
				throw new Error("Invalid AirPlay command");
			if (value.cmd === "connect") {
				if (typeof value.target !== "string" || !net.isIP(value.target))
					throw new Error("Enter the receiver IP address");
				if (
					value.port !== undefined &&
					(!Number.isInteger(value.port) ||
						value.port < 1 ||
						value.port > 65535)
				)
					throw new Error("Invalid receiver port");
				if (
					value.pin !== undefined &&
					(typeof value.pin !== "string" || value.pin.length > 256)
				)
					throw new Error("Invalid receiver credential");
			}
			if (
				value.target !== undefined &&
				(typeof value.target !== "string" || !net.isIP(value.target))
			)
				throw new Error("Invalid receiver address");
			await ensure();
			const result = await request(socketPath, {
				cmd: value.cmd,
				token: controlToken,
				target: value.target,
				port: value.port,
				pin: value.pin,
			});
			if (!result.ok) throw new Error(result.error || "AirPlay request failed");
			return result;
		},
		stop() {
			const current = child;
			if (platform === "win32" && current?.stdin) {
				current.stdin.end();
				setTimeout(() => current.kill(), 1000).unref();
			} else current?.kill("SIGTERM");
		},
	};
}
module.exports = { createAirPlay, request };
