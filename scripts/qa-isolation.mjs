import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
export async function ensureQaDisplay(url) {
	if (
		process.platform !== "linux" ||
		process.env.LYRA_QA_ISOLATED_DISPLAY === "1"
	)
		return;
	const child = spawn(
		process.execPath,
		[
			resolve("scripts/with-qa-display.mjs"),
			process.execPath,
			fileURLToPath(url),
			...process.argv.slice(2),
		],
		{ stdio: "inherit", env: process.env },
	);
	const code = await new Promise((resolve, reject) => {
		child.once("error", reject);
		child.once("exit", (code) => resolve(code ?? 1));
	});
	process.exit(code);
}
