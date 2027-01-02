// Run through with-qa-display.mjs with a built renderer and local debug engine.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { _electron as electron, expect } from "@playwright/test";

const apps = [];
const profiles = [];
// The engine intentionally excludes /tmp and hidden directories from browsing.
const fixture = await mkdtemp(join(homedir(), "A-Lyra-test-"));
const command = (page, cmd) =>
	page.evaluate((c) => window.lyra.command(c), cmd);
const snapshot = (page) => command(page, { action: "snapshot" });
try {
	for (let i = 0; i < 2; i++) {
		const profile = await mkdtemp(join(tmpdir(), "lyra-desktop-files-"));
		profiles.push(profile);
		const env = {
			...process.env,
			LYRA_TEST_DATA_DIR: profile,
			XDG_CONFIG_HOME: profile,
			LYRA_LISTEN_PORT: "0",
		};
		delete env.ELECTRON_RUN_AS_NODE;
		apps.push(
			await electron.launch({
				executablePath: resolve(
					"apps/desktop/node_modules/electron/dist/electron",
				),
				args: ["--no-sandbox", "apps/desktop"],
				env,
				timeout: 90000,
			}),
		);
	}
	const [a, b] = await Promise.all(apps.map((app) => app.firstWindow()));
	for (const page of [a, b])
		await expect(
			page.getByRole("heading", { name: "Devices", exact: true }),
		).toBeVisible({ timeout: 60000 });
	const [left, right] = await Promise.all([snapshot(a), snapshot(b)]);
	await command(a, { action: "pair", invite: right.invite });
	const button = (name) => a.getByRole("button", { name, exact: true });
	await button("Browse files").click({ timeout: 20000 });
	await Promise.all(
		Array.from({ length: 100 }, (_, i) =>
			writeFile(join(fixture, `entry-${i}`), ""),
		),
	);
	await writeFile(join(fixture, "example.txt"), "paired desktop");
	await writeFile(join(fixture, ".hidden"), "private");
	for (const name of fixture.split(sep).filter(Boolean)) {
		await button("Open folder " + name).click({ timeout: 10000 });
	}
	const download = button("Download example.txt");
	await button("Load more").click();
	await expect(download).toBeVisible();
	await expect(button("Download .hidden")).toHaveCount(0);
	await assert.rejects(
		command(a, { action: "fetchRemoteFile", destination: "untrusted" }),
		/Invalid command/,
	);
	const output = join(profiles[0], "saved.txt");
	await apps[0].evaluate(({ dialog }, filePath) => {
		dialog.showSaveDialog = async () => ({ canceled: false, filePath });
	}, output);
	await download.click();
	await expect(a.getByRole("status")).toContainText("Saved saved.txt");
	assert.equal(await readFile(output, "utf8"), "paired desktop");
	await command(b, {
		action: "setFileAccess",
		peerId: left.device.id,
		enabled: false,
	});
	await download.click();
	await expect(a.getByRole("alert")).toContainText("Files access is disabled");
	assert.equal(await readFile(output, "utf8"), "paired desktop");
	await expect(download).toHaveCount(0);
	await button("Refresh folder").click();
	await expect(a.getByRole("alert")).toContainText("Files access is disabled");
	console.log(
		"Paired desktop browsing, download, IPC restrictions and revocation passed",
	);
} finally {
	await Promise.allSettled(apps.map((app) => app.close()));
	for (const dir of [fixture, ...profiles])
		await rm(dir, { recursive: true, force: true });
}
