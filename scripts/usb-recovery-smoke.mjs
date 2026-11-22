// Run against start-pixel-qa.mjs on the isolated display. Removes only the
// mappings created by this test, never the phone's other ADB connections.
// Start QA with LYRA_DISABLE_USB_AUTOCONNECT=1 to observe stale-route clearing.

import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { chromium, expect } from "@playwright/test";

const serial = process.env.ANDROID_SERIAL;
const peerId = process.env.LYRA_PEER_ID;
if (!serial || !peerId || process.env.LYRA_QA_ISOLATED_DISPLAY !== "1")
	throw Error(
		"Use with-qa-display.mjs and set ANDROID_SERIAL and LYRA_PEER_ID",
	);
const browser = await chromium.connectOverCDP("http://127.0.0.1:9332");
const page = browser
	.contexts()[0]
	.pages()
	.find((p) => !p.url().includes("viewer=1"));
if (!page) {
	await browser.close();
	throw Error("Open the isolated desktop QA app first");
}
const usb = (value) => page.evaluate((value) => window.lyra.usb(value), value);
const report = { serial, peerId, passed: false, cycles: [] };
let ownsRoute = false;
try {
	const initial = await usb({ action: "list" });
	if (initial.routes.length)
		throw Error("Disconnect existing USB routes before this test");
	ownsRoute = true;
	for (const direction of ["forward", "reverse"]) {
		await usb({ action: "connect", serial, peerId });
		await page.reload();
		const state = await page.evaluate(() =>
			window.lyra.command({ action: "snapshot" }),
		);
		const peer = state.peers.find((p) => p.device.id === peerId);
		await page
			.locator("article")
			.filter({ hasText: peer.device.name })
			.getByRole("button", { name: "View screen", exact: true })
			.click();
		await page.getByRole("button", { name: "USB cable", exact: true }).click();
		await expect(
			page.getByText(/^USB connected · /),
		).toBeVisible();
		const connected = await usb({ action: "list" });
		const route = connected.routes.find((r) => r.peerId === peerId);
		if (!route) throw Error("Valid physical USB route was lost");
		execFileSync("adb", [
			"-s",
			serial,
			direction,
			"--remove",
			`tcp:${route[direction]}`,
		]);
		await expect(page.getByText(/^USB connected · /)).toBeHidden({
			timeout: 20000,
		});
		const refreshed = await usb({ action: "list" });
		if (refreshed.routes.some((r) => r.peerId === peerId))
			throw Error("Stale USB route retained");
		await usb({ action: "connect", serial, peerId });
		const restored = await usb({ action: "list" });
		if (!restored.routes.some((r) => r.peerId === peerId))
			throw Error("USB reconnect failed");
		report.cycles.push({
			removed: direction,
			staleRouteCleared: true,
			reconnected: true,
		});
		await usb({ action: "disconnect", peerId });
	}
	report.passed = true;
} catch (error) {
	report.error = error.message;
	process.exitCode = 1;
} finally {
	// Only clean up our peer, including on an assertion failure.
	if (ownsRoute) await usb({ action: "disconnect", peerId }).catch(() => {});
	await browser.close();
	await mkdir("artifacts", { recursive: true });
	await writeFile(
		"artifacts/usb-pixel-recovery.json",
		JSON.stringify(report, null, 2),
	);
}
console.log(report);
