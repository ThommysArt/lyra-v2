// Keep GUI tests off the user's desktop, including packaged-app verification.
import { spawn, execFileSync } from "node:child_process";
import {
	mkdir,
	mkdtemp,
	readFile,
	writeFile,
	access,
	chmod,
	open,
} from "node:fs/promises";
import { resolve, join } from "node:path";
import { tmpdir } from "node:os";
import { randomBytes } from "node:crypto";
const base = resolve(".cache/ui-display"),
	root = join(base, "root");
await mkdir(base, { recursive: true });
const alive = (pid) => {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
};
const exists = async (file) => {
	try {
		await access(file);
		return true;
	} catch {
		return false;
	}
};
let state;
try {
	state = JSON.parse(await readFile(join(base, "runtime.json"), "utf8"));
	if (!alive(state.serverPid) || !alive(state.wmPid)) state = undefined;
} catch {}
if (!state) {
	const bin = join(root, "usr/bin"),
		binaries = {};
	for (const name of ["Xvfb", "xauth", "openbox"]) {
		const candidates = [bin, ...(process.env.PATH || "").split(":")].map(
			(dir) => join(dir, name),
		);
		for (const candidate of candidates)
			if (await exists(candidate)) {
				binaries[name] = candidate;
				break;
			}
		if (!binaries[name])
			throw Error(
				"Install Xvfb, xauth and Openbox, or unpack them under .cache/ui-display/root",
			);
	}
	let number = 117;
	while (
		(await exists(`/tmp/.X11-unix/X${number}`)) ||
		(await exists(`/tmp/.X${number}-lock`))
	)
		number++;
	const display = `:${number}`,
		authority = join(base, "Xauthority"),
		runtime = await mkdtemp(join(tmpdir(), "lyra-qa-runtime-"));
	await chmod(runtime, 0o700);
	await writeFile(authority, "", { mode: 0o600 });
	await chmod(authority, 0o600);
	const helperEnv = {
		...process.env,
		LD_LIBRARY_PATH: join(root, "usr/lib/x86_64-linux-gnu"),
	};
	execFileSync(
		binaries.xauth,
		[
			"-f",
			authority,
			"add",
			display,
			"MIT-MAGIC-COOKIE-1",
			randomBytes(16).toString("hex"),
		],
		{ env: helperEnv, stdio: "ignore" },
	);
	const log = await open(join(base, "server.log"), "a");
	const server = spawn(
		binaries.Xvfb,
		[
			display,
			"-screen",
			"0",
			"1920x1080x24",
			"-nolisten",
			"tcp",
			"-auth",
			authority,
		],
		{ env: helperEnv, detached: true, stdio: ["ignore", log.fd, log.fd] },
	);
	server.unref();
	for (let n = 0; !(await exists(`/tmp/.X11-unix/X${number}`)); n++) {
		if (n >= 100 || !alive(server.pid))
			throw Error(
				"Virtual display failed; inspect .cache/ui-display/server.log",
			);
		await new Promise((r) => setTimeout(r, 50));
	}
	const wmEnv = {
		...helperEnv,
		DISPLAY: display,
		XAUTHORITY: authority,
		XDG_RUNTIME_DIR: runtime,
		XDG_DATA_DIRS: join(root, "usr/share") + ":/usr/local/share:/usr/share",
	};
	delete wmEnv.WAYLAND_DISPLAY;
	const wm = spawn(
		binaries.openbox,
		[
			"--sm-disable",
			"--config-file",
			(await exists(join(root, "etc/xdg/openbox/rc.xml")))
				? join(root, "etc/xdg/openbox/rc.xml")
				: "/etc/xdg/openbox/rc.xml",
		],
		{ env: wmEnv, detached: true, stdio: ["ignore", log.fd, log.fd] },
	);
	wm.unref();
	await new Promise((r) => setTimeout(r, 400));
	if (!alive(wm.pid))
		throw Error("Isolated window manager failed; inspect server.log");
	state = { display, authority, runtime, serverPid: server.pid, wmPid: wm.pid };
	await writeFile(join(base, "runtime.json"), JSON.stringify(state, null, 2), {
		mode: 0o600,
	});
	await log.close();
}
if (state.runtime.length > 60) {
	state.runtime = await mkdtemp(join(tmpdir(), "lyra-qa-runtime-"));
	await chmod(state.runtime, 0o700);
	await writeFile(join(base, "runtime.json"), JSON.stringify(state, null, 2), {
		mode: 0o600,
	});
}
const [command, ...args] = process.argv.slice(2);
if (!command)
	throw Error("Usage: node scripts/with-qa-display.mjs <command> [args...]");
const desktopEnvironment = [
	"DISPLAY",
	"WAYLAND_DISPLAY",
	"XAUTHORITY",
	"XDG_RUNTIME_DIR",
	"XDG_SESSION_TYPE",
	"GDK_BACKEND",
	"GTK_USE_PORTAL",
	"ELECTRON_OZONE_PLATFORM_HINT",
];
const env = {
	...process.env,
	DISPLAY: state.display,
	XAUTHORITY: state.authority,
	XDG_RUNTIME_DIR: state.runtime,
	XDG_SESSION_TYPE: "x11",
	GDK_BACKEND: "x11",
	GTK_USE_PORTAL: "0",
	ELECTRON_OZONE_PLATFORM_HINT: "x11",
	LYRA_QA_ISOLATED_DISPLAY: "1",
	LYRA_QA_DESKTOP_ENV:
		process.env.LYRA_QA_DESKTOP_ENV ||
		JSON.stringify(
			desktopEnvironment.map((name) => [name, process.env[name] ?? null]),
		),
};
delete env.WAYLAND_DISPLAY;
console.log(`Desktop QA isolated on ${state.display}`);
const child = spawn(command, args, { env, stdio: "inherit" });
child.on("error", (e) => {
	console.error(e.message);
	process.exitCode = 1;
});
child.on("exit", (code) => {
	process.exitCode = code ?? 1;
});
for (const signal of ["SIGINT", "SIGTERM"])
	process.on(signal, () => child.kill(signal));
