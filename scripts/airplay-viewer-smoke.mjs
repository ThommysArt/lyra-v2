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
	const startSender = () =>
		spawn(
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
	const codeCard = viewer.locator(".airplay-code-card");
	await expect(codeCard).toBeVisible();
	const codePresentation = await codeCard.evaluate((card) => {
		const box = card.getBoundingClientRect();
		return {
			centered:
				Math.abs(box.x + box.width / 2 - innerWidth / 2) < 2 &&
				Math.abs(box.y + box.height / 2 - innerHeight / 2) < 2,
			fontSize: parseFloat(
				getComputedStyle(card.querySelector("strong")).fontSize,
			),
		};
	});
	if (!codePresentation.centered || codePresentation.fontSize < 40)
		throw new Error("AirPlay code must be large and centered while waiting");
	sender = startSender();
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
	const checkFrame = async () => {
		const sizes = await canvas.evaluate((c) => {
			const frame = c.closest(".device-frame"),
				style = getComputedStyle(frame);
			return {
				actual: c.clientWidth / c.clientHeight,
				expected: c.width / c.height,
				shadow: style.boxShadow,
			};
		});
		if (
			Math.abs(sizes.actual / sizes.expected - 1) > 0.01 ||
			sizes.shadow !== "none"
		)
			throw new Error(
				"Viewer aspect ratio or shadow is incorrect: " + JSON.stringify(sizes),
			);
	};
	await checkFrame();
	await mkdir("artifacts", { recursive: true });
	await viewer.screenshot({ path: "artifacts/airplay-viewer.png" });
	const result = {
		passed: true,
		...dimensions,
		controlsAboveFrame: true,
		transparentOuterBackground,
		largeCenteredCodeWhileWaiting: true,
	};
	// Sender shutdown must clear the old frame without closing the receiver.
	sender.kill("SIGTERM");
	await expect
		.poll(
			async () =>
				page.evaluate(() => window.lyra.airplayReceiver({ cmd: "status" })),
			{ timeout: 6000 },
		)
		.toMatchObject({ state: "listening" });
	await expect(viewer.getByRole("status")).toBeVisible();
	await expect(viewer.locator(".device-frame")).toBeHidden();
	result.senderStopClearsViewer = true;
	sender = startSender();
	await expect
		.poll(
			async () =>
				Number((await canvas.getAttribute("data-presented-frames")) || 0),
			{ timeout: 20000 },
		)
		.toBeGreaterThan(0);
	await expect(viewer.locator(".device-frame")).toBeVisible();
	await expect(viewer.getByRole("status")).toHaveCount(0);
	await checkFrame();
	result.reconnectInSameViewer = true;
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
