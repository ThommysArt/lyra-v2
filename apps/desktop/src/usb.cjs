const { promisify } = require("node:util");
const { execFile, spawn } = require("node:child_process");
const execute = promisify(execFile);
function devices(output) {
	return output
		.split(/\r?\n/)
		.slice(1)
		.filter(Boolean)
		.map((line) => {
			const [serial, state, ...details] = line.trim().split(/\s+/);
			return {
				serial,
				state,
				usb: details.some((p) => p.startsWith("usb:")),
				model: details.find((p) => p.startsWith("model:"))?.slice(6) || serial,
			};
		})
		.filter((d) => d.serial && !d.serial.startsWith("*"));
}
function createQueue(limit = 8) {
	let tail = Promise.resolve(),
		pending = 0;
	return (operation) => {
		if (pending >= limit)
			return Promise.reject(
				Error("USB connection busy; wait for the current operation"),
			);
		pending++;
		const result = tail.then(operation);
		tail = result.then(
			() => {
				pending--;
			},
			() => {
				pending--;
			},
		);
		return result;
	};
}
function createUsb({
	command,
	run = execute,
	launch = spawn,
	cleanupTimeoutMs = 1500,
}) {
	const routes = new Map(),
		mirrors = new Map();
	const suspended = new Map();
	const adb = async (args) =>
		(
			await run("adb", args, { timeout: 15000, maxBuffer: 1024 * 1024 })
		).stdout.trim();
	const list = async () => devices(await adb(["devices", "-l"]));
	async function refresh() {
		const connected = await list();
		if (!routes.size) return connected;
		const { usbPeers } = await command({ action: "dashboard" });
		const forwards = (await adb(["forward", "--list"]))
			.split(/\r?\n/)
			.map((line) => line.trim().split(/\s+/));
		for (const route of [...routes.values()]) {
			const present = connected.some(
				(d) => d.serial === route.serial && d.usb && d.state === "device",
			);
			let valid =
				present &&
				(!Array.isArray(usbPeers) || usbPeers.includes(route.peerId)) &&
				forwards.some(
					([serial, port]) =>
						serial === route.serial && port === `tcp:${route.forward}`,
				);
			if (valid) {
				const reverse = await adb(["-s", route.serial, "reverse", "--list"]);
				// ADB uses a transport label such as UsbFfs here, not the serial.
				valid = reverse
					.split(/\r?\n/)
					.some(
						(line) => line.trim().split(/\s+/)[1] === `tcp:${route.reverse}`,
					);
			}
			if (!valid) await disconnect(route.peerId);
		}
		return connected;
	}
	async function autoConnect(peerId) {
		// A new screen action explicitly resumes a manually disconnected peer.
		if (peerId) suspended.delete(peerId);
		const attached = await refresh();
		for (const [peerId, serial] of suspended)
			if (
				!attached.some(
					(d) => d.serial === serial && d.usb && d.state === "device",
				)
			)
				suspended.delete(peerId);
		const snapshot = await command({ action: "dashboard" });
		for (const device of attached.filter(
			(d) => d.usb && d.state === "device",
		)) {
			const existing = [...routes.values()].find(
				(r) => r.serial === device.serial,
			);
			if (existing) {
				try {
					// The phone may have restarted without losing its ADB mappings.
					await command({
						action: "tunnelPeerRoute",
						peerId: existing.peerId,
						address: `https://127.0.0.1:${existing.reverse}`,
					});
					continue;
				} catch {
					await disconnect(existing.peerId);
				}
			}
			for (const peer of snapshot.peers.filter(
				(p) =>
					p.confirmed &&
					p.device.platform === "android" &&
					(!peerId || p.device.id === peerId),
			)) {
				if (routes.has(peer.device.id) || suspended.has(peer.device.id))
					continue;
				try {
					// connect verifies the pinned certificate before advertising USB.
					await connect(peer.device.id, device.serial);
					break;
				} catch {
					/* Another paired identity, or Lyra is not running yet. */
				}
			}
		}
		return [...routes.values()];
	}
	async function suspend(peerId) {
		const route = routes.get(peerId);
		if (route) suspended.set(peerId, route.serial);
		await disconnect(peerId);
	}
	async function disconnect(peerId, shutdown = false) {
		const route = routes.get(peerId);
		if (!route) return;
		const notify = (async () => {
			try {
				await command({ action: "tunnelPeerRoute", peerId, address: null });
			} catch {}
			await command({
				action: "setTemporaryRoute",
				peerId,
				address: null,
			}).catch(() => {});
		})();
		if (shutdown) {
			// Remove owned ADB mappings even if the engine has stopped replying.
			// This deadline applies only during shutdown, when no replacement route
			// can race a delayed notification from the old connection.
			let timer;
			try {
				await Promise.race([
					notify,
					new Promise((resolve) => {
						timer = setTimeout(resolve, cleanupTimeoutMs);
					}),
				]);
			} finally {
				clearTimeout(timer);
			}
		} else await notify;
		routes.delete(peerId);
		await Promise.allSettled([
			adb(["-s", route.serial, "forward", "--remove", `tcp:${route.forward}`]),
			adb(["-s", route.serial, "reverse", "--remove", `tcp:${route.reverse}`]),
		]);
	}
	async function connect(peerId, serial) {
		suspended.delete(peerId);
		const device = (await list()).find(
			(d) => d.serial === serial && d.usb && d.state === "device",
		);
		if (!device)
			throw new Error(
				"Connect and authorize this Android device over USB first",
			);
		const snapshot = await command({ action: "dashboard" });
		const peer = snapshot.peers.find(
			(p) =>
				p.device.id === peerId &&
				p.confirmed &&
				p.device.platform === "android",
		);
		if (!peer) throw new Error("Choose the paired Android device");
		await disconnect(peerId);
		const hostPort = new URL(snapshot.device.address).port,
			phonePort = new URL(peer.device.address).port;
		if (!hostPort || !phonePort) throw new Error("Device ports unavailable");
		let forward, reverse;
		try {
			forward = await adb([
				"-s",
				serial,
				"forward",
				"tcp:0",
				`tcp:${phonePort}`,
			]);
			reverse = await adb([
				"-s",
				serial,
				"reverse",
				"tcp:0",
				`tcp:${hostPort}`,
			]);
			if (!/^\d+$/.test(forward) || !/^\d+$/.test(reverse))
				throw new Error("ADB did not return tunnel ports");
			// The engine verifies the chosen phone's pinned certificate before activating this route.
			await command({
				action: "setTemporaryRoute",
				peerId,
				address: `https://127.0.0.1:${forward}`,
			});
			await command({
				action: "tunnelPeerRoute",
				peerId,
				address: `https://127.0.0.1:${reverse}`,
			});
			routes.set(peerId, { peerId, serial, forward, reverse });
			return [...routes.values()];
		} catch (error) {
			await command({
				action: "setTemporaryRoute",
				peerId,
				address: null,
			}).catch(() => {});
			if (forward)
				await adb([
					"-s",
					serial,
					"forward",
					"--remove",
					`tcp:${forward}`,
				]).catch(() => {});
			if (reverse)
				await adb([
					"-s",
					serial,
					"reverse",
					"--remove",
					`tcp:${reverse}`,
				]).catch(() => {});
			throw error;
		}
	}
	async function mirror(serial) {
		if (
			!(await list()).some(
				(d) => d.serial === serial && d.usb && d.state === "device",
			)
		)
			throw new Error("Select an authorized USB device");
		const old = mirrors.get(serial);
		if (old) {
			old.kill();
			mirrors.delete(serial);
			return;
		}
		// Optional reference backend: users install the official matching scrcpy client/server distribution.
		const child = launch(
			"scrcpy",
			[
				"--serial",
				serial,
				"--no-control",
				"--max-size=1920",
				"--max-fps=30",
				"--video-bit-rate=12M",
			],
			{ stdio: "ignore", windowsHide: true },
		);
		await new Promise((resolve, reject) => {
			child.once("spawn", resolve);
			child.once("error", () =>
				reject(
					new Error(
						"Install the official scrcpy distribution to use this optional mirror",
					),
				),
			);
		});
		child.on("error", () => {});
		mirrors.set(serial, child);
		child.once("exit", () => mirrors.delete(serial));
	}
	async function close() {
		for (const child of mirrors.values()) child.kill();
		mirrors.clear();
		await Promise.allSettled(
			[...routes.keys()].map((peer) => disconnect(peer, true)),
		);
	}
	return {
		list,
		refresh,
		autoConnect,
		suspend,
		connect,
		disconnect,
		mirror,
		close,
		status: () => ({
			routes: [...routes.values()],
			mirrors: [...mirrors.keys()],
		}),
	};
}
module.exports = { createUsb, devices, createQueue };
