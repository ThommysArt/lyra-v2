import { chromium } from "@playwright/test";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { writeFile } from "node:fs/promises";
const run = promisify(execFile),
	cli = process.env.LYRA_DEVICE_CLI,
	peer = process.env.LYRA_PEER_ID;
if (!cli || !peer)
	throw Error("Set bound LYRA_DEVICE_CLI and paired LYRA_PEER_ID");
const ui = (...a) => run(cli, a, { timeout: 30000 });
const b = await chromium.connectOverCDP("http://127.0.0.1:9332"),
	p = b
		.contexts()[0]
		.pages()
		.find((p) => !p.url().includes("viewer="));
const call = (cmd) => p.evaluate((cmd) => window.lyra.command(cmd), cmd);
const report = {
	passed: false,
	device: "Pixel 6",
	release: "dev0.0.13",
	streams: [],
};
let active;
async function until(accept) {
	let s;
	for (let i = 0; i < 150; i++) {
		s = (await call({ action: "snapshot" })).playback.find(
			(s) => s.id === active,
		);
		if (s?.status === "error") throw Error(s.error);
		if (accept(s)) return s;
		await new Promise((r) => setTimeout(r, 200));
	}
	throw Error("Player timed out " + JSON.stringify(s));
}
try {
	for (const [kind, url] of [
		[
			"HLS",
			"https://storage.googleapis.com/shaka-demo-assets/angel-one-hls/hls.m3u8",
		],
		[
			"DASH",
			"https://storage.googleapis.com/shaka-demo-assets/angel-one/dash.mpd",
		],
	]) {
		await ui("open", "app.lyra.share");
		await ui("find", "Devices", "click", "--first");
		await ui("scroll", "top");
		const offer = await call({
			action: "playbackStart",
			peerId: peer,
			title: "Lyra " + kind + " test",
			source: { kind: "remote-media", url },
		});
		active = offer.id;
		await ui("wait", "text", "Allow playback", "15000");
		await ui("find", "Allow playback", "click", "--first");
		const playing = await until(
			(s) => s?.status === "playing" && s.duration > 0,
		);
		await call({
			action: "playbackControl",
			id: active,
			command: "seek",
			position: 15,
		});
		await call({ action: "playbackControl", id: active, command: "pause" });
		const paused = await until(
			(s) => s?.status === "paused" && Math.abs(s.position - 15) < 1,
		);
		await call({ action: "playbackControl", id: active, command: "play" });
		await until((s) => s?.status === "playing" && s.position >= 15);
		await call({ action: "playbackControl", id: active, command: "stop" });
		await until((s) => !s || s.status === "stopped");
		report.streams.push({
			kind,
			url,
			passed: true,
			duration: playing.duration,
			seekPosition: paused.position,
		});
		active = undefined;
		console.log(JSON.stringify(report.streams.at(-1)));
	}
	report.passed = true;
} finally {
	if (active)
		await call({
			action: "playbackControl",
			id: active,
			command: "stop",
		}).catch(() => {});
	await writeFile(
		"artifacts/stress-pixel-remote-playback.json",
		JSON.stringify(report, null, 2),
	);
	await b.close();
}
