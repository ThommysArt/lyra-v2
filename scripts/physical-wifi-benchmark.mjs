import { spawn, execFileSync } from "node:child_process";
import {
	mkdtemp,
	writeFile,
	readFile,
	mkdir,
	rm,
	readlink,
	stat,
} from "node:fs/promises";
import { createReadStream } from "node:fs";
import { createHash, randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { EngineProcess, until } from "./engine-process.mjs";

const serial = process.env.ANDROID_SERIAL;
if (!serial)
	throw new Error("Set ANDROID_SERIAL to the authorized physical phone");
const adb =
	process.env.ADB || `${process.env.HOME}/Android/Sdk/platform-tools/adb`;
const binary = resolve(
	process.env.LYRA_ENGINE_BINARY || "target/release/lyra-engine",
);
const route = JSON.parse(
	execFileSync("ip", ["-j", "route", "get", "1.1.1.1"], { encoding: "utf8" }),
)[0];
const root = await mkdtemp(join(tmpdir(), "lyra-physical-benchmark-"));
const pauseDesktop = process.env.LYRA_BENCH_PAUSE_DESKTOP === "1";
const installationPath = join(
	process.env.HOME,
	".local/state/lyra/installation.json",
);
let installation;
if (pauseDesktop) {
	installation = JSON.parse(await readFile(installationPath, "utf8"));
	try {
		const environment = await readFile(
			`/proc/${installation.pid}/environ`,
			"utf8",
		);
		const executable = await readlink(`/proc/${installation.pid}/exe`);
		const args = (
			await readFile(`/proc/${installation.pid}/cmdline`, "utf8")
		).split("\0");
		if (
			(await stat(`/proc/${installation.pid}`)).uid !== process.getuid() ||
			!/^\/tmp\/\.mount_lyra[^/]+\/lyra$/i.test(executable) ||
			args.some((arg) => arg.includes("--type=")) ||
			environment
				.split("\0")
				.some((value) => value.startsWith("LYRA_TEST_DATA_DIR="))
		)
			throw new Error(
				"Recorded process does not match the normal installed Lyra app",
			);
		process.kill(installation.pid, "SIGTERM");
		await until(
			async () => {
				try {
					process.kill(installation.pid, 0);
					return false;
				} catch {
					return true;
				}
			},
			(value) => value,
			{ timeout: 10000, interval: 100 },
		);
	} catch (error) {
		if (error.code !== "ENOENT" && error.code !== "ESRCH") throw error;
	}
}
const host = new EngineProcess({
	root: join(root, "state"),
	downloads: join(root, "downloads"),
	name: "Temporary Wi-Fi benchmark",
	host: route.prefsrc,
	port: pauseDesktop ? 53328 : 53330,
	binary,
});
let instrumentation,
	output = "";
const report = {
	passed: false,
	environment:
		"Physical Pixel and Linux host over Wi-Fi, native pinned TLS transfer protocol. ADB only starts the test and reads its results; no forwarding or USB carries file data.",
	case: process.env.LYRA_BENCH_CASE || "current",
	startedAt: new Date().toISOString(),
	binarySha256: createHash("sha256")
		.update(await readFile(binary))
		.digest("hex"),
};
try {
	const initial = await host.ready;
	report.hostAddress = initial.device.address;
	await host.command({ action: "setAutoAccept", enabled: true });
	instrumentation = spawn(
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
			"app.lyra.share.TransferBenchmarkTest",
			"-e",
			"benchmarkInvite",
			initial.invite,
			"app.lyra.share.test/androidx.test.runner.AndroidJUnitRunner",
		],
		{ stdio: ["ignore", "pipe", "pipe"] },
	);
	const ended = new Promise((resolve, reject) => {
		instrumentation.once("error", reject);
		instrumentation.once("close", (code) => resolve(code));
	});
	for (const pipe of [instrumentation.stdout, instrumentation.stderr])
		pipe.on("data", (bytes) => {
			output += bytes.toString();
			process.stdout.write(bytes);
		});
	const state = await until(
		async () => {
			if (instrumentation.exitCode !== null) {
				await ended;
				throw new Error("Android instrumentation exited early: " + output);
			}
			return host.command({ action: "snapshot" });
		},
		(snapshot) =>
			snapshot.transfers.some(
				(transfer) =>
					transfer.name === "lyra-wifi-phone.bin" &&
					transfer.state === "complete",
			),
		{ timeout: 240000, interval: 200 },
	);
	const incoming = state.transfers.find(
		(transfer) =>
			transfer.name === "lyra-wifi-phone.bin" && transfer.state === "complete",
	);
	const hash = createHash("sha256");
	for await (const bytes of createReadStream(incoming.destination))
		hash.update(bytes);
	if (hash.digest("hex") !== incoming.hash)
		throw new Error("Phone-to-laptop destination checksum mismatch");
	const source = join(root, "host.bin"),
		bytes = randomBytes(32 * 1048576);
	await writeFile(source, bytes);
	const sent = await host.command({
		action: "send",
		peerId: incoming.peerId,
		path: source,
		name: "lyra-wifi-host.bin",
	});
	const done = await until(
		() => host.command({ action: "snapshot" }),
		(snapshot) =>
			snapshot.transfers.some(
				(transfer) =>
					transfer.id === sent.id &&
					["complete", "paused", "cancelled"].includes(transfer.state),
			),
		{ timeout: 240000, interval: 200 },
	);
	const outgoing = done.transfers.find((transfer) => transfer.id === sent.id);
	if (outgoing.state !== "complete")
		throw new Error(outgoing.error || outgoing.state);
	execFileSync(adb, [
		"-s",
		serial,
		"shell",
		"am",
		"broadcast",
		"-a",
		"app.lyra.TEST_BENCH_DONE",
		"--es",
		"peerId",
		initial.device.id,
	]);
	if ((await ended) !== 0 || !/OK \(\d+ tests?\)/.test(output))
		throw new Error("Android instrumentation failed: " + output);
	const result = output.match(/LYRA_WIFI_BENCHMARK=(\{[^\n]+\})/);
	if (!result) throw new Error("Missing Android benchmark result: " + output);
	Object.assign(report, JSON.parse(result[1]), {
		hostSenderMetrics: outgoing.metrics,
		bytesEachDirection: 32 * 1048576,
		integrity: "SHA-256 checked both saved destinations",
	});
} catch (error) {
	report.error = error.stack;
	report.instrumentation = output;
	process.exitCode = 1;
} finally {
	// Stop only our instrumentation client. The Android test's finally removes
	// its temporary peer/files without changing existing pairing preferences.
	if (instrumentation?.exitCode === null) instrumentation.kill("SIGTERM");
	host.stop();
	if (host.child.exitCode === null)
		await new Promise((resolve) => host.child.once("exit", resolve));
	await mkdir("artifacts", { recursive: true });
	await writeFile(
		`artifacts/physical-wifi-${report.case}.json`,
		JSON.stringify(report, null, 2) + "\n",
	);
	await rm(root, { recursive: true, force: true });
	if (pauseDesktop) {
		const environment = { ...process.env };
		delete environment.ELECTRON_RUN_AS_NODE;
		const desktop = spawn(join(process.env.HOME, ".local/bin/lyra"), [], {
			env: environment,
			detached: true,
			stdio: "ignore",
		});
		desktop.unref();
		await writeFile(
			installationPath,
			JSON.stringify({ ...installation, pid: desktop.pid }, null, 2) + "\n",
		);
	}
	console.log(JSON.stringify(report, null, 2));
}
