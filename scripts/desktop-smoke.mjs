import { createHash } from "node:crypto";
import { _electron as electron, expect } from "@playwright/test";
import { mkdtemp, mkdir, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
const profile = await mkdtemp(join(tmpdir(), "lyra-desktop-"));
const packagedExecutable = process.env.LYRA_DESKTOP_EXECUTABLE;
const executablePath = resolve(
	packagedExecutable || "apps/desktop/node_modules/electron/dist/electron",
);
const artifact = packagedExecutable
	? "desktop-packaged-smoke"
	: "desktop-smoke";
const env = {
	...process.env,
	LYRA_TEST_DATA_DIR: profile,
	XDG_CONFIG_HOME: profile,
	LYRA_LISTEN_PORT: "0",
};
delete env.ELECTRON_RUN_AS_NODE;
const app = await electron.launch({
	executablePath,
	args: ["--no-sandbox", ...(packagedExecutable ? [] : ["apps/desktop"])],
	env,
	timeout: 90000,
});
let report = {
	passed: false,
	environment: "Electron on local Ubuntu desktop",
	...(process.env.LYRA_TESTED_PACKAGE
		? {
				artifactSha256: createHash("sha256")
					.update(await readFile(process.env.LYRA_TESTED_PACKAGE))
					.digest("hex"),
			}
		: {}),
};
try {
	const page = await app.firstWindow();
	const errors = [];
	page.on("pageerror", (e) => errors.push(e.message));
	await expect(
		page.getByRole("heading", { name: "Devices", exact: true }),
	).toBeVisible({
		timeout: 90000,
	});
	await expect(
		page.getByRole("heading", { name: "Devices", exact: true }),
	).toBeVisible();
	await mkdir("artifacts", { recursive: true });
	const snapshot = await page.evaluate(() =>
		window.lyra.command({ action: "snapshot" }),
	);
	if (!snapshot.device.id || !snapshot.invite.startsWith("lyra://pair/"))
		throw new Error("Missing native identity");
	await page.screenshot({
		path: "artifacts/redesign-desktop-devices.png",
		fullPage: true,
	});
	await page.getByRole("button", { name: "Add device", exact: true }).click();
	await expect(
		page.getByRole("dialog", { name: "Pair a device" }),
	).toBeVisible();
	await page.screenshot({
		path: "artifacts/redesign-desktop-pairing.png",
		fullPage: true,
	});
	await page.getByRole("button", { name: "Close pairing" }).click();
	await page.getByRole("button", { name: "Settings", exact: true }).click();
	await expect(
		page.getByRole("heading", { name: "General", exact: true }),
	).toBeVisible();
	await mkdir("artifacts", { recursive: true });
	await page.screenshot({
		path: `artifacts/${artifact}.png`,
		fullPage: true,
	});
    const chosenFolder=join(profile,"received");
    await app.evaluate(({dialog},folder)=>{globalThis.__restoreFolderDialog=dialog.showOpenDialog;dialog.showOpenDialog=async()=>({canceled:false,filePaths:[folder]});},chosenFolder);
    await page.getByRole("button",{name:"Choose folder",exact:true}).click();
    await expect.poll(()=>page.evaluate(()=>window.lyra.command({action:"snapshot"})).then(s=>s.downloads)).toBe(chosenFolder);
    await app.evaluate(({dialog})=>{dialog.showOpenDialog=globalThis.__restoreFolderDialog;delete globalThis.__restoreFolderDialog;});
    report.folderPicker=true;
    const font=await page.evaluate(()=>getComputedStyle(document.body).fontFamily);
    if(!font.includes("DM Sans"))throw new Error(`Unexpected app font: ${font}`);
    report.font=font;
	const rejected = await page.evaluate(async () => {
		try {
			await window.lyra.command({
				action: "send",
				peerId: "unknown",
				path: "/etc/passwd",
			});
			return false;
		} catch (e) {
			return String(e).includes("Choose this file");
		}
	});
	if (!rejected)
		throw new Error("Renderer could send an unselected native path");
	const host = await app.evaluate(({ app, safeStorage, BrowserWindow }) => {
		const win = BrowserWindow.getAllWindows()[0];
		win.close();
		return {
			packaged: app.isPackaged,
			hidden: !win.isVisible(),
			keyring: safeStorage.getSelectedStorageBackend(),
		};
	});
	if (!host.hidden)
		throw new Error("Closing the desktop window did not keep it in background");
	await page.evaluate(() => window.lyra.command({ action: "snapshot" }));
	report = {
		...report,
		...host,
		rejectsUnselectedFile: true,
		backgroundEngineResponds: true,
	};
	if (errors.length) throw new Error(errors.join("\n"));
	report = {
		...report,
		passed: true,
		deviceId: snapshot.device.id,
		pageErrors: errors,
	};
} catch (e) {
	report.error = e.stack;
	process.exitCode = 1;
} finally {
	await writeFile(
		`artifacts/${artifact}.json`,
		JSON.stringify(report, null, 2),
	);
	await app.close();
}
console.log(report);
