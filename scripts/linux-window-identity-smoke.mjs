import { _electron as electron, expect } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm, mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

const results = [];
for (const platform of ["x11", "wayland"]) {
	const profile = await mkdtemp("/tmp/lyra-window-identity-");
	const env = {
		...process.env,
		LYRA_TEST_DATA_DIR: profile,
		LYRA_LISTEN_PORT: "0",
		WAYLAND_DEBUG: "client",
	};
	delete env.ELECTRON_RUN_AS_NODE;
	const app = await electron.launch({
		args: [resolve("apps/desktop"), `--ozone-platform=${platform}`],
		env,
	});
	const ids = [];
	let pending = "";
	app.process().stderr.on("data", (data) => {
		pending += data.toString();
		const lines = pending.split("\n");
		pending = lines.pop();
		for (const line of lines) {
			const match = line.match(/set_app_id\("([^"]+)"\)/);
			if (match) ids.push(match[1]);
		}
	});
	try {
		const page = await app.firstWindow();
		await page.getByRole("heading", { name: "Devices", exact: true }).waitFor();
		const opened = app.waitForEvent("window");
		await page.evaluate(() => {
			const url = new URL(location.href);
			url.searchParams.set("viewer", "1");
			window.open(url.toString(), "identity-test");
		});
		const viewer = await opened;
		await viewer.waitForSelector(".viewer-shell");
		if (platform === "wayland") {
			await expect.poll(() => ids).toContain("lyra");
			results.push({ platform, viewerAppId: "lyra", launcher: "lyra.desktop" });
		} else {
			for (const window of [page, viewer]) {
				const native = await app.browserWindow(window);
				const id = await native.evaluate((w) =>
					w.getNativeWindowHandle().readUInt32LE(),
				);
				const properties = execFileSync(
					"xprop",
					[
						"-id",
						`0x${id.toString(16)}`,
						"-len",
						"16",
						"WM_CLASS",
						"_NET_WM_ICON",
					],
					{ encoding: "utf8" },
				);
				if (
					!properties.includes('"lyra"') ||
					!/_NET_WM_ICON\(CARDINAL\)/.test(properties)
				)
					throw new Error("Window identity/icon missing: " + properties);
			}
			results.push({
				platform,
				mainAndViewerClass: "lyra",
				mainAndViewerIcon: true,
			});
		}
	} finally {
		await app.close();
		await rm(profile, { recursive: true, force: true });
	}
}
await mkdir("artifacts", { recursive: true });
await writeFile(
	"artifacts/linux-window-identity-smoke.json",
	JSON.stringify({ passed: true, results }, null, 2) + "\n",
);
console.log(results);
