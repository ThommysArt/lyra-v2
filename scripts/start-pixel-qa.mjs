import { ensureQaDisplay } from "./qa-isolation.mjs";
await ensureQaDisplay(import.meta.url);
import { _electron as electron } from "@playwright/test";
import { resolve, join } from "node:path";
import { homedir } from "node:os";
import { access } from "node:fs/promises";
if (process.env.LYRA_QA_ISOLATED_DISPLAY !== "1")
	throw Error("Physical desktop QA requires the isolated Linux display");
const media = process.env.LYRA_QA_MEDIA_FILE
	? resolve(process.env.LYRA_QA_MEDIA_FILE)
	: undefined;
if (media) await access(media);
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
const app = await electron.launch({
	executablePath: join(homedir(), ".local/bin/lyra"),
	args: [
		"--remote-debugging-port=9332",
		"--ozone-platform=x11",
		"--mute-audio",
	],
	env,
	timeout: 90000,
});
console.log(
	await app.evaluate(({ app, dialog }, media) => {
		if (media)
			dialog.showOpenDialog = async () => ({
				canceled: false,
				filePaths: [media],
			});
		return {
			pid: process.pid,
			version: app.getVersion(),
			display: process.env.DISPLAY,
			inspectorPort: new URL(process.getBuiltinModule("inspector").url()).port,
		};
	}, media),
);
const keepAlive = setInterval(() => {}, 10000);
app.on("close", () => clearInterval(keepAlive));
let stopping = false;
async function stop() {
	if (stopping) return;
	stopping = true;
	clearInterval(keepAlive);
	await app.close();
}
process.once("SIGINT", () => void stop());
process.once("SIGTERM", () => void stop());
