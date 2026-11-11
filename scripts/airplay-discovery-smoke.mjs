import { _electron as electron, expect } from "@playwright/test";
import { spawn } from "node:child_process";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
const profile = await mkdtemp("/tmp/lyra-discovery-ui-");
const fixture = spawn(
	resolve("target/release/examples/airplay-discovery-fixture"),
	[],
	{ stdio: ["pipe", "pipe", "pipe"] },
);
let app;
try {
	await new Promise((resolve, reject) => {
		fixture.stdout.once("data", resolve);
		fixture.once("error", reject);
		fixture.once("exit", (code) =>
			reject(new Error(`Fixture exited: ${code}`)),
		);
	});
	const env = {
		...process.env,
		LYRA_TEST_DATA_DIR: profile,
		LYRA_LISTEN_PORT: "53349",
	};
	delete env.ELECTRON_RUN_AS_NODE;
	app = await electron.launch({ args: [resolve("apps/desktop")], env });
	const page = await app.firstWindow();
	const choices = page.getByRole("button", {
		name: /^Share screen to Lyra discovery/,
	});
	await expect
		.poll(() => choices.count(), { timeout: 45000 })
		.toBeGreaterThan(0);
	await expect(page.getByLabel("TV IP address")).toBeHidden();
	const found = await page.evaluate(() =>
		window.lyra.airplay({ cmd: "devices" }),
	);
	const fixtureNames = found.devices
		.filter((device) => device.name.startsWith("Lyra discovery"))
		.map((device) => device.name);
	await app.evaluate(({ ipcMain }, devices) => {
		globalThis.lyraDiscoverySelection = undefined;
		ipcMain.removeHandler("lyra:airplay");
		ipcMain.handle("lyra:airplay", (_event, value) => {
			if (value.cmd === "connect") globalThis.lyraDiscoverySelection = value;
			return { ok: true, state: "idle", streams: [], devices };
		});
	}, found.devices);
	const label = await choices.first().getAttribute("aria-label");
	const expected = found.devices.find(
		(device) => `Share screen to ${device.name}` === label,
	);
	await choices.first().click();
	await expect
		.poll(() => app.evaluate(() => globalThis.lyraDiscoverySelection))
		.toMatchObject({
			cmd: "connect",
			target: expected.ip,
			port: expected.port,
		});
	const report = {
		passed: true,
		realBonjourDiscovery: true,
		fixtureNames,
		manualAddressHidden: true,
		namedSelectionRoutesToAdvertisedEndpoint: true,
		environment:
			"Local Bonjour advertisements and isolated Electron app; connection IPC stubbed after discovery to avoid screen capture. No TV firmware or Android capture tested.",
	};
	await mkdir("artifacts", { recursive: true });
	await writeFile(
		"artifacts/airplay-discovery-ui.json",
		JSON.stringify(report, null, 2) + "\n",
	);
	console.log(JSON.stringify(report, null, 2));
} finally {
	await app?.close();
	fixture.stdin.end();
	await new Promise((resolve) => {
		if (fixture.exitCode !== null) resolve();
		else fixture.once("exit", resolve);
	});
	await rm(profile, { recursive: true, force: true });
}
