const fs = require("node:fs");
const net = require("node:net");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");

async function execute(request, command, report, closed) {
	const { peers } = await command({ action: "dashboard" });
	const paired = peers.filter((p) => p.confirmed);
	if (request.action === "devices") {
		for (const { device, online } of paired)
			report(
				[device.id, online ? "online" : "offline", device.name].join("\t"),
			);
		if (!paired.length) report("No confirmed devices. Pair in Lyra first.");
		return 0;
	}
	const { peerId, files } = request;
	if (request.action !== "send" || !Array.isArray(files) || !files.length)
		throw new Error("Expected send with one or more files");
	if (!paired.some((p) => p.device.id === peerId)) {
		report("Unknown or unconfirmed device ID. Run lyra-cli devices.");
		return 3;
	}
	for (const file of files) {
		if (!path.isAbsolute(file) || !fs.statSync(file).isFile())
			throw new Error("Expected a regular file: " + file);
		fs.accessSync(file, fs.constants.R_OK);
	}
	const pending = new Map();
	let failed = false;
	for (const file of files) {
		if (closed()) return 1;
		try {
			const { id } = await command({
				action: "send",
				peerId,
				path: file,
				kind: "file",
			});
			pending.set(id, { file, started: Date.now() });
			report(file + " queued " + id);
		} catch (error) {
			failed = true;
			report(file + " " + error.message);
		}
	}
	while (pending.size && !closed()) {
		await delay(750);
		for (const [id, item] of pending) {
			const t = await command({ action: "transferDetails", id });
			if (!t && Date.now() - item.started < 10000) continue;
			const status = t
				? [t.state, t.offset + "/" + t.size, t.error].filter(Boolean).join(" ")
				: "No transfer record";
			if (item.last !== status) report(item.file + " " + status);
			item.last = status;
			if (!t || ["paused", "cancelled", "complete"].includes(t.state)) {
				pending.delete(id);
				if (t?.state !== "complete") failed = true;
			}
		}
	}
	return failed ? 4 : 0;
}

// Only the profile owner can connect. Never forward arbitrary engine commands.
function listen(profile, command) {
	const dir = path.join(profile, "cli");
	fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
	const info = fs.lstatSync(dir);
	if (!info.isDirectory() || info.uid !== process.getuid() || info.mode & 0o077)
		throw new Error("CLI directory must be private");
	const socket = path.join(dir, "control.sock");
	fs.rmSync(socket, { force: true });
	const server = net.createServer((client) => {
		client.on("error", () => client.destroy());
		client.setTimeout(10000, () => client.destroy());
		let input = "";
		client.setEncoding("utf8");
		client.on("data", async (chunk) => {
			input += chunk;
			if (input.length > 1024 * 1024) return client.destroy();
			if (!input.includes("\n")) return;
			client.removeAllListeners("data");
			client.setTimeout(0);
			const report = (message) =>
				client.write(JSON.stringify({ message }) + "\n");
			let code = 1;
			try {
				code = await execute(
					JSON.parse(input),
					command,
					report,
					() => client.destroyed,
				);
			} catch (error) {
				report(error.message);
			}
			client.end(JSON.stringify({ code }) + "\n");
		});
	});
	server.on("error", (e) => console.error("Lyra CLI:", e.message));
	server.listen(socket);
}
module.exports = { execute, listen };
