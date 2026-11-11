import { spawn } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
const serial = process.env.ANDROID_SERIAL;
if (!serial)
	throw new Error("Set ANDROID_SERIAL to the authorized test device");
const adb =
	process.env.ADB || `${process.env.HOME}/Android/Sdk/platform-tools/adb`;
const fixture = spawn(
	resolve("target/release/examples/airplay-discovery-fixture"),
	[],
	{ stdio: ["pipe", "pipe", "pipe"] },
);
const report = {
	passed: false,
	environment:
		"Real Android NSD discovery of three temporary Bonjour receivers on the local network. No receiver IP is entered and no screen capture starts.",
};
try {
	await new Promise((resolve, reject) => {
		fixture.stdout.once("data", resolve);
		fixture.once("error", reject);
		fixture.once("exit", (code) =>
			reject(new Error(`Fixture exited: ${code}`)),
		);
	});
	// adb shell requires remote-shell quoting for spaces and the separator.
	const names = "'Lyra discovery A|Lyra discovery B|Lyra discovery C'";
	const test = spawn(
		adb,
		[
			"-s",
			serial,
			"shell",
			"am",
			"instrument",
			"-w",
			"-e",
			"class",
			"app.lyra.share.AirPlayDiscoveryTest",
			"-e",
			"receiverNames",
			names,
			"app.lyra.share.test/androidx.test.runner.AndroidJUnitRunner",
		],
		{ stdio: ["ignore", "pipe", "pipe"] },
	);
	let output = "";
	for (const pipe of [test.stdout, test.stderr])
		pipe.on("data", (bytes) => {
			output += bytes.toString();
			process.stdout.write(bytes);
		});
	const code = await new Promise((resolve, reject) => {
		test.once("error", reject);
		test.once("close", resolve);
	});
	if (code !== 0 || !/OK \(2 tests\)/.test(output))
		throw new Error("Android discovery checks failed: " + output);
	Object.assign(report, {
		passed: true,
		receiverCount: 3,
		extendedCapabilities: true,
	});
} catch (error) {
	report.error = error.stack;
	process.exitCode = 1;
} finally {
	fixture.stdin.end();
	await new Promise((resolve) => {
		if (fixture.exitCode !== null) resolve();
		else fixture.once("exit", resolve);
	});
	await mkdir("artifacts", { recursive: true });
	await writeFile(
		"artifacts/airplay-android-discovery.json",
		JSON.stringify(report, null, 2) + "\n",
	);
	console.log(JSON.stringify(report, null, 2));
}
