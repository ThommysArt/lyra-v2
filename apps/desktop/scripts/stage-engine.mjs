import { mkdir, copyFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
const root = fileURLToPath(new URL("../../../", import.meta.url));
const name = process.platform === "win32" ? "lyra-engine.exe" : "lyra-engine";
await mkdir(new URL("../engine/", import.meta.url), { recursive: true });
await copyFile(
	`${root}/target/release/${name}`,
	new URL(`../engine/${name}`, import.meta.url),
);

if (process.platform === "linux") {
	const { spawnSync } = await import("node:child_process");
	const result = spawnSync("bash", [`${root}/scripts/build-airplay.sh`], {
		stdio: "inherit",
		env: process.env,
	});
	if (result.status !== 0)
		throw new Error(
			"AirPlay helper build failed. Install Go 1.25+ or set GO to its executable.",
		);
	const receiver = spawnSync(
		"bash",
		[`${root}/scripts/build-airplay-receiver.sh`],
		{ stdio: "inherit", env: process.env },
	);
	if (receiver.status !== 0)
		throw new Error(
			"AirPlay receiver build failed. Install CMake, pkg-config, OpenSSL, libplist and GStreamer development packages.",
		);
}

if (process.platform === "win32") {
	const { spawnSync } = await import("node:child_process");
	const { cp } = await import("node:fs/promises");
	const built = spawnSync(
		"bash",
		[`${root.replaceAll("\\", "/")}/scripts/build-windows-airplay.sh`],
		{ stdio: "inherit", env: process.env },
	);
	if (built.status !== 0) throw Error("Windows AirPlay helper build failed");
	const runtime = spawnSync(
		process.execPath,
		[`${root}/scripts/stage-windows-gstreamer.mjs`],
		{ stdio: "inherit" },
	);
	if (runtime.status !== 0) throw Error("Windows GStreamer staging failed");
	await cp(
		`${root}/artifacts/windows-engine`,
		new URL("../engine/", import.meta.url),
		{ recursive: true },
	);
}

await import("./stage-usb.mjs");
