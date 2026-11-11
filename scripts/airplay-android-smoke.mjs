// Run against the real installed desktop after building/installing the current release.
// The temporary session file is private and deleted when this test closes.
import { _electron as electron, expect } from "@playwright/test";
import {
	readFile,
	writeFile,
	mkdir,
	rm,
	readlink,
	stat,
} from "node:fs/promises";
import { homedir, networkInterfaces } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
const home = homedir();
const wrapper = join(home, ".local/bin/lyra");
const reportPath = join(home, ".local/state/lyra/installation.json");
const report = JSON.parse(await readFile(reportPath, "utf8"));
try {
	const processEnvironment = await readFile(
		`/proc/${report.pid}/environ`,
		"utf8",
	);
	const executable = await readlink(`/proc/${report.pid}/exe`);
	const args = (await readFile(`/proc/${report.pid}/cmdline`, "utf8")).split(
		"\0",
	);
	if (
		(await stat(`/proc/${report.pid}`)).uid !== process.getuid() ||
		!/^\/tmp\/\.mount_lyra[^/]+\/lyra$/i.test(executable) ||
		args.some((arg) => arg.includes("--type=")) ||
		processEnvironment
			.split("\0")
			.some((value) => value.startsWith("LYRA_TEST_DATA_DIR="))
	)
		throw new Error(
			"Recorded process is not the normal installed Lyra app; run pnpm install:desktop first",
		);
	process.kill(report.pid, "SIGTERM");
} catch (e) {
	if (e.code !== "ESRCH" && e.code !== "ENOENT") throw e;
}
await new Promise((resolve) => setTimeout(resolve, 1200));
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
let app;
const source =
	process.env.LYRA_AIRPLAY_TEST_SOURCE || "Android device (not identified)";
const sessionPath = "/tmp/lyra-airplay-android-session.json";
const stopPath = "/tmp/lyra-airplay-android-stop.json";
await rm(stopPath, { force: true });
await rm("artifacts/airplay-android-smoke.json", { force: true });
try {
	app = await electron.launch({ executablePath: wrapper, env, timeout: 90000 });
	const page = await app.firstWindow();
	await page.getByRole("heading", { name: "Devices", exact: true }).waitFor();
	const [viewer] = await Promise.all([
		app.waitForEvent("window", { timeout: 90000 }),
		page
			.getByRole("button", { name: "Receive AirPlay in viewer", exact: true })
			.click(),
	]).catch(async (failure) => {
		console.error(await page.getByRole("alert").allTextContents());
		throw failure;
	});
	const info = await page.evaluate(() =>
		window.lyra.airplayReceiver({ cmd: "status" }),
	);
	const addresses = Object.values(networkInterfaces())
		.flat()
		.filter(
			(a) =>
				a &&
				a.family === "IPv4" &&
				!a.internal &&
				/^(10\.|192\.168\.)/.test(a.address),
		)
		.map((a) => a.address);
	await writeFile(
		sessionPath,
		JSON.stringify({
			name: info.name,
			password: info.password,
			addresses,
			port: 7101,
		}),
		{ mode: 0o600 },
	);
	console.log("Installed AirPlay receiver ready for the Android sender.");
	const canvas = viewer.getByLabel("Phone screen");
	await expect
		.poll(
			async () =>
				Number((await canvas.getAttribute("data-presented-frames")) || 0),
			{ timeout: 180000 },
		)
		.toBeGreaterThan(10);
	const result = await canvas.evaluate((c) => ({
		passed: true,
		presented: Number(c.dataset.presentedFrames),
		width: c.width,
		height: c.height,
	}));
	result.source = source;
	const geometry = await canvas.evaluate((c) => ({
		ratioError: Math.abs(
			c.clientWidth / c.clientHeight / (c.width / c.height) - 1,
		),
		shadow: getComputedStyle(c.closest(".device-frame")).boxShadow,
	}));
	if (geometry.ratioError > 0.01 || geometry.shadow !== "none")
		throw new Error("Physical AirPlay viewer geometry is incorrect");
	result.aspectRatioPreserved = true;
	result.phoneShadowRemoved = true;
	await expect(viewer.locator(".airplay-code-card")).toHaveCount(0);
	await mkdir("artifacts", { recursive: true });
	await viewer.screenshot({ path: "artifacts/airplay-android-viewer.png" });
	console.log(
		"Decoded phone frames received; stop AirPlay on the phone to verify receiver reset.",
	);
	let stopState;
	await expect
		.poll(
			async () => {
				const state = await page.evaluate(() =>
					window.lyra.airplayReceiver({ cmd: "status" }),
				);
				const request = await readFile(stopPath, "utf8")
					.then(JSON.parse)
					.catch((e) => {
						if (e.code === "ENOENT") return undefined;
						throw e;
					});
				if (request) result.stopNotificationMs = Date.now() - request.at;
				stopState =
					request && state.state === "listening"
						? "listening"
						: request && result.stopNotificationMs > 6000
							? "late"
							: "waiting";
				return stopState;
			},
			{ timeout: 180000 },
		)
		.not.toBe("waiting");
	if (stopState !== "listening")
		throw new Error(
			"Phone Stop was not reflected by the desktop within six seconds",
		);
	await expect(viewer.locator(".device-frame")).toBeHidden();
	await expect(viewer.locator(".airplay-code-card")).toBeVisible();
	result.senderStopClearsViewer = true;
	result.codeReturnsWhenSharingStops = true;
	await writeFile(
		"artifacts/airplay-android-smoke.json",
		JSON.stringify(result, null, 2) + "\n",
	);
	console.log(JSON.stringify(result));
} finally {
	await rm(sessionPath, { force: true });
	await rm(stopPath, { force: true });
	try {
		await app?.close();
	} finally {
		const child = spawn(wrapper, [], { env, detached: true, stdio: "ignore" });
		child.unref();
		await writeFile(
			reportPath,
			JSON.stringify({ ...report, pid: child.pid }, null, 2) + "\n",
		);
	}
}
