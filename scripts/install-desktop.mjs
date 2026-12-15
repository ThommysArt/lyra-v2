import {
	readFile,
	writeFile,
	mkdir,
	copyFile,
	rename,
	chmod,
	readdir,
	stat,
	readlink,
} from "node:fs/promises";
import { createHash } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
const root = fileURLToPath(new URL("../", import.meta.url));
if (process.platform !== "linux")
	throw new Error(
		"Local installation currently supports Linux. Use the Windows installer on Windows.",
	);
const home = homedir();
const config = JSON.parse(await readFile(join(root, "release.json"), "utf8"));
const label = config.channel + config.version;
const release = join(root, "releases", config.channel, config.version);
const manifest = JSON.parse(
	await readFile(join(release, "manifest.json"), "utf8"),
);
const artifact = manifest.artifacts.find(
	(a) => a.name === `Lyra-${label}-linux-${process.arch}.AppImage`,
);
if (!artifact) throw new Error("Build and collect the current AppImage first.");
const source = join(release, artifact.name);
const hash = async (path) =>
	createHash("sha256")
		.update(await readFile(path))
		.digest("hex");
if ((await hash(source)) !== artifact.sha256)
	throw new Error("Release AppImage checksum mismatch.");
const destination = join(home, "AppImages/lyra.appimage");
const profile = join(home, ".config/Lyra");
const state = join(home, ".local/state/lyra");
await mkdir(state, { recursive: true, mode: 0o700 });
const exists = async (path) => {
	try {
		await stat(path);
		return true;
	} catch (e) {
		if (e.code === "ENOENT") return false;
		throw e;
	}
};
const identityFiles = ["protection.key", "engine/identity.enc"];
const before = {};
for (const name of identityFiles)
	if (await exists(join(profile, name)))
		before[name] = await hash(join(profile, name));
// Match only this user's normal Lyra installation, excluding isolated QA instances.
const running = [];
for (const pid of (await readdir("/proc")).filter((p) => /^\d+$/.test(p))) {
	try {
		if ((await stat(`/proc/${pid}`)).uid !== process.getuid()) continue;
		const args = (await readFile(`/proc/${pid}/cmdline`, "utf8"))
			.split("\0")
			.filter(Boolean);
		if (args.some((a) => a.includes("--type="))) continue;
		const executable = await readlink(`/proc/${pid}/exe`);
		const env = (await readFile(`/proc/${pid}/environ`, "utf8")).split("\0");
		if (env.some((e) => e.startsWith("LYRA_TEST_DATA_DIR="))) continue;
		if (
			executable !== "/opt/lyra/lyra" &&
			!/^\/tmp\/\.mount_lyra[^/]+\/lyra$/i.test(executable)
		)
			continue;
		running.push(Number(pid));
	} catch (e) {
		if (!["ENOENT", "ESRCH", "EACCES"].includes(e.code)) throw e;
	}
}
for (const pid of running) {
	try {
		process.kill(pid, "SIGTERM");
	} catch (e) {
		if (e.code !== "ESRCH") throw e;
	}
}
for (
	let attempt = 0;
	attempt < 100 &&
	running.some((pid) => {
		try {
			process.kill(pid, 0);
			return true;
		} catch {
			return false;
		}
	});
	attempt++
)
	await new Promise((r) => setTimeout(r, 100));
for (const pid of running) {
	try {
		process.kill(pid, 0);
		throw new Error(`Lyra process ${pid} did not stop. Installation aborted.`);
	} catch (e) {
		if (e.code !== "ESRCH") throw e;
	}
}
const backup = join(
	state,
	"installation-backups",
	new Date().toISOString().replaceAll(":", "-"),
);
await mkdir(backup, { recursive: true, mode: 0o700 });
for (const name of [...identityFiles, "engine/journal.json"]) {
	if (!(await exists(join(profile, name)))) continue;
	await mkdir(dirname(join(backup, name)), { recursive: true, mode: 0o700 });
	await copyFile(join(profile, name), join(backup, name));
	await chmod(join(backup, name), 0o600);
}
await mkdir(dirname(destination), { recursive: true });
const pending = `${destination}.next-${process.pid}`;
await copyFile(source, pending);
await chmod(pending, 0o755);
if (
	(await exists(destination)) &&
	(await hash(destination)) !== artifact.sha256
)
	await copyFile(
		destination,
		join(dirname(destination), "lyra.previous.appimage"),
	);
await rename(pending, destination);
// Prefer the already-installed root-owned Chromium helper, when it matches this build.
const helper = "/opt/lyra/chrome-sandbox";
const builtHelper = join(
	root,
	"apps/desktop/release/linux-unpacked/chrome-sandbox",
);
let sandbox = false;
if ((await exists(helper)) && (await exists(builtHelper))) {
	const info = await stat(helper);
	sandbox =
		info.uid === 0 &&
		(info.mode & 0o4777) === 0o4755 &&
		(await hash(helper)) === (await hash(builtHelper));
}
const wrapper = join(home, ".local/bin/lyra");
await mkdir(dirname(wrapper), { recursive: true });
const quote = (s) => `'${s.replaceAll("'", "'\\''")}'`;
const existingDesktop = join(home, ".local/share/applications/lyra.desktop");
const oldLauncher = (await exists(existingDesktop))
	? await readFile(existingDesktop, "utf8")
	: "";
// Preserve an explicitly configured sandbox fallback only when no matching root helper exists.
const fallback =
	!sandbox && oldLauncher.includes("--no-sandbox") ? " --no-sandbox" : "";
await writeFile(
	wrapper,
	`#!/bin/sh\n${sandbox ? `export CHROME_DEVEL_SANDBOX=${quote(helper)}\n` : ""}exec ${quote(destination)}${fallback} "$@"\n`,
	{ mode: 0o755 },
);
await chmod(wrapper, 0o755);
const cli = join(dirname(wrapper), "lyra-cli");
await copyFile(join(root, "scripts/lyra-cli"), cli);
await chmod(cli, 0o755);
const action = spawnSync(
	"bash",
	[join(root, "scripts/install-nautilus-action.sh"), wrapper],
	{ stdio: "inherit" },
);
if (action.status !== 0) throw Error("Could not register Send with Lyra");
await mkdir(dirname(existingDesktop), { recursive: true });
await writeFile(
	existingDesktop,
	`[Desktop Entry]\nType=Application\nName=Lyra\nComment=Files and screens between your paired devices\nIcon=lyra\nExec="${wrapper}" %F\nTerminal=false\nCategories=Network;FileTransfer;\nStartupWMClass=lyra\nStartupNotify=true\nX-Lyra-Release=${label}\n`,
);
// Keep the existing pinned launcher, and hide the duplicate system menu entry.
await writeFile(
	join(dirname(existingDesktop), "app.lyra.share.desktop"),
	"[Desktop Entry]\nType=Application\nName=Lyra\nHidden=true\n",
);
const icons = join(home, ".local/share/icons/hicolor");
for (const size of [16, 32, 48, 64, 128, 256, 512, 1024]) {
	const folder = join(icons, `${size}x${size}`, "apps");
	await mkdir(folder, { recursive: true });
	await copyFile(
		join(root, `apps/desktop/resources/icons/${size}x${size}.png`),
		join(folder, "lyra.png"),
	);
}
// Replace the legacy 24px icon too, so it cannot override the updated mark.
await mkdir(join(icons, "24x24/apps"), { recursive: true });
await copyFile(
	join(root, "apps/desktop/resources/icons/32x32.png"),
	join(icons, "24x24/apps/lyra.png"),
);
const scalable = join(icons, "scalable/apps");
await mkdir(scalable, { recursive: true });
await copyFile(
	join(root, "apps/desktop/resources/lyra.svg"),
	join(scalable, "lyra.svg"),
);
const autostart = join(home, ".config/autostart/lyra.desktop");
if (await exists(autostart))
	await writeFile(
		autostart,
		`[Desktop Entry]\nType=Application\nName=Lyra\nExec="${wrapper}" --hidden\nTerminal=false\n`,
	);
spawnSync("update-desktop-database", [dirname(existingDesktop)], {
	stdio: "ignore",
});
spawnSync("gtk-update-icon-cache", ["-f", "-t", icons], { stdio: "ignore" });
for (const [name, expected] of Object.entries(before))
	if ((await hash(join(profile, name))) !== expected)
		throw new Error(`Identity changed during installation: ${name}`);
const report = {
	label,
	executable: destination,
	sha256: await hash(destination),
	profile,
	identityPreserved: true,
	stoppedProcesses: running,
	sandboxHelper: sandbox ? helper : null,
	backup,
	restarted: !process.argv.includes("--no-restart"),
};
if (process.argv.includes("--verify")) {
	const { verifyInstalled } = await import("./verify-installed-desktop.mjs");
	report.verification = await verifyInstalled({
		wrapper,
		profile,
		label,
		root,
	});
	for (const [name, expected] of Object.entries(before))
		if ((await hash(join(profile, name))) !== expected)
			throw new Error(`Identity changed after installed verification: ${name}`);
}
if (report.restarted) {
	const log = await import("node:fs").then((fs) =>
		fs.openSync(join(state, "desktop.log"), "a", 0o600),
	);
	const env = { ...process.env };
	delete env.ELECTRON_RUN_AS_NODE;
	if (env.LYRA_QA_DESKTOP_ENV) {
		for (const [name, value] of JSON.parse(env.LYRA_QA_DESKTOP_ENV)) {
			if (value === null) delete env[name];
			else env[name] = value;
		}
		delete env.LYRA_QA_DESKTOP_ENV;
		delete env.LYRA_QA_ISOLATED_DISPLAY;
	}
	const child = spawn(wrapper, ["--hidden"], {
		detached: true,
		stdio: ["ignore", log, log],
		env,
	});
	await new Promise((resolve, reject) => {
		child.once("spawn", resolve);
		child.once("error", reject);
	});
	report.pid = child.pid;
	child.unref();
}
await writeFile(
	join(state, "installation.json"),
	JSON.stringify(report, null, 2) + "\n",
	{ mode: 0o600 },
);
console.log(JSON.stringify(report, null, 2));
