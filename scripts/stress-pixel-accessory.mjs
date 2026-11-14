import { chromium } from "@playwright/test";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { writeFile } from "node:fs/promises";
const run = promisify(execFile),
	cli = process.env.LYRA_DEVICE_CLI,
	peer = process.env.LYRA_PEER_ID,
	id = process.env.LYRA_ACCESSORY_ID;
if (!cli || !peer || !id)
	throw Error(
		"Set bound LYRA_DEVICE_CLI, paired LYRA_PEER_ID and LYRA_ACCESSORY_ID from accessoryList",
	);
const ui = (...a) => run(cli, a, { timeout: 30000, maxBuffer: 1024 * 1024 });
const b = await chromium.connectOverCDP("http://127.0.0.1:9332");
const p = b.contexts()[0].pages()[0];
const report = {
	passed: false,
	cycles: [],
	device: "Pixel 6",
	release: "dev0.0.13",
	wifi: "off",
};
try {
	await ui("open", "app.lyra.share");
	await ui("find", "Settings", "click", "--first");
	await ui("scroll", "top");
	for (let i = 0; i < 20; i++) {
		const start = Date.now();
		const connection = p.evaluate(
			({ peer, id }) =>
				window.lyra.usb({ action: "accessoryConnect", peerId: peer, id }),
			{ peer, id },
		);
		connection.catch(() => {});
		await ui("find", "Connect accessory", "click", "--first");
		await connection;
		await p.evaluate(() => window.lyra.usb({ action: "accessoryDisconnect" }));
		const s = await p.evaluate(() =>
			window.lyra.command({ action: "snapshot" }),
		);
		if (!s.device) throw Error("App unresponsive");
		report.cycles.push({ cycle: i, elapsedMs: Date.now() - start });
		console.log(JSON.stringify(report.cycles.at(-1)));
	}
	report.passed = true;
} finally {
	await p
		.evaluate(() => window.lyra.usb({ action: "accessoryDisconnect" }))
		.catch(() => {});
	await writeFile(
		"artifacts/stress-pixel-accessory-cycles.json",
		JSON.stringify(report, null, 2),
	);
	await b.close();
}
