import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { stat, symlink, rename } from "node:fs/promises";
import { resolve, dirname } from "node:path";
import electron from "electron";

const env = {
	...process.env,
	LYRA_LISTEN_PORT: process.env.LYRA_LISTEN_PORT || "0",
	LYRA_DEV_DATA_DIR:
		process.env.LYRA_DEV_DATA_DIR || resolve("../../.cache/desktop-dev"),
};
delete env.ELECTRON_RUN_AS_NODE;
if (process.platform === "linux" && !env.CHROME_DEVEL_SANDBOX) {
	const helper = "/opt/lyra/chrome-sandbox";
	try {
		const info = await stat(helper);
		if (info.uid === 0 && (info.mode & 0o4777) === 0o4755) {
			const local = resolve(dirname(electron), "chrome-sandbox");
			const current = await stat(local);
			if (current.uid !== 0 || (current.mode & 0o4777) !== 0o4755) {
				const pending = local + ".lyra-" + process.pid;
				await symlink(helper, pending);
				await rename(pending, local);
			}
		}
	} catch {}
}
const port =
	process.env.LYRA_DEV_PORT ||
	(await new Promise((resolve, reject) => {
		const server = createServer();
		server.once("error", reject);
		server.listen(0, "127.0.0.1", () => {
			const port = server.address().port;
			server.close(() => resolve(port));
		});
	}));
env.LYRA_DEV_URL = `http://127.0.0.1:${port}`;
const vite = spawn(
	"pnpm",
	[
		"exec",
		"vp",
		"dev",
		"--host",
		"127.0.0.1",
		"--port",
		String(port),
		"--strictPort",
	],
	{
		detached: process.platform !== "win32",
		stdio: "inherit",
		shell: process.platform === "win32",
		env,
	},
);
let app,
	stopping = false;
const stop = () => {
	if (stopping) return;
	stopping = true;
	app?.kill();
	try {
		if (process.platform !== "win32") process.kill(-vite.pid, "SIGTERM");
		else vite.kill();
	} catch {}
};
process.once("SIGINT", stop);
process.once("SIGTERM", stop);
vite.once("error", (e) => {
	console.error(e);
	stop();
	process.exitCode = 1;
});
vite.once("exit", (code) => {
	if (!stopping) {
		stop();
		process.exitCode = code || 1;
	}
});
try {
	for (let attempt = 0; attempt < 60 && !stopping; attempt++) {
		try {
			const response = await fetch(env.LYRA_DEV_URL);
			if (response.ok) break;
		} catch {}
		if (attempt === 59) throw Error("Desktop renderer did not start");
		await new Promise((r) => setTimeout(r, 500));
	}
	if (!stopping) {
		app = spawn(
			electron,
			[
				...(env.LYRA_DEV_NO_SANDBOX === "1" ? ["--no-sandbox"] : []),
				...(env.LYRA_DEV_DEBUG_PORT
					? [`--remote-debugging-port=${env.LYRA_DEV_DEBUG_PORT}`]
					: []),
				".",
			],
			{ stdio: "inherit", env },
		);
		app.once("error", (e) => {
			console.error(e);
			stop();
			process.exitCode = 1;
		});
		app.once("exit", (code, signal) => {
			stop();
			process.exitCode = code ?? (signal ? 1 : 0);
		});
	}
} catch (e) {
	stop();
	throw e;
}
