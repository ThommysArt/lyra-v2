import { _electron as electron, expect } from "@playwright/test";
import { readFile, mkdir } from "node:fs/promises";
import { join } from "node:path";

export async function verifyInstalled({ wrapper, profile, label, root }) {
	const env = { ...process.env };
	delete env.ELECTRON_RUN_AS_NODE;
	delete env.LYRA_TEST_DATA_DIR;
	delete env.LYRA_LISTEN_PORT;
	const journal = JSON.parse(
		await readFile(join(profile, "engine/journal.json"), "utf8").catch((e) => {
			if (e.code === "ENOENT") return '{"peers":{}}';
			throw e;
		}),
	);
	const expectedPeers = Object.keys(journal.peers || {}).sort();
	const app = await electron.launch({
		executablePath: wrapper,
		args: process.env.LYRA_QA_ISOLATED_DISPLAY
			? ["--ozone-platform=x11", "--mute-audio"]
			: [],
		env,
		timeout: 90000,
	});
	try {
		const page = await app.firstWindow();
		const errors = [];
		page.on("pageerror", (e) => errors.push(e.message));
		await expect(
			page.getByRole("heading", { name: "Devices", exact: true }),
		).toBeVisible({ timeout: 30000 });
		const info = await page.evaluate(() => window.lyra.chromeInfo());
		if (info.label !== label)
			throw new Error(
				`Installed UI has version ${info.label}, expected ${label}`,
			);
		const usbBinding = await page.evaluate(() =>
			window.lyra.usb({ action: "accessoryList" }),
		);
		if (!Array.isArray(usbBinding.devices))
			throw new Error("Installed native USB binding failed to load");
		const snapshot = await page.evaluate(() =>
			window.lyra.command({ action: "snapshot" }),
		);
		if (
			JSON.stringify(snapshot.peers.map((p) => p.device.id).sort()) !==
			JSON.stringify(expectedPeers)
		)
			throw new Error("Installed app did not retain paired devices");
		const native = await app.evaluate(({ app, Menu }) => ({
			packaged: app.isPackaged,
			profile: app.getPath("userData"),
			menuRemoved: Menu.getApplicationMenu() === null,
		}));
		if (!native.packaged || native.profile !== profile || !native.menuRemoved)
			throw new Error(
				"Installed app packaging, profile, or custom chrome is incorrect",
			);
		await page.getByRole("button", { name: "Settings", exact: true }).click();
		await expect(page.getByText(label, { exact: true })).toBeVisible();
		for (const peer of snapshot.peers.filter((p) => p.confirmed)) {
			await expect(
				page.getByRole("switch", {
					name: `Automatically approve screen sharing for ${peer.device.name}`,
					exact: true,
				}),
			).toBeVisible();
		}
		await page.getByRole("button", { name: "Devices", exact: true }).click();
		let airplay;
		if (process.platform === "linux") {
			await expect(
				page.getByRole("heading", {
					name: "Share screen with AirPlay",
					exact: true,
				}),
			).toBeVisible();
			await expect(
				page.getByRole("button", {
					name: "Receive AirPlay in viewer",
					exact: true,
				}),
			).toBeVisible();
			const receiver = await page.evaluate(() =>
				window.lyra.airplayReceiver({ cmd: "status" }),
			);
			if (receiver.state !== "idle")
				throw new Error("Installed AirPlay receiver unexpectedly started");
			const state = await page.evaluate(() =>
				window.lyra.airplay({ cmd: "status" }),
			);
			if (!state.ok || state.streams?.length)
				throw new Error("Installed AirPlay helper did not start idle");
			// The helper's first background mDNS scan completes after five seconds.
			await new Promise((resolve) => setTimeout(resolve, 5500));
			const receivers = await page.evaluate(() =>
				window.lyra.airplay({ cmd: "discover" }),
			);
			airplay = { helperReady: true, receivers: receivers.devices ?? [] };
		}
		await mkdir(join(root, "artifacts"), { recursive: true });
		await page.screenshot({
			path: join(root, "artifacts/installed-desktop.png"),
		});
		if (errors.length) throw new Error(errors.join("\n"));
		return {
			passed: true,
			airplay,
			label: info.label,
			profile: native.profile,
			packaged: native.packaged,
			menuRemoved: true,
			pairedDevicesPreserved: expectedPeers.length,
			rendererErrors: errors,
		};
	} finally {
		await app.close();
	}
}
