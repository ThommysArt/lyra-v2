import { spawn } from "node:child_process";
import electron from "electron";
const vite = spawn("pnpm", ["exec", "vp", "dev"], {
	stdio: "inherit",
	shell: process.platform === "win32",
});
const env = { ...process.env, LYRA_DEV_URL: "http://127.0.0.1:5174" };
delete env.ELECTRON_RUN_AS_NODE;
let app;
for (let attempt = 0; attempt < 60; attempt++) {
	try {
		await fetch(env.LYRA_DEV_URL);
		app = spawn(
			electron,
			[
				...(process.env.LYRA_DEV_NO_SANDBOX === "1" ? ["--no-sandbox"] : []),
				".",
			],
			{ stdio: "inherit", env },
		);
		break;
	} catch {
		await new Promise((r) => setTimeout(r, 500));
	}
}
if (!app) {
	vite.kill();
	throw new Error("Desktop renderer did not start");
}
app.on("exit", () => vite.kill());
process.on("SIGINT", () => {
	app.kill();
	vite.kill();
});
