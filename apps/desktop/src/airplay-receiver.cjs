const net = require("node:net");
const http = require("node:http");
const crypto = require("node:crypto");
const { spawn } = require("node:child_process");
const { createInterface } = require("node:readline");

function createReceiver({
	executable,
	name,
	onDiagnostic,
	platform = process.platform,
}) {
	let child, videoServer, httpServer, videoSocket, response;
	let state = "idle",
		error = "",
		url = "",
		password = "";
	let initial = [],
		initialBytes = 0;
	let session = 0;
	const status = () => ({ state, error, url, password, name, session });
	const endSession = () => {
		if (state !== "sharing" && !videoSocket) return;
		state = child ? "listening" : "idle";
		const socket = videoSocket;
		videoSocket = undefined;
		socket?.destroy();
		initial = [];
		initialBytes = 0;
		session++;
		response?.end();
		response = undefined;
	};
	const stop = () => {
		const current = child;
		if (platform === "win32" && current?.stdin) {
			current.stdin.end();
			setTimeout(() => current.kill(), 1000).unref();
		} else current?.kill("SIGTERM");
		child = undefined;
		videoSocket?.destroy();
		videoSocket = undefined;
		response?.end();
		response = undefined;
		videoServer?.close();
		httpServer?.close();
		videoServer = undefined;
		httpServer = undefined;
		initial = [];
		initialBytes = 0;
		state = "idle";
		url = "";
		password = "";
	};
	async function start() {
		if (!["linux", "win32"].includes(platform))
			throw new Error("AirPlay reception is available on Linux and Windows.");
		if (state !== "idle") return status();
		error = "";
		state = "starting";
		password = String(crypto.randomInt(100000, 1000000));
		const token = crypto.randomBytes(32).toString("hex");
		try {
			httpServer = http.createServer((req, res) => {
				if (req.method !== "GET" || req.url !== `/${token}`) {
					res.writeHead(404).end();
					return;
				}
				if (response) {
					res.writeHead(409).end();
					return;
				}
				res.writeHead(200, {
					"Content-Type": "application/octet-stream",
					"Cache-Control": "no-store",
					"Access-Control-Allow-Origin": "*",
				});
				res.flushHeaders();
				response = res;
				for (const chunk of initial) res.write(chunk);
				initial = [];
				initialBytes = 0;
				res.on("close", () => {
					if (response === res) response = undefined;
				});
			});
			await new Promise((resolve, reject) => {
				httpServer.once("error", reject);
				httpServer.listen(0, "127.0.0.1", resolve);
			});
			url = `http://127.0.0.1:${httpServer.address().port}/${token}`;
			videoServer = net.createServer((socket) => {
				if (videoSocket) {
					socket.destroy();
					return;
				}
				videoSocket = socket;
				const deliver = (chunk) => {
					state = "sharing";
					if (response) {
						if (!response.write(chunk)) {
							socket.pause();
							response.once("drain", () => socket.resume());
						}
					} else {
						initialBytes += chunk.length;
						if (initialBytes > 4 * 1024 * 1024) {
							error = "Open the AirPlay viewer before connecting the sender.";
							socket.destroy();
							return;
						}
						initial.push(chunk);
					}
				};
				const parser =
					platform === "win32"
						? { push: deliver }
						: require("./airplay-rtp.cjs").rtpVideo(deliver);
				socket.on("data", (chunk) => {
					try {
						parser.push(chunk);
					} catch (e) {
						error = e.message;
						socket.destroy();
					}
				});
				socket.on("error", () => {});
				socket.on("close", () => {
					if (videoSocket === socket) endSession();
				});
			});
			await new Promise((resolve, reject) => {
				videoServer.once("error", reject);
				videoServer.listen(0, "127.0.0.1", resolve);
			});
			const pipeline = `config-interval=1 aggregate-mode=none ! rtpstreampay ! tcpclientsink host=127.0.0.1 port=${videoServer.address().port}`;
			child = spawn(
				executable,
				platform === "win32"
					? ["-name", name, "-video-port", String(videoServer.address().port)]
					: [
							"-n",
							name,
							"-nh",
							"-p",
							"7100",
							"-pw",
							password,
							"-as",
							"autoaudiosink",
							"-vrtp",
							pipeline,
						],
				{
					windowsHide: true,
					env: { ...process.env, LYRA_AIRPLAY_RECEIVER_CODE: password },
					stdio: [platform === "win32" ? "pipe" : "ignore", "pipe", "pipe"],
				},
			);
			child.stdin?.on("error", () => {});
			const current = child;
			const receiverPassword = password;
			// Protocol diagnostics can contain credentials. Keep them out of application logs.
			for (const pipe of [current.stdout, current.stderr]) {
				const lines = createInterface({ input: pipe });
				lines.on("line", (line) => {
					if (child !== current) return;
					// The bundled helper flushes this event even when its media
					// pipeline stays open. Static screens never need an idle timeout.
					if (
						state === "sharing" &&
						line.trim() === "LYRA_AIRPLAY_SESSION_ENDED"
					)
						endSession();
					onDiagnostic?.(line.replaceAll(receiverPassword, "<receiver code>"));
				});
			}
			await new Promise((resolve, reject) => {
				current.once("spawn", resolve);
				current.once("error", reject);
			});
			current.on("error", () => {});
			current.once("exit", () => {
				if (child === current) {
					stop();
					error =
						"AirPlay receiver stopped. Check receiver ports and GStreamer plugins, then try again.";
				}
			});
			state = "listening";
			for (let attempt = 0; attempt < 100; attempt++) {
				if (child !== current)
					throw new Error(error || "AirPlay receiver failed to start");
				const ready = await new Promise((resolve) => {
					const probe = net.createConnection({ host: "127.0.0.1", port: 7101 });
					probe.setTimeout(100);
					probe.once("connect", () => {
						probe.destroy();
						resolve(true);
					});
					probe.once("error", () => resolve(false));
					probe.once("timeout", () => {
						probe.destroy();
						resolve(false);
					});
				});
				if (ready) return status();
				await new Promise((resolve) => setTimeout(resolve, 100));
			}
			throw new Error("AirPlay receiver did not open its network port");
		} catch (e) {
			stop();
			error = e.message;
			throw e;
		}
	}
	return { start, stop, status };
}
module.exports = { createReceiver };
