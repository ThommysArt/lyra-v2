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
		await page.getByRole("button", { name: "Devices", exact: true }).click();
		await mkdir(join(root, "artifacts"), { recursive: true });
		await page.screenshot({
			path: join(root, "artifacts/installed-desktop.png"),
		});
		if (errors.length) throw new Error(errors.join("\n"));
		return {
			passed: true,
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
