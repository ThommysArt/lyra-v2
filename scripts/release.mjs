import {
	readFile,
	writeFile,
	appendFile,
	mkdir,
	copyFile,
	readdir,
	stat,
} from "node:fs/promises";
import { createReadStream } from "node:fs";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { join, resolve, basename } from "node:path";
const root = fileURLToPath(new URL("../", import.meta.url));
const args = process.argv.slice(2);
const operation = args.shift() || "collect";
const json = async (path) =>
	JSON.parse(await readFile(join(root, path), "utf8"));
const save = async (path, value) =>
	writeFile(join(root, path), JSON.stringify(value, null, 2) + "\n");
const config = await json("release.json");
if (operation === "set") {
	const [channel, version] = args;
	if (
		!["dev", "preview", "prod"].includes(channel) ||
		!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version || "")
	)
		throw new Error(
			"Usage: release.mjs set <dev|preview|prod> <major.minor.patch>",
		);
	if (channel !== config.channel || version !== config.version)
		config.androidVersionCode++;
	config.channel = channel;
	config.version = version;
	await save("release.json", config);
}
if (
	!["dev", "preview", "prod"].includes(config.channel) ||
	!/^\d+\.\d+\.\d+$/.test(config.version) ||
	!Number.isSafeInteger(config.androidVersionCode)
)
	throw new Error("Invalid release.json");
const label = config.channel + config.version;
if (process.env.GITHUB_OUTPUT)
	await appendFile(
		process.env.GITHUB_OUTPUT,
		`label=${label}\nchannel=${config.channel}\nversion=${config.version}\n`,
	);
const packageVersion =
	config.channel === "prod"
		? config.version
		: `${config.version}-${config.channel}`;
if (operation === "set" || operation === "prepare") {
	const desktop = await json("apps/desktop/package.json");
	desktop.version = packageVersion;
	desktop.lyraRelease = { ...config, label };
	desktop.build.win.artifactName = `Lyra-${label}-windows-${"${arch}"}-setup.${"${ext}"}`;
	desktop.build.artifactName = `Lyra-${label}-${"${os}"}-${"${arch}"}.${"${ext}"}`;
	await save("apps/desktop/package.json", desktop);
	const app = await json("apps/native/app.json");
	app.expo.version = config.version;
	app.expo.android.versionCode = config.androidVersionCode;
	app.expo.extra = { ...app.expo.extra, lyraRelease: { ...config, label } };
	await save("apps/native/app.json", app);
	const native = await json("apps/native/package.json");
	native.version = packageVersion;
	await save("apps/native/package.json", native);
	// Keep an existing generated project in sync without deleting native build caches.
	const gradle = join(root, "apps/native/android/app/build.gradle");
	try {
		let source = await readFile(gradle, "utf8");
		source = source
			.replace(/versionCode \d+/, `versionCode ${config.androidVersionCode}`)
			.replace(/versionName "[^"]*"/, `versionName "${label}"`);
		await writeFile(gradle, source);
	} catch (e) {
		if (e.code !== "ENOENT") throw e;
	}
	console.log(
		`Prepared ${label}; Android versionCode ${config.androidVersionCode}`,
	);
	if (operation !== "prepare" || !args.includes("--collect")) process.exit(0);
}
if (!["collect", "prepare"].includes(operation))
	throw new Error("Use set, prepare, or collect");
const platform = args.find((a) => !a.startsWith("--")) || "all";
if (!["all", "android", "linux", "windows"].includes(platform))
	throw new Error("Select all, android, linux, or windows");
const digest = async (path) => {
	const hash = createHash("sha256");
	for await (const data of createReadStream(path)) hash.update(data);
	return hash.digest("hex");
};
const folder = join(root, "releases", config.channel, config.version);
await mkdir(folder, { recursive: true });
let manifest = {
	schema: 1,
	...config,
	label,
	createdAt: new Date().toISOString(),
	artifacts: [],
};
try {
	manifest = JSON.parse(await readFile(join(folder, "manifest.json"), "utf8"));
	if (manifest.label !== label) throw new Error("Release label mismatch");
} catch (e) {
	if (e.code !== "ENOENT") throw e;
}
const revision = execFileSync("git", ["rev-parse", "HEAD"], {
	cwd: root,
	encoding: "utf8",
}).trim();
const dirty = !!execFileSync("git", ["status", "--porcelain"], {
	cwd: root,
	encoding: "utf8",
}).trim();
const candidates = [];
if (platform === "all" || platform === "android") {
	const source = join(
		root,
		args.includes("--development")
			? "apps/native/android/app/build/outputs/apk/debug/app-debug.apk"
			: "apps/native/android/app/build/outputs/apk/release/app-release.apk",
	);
	try {
		await stat(source);
		const sdk =
			process.env.ANDROID_HOME || join(process.env.HOME || "", "Android/Sdk");
		const tools = await readdir(join(sdk, "build-tools"));
		tools.sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
		const badging = execFileSync(
			join(
				sdk,
				"build-tools",
				tools[0],
				process.platform === "win32" ? "aapt2.exe" : "aapt2",
			),
			["dump", "badging", source],
			{ encoding: "utf8" },
		);
		if (
			!badging.includes(`versionName='${label}'`) ||
			!badging.includes(`versionCode='${config.androidVersionCode}'`)
		)
			throw new Error(
				"Android APK metadata differs from release.json. Prepare and rebuild it before collecting.",
			);
		candidates.push({
			source,
			name: `Lyra-${label}-android-universal${args.includes("--development") ? "-development" : ""}.apk`,
			platform: "android",
		});
	} catch (e) {
		if (e.code !== "ENOENT" || platform === "android") throw e;
	}
}
if (platform !== "android") {
	const directory = join(root, "apps/desktop/release");
	let built;
	try {
		built = JSON.parse(
			await readFile(join(directory, "build-info.json"), "utf8"),
		);
	} catch (e) {
		if (e.code !== "ENOENT" || platform !== "all") throw e;
	}
	if (built) {
		if (built.label !== label)
			throw new Error(
				"Desktop build metadata differs from release.json. Rebuild before collecting.",
			);
		for (const artifact of built.artifacts) {
			if (platform !== "all" && artifact.platform !== platform) continue;
			const source = join(directory, artifact.name);
			if ((await digest(source)) !== artifact.sha256)
				throw new Error(
					`Desktop artifact changed since packaging: ${artifact.name}`,
				);
			candidates.push({
				source,
				name: artifact.name.replace(/-x86_64(?=\.)/, "-x64"),
				platform: artifact.platform,
			});
		}
	}
}
if (!candidates.length)
	throw new Error(
		"No matching built packages. Build the selected platform first.",
	);
for (const candidate of candidates) {
	const sha256 = await digest(candidate.source);
	const previous = manifest.artifacts.find((a) => a.name === candidate.name);
	if (
		previous &&
		previous.sha256 !== sha256 &&
		!args.includes("--replace") &&
		!(args.includes("--from-build") && config.channel === "dev")
	)
		throw new Error(
			`Refusing to replace ${candidate.name}. Bump the version, or pass --replace for an intentional local rebuild.`,
		);
	const destination = join(folder, candidate.name);
	await copyFile(candidate.source, destination);
	const entry = {
		name: candidate.name,
		platform: candidate.platform,
		architecture:
			candidate.name.match(
				/-(x64|arm64|universal)(?:-setup|-development)?\./,
			)?.[1] || "unknown",
		bytes: (await stat(destination)).size,
		sha256,
		sourceRevision: revision,
		workingTree: dirty ? "modified" : "clean",
		packagedAt: new Date().toISOString(),
		verification: { status: "not-recorded" },
	};
	for (const reportName of candidate.platform === "android"
		? ["android-interop.json"]
		: ["desktop-packaged-smoke.json"])
		try {
			const report = await json("artifacts/" + reportName);
			if (report.passed && report.artifactSha256 === sha256)
				entry.verification = { status: "passed", report: reportName };
		} catch {}
	manifest.artifacts = manifest.artifacts.filter((a) => a.name !== entry.name);
	manifest.artifacts.push(entry);
	console.log(candidate.name);
}
manifest.artifacts.sort((a, b) => a.name.localeCompare(b.name));
await writeFile(
	join(folder, "manifest.json"),
	JSON.stringify(manifest, null, 2) + "\n",
);
await writeFile(
	join(folder, "SHA256SUMS"),
	manifest.artifacts.map((a) => `${a.sha256}  ${a.name}`).join("\n") + "\n",
);
console.log(`Collected ${label} in ${folder}`);
