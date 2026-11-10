import { _electron as electron, expect } from "@playwright/test";
import { mkdtemp, rm, mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { spawn } from "node:child_process";
const directory = await mkdtemp("/tmp/lyra-airplay-viewer-");
const env = {
	...process.env,
	LYRA_TEST_DATA_DIR: directory,
	LYRA_LISTEN_PORT: "53349",
};
delete env.ELECTRON_RUN_AS_NODE;
const app = await electron.launch({ args: [resolve("apps/desktop")], env });
let sender;
try {
	const page = await app.firstWindow();
	await page.getByRole("heading", { name: "Devices", exact: true }).waitFor();
	const opened = app.waitForEvent("window");
	await page
		.getByRole("button", { name: "Receive AirPlay in viewer", exact: true })
		.click();
	const viewer = await opened;
	viewer.on("console", (message) => {
		if (message.type() === "error")
			console.log(
				message
					.text()
					.replace(/http:\/\/127\.0\.0\.1:[^ ]+/g, "<local video bridge>"),
			);
	});
	await viewer.waitForLoadState("domcontentloaded");
	const info = await page.evaluate(() =>
		window.lyra.airplayReceiver({ cmd: "status" }),
	);
	sender = spawn(
		resolve("apps/desktop/engine/doubletake"),
		[
			"-target",
			"127.0.0.1",
			"-port",
			"7101",
			"-creds",
			directory + "/sender.json",
			"-test",
			"-no-audio",
			"-hwaccel",
			"none",
		],
		{
			env: { ...process.env, DOUBLETAKE_CODE: info.password },
			stdio: ["ignore", "ignore", "ignore"],
		},
	);
	const canvas = viewer.getByLabel("Phone screen");
	const controls = viewer.locator(".viewer-controls");
	await expect(controls).toBeVisible();
	const controlBounds = await controls.boundingBox();
	const frameBounds = await viewer.locator(".device-frame").boundingBox();
	if (
		!controlBounds ||
		!frameBounds ||
		controlBounds.y + controlBounds.height > frameBounds.y
	)
		throw new Error("AirPlay viewer controls must stay above the device frame");
	const transparentOuterBackground = await viewer.evaluate(() =>
		[document.documentElement, document.body].every(
			(element) =>
				getComputedStyle(element).backgroundColor === "rgba(0, 0, 0, 0)",
		),
	);
	if (!transparentOuterBackground)
		throw new Error("AirPlay viewer must have a transparent outer background");
	try {
		await expect
			.poll(
				async () =>
					Number((await canvas.getAttribute("data-presented-frames")) || 0),
				{ timeout: 20000 },
			)
			.toBeGreaterThan(0);
	} catch (e) {
		console.log(await viewer.locator("[role=alert]").allTextContents());
		throw e;
	}
	const dimensions = await canvas.evaluate((c) => ({
		width: c.width,
		height: c.height,
		presented: Number(c.dataset.presentedFrames),
	}));
	if (dimensions.width !== 1920 || dimensions.height !== 1080)
		throw new Error(
			"Unexpected decoded dimensions: " + JSON.stringify(dimensions),
		);
	await mkdir("artifacts", { recursive: true });
	await viewer.screenshot({ path: "artifacts/airplay-viewer.png" });
	const result = {
		passed: true,
		...dimensions,
		controlsAboveFrame: true,
		transparentOuterBackground,
	};
	await writeFile(
		"artifacts/airplay-viewer-smoke.json",
		JSON.stringify(result, null, 2) + "\n",
	);
	console.log(JSON.stringify(result, null, 2));
	await viewer.getByRole("button", { name: "Stop", exact: true }).click();
	await expect
		.poll(async () =>
			page.evaluate(() => window.lyra.airplayReceiver({ cmd: "status" })),
		)
		.toMatchObject({ state: "idle" });
} finally {
	sender?.kill("SIGTERM");
	await app.close();
	await rm(directory, { recursive: true, force: true });
}
