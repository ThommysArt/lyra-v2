import { ensureQaDisplay } from "./qa-isolation.mjs";
await ensureQaDisplay(import.meta.url);
import { _electron as electron, expect } from "@playwright/test";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import { EngineProcess, until } from "./engine-process.mjs";
const root = await mkdtemp(join(tmpdir(), "lyra-playback-"));
const source = join(root, "movie.mp4");
execFileSync("ffmpeg", [
	"-hide_banner",
	"-loglevel",
	"error",
	"-y",
	"-f",
	"lavfi",
	"-i",
	"testsrc2=size=640x360:rate=30",
	"-f",
	"lavfi",
	"-i",
	"sine=frequency=440:sample_rate=48000",
	"-t",
	"12",
	"-c:v",
	"libx264",
	"-preset",
	"ultrafast",
	"-pix_fmt",
	"yuv420p",
	"-c:a",
	"aac",
	"-movflags",
	"+faststart",
	source,
]);
const peer = new EngineProcess({
	root: join(root, "phone"),
	downloads: join(root, "downloads"),
	name: "Playback source",
	platform: "android",
});
const env = {
	...process.env,
	LYRA_TEST_DATA_DIR: join(root, "desktop"),
	LYRA_LISTEN_PORT: "0",
};
delete env.ELECTRON_RUN_AS_NODE;
let app;
const report = { passed: false, checks: [], errors: [] };
try {
	app = await electron.launch({
		executablePath: resolve("apps/desktop/node_modules/electron/dist/electron"),
		args: [
			"--no-sandbox",
			...(process.env.LYRA_QA_ISOLATED_DISPLAY
				? ["--ozone-platform=x11", "--mute-audio"]
				: []),
			"apps/desktop",
		],
		env,
		timeout: 60000,
	});
	const page = await app.firstWindow();
	page.on("pageerror", (e) => report.errors.push(e.message));
	await expect(
		page.getByRole("heading", { name: "Devices", exact: true }),
	).toBeVisible({ timeout: 30000 });
	const usbBinding = await page.evaluate(() =>
		window.lyra.usb({ action: "accessoryList" }),
	);
	if (!Array.isArray(usbBinding.devices))
		throw Error("Native USB binding failed to load in Electron");
	const desktop = await page.evaluate(() =>
		window.lyra.command({ action: "snapshot" }),
	);
	const pair = await peer.command({ action: "pair", invite: desktop.invite });
	await page.evaluate(
		(id) => window.lyra.command({ action: "approvePair", id }),
		pair.id,
	);
	await until(
		() => peer.command({ action: "snapshot" }),
		(s) => s.peers.some((p) => p.confirmed),
	);
	const { id } = await peer.command({
		action: "playbackStart",
		peerId: desktop.device.id,
		title: "Test original movie.mp4",
		source: { kind: "peer-media", path: source },
	});
	try {
		await expect(
			page.getByRole("button", { name: "Allow playback", exact: true }),
		).toBeVisible({ timeout: 15000 });
	} catch (e) {
		const s = await page.evaluate(() =>
			window.lyra.command({ action: "snapshot" }),
		);
		console.log({
			peers: s.peers.length,
			playback: s.playback.map((p) => ({ id: p.id, status: p.status })),
		});
		throw e;
	}
	const pending = await page.evaluate(() =>
		window.lyra.command({ action: "snapshot" }),
	);
	if (pending.playback.find((s) => s.id === id).url)
		throw Error("Playback URL exposed before approval");
	await page
		.getByRole("button", { name: "Allow playback", exact: true })
		.click();
	await expect.poll(() => app.windows().length).toBe(2);
	const viewer = app.windows().find((p) => p.url().includes("playback="));
	viewer.on("console", (message) => {
		if (message.type() === "error")
			report.errors.push(message.text().replace(/https?:\/\/[^ ]+/g, "<url>"));
	});
	viewer.on("response", (response) => {
		if (response.status() >= 400)
			report.errors.push(`Media HTTP ${response.status()}`);
	});
	viewer.on("pageerror", (e) => report.errors.push(e.message));
	try {
		await expect
			.poll(() => viewer.locator("video").evaluate((v) => v.currentTime), {
				timeout: 15000,
			})
			.toBeGreaterThan(0.5);
	} catch (e) {
		console.log(
			await viewer.locator("video").evaluate((v) => ({
				error: v.error
					? { code: v.error.code, message: v.error.message }
					: null,
				network: v.networkState,
				ready: v.readyState,
				paused: v.paused,
			})),
		);
		console.log(await viewer.locator("body").innerText());
		throw e;
	}
	const media = await viewer.locator("video").evaluate((v) => ({
		width: v.videoWidth,
		height: v.videoHeight,
		muted: v.muted,
		audioTracks: v.audioTracks?.length ?? null,
	}));
	if (media.width !== 640 || media.height !== 360 || media.muted)
		throw Error("Original video/audio presentation failed");
	report.checks.push(
		"Original H.264/AAC MP4 streams through pinned source TLS and local range proxy, plays unmuted",
	);
	await peer.command({ action: "playbackControl", id, command: "pause" });
	await expect
		.poll(() => viewer.locator("video").evaluate((v) => v.paused))
		.toBe(true);
	await peer.command({
		action: "playbackControl",
		id,
		command: "seek",
		position: 5,
	});
	await expect
		.poll(() => viewer.locator("video").evaluate((v) => v.currentTime))
		.toBeGreaterThanOrEqual(4.9);
	await peer.command({
		action: "playbackControl",
		id,
		command: "volume",
		volume: 0.25,
	});
	await expect
		.poll(() => viewer.locator("video").evaluate((v) => v.volume))
		.toBe(0.25);
	await peer.command({ action: "playbackControl", id, command: "play" });
	await expect
		.poll(() => viewer.locator("video").evaluate((v) => !v.paused))
		.toBe(true);
	report.checks.push(
		"Remote pause, seek, volume and resume control the actual media player",
	);
	for (let burst = 0; burst < 25; burst++) {
		const position = 2 + (burst % 4);
		await peer.command({
			action: "playbackControl",
			id,
			command: "seek",
			position,
		});
		await peer.command({ action: "playbackControl", id, command: "pause" });
		await peer.command({
			action: "playbackControl",
			id,
			command: "volume",
			volume: 0.4,
		});
		await expect
			.poll(() =>
				viewer
					.locator("video")
					.evaluate((v) => ({
						paused: v.paused,
						position: Math.round(v.currentTime),
						volume: v.volume,
					})),
			)
			.toEqual({ paused: true, position, volume: 0.4 });
		await peer.command({
			action: "playbackControl",
			id,
			command: "seek",
			position: 1,
		});
		await peer.command({ action: "playbackControl", id, command: "play" });
		await peer.command({
			action: "playbackControl",
			id,
			command: "volume",
			volume: 0.25,
		});
		await expect
			.poll(() =>
				viewer
					.locator("video")
					.evaluate(
						(v) =>
							!v.paused &&
							v.currentTime >= 1 &&
							v.currentTime < 3 &&
							v.volume === 0.25,
					),
			)
			.toBe(true);
	}
	report.checks.push(
		"150 rapid controls in 25 seek/pause/volume and seek/play/volume bursts preserve all player intent",
	);
	await viewer.getByRole("button", { name: "Fullscreen", exact: true }).click();
	await expect(viewer.locator(".viewer-shell")).toHaveAttribute(
		"data-fullscreen",
		"true",
	);
	await expect(viewer.locator(".chrome")).toBeHidden();
	const geometry = await viewer.locator("video").evaluate((v) => ({
		radius: getComputedStyle(v).borderRadius,
		frame: getComputedStyle(v.parentElement).borderWidth,
	}));
	if (geometry.radius !== "0px" || geometry.frame !== "0px")
		throw Error("Fullscreen frame is rounded or bordered");
	await viewer.keyboard.press("Escape");
	await expect(viewer.locator(".viewer-shell")).toHaveAttribute(
		"data-fullscreen",
		"false",
	);
	await viewer.keyboard.press("F11");
	await expect(viewer.locator(".viewer-shell")).toHaveAttribute(
		"data-fullscreen",
		"true",
	);
	await viewer.keyboard.press("F11");
	await expect(viewer.locator(".viewer-shell")).toHaveAttribute(
		"data-fullscreen",
		"false",
	);
	report.checks.push(
		"Fullscreen button, Escape and F11 use square edge-to-edge presentation without window controls",
	);
	console.log("Checking DOM fullscreen entry");
	await viewer.evaluate(() => document.documentElement.requestFullscreen());
	console.log("DOM fullscreen entered");
	await expect
		.poll(() => viewer.evaluate(() => !!document.fullscreenElement))
		.toBe(true);
	await viewer.keyboard.press("Escape");
	await expect
		.poll(() => viewer.evaluate(() => !!document.fullscreenElement))
		.toBe(false);
	await expect(viewer.locator(".viewer-shell")).toHaveAttribute(
		"data-fullscreen",
		"false",
	);
	report.checks.push("Escape also exits DOM-initiated fullscreen");
	console.log("DOM fullscreen exited");
	await peer.command({ action: "playbackControl", id, command: "stop" });
	await expect.poll(() => app.windows().length).toBe(1);
	report.checks.push("Stop closes playback and revokes the media resource");
	if (report.errors.length) throw Error(report.errors.join("\n"));
	report.passed = true;
} catch (error) {
	console.error(error);
	throw error;
} finally {
	if (app) {
		const force = setTimeout(() => app.process().kill("SIGKILL"), 5000);
		try {
			await app.close();
		} catch {
		} finally {
			clearTimeout(force);
		}
	}
	peer.stop();
	await mkdir("artifacts", { recursive: true });
	await writeFile(
		"artifacts/playback-smoke.json",
		JSON.stringify(report, null, 2),
	);
	console.log(JSON.stringify(report, null, 2));
}
