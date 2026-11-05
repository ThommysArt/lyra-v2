import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";
const require = createRequire(import.meta.url);
const result = spawnSync(
	process.execPath,
	[
		require.resolve("electron-builder/out/cli/cli.js"),
		"--publish",
		"never",
		...process.argv.slice(2),
	],
	{
		stdio: "inherit",
		env: { ELECTRON_BUILDER_COMPRESSION_LEVEL: "3", ...process.env },
	},
);
if (result.error) throw result.error;
if (result.status !== 0) process.exit(result.status || 1);
if (process.platform === "linux") await import("./package-deb.mjs");
const { readFile, readdir, writeFile, stat } = await import("node:fs/promises");
const { createReadStream } = await import("node:fs");
const { createHash } = await import("node:crypto");
const { resolve, join } = await import("node:path");
const metadata = JSON.parse(await readFile("package.json", "utf8"));
const label = metadata.lyraRelease?.label;
if (!label) throw new Error("Run pnpm release:prepare before packaging");
const directory = resolve("release");
const artifacts = [];
for (const name of await readdir(directory)) {
	if (
		!name.startsWith(`Lyra-${label}-`) ||
		!/\.(AppImage|deb|exe|tar\.gz)$/.test(name)
	)
		continue;
	const path = join(directory, name);
	const hash = createHash("sha256");
	for await (const block of createReadStream(path)) hash.update(block);
	artifacts.push({
		name,
		sha256: hash.digest("hex"),
		bytes: (await stat(path)).size,
		platform: process.platform === "win32" ? "windows" : process.platform,
	});
}
if (!artifacts.length)
	throw new Error("No release artifacts found after packaging");
await writeFile(
	join(directory, "build-info.json"),
	JSON.stringify({ label, artifacts }, null, 2) + "\n",
);
const collected = spawnSync(
	process.execPath,
	[
		resolve("../../scripts/release.mjs"),
		"collect",
		process.platform === "win32" ? "windows" : process.platform,
		"--from-build",
	],
	{ stdio: "inherit" },
);
if (collected.status !== 0) process.exit(collected.status || 1);
