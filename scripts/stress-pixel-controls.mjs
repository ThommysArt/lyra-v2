import { chromium } from "@playwright/test";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdir, writeFile } from "node:fs/promises";
const cli = process.env.LYRA_DEVICE_CLI,
	serial = process.env.ANDROID_SERIAL,
	peer = process.env.LYRA_PEER_ID;
if (!cli || !serial || !peer)
	throw Error(
		"Set the bound LYRA_DEVICE_CLI, physical ANDROID_SERIAL and paired LYRA_PEER_ID",
	);
const run = promisify(execFile);
const ui = (...args) =>
	run(cli, args, { timeout: 30000, maxBuffer: 1024 * 1024 });
const browser = await chromium.connectOverCDP("http://127.0.0.1:9332");
const page = browser
	.contexts()[0]
	.pages()
	.find((p) => !p.url().includes("viewer="));
const call = (cmd) => page.evaluate((cmd) => window.lyra.command(cmd), cmd);
const usb = (cmd) => page.evaluate((cmd) => window.lyra.usb(cmd), cmd);
const report = {
	passed: false,
	device: "physical Pixel 6",
	release: "dev0.0.13",
	transport: "ADB USB with Wi-Fi disabled",
	sessions: [],
	controls: 0,
	reconnects: 0,
};
let active;
async function until(read, accept) {
	const end = Date.now() + 15000;
	let last;
	while (Date.now() < end) {
		last = await read();
		if (accept(last)) return last;
		await new Promise((r) => setTimeout(r, 100));
	}
	throw Error("Timed out: " + JSON.stringify(last));
}
try {
	for (let i = 0; i < 30; i++) {
		await usb({ action: "connect", serial, peerId: peer });
		report.reconnects++;
		await usb({ action: "disconnect", peerId: peer });
	}
	await usb({ action: "connect", serial, peerId: peer });
	await page.getByRole("button", { name: /^Pixel 6/ }).click();
	for (let cycle = 0; cycle < 12; cycle++) {
		await ui("open", "app.lyra.share");
		await ui("find", "Devices", "click", "--first");
		await ui("scroll", "top");
		await page
			.getByRole("button", { name: "Choose media", exact: true })
			.click();
		const session = await until(
			async () => {
				const s = await call({ action: "snapshot" });
				return s.playback.find(
					(x) =>
						x.peerId === peer &&
						x.direction === "send" &&
						x.status !== "stopped",
				);
			},
			(s) => !!s,
		);
		active = session.id;
		await ui("wait", "text", "Allow playback", "15000");
		await ui("find", "Allow playback", "click", "--first");
		const snapshot = async () => {
			const s = await call({ action: "snapshot" });
			return s.playback.find((x) => x.id === active);
		};
		await until(snapshot, (s) => s?.status === "playing" && s.duration > 0);
		const cmd = async (command, extra = {}) => {
			report.controls++;
			await call({ action: "playbackControl", id: active, command, ...extra });
		};
		const bursts = cycle === 0 ? 40 : 2;
		for (let burst = 0; burst < bursts; burst++) {
			const position = 2 + (burst % 7);
			await cmd("seek", { position });
			await cmd("pause");
			await cmd("volume", { volume: 0.35 });
			await until(
				snapshot,
				(s) =>
					s?.status === "paused" &&
					Math.abs(s.position - position) < 0.8 &&
					Math.abs(s.volume - 0.35) < 0.01,
			);
			await cmd("seek", { position: 1 });
			await cmd("play");
			await cmd("volume", { volume: 0.2 });
			await until(
				snapshot,
				(s) =>
					s?.status === "playing" &&
					s.position >= 1 &&
					s.position < 4 &&
					Math.abs(s.volume - 0.2) < 0.01,
			);
		}
		await cmd("stop");
		await until(snapshot, (s) => !s || s.status === "stopped");
		report.sessions.push({ cycle, passed: true });
		active = undefined;
		console.log(
			JSON.stringify({
				cycle,
				controls: report.controls,
				reconnects: report.reconnects,
			}),
		);
	}
	report.passed = true;
} finally {
	if (active)
		await call({
			action: "playbackControl",
			id: active,
			command: "stop",
		}).catch(() => {});
	await usb({ action: "disconnect", peerId: peer }).catch(() => {});
	await mkdir("artifacts", { recursive: true });
	await writeFile(
		"artifacts/stress-pixel-controls.json",
		JSON.stringify(report, null, 2),
	);
	await browser.close();
}
