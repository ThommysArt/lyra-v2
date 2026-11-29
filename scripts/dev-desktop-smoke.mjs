import { ensureQaDisplay } from "./qa-isolation.mjs";
await ensureQaDisplay(import.meta.url);
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { mkdtemp, mkdir, open, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, expect } from "@playwright/test";
const root = await mkdtemp(join(tmpdir(), "lyra-dev-launch-"));
await mkdir("artifacts", { recursive: true });
const log = await open("artifacts/dev-launch.log", "w");
const port = await new Promise((resolve) => {
	const s = createServer();
	s.listen(0, "127.0.0.1", () => {
		const p = s.address().port;
		s.close(() => resolve(p));
	});
});
const child = spawn("pnpm", ["dev:desktop"], {
	detached: process.platform !== "win32",
	stdio: ["ignore", log.fd, log.fd],
	env: {
		...process.env,
		LYRA_DEV_DEBUG_PORT: String(port),
		LYRA_DEV_DATA_DIR: root,
		LYRA_DISABLE_USB_AUTOCONNECT: "1",
	},
});
let browser;
const report = { passed: false };
try {
	await expect
		.poll(
			async () => {
				try {
					return (await fetch(`http://127.0.0.1:${port}/json/version`)).ok;
				} catch {
					return false;
				}
			},
			{ timeout: 90000 },
		)
		.toBe(true);
	browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
	const page = browser.contexts()[0].pages()[0];
	const errors = [];
	page.on("pageerror", (e) => errors.push(e.message));
	await expect(
		page.getByRole("heading", { name: "Devices", exact: true }),
	).toBeVisible({ timeout: 60000 });
	const snapshot = await page.evaluate(() =>
		window.lyra.command({ action: "snapshot" }),
	);
	expect(snapshot.peers).toHaveLength(0);
	expect(new URL(snapshot.device.address).port).not.toBe("53328");
	expect(errors).toHaveLength(0);
	Object.assign(report, {
		passed: true,
		rendererUrl: page.url(),
		engineAddress: snapshot.device.address,
		isolatedProfile: true,
		rendererErrors: errors,
	});
} finally {
	await browser?.close();
	const exited = new Promise((resolve) => child.once("exit", resolve));
	try {
		process.platform === "win32"
			? child.kill()
			: process.kill(-child.pid, "SIGTERM");
	} catch {}
	await Promise.race([
		exited,
		new Promise((resolve) => setTimeout(resolve, 5000)),
	]);
	if (child.exitCode === null && child.signalCode === null) {
		try {
			process.platform === "win32"
				? child.kill("SIGKILL")
				: process.kill(-child.pid, "SIGKILL");
		} catch {}
	}
	await log.close();
	await rm(root, { recursive: true, force: true });
	await writeFile(
		"artifacts/dev-launch.json",
		JSON.stringify(report, null, 2) + "\n",
	);
}
console.log(report);
