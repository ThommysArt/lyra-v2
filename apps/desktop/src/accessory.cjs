const net = require("node:net");
const MAX = 65536;
// AOA bulk requests are at most 16 KiB, including our frame header.
const PAYLOAD = 16384 - 9;
const WRITE_TIMEOUT = 3000;
function key(d) {
	return `${d.busNumber}:${d.portNumbers?.join(".") || d.deviceAddress}`;
}
const accessory = (d) =>
	d.deviceDescriptor.idVendor === 0x18d1 &&
	[0x2d00, 0x2d01].includes(d.deviceDescriptor.idProduct);
function createAccessory({ command, library = () => require("usb") }) {
	let current;
	let closing = Promise.resolve();
	const list = () =>
		library()
			.getDeviceList()
			.filter((d) => ![0x1d6b].includes(d.deviceDescriptor.idVendor))
			.map((d) => ({
				id: key(d),
				vendor: d.deviceDescriptor.idVendor,
				product: d.deviceDescriptor.idProduct,
				accessory: accessory(d),
			}));
	async function disconnect() {
		const state = current;
		if (!state) return closing;
		current = undefined;
		try {
			await command({
				action: "tunnelPeerRoute",
				peerId: state.peerId,
				address: null,
			});
		} catch {}
		await command({
			action: "setTemporaryRoute",
			peerId: state.peerId,
			address: null,
		}).catch(() => {});
		try {
			await state.send(3, 0);
		} catch {}
		await state.close();
	}
	async function connect(peerId, id) {
		await closing;
		if (current) await disconnect();
		const lib = library();
		let device = lib.getDeviceList().find((d) => key(d) === id);
		if (!device) throw Error("Selected USB device disconnected");
		const snapshot = await command({ action: "dashboard" });
		if (
			!snapshot.peers.some(
				(p) =>
					p.device.id === peerId &&
					p.confirmed &&
					p.device.platform === "android",
			)
		)
			throw Error("Choose the paired Android device");
		const control = (d, type, request, index, data) =>
			new Promise((resolve, reject) =>
				d.controlTransfer(type, request, 0, index, data, (err, result) =>
					err ? reject(err) : resolve(result),
				),
			);
		device.open();
		device.timeout = WRITE_TIMEOUT;
		if (!accessory(device)) {
			let detachListener = () => {};
			try {
				const protocol = await control(device, 0xc0, 51, 0, 2);
				if (!protocol || protocol.readUInt16LE(0) < 1)
					throw Error("Android accessory mode is unavailable");
				const strings = [
					"Lyra",
					"Lyra USB",
					"Paired Lyra USB connection",
					"1.0",
					"https://github.com",
					"lyra-usb-v1",
				];
				for (let i = 0; i < strings.length; i++)
					await control(device, 0x40, 52, i, Buffer.from(strings[i] + "\0"));
				const attached = new Promise((resolve, reject) => {
					const listener = (d) => {
						if (key(d) === id && accessory(d)) {
							clearTimeout(timer);
							lib.usb.removeListener("attach", listener);
							resolve(d);
						}
					};
					const timer = setTimeout(() => {
						lib.usb.removeListener("attach", listener);
						reject(
							Error(
								"Reconnect the cable and allow Lyra USB accessory on Android",
							),
						);
					}, 12000);
					lib.usb.on("attach", listener);
					detachListener = () => {
						clearTimeout(timer);
						lib.usb.removeListener("attach", listener);
					};
				});
				attached.catch(() => {});
				await control(device, 0x40, 53, 0, Buffer.alloc(0));
				device.close();
				device = await attached;
				device.open();
			} catch (err) {
				try {
					device.close();
				} catch {}
				throw err;
			} finally {
				detachListener();
			}
		}
		// Interface 0 is the accessory protocol. Never claim the adjacent ADB interface.
		const iface = device.interface(0);
		iface.claim();
		const input = iface.endpoints.find((e) => e.direction === "in"),
			output = iface.endpoints.find((e) => e.direction === "out");
		if (!input || !output) {
			device.close();
			throw Error("USB accessory bulk endpoints missing");
		}
		const channels = new Map();
		let serial = 0,
			closed = false,
			pending = Buffer.alloc(0),
			outstanding = 0;
		let writes = Promise.resolve();
		let activeWrite,
			inputStopped = false,
			released = false,
			resolveClosed;
		const closedPromise = new Promise((resolve) => {
			resolveClosed = resolve;
		});
		const release = () => {
			if (!closed || !inputStopped || activeWrite || released) return;
			released = true;
			// Individually submitted OUT transfers must finish or cancel before release.
			try {
				iface.release(false, (error) => {
					if (!error) {
						try {
							device.close();
						} catch {}
					}
					resolveClosed();
				});
			} catch {
				resolveClosed();
			}
		};
		const send = (type, id, payload = Buffer.alloc(0)) => {
			if (closed) return Promise.reject(Error("USB disconnected"));
			const header = Buffer.alloc(9);
			header[0] = type;
			header.writeUInt32BE(id, 1);
			header.writeUInt32BE(payload.length, 5);
			const bytes = Buffer.concat([header, payload]);
			outstanding += bytes.length;
			if (outstanding > 2 * 1024 * 1024) {
				close();
				return Promise.reject(Error("USB write queue exceeded its limit"));
			}
			writes = writes
				.then(
					() =>
						new Promise((resolve, reject) => {
							if (closed) {
								reject(Error("USB disconnected"));
								return;
							}
							const transfer = output.makeTransfer(
								WRITE_TIMEOUT,
								(err, _bytes, actual) => {
									activeWrite = undefined;
									release();
									if (err) reject(err);
									else if (actual !== bytes.length)
										reject(Error("Incomplete USB write"));
									else resolve();
								},
							);
							activeWrite = transfer;
							try {
								transfer.submit(bytes);
							} catch (error) {
								activeWrite = undefined;
								release();
								reject(error);
							}
						}),
				)
				.finally(() => (outstanding -= bytes.length));
			writes.catch(() => close());
			return writes;
		};
		const attach = (id, socket) => {
			channels.set(id, socket);
			socket.setNoDelay(true);
			socket.on("data", (bytes) => {
				socket.pause();
				let work = Promise.resolve();
				for (let start = 0; start < bytes.length; start += PAYLOAD)
					work = work.then(() =>
						send(1, id, bytes.subarray(start, start + PAYLOAD)),
					);
				work.then(() => socket.resume()).catch(() => socket.destroy());
			});
			socket.on("error", () => {});
			socket.on("close", () => {
				channels.delete(id);
				if (!closed) void send(2, id).catch(() => {});
			});
		};
		const server = net.createServer((socket) => {
			if (channels.size >= 16) {
				socket.destroy();
				return;
			}
			const id = ++serial;
			attach(id, socket);
			void send(0, id).catch(() => socket.destroy());
		});
		function close() {
			if (closed) return closedPromise;
			closed = true;
			rejectHello?.(Error("USB disconnected"));
			closing = closedPromise;
			if (current?.id === id) {
				current = undefined;
				void command({
					action: "setTemporaryRoute",
					peerId,
					address: null,
				}).catch(() => {});
			}
			for (const socket of channels.values()) socket.destroy();
			server.close();
			try {
				activeWrite?.cancel();
			} catch {}
			const stopped = () => {
				inputStopped = true;
				release();
			};
			if (input.pollActive === false) {
				if (input.pollTransfers?.length) input.once("end", stopped);
				else stopped();
			} else {
				try {
					input.stopPoll(stopped);
				} catch {
					stopped();
				}
			}
			return closedPromise;
		}
		let resolveHello,
			rejectHello,
			helloReceived = false;
		const hello = new Promise((resolve, reject) => {
			resolveHello = resolve;
			rejectHello = reject;
		});
		// A USB error can precede the listener startup await.
		hello.catch(() => {});
		const timeout = setTimeout(() => {
			rejectHello(
				Error(
					"USB approval timed out. Reconnect the cable, then try again and approve Lyra on your phone.",
				),
			);
			close();
		}, 45000);
		input.on("data", (bytes) => {
			try {
				pending = Buffer.concat([pending, bytes]);
				let offset = 0;
				while (pending.length - offset >= 9) {
					const type = pending[offset],
						id = pending.readUInt32BE(offset + 1),
						length = pending.readUInt32BE(offset + 5);
					if (length > MAX) throw Error("Invalid USB frame length");
					if (
						(type <= 2 && id === 0) ||
						([0, 2, 3].includes(type) && length !== 0)
					)
						throw Error("Invalid USB control frame");
					if (pending.length - offset < 9 + length) break;
					// Teardown from the previous USB session can remain in the bulk
					// endpoint after interface release. Drain only valid close frames;
					// no stream or data is accepted until the new hello arrives.
					if (!helloReceived && (type === 2 || (type === 3 && id === 0))) {
						offset += 9 + length;
						continue;
					}
					if (type !== 4 && !helloReceived)
						throw Error("USB handshake required");
					const payload = pending.subarray(offset + 9, offset + 9 + length);
					offset += 9 + length;
					if (type === 4) {
						if (id !== 0 || helloReceived)
							throw Error("Invalid duplicate USB handshake");
						helloReceived = true;
						const data = JSON.parse(payload.toString());
						if (
							data.version !== 1 ||
							!Number.isInteger(data.reversePort) ||
							data.reversePort < 1 ||
							data.reversePort > 65535
						)
							throw Error("Invalid USB handshake");
						resolveHello(data);
					} else if (type === 0) {
						if (id < 0x80000000 || channels.has(id) || channels.size >= 16)
							throw Error("Invalid USB stream");
						attach(
							id,
							net.connect({
								host: "127.0.0.1",
								port: Number(new URL(snapshot.device.address).port),
							}),
						);
					} else if (type === 1) {
						const socket = channels.get(id);
						if (socket) {
							if (socket.writableLength > 256 * 1024) socket.destroy();
							else socket.write(payload);
						}
					} else if (type === 2) channels.get(id)?.destroy();
					else if (type === 3 && id === 0 && length === 0)
						void send(3, 0)
							.catch(() => {})
							.finally(close);
					else throw Error("Invalid USB frame type");
				}
				pending = Buffer.from(pending.subarray(offset));
			} catch (error) {
				rejectHello(error);
				close();
			}
		});
		input.on("error", (error) => {
			rejectHello(error);
			close();
		});
		try {
			await new Promise((resolve, reject) => {
				server.once("error", reject);
				server.listen(0, "127.0.0.1", resolve);
			});
			input.startPoll(1, MAX);
			const remote = await hello;
			clearTimeout(timeout);
			await command({
				action: "setTemporaryRoute",
				peerId,
				address: `https://127.0.0.1:${server.address().port}`,
			});
			await command({
				action: "tunnelPeerRoute",
				peerId,
				address: `https://127.0.0.1:${remote.reversePort}`,
			});
			if (closed) throw Error("USB disconnected during setup");
			current = { peerId, id, close, send };
			return { peerId, id };
		} catch (error) {
			clearTimeout(timeout);
			close();
			await command({
				action: "setTemporaryRoute",
				peerId,
				address: null,
			}).catch(() => {});
			throw error;
		}
	}
	return {
		list,
		connect,
		disconnect,
		status: () => (current ? { peerId: current.peerId, id: current.id } : null),
	};
}
module.exports = { createAccessory, key };
