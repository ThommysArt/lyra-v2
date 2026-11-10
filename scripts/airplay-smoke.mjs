import { spawn } from "node:child_process";
import { mkdtemp, rm, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { createAirPlay } = require("../apps/desktop/src/airplay.cjs");
const receiverExecutable = process.env.LYRA_AIRPLAY_TEST_RECEIVER;
if (!receiverExecutable)
	throw new Error(
		"Set LYRA_AIRPLAY_TEST_RECEIVER to the pinned doubletake-test-receiver binary",
	);
const directory = await mkdtemp(join(tmpdir(), "lyra-airplay-smoke-"));
const helper = createAirPlay({
	directory,
	executable: resolve("apps/desktop/engine/doubletake"),
	extraArgs: ["-test", "-hwaccel", "none"],
});
let output = "";
const receiver = spawn(
	receiverExecutable,
	[
		"-listen",
		"127.0.0.1:17000",
		"-profile",
		process.env.LYRA_AIRPLAY_TEST_PROFILE || "roku",
		"-auth",
		"pin",
		"-stats-interval",
		"1s",
	],
	{ env: { ...process.env, DOUBLETAKE_RECEIVER_CODE: "1234" } },
);
receiver.stdout.on("data", (chunk) => (output += chunk));
receiver.stderr.resume();
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
try {
	await Promise.race([
		new Promise((resolve, reject) => {
			receiver.once("error", reject);
			receiver.stdout.on("data", () => {
				if (output.includes("listening")) resolve();
			});
		}),
		pause(5000).then(() => {
			throw new Error("Test receiver did not start");
		}),
	]);
	await helper.command({ cmd: "connect", target: "127.0.0.1", port: 17000 });
	let streaming = false,
		paired = false;
	for (let i = 0; i < 80; i++) {
		const status = await helper.command({ cmd: "status" });
		if (status.error) throw new Error(status.error);
		if (!paired && status.streams?.some((s) => s.state === "pin_required")) {
			await helper.command({
				cmd: "connect",
				target: "127.0.0.1",
				pin: "1234",
			});
			paired = true;
		}
		if (status.streams?.some((s) => s.state === "streaming")) streaming = true;
		if (streaming && /video=[1-9]\d*\//.test(output)) break;
		await pause(250);
	}
	if (!paired || !streaming || !/video=[1-9]\d*\//.test(output))
		throw new Error(
			"Pairing or encrypted media flow did not complete: " + output,
		);
	await helper.command({ cmd: "disconnect", target: "127.0.0.1" });
	const status = await helper.command({ cmd: "status" });
	if (status.streams?.length) throw new Error("Stream did not stop");
	await helper.command({ cmd: "connect", target: "127.0.0.1", port: 17000 });
	let reconnected = false;
	for (let i = 0; i < 80; i++) {
		const next = await helper.command({ cmd: "status" });
		if (next.error) throw new Error(next.error);
		if (next.streams?.some((s) => s.state === "pin_required"))
			throw new Error("Reconnect unexpectedly required pairing again");
		if (next.streams?.some((s) => s.state === "streaming")) {
			reconnected = true;
			break;
		}
		await pause(250);
	}
	if (!reconnected)
		throw new Error("Saved-credential reconnect did not complete");
	await helper.command({ cmd: "disconnect", target: "127.0.0.1" });
	const result = {
		passed: true,
		profile: process.env.LYRA_AIRPLAY_TEST_PROFILE || "roku",
		pinPairing: true,
		savedCredentialReconnect: true,
		encryptedVideoReceived: true,
		stopped: true,
		receiverStats: output.trim().split("\n").at(-1),
	};
	await mkdir("artifacts", { recursive: true });
	await writeFile(
		`artifacts/airplay-smoke-${result.profile}.json`,
		JSON.stringify(result, null, 2) + "\n",
	);
	console.log(JSON.stringify(result, null, 2));
} finally {
	helper.stop();
	receiver.kill("SIGTERM");
	await Promise.race([
		new Promise((resolve) => receiver.once("exit", resolve)),
		pause(3000),
	]);
	await rm(directory, { recursive: true, force: true });
}
