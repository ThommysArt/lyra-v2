import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { randomBytes } from "node:crypto";
import { resolve } from "node:path";
export class EngineProcess {
	constructor({
		root,
		downloads,
		name = "Test peer",
		platform = "test",
		port = 0,
		host = "127.0.0.1",
		masterKey = randomBytes(32).toString("base64"),
		discovery = false,
		binary = resolve("target/debug/lyra-engine"),
	}) {
		this.config = {
			root,
			downloads,
			name,
			platform,
			port,
			advertisedHost: host,
			disableDiscovery: !discovery,
		};
		this.masterKey = masterKey;
		this.pending = new Map();
		this.serial = 0;
		this.ready = new Promise((resolve, reject) => {
			this.child = spawn(binary, [], { stdio: ["pipe", "pipe", "pipe"] });
			this.child.stderr.on("data", (b) => process.stderr.write(b));
			this.child.on("error", reject);
			this.child.on("exit", (code) => {
				reject(new Error(`Engine exited: ${code}`));
				for (const p of this.pending.values()) {
					clearTimeout(p.timer);
					p.reject(new Error(`Engine exited: ${code}`));
				}
				this.pending.clear();
			});
			createInterface({ input: this.child.stdout }).on("line", (line) => {
				try {
					const v = JSON.parse(line);
					if (v.ready) {
						this.initial = v.snapshot;
						resolve(v.snapshot);
						return;
					}
					const p = this.pending.get(v.requestId);
					if (p) {
						clearTimeout(p.timer);
						this.pending.delete(v.requestId);
						v.error ? p.reject(new Error(v.error)) : p.resolve(v.result);
					}
				} catch (e) {
					reject(e);
				}
			});
			this.child.stdin.write(
				JSON.stringify({ config: this.config, masterKey }) + "\n",
			);
		});
	}
	async command(command) {
		await this.ready;
		const requestId = ++this.serial;
		return new Promise((resolve, reject) => {
			const timer = setTimeout(() => {
				this.pending.delete(requestId);
				reject(new Error(`Timed out: ${command.action}`));
			}, 60000);
			this.pending.set(requestId, { resolve, reject, timer });
			this.child.stdin.write(JSON.stringify({ ...command, requestId }) + "\n");
		});
	}
	stop() {
		this.child.stdin.end();
	}
}
export async function until(
	fn,
	predicate,
	{ timeout = 60000, interval = 100 } = {},
) {
	const end = Date.now() + timeout;
	while (Date.now() < end) {
		const value = await fn();
		if (predicate(value)) return value;
		await new Promise((resolve) => setTimeout(resolve, interval));
	}
	throw new Error("Timed out waiting for condition");
}

// Wait for the first signed heartbeat before shaping routes. Otherwise that
// heartbeat can add a real interface as a new recovery candidate mid-test.
export async function settlePeerEndpoints(a, b) {
	await until(
		async () => {
			const [left, right] = await Promise.all([
				a.command({ action: "snapshot" }),
				b.command({ action: "snapshot" }),
			]);
			return (
				left.peers.some(
					(peer) =>
						peer.device.id === b.initial.device.id &&
						peer.device.endpoints?.includes(b.initial.device.address),
				) &&
				right.peers.some(
					(peer) =>
						peer.device.id === a.initial.device.id &&
						peer.device.endpoints?.includes(a.initial.device.address),
				)
			);
		},
		(value) => value,
		{ timeout: 15000, interval: 100 },
	);
}
export async function pair(a, b) {
	const remote = await b.ready;
	const request = await a.command({ action: "pair", invite: remote.invite });
	await b.command({ action: "approvePair", id: request.id });
	await until(
		() => a.command({ action: "snapshot" }),
		(s) => s.peers.some((p) => p.device.id === remote.device.id && p.confirmed),
	);
}
