import { ensureQaDisplay } from "./qa-isolation.mjs";
await ensureQaDisplay(import.meta.url);
import { _electron as electron, expect } from "@playwright/test";
import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import https from "node:https";
import tls from "node:tls";
import { EngineProcess, until } from "./engine-process.mjs";
const root = await mkdtemp(join(tmpdir(), "lyra-native-video-"));
const env = {
	...process.env,
	LYRA_TEST_DATA_DIR: join(root, "desktop"),
	LYRA_LISTEN_PORT: "0",
};
delete env.ELECTRON_RUN_AS_NODE;
const phone = new EngineProcess({
	root: join(root, "phone"),
	downloads: join(root, "downloads"),
	name: "Native phone",
	platform: "android",
});
let app, request;
const report = {
	passed: false,
	transport:
		"MediaCodec-compatible Annex B H.264 over pinned TLS into Electron WebCodecs",
	environment:
		"Synthetic ffmpeg encoder; no Android MediaProjection, physical Wi-Fi, or hardware latency claim",
	errors: [],
};
function packets(buffer, width, height, start = 0) {
	const starts = [];
	for (let i = 0; i + 4 < buffer.length; i++) {
		if (buffer[i] === 0 && buffer[i + 1] === 0) {
			const n =
				buffer[i + 2] === 1
					? 3
					: buffer[i + 2] === 0 && buffer[i + 3] === 1
						? 4
						: 0;
			if (n) {
				starts.push([i, n]);
				i += n - 1;
			}
		}
	}
	const nals = starts.map(([offset, n], i) => ({
		type: buffer[offset + n] & 31,
		data: buffer.subarray(offset, starts[i + 1]?.[0] ?? buffer.length),
	}));
	const result = [];
	let frame = [],
		config = [];
	let count = start;
	const packet = (data, flags) => {
		const header = Buffer.alloc(24);
		header.writeUInt32BE(data.length, 0);
		header.writeBigUInt64BE(BigInt(count * 33333), 4);
		header.writeUInt32BE(flags, 12);
		header.writeUInt32BE(width, 16);
		header.writeUInt32BE(height, 20);
		return Buffer.concat([header, data]);
	};
	const flush = () => {
		if (!frame.some((n) => n.type === 1 || n.type === 5)) {
			frame = [];
			return;
		}
		if (config.length) {
			result.push(packet(Buffer.concat(config), 2));
			config = [];
		}
		result.push(
			packet(
				Buffer.concat(frame.map((n) => n.data)),
				frame.some((n) => n.type === 5) ? 1 : 0,
			),
		);
		count++;
		frame = [];
	};
	for (const nal of nals) {
		if (nal.type === 9) {
			flush();
		} else if (nal.type === 7 || nal.type === 8) {
			config.push(nal.data);
		} else frame.push(nal);
	}
	flush();
	return result;
}
try {
	const clips = [];
	for (const [width, height] of [
		[640, 360],
		[360, 640],
		[360, 800],
		[768, 1024],
	]) {
		const path = join(root, `${width}x${height}.h264`);
		execFileSync("ffmpeg", [
			"-hide_banner",
			"-loglevel",
			"error",
			"-f",
			"lavfi",
			"-i",
			`testsrc2=size=${width}x${height}:rate=30`,
			"-t",
			"2",
			"-c:v",
			"libx264",
			"-preset",
			"ultrafast",
			"-tune",
			"zerolatency",
			"-x264-params",
			"aud=1:repeat-headers=1:keyint=30:scenecut=0",
			"-pix_fmt",
			"yuv420p",
			"-f",
			"h264",
			path,
		]);
		clips.push(packets(await readFile(path), width, height, clips.length * 60));
	}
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
	console.log("Native video app launched");
	const page = await app.firstWindow();
	page.on("pageerror", (e) => report.errors.push(e.message));
	await expect(
		page.getByRole("heading", { name: "Devices", exact: true }),
	).toBeVisible({ timeout: 30000 });
	const desktop = await page.evaluate(() =>
		window.lyra.command({ action: "snapshot" }),
	);
	const pairing = await phone.command({
		action: "pair",
		invite: desktop.invite,
	});
	await page.evaluate(
		(id) => window.lyra.command({ action: "approvePair", id }),
		pairing.id,
	);
	await until(
		() => phone.command({ action: "snapshot" }),
		(s) => s.peers.some((p) => p.confirmed),
	);
	const id = randomUUID();
	await phone.command({
		action: "signal",
		peerId: desktop.device.id,
		message: { type: "share-request", transport: "native-h264", sessionId: id },
	});
	await expect(
		page.getByRole("button", { name: "Allow", exact: true }),
	).toBeVisible();
	await page.getByRole("button", { name: "Allow", exact: true }).click();
	const accepted = await until(
		() => phone.command({ action: "snapshot" }),
		(s) =>
			s.events.some(
				(e) => e.kind === "signal" && e.data.message.type === "accept",
			),
	);
	const target = accepted.events.find(
		(e) => e.kind === "signal" && e.data.message.type === "accept",
	).data.message.target;
	if (target.viewUrl)
		throw new Error("Viewer capability leaked into remote control plane");
	const agent = new https.Agent();
	agent.createConnection = (options, callback) => {
		const socket = tls.connect({ ...options, rejectUnauthorized: false });
		let called = false;
		const finish = (error) => {
			if (called) return;
			called = true;
			if (error) {
				socket.destroy();
				callback(error);
			} else {
				socket.setNoDelay(true);
				callback(null, socket);
			}
		};
		socket.once("secureConnect", () => {
			const fingerprint = socket
				.getPeerCertificate()
				.fingerprint256?.replaceAll(":", "")
				.toLowerCase();
			finish(
				fingerprint === target.fingerprint
					? null
					: new Error("TLS pin mismatch"),
			);
		});
		socket.once("error", finish);
	};
	request = https.request(target.url, {
		method: "POST",
		agent,
		headers: { "Content-Type": "application/octet-stream" },
	});
	request.on("error", (e) => {
		if (!report.stopping) report.errors.push(e.message);
	});
	request.on("response", (res) => res.resume());
	request.flushHeaders();
	await expect
		.poll(
			() =>
				page
					.context()
					.pages()
					.filter((p) => p.url().includes("viewer=1")).length,
		)
		.toBe(1);
	const viewer = page
		.context()
		.pages()
		.find((p) => p.url().includes("viewer=1"));
	await viewer.waitForSelector(".viewer-shell");
	report.transparentViewer = await viewer.evaluate(() => ({
		body: getComputedStyle(document.body).backgroundColor,
		shell: getComputedStyle(document.querySelector(".viewer-shell"))
			.backgroundColor,
	}));
	if (
		Object.values(report.transparentViewer).some(
			(value) => value !== "rgba(0, 0, 0, 0)",
		)
	)
		throw new Error("Viewer background is not transparent");
	viewer.on("pageerror", (e) => report.errors.push(e.message));
	console.log("Native video approved and viewer attached");
	report.burstDecoding = [];
	for (let c = 0; c < clips.length; c++) {
		console.log(`Native video geometry ${c}`);
		await (await app.browserWindow(viewer)).evaluate((w) => {
			w.show();
			w.setAlwaysOnTop(true);
			w.focus();
		});
		const before = await viewer.evaluate(() =>
			Number(document.querySelector("canvas")?.dataset.decodedFrames || 0),
		);
		for (const packet of clips[c]) {
			if (!request.write(packet))
				await new Promise((r) => request.once("drain", r));
			// Deliberately burst a full GOP. Packet coalescing must not freeze decoding.
		}
		const frameCount = clips[c].filter((p) => !(p.readUInt32BE(12) & 2)).length;
		const originalLatest = Math.max(
			...clips[c]
				.filter((p) => !(p.readUInt32BE(12) & 2))
				.map((p) => Number(p.readBigUInt64BE(4))),
		);
		// A live freshness queue may discard a burst through the next keyframe.
		// Simulate the encoder's recovery response, then require a fresh moving tail.
		await new Promise((resolve) => setTimeout(resolve, 150));
		const config = clips[c].find((p) => p.readUInt32BE(12) & 2);
		const firstKey = clips[c].findIndex((p) => p.readUInt32BE(12) & 1);
		if (config) request.write(config);
		let latest = originalLatest;
		for (const original of clips[c].slice(firstKey, firstKey + 5)) {
			const packet = Buffer.from(original);
			latest += 33333;
			packet.writeBigUInt64BE(BigInt(latest), 4);
			request.write(packet);
			await new Promise((resolve) => setTimeout(resolve, 34));
		}
		await expect
			.poll(
				() =>
					viewer.evaluate(() =>
						Number(
							document.querySelector("canvas")?.dataset.decodedFrames || 0,
						),
					),
				{ timeout: 15000 },
			)
			.toBeGreaterThan(before);
		await expect
			.poll(
				() =>
					viewer.evaluate(() =>
						Number(
							document.querySelector("canvas")?.dataset.presentedTimestamp || 0,
						),
					),
				{ timeout: 15000 },
			)
			.toBe(latest);
		report.burstDecoding.push({
			frames: frameCount,
			recoveryKeyframe: true,
			latestPresented: true,
		});
		const expected = {
			width: clips[c][0].readUInt32BE(16),
			height: clips[c][0].readUInt32BE(20),
		};
		await expect
			.poll(
				() =>
					viewer.evaluate(() => {
						const canvas = document.querySelector("canvas");
						return canvas
							? { width: canvas.width, height: canvas.height }
							: null;
					}),
				{ timeout: 15000 },
			)
			.toEqual(expected);
		const checkRatio = async () => {
			await expect
				.poll(() =>
					viewer.evaluate(() => {
						const canvas = document.querySelector("canvas");
						return Math.abs(
							canvas.clientWidth /
								canvas.clientHeight /
								(canvas.width / canvas.height) -
								1,
						);
					}),
				)
				.toBeLessThan(0.01);
			await expect
				.poll(() =>
					viewer.evaluate(
						() =>
							getComputedStyle(document.querySelector(".device-frame"))
								.boxShadow,
					),
				)
				.toBe("none");
		};
		await checkRatio();
		const window = await app.browserWindow(viewer);
		await window.evaluate((w) => w.setSize(500, 500));
		await checkRatio();
		await window.evaluate((w) => w.setSize(360, 780));
		await checkRatio();
		const radii = await viewer.evaluate(() => {
			const outer = getComputedStyle(document.querySelector(".device-frame"));
			const inner = getComputedStyle(document.querySelector("canvas"));
			return {
				outer: parseFloat(outer.borderTopLeftRadius),
				border: parseFloat(outer.borderTopWidth),
				inner: parseFloat(inner.borderTopLeftRadius),
			};
		});
		if (
			!Object.values(radii).every(Number.isFinite) ||
			Math.abs(radii.outer - radii.border - radii.inner) > 0.1 ||
			radii.outer < 48
		)
			throw new Error(
				`Phone frame radii are not concentric: ${JSON.stringify(radii)}`,
			);
		const pixel = await viewer.evaluate(() =>
			Array.from(
				document
					.querySelector("canvas")
					.getContext("2d")
					.getImageData(200, 200, 1, 1).data,
			),
		);
		if (!pixel.slice(0, 3).some((v) => v > 10))
			throw new Error("Canvas did not display decoded pixels");
		report[`${expected.width}x${expected.height}`] = {
			...expected,
			decodedPixel: pixel,
			frameRadii: radii,
			aspectPreservedAfterWindowResize: true,
		};
		await mkdir("artifacts", { recursive: true });
		await viewer.screenshot({ path: `artifacts/native-screen-${c}.png` });
	}
	const timingWindow = await app.browserWindow(viewer);
	await timingWindow.evaluate((w) => {
		w.show();
		w.focus();
	});
	const presentationStart = await viewer.evaluate(() =>
		Number(document.querySelector("canvas").dataset.presentedFrames || 0),
	);
	const timedConfig = Buffer.from(
		clips.at(-1).find((p) => p.readUInt32BE(12) & 2),
	);
	timedConfig.writeUInt32BE(2 | 512, 12);
	const timedFrames = clips.at(-1).filter((p) => !(p.readUInt32BE(12) & 2));
	const timingStart = Date.now();
	for (let i = 0; i < 120; i++) {
		if (i % 30 === 0) request.write(timedConfig);
		const packet = Buffer.from(timedFrames[i % timedFrames.length]);
		packet.writeBigUInt64BE(BigInt(i * 33333), 4);
		request.write(packet);
		await new Promise((r) =>
			setTimeout(
				r,
				Math.max(0, timingStart + ((i + 1) * 1000) / 30 - Date.now()),
			),
		);
	}
	const timingPresented =
		(await viewer.evaluate(() =>
			Number(document.querySelector("canvas").dataset.presentedFrames || 0),
		)) - presentationStart;
	report.audioTimingPresentation = {
		receivedFrames: 120,
		presentedFrames: timingPresented,
		durationMs: Date.now() - timingStart,
	};
	if (timingPresented < 60)
		throw Error(
			`Audio-timed video presentation starved: ${timingPresented}/120 frames`,
		);
	const restoreWindow = await app.browserWindow(viewer);
	const restoreBounds = await restoreWindow.evaluate((w) => w.getBounds());
	await viewer.keyboard.press("F11");
	await expect(viewer.locator(".viewer-shell")).toHaveAttribute(
		"data-fullscreen",
		"true",
	);
	await expect(viewer.locator(".chrome")).toBeHidden();
	await expect(viewer.locator(".camera-hole")).toBeHidden();
	const fullscreen = await viewer.evaluate(() => ({
		frame: getComputedStyle(document.querySelector(".device-frame"))
			.borderRadius,
		video: getComputedStyle(document.querySelector("canvas")).borderRadius,
		border: getComputedStyle(document.querySelector(".device-frame"))
			.borderWidth,
	}));
	if (Object.values(fullscreen).some((value) => value !== "0px"))
		throw Error("Native fullscreen kept a rounded frame or border");
	await expect(viewer.locator(".viewer-shell")).toHaveAttribute(
		"data-controls",
		"false",
		{ timeout: 5000 },
	);
	await viewer.mouse.move(20, 20);
	await expect(viewer.locator(".viewer-shell")).toHaveAttribute(
		"data-controls",
		"true",
	);
	await viewer.getByRole("button", { name: "Pause view", exact: true }).click();
	await viewer
		.getByRole("button", { name: "Resume view", exact: true })
		.click();
	const fullWindow = await app.browserWindow(viewer);
	const fullBounds = await fullWindow.evaluate((w) => w.getBounds());
	await viewer.evaluate(() =>
		window.lyra.viewerSize({
			width: 900,
			height: 1600,
			phone: true,
			insetX: 0,
			insetY: 0,
		}),
	);
	if (
		JSON.stringify(await fullWindow.evaluate((w) => w.getBounds())) !==
		JSON.stringify(fullBounds)
	)
		throw Error("Stream geometry resized a fullscreen window");
	await viewer.keyboard.press("Escape");
	await expect(viewer.locator(".viewer-shell")).toHaveAttribute(
		"data-fullscreen",
		"false",
	);
	await expect
		.poll(() => restoreWindow.evaluate((w) => w.getBounds()))
		.toEqual(restoreBounds);
	report.fullscreen = {
		squareEdges: true,
		noWindowControls: true,
		escape: true,
		geometryDoesNotResizeWindow: true,
		windowBoundsRestored: true,
		pointerWakesClickableControls: true,
	};
	await page.getByRole("button", { name: "Transfers", exact: true }).click();
	await expect(
		page.getByRole("button", { name: "Choose files", exact: true }),
	).toBeVisible();
	await page.emulateMedia({ colorScheme: "light" });
	report.lightForeground = await page.evaluate(
		() => getComputedStyle(document.documentElement).color,
	);
	if (report.lightForeground !== "rgb(18, 18, 18)")
		throw new Error("Light theme did not follow system appearance");
	await page.getByRole("combobox", { name: "Destination device" }).click();
	await page.getByRole("option", { name: "Native phone", exact: true }).click();
	report.shadcnDeviceSelector = true;
	report.stopping = true;
	request.end();
	await expect.poll(() => viewer.isClosed()).toBe(true);
	await expect(
		page.getByText("Screen connection failed", { exact: true }),
	).toHaveCount(0);
	report.cleanSourceEnd = true;
	report.passed = report.errors.length === 0;
	if (!report.passed) throw new Error(report.errors.join("\n"));
} catch (e) {
	report.error = e.stack;
	console.error(e.stack);
	process.exitCode = 1;
} finally {
	report.stopping = true;
	request?.destroy();
	phone.stop();
	if (app) {
		const force = setTimeout(() => app.process().kill("SIGKILL"), 5000);
		try {
			await app.close();
		} catch {
		} finally {
			clearTimeout(force);
		}
	}
	await mkdir("artifacts", { recursive: true });
	await writeFile(
		"artifacts/native-screen-smoke.json",
		JSON.stringify(report, null, 2),
	);
}
console.log(report);
