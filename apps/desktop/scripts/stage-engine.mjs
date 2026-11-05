import { mkdir, copyFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
const root = fileURLToPath(new URL("../../../", import.meta.url));
const name = process.platform === "win32" ? "lyra-engine.exe" : "lyra-engine";
await mkdir(new URL("../engine/", import.meta.url), { recursive: true });
await copyFile(
	`${root}/target/release/${name}`,
	new URL(`../engine/${name}`, import.meta.url),
);
