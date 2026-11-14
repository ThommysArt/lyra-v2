import { ensureQaDisplay } from "./qa-isolation.mjs";
await ensureQaDisplay(import.meta.url);
import { _electron as electron, expect } from "@playwright/test";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
const root = await mkdtemp(join(tmpdir(), "lyra-lifecycle-stress-"));
const env = { ...process.env, LYRA_LISTEN_PORT: "0" };
delete env.ELECTRON_RUN_AS_NODE;
const results = [];
let app;
try {
	for (let cycle = 0; cycle < 12; cycle++) {
		const start = Date.now();
		app = await electron.launch({
			executablePath: resolve(
				"apps/desktop/node_modules/electron/dist/electron",
			),
			args: [
				"--no-sandbox",
				...(process.env.LYRA_QA_ISOLATED_DISPLAY
					? ["--ozone-platform=x11", "--mute-audio"]
					: []),
				"apps/desktop",
			],
			env: { ...env, LYRA_TEST_DATA_DIR: join(root, String(cycle)) },
			timeout: 60000,
		});
		const page = await app.firstWindow();
		await expect(
			page.getByRole("heading", { name: "Devices", exact: true }),
		).toBeVisible();
		const pid = app.process().pid;
		const usb = await page.evaluate(() =>
			window.lyra.usb({ action: "accessoryList" }),
		);
		if (!Array.isArray(usb.devices)) throw Error("USB module failed to load");
		const closing = Date.now();
		let timer;
		try {
			await Promise.race([
				app.close(),
				new Promise(
					(_, reject) =>
						(timer = setTimeout(
							() =>
								reject(
									Error(`Cycle ${cycle}: graceful quit exceeded 5 seconds`),
								),
							5000,
						)),
				),
			]);
		} finally {
			clearTimeout(timer);
		}
		results.push({
			cycle,
			pid,
			startupAndShutdownMs: Date.now() - start,
			shutdownMs: Date.now() - closing,
		});
		app = undefined;
		console.log(JSON.stringify(results.at(-1)));
	}
} finally {
	if (app) app.process().kill("SIGKILL");
	await mkdir("artifacts", { recursive: true });
	await writeFile(
		"artifacts/stress-lifecycle.json",
		JSON.stringify({ passed: results.length === 12, cycles: results }, null, 2),
	);
}
