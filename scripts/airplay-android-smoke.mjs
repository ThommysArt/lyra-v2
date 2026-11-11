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
			{ timeout: 600000 },
		)
		.toBeGreaterThan(10);
	const result = await canvas.evaluate((c) => ({
		passed: true,
		presented: Number(c.dataset.presentedFrames),
		width: c.width,
		height: c.height,
	}));
	result.source = source;
	await mkdir("artifacts", { recursive: true });
	await viewer.screenshot({ path: "artifacts/airplay-android-viewer.png" });
	await writeFile(
		"artifacts/airplay-android-smoke.json",
		JSON.stringify(result, null, 2) + "\n",
	);
	console.log(JSON.stringify(result));
	// Allow inspection and Stop control testing before the test exits.
	await new Promise((resolve) => setTimeout(resolve, 10000));
} finally {
	await rm(sessionPath, { force: true });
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
