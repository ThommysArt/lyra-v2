import { readFile, writeFile, mkdir, readdir, cp, rm } from "node:fs/promises";
import { createHash } from "node:crypto";
import { zstdDecompressSync } from "node:zlib";
import { spawnSync } from "node:child_process";
import { resolve, join, basename } from "node:path";
const root = resolve(import.meta.dirname, ".."),
	cache = join(root, ".cache/windows-gstreamer");
const output = resolve(
	process.argv[2] || join(root, "artifacts/windows-engine/gstreamer"),
);
const lock = JSON.parse(
	await readFile(join(root, "scripts/windows-gstreamer-lock.json"), "utf8"),
);
await mkdir(cache, { recursive: true });
const owners = new Map();
async function download(url, hash) {
	const file = join(cache, basename(new URL(url).pathname));
	let data = await readFile(file).catch(() => null);
	if (!data) {
		const response = await fetch(url);
		if (!response.ok) throw Error("Download failed: " + url);
		data = Buffer.from(await response.arrayBuffer());
		await writeFile(file, data);
	}
	if (createHash("sha256").update(data).digest("hex") !== hash)
		throw Error("Checksum mismatch: " + url);
	return { file, data };
}
for (const pkg of lock) {
	const { file, data } = await download(pkg.url, pkg.sha256),
		unpacked = zstdDecompressSync(data);
	for (let at = 0; at + 512 <= unpacked.length; ) {
		const h = unpacked.subarray(at, at + 512),
			name = h.subarray(0, 100).toString().split("\0")[0],
			size = parseInt(
				h.subarray(124, 136).toString().replace(/\0/g, "").trim() || "0",
				8,
			);
		if (name) owners.set(name, pkg.name);
		at += 512 + Math.ceil(size / 512) * 512;
	}
	const tar = file + ".tar";
	await writeFile(tar, unpacked);
	const result = spawnSync("tar", ["-xf", tar, "-C", cache], {
		stdio: "inherit",
	});
	await rm(tar);
	if (result.status !== 0) throw Error("Extraction failed: " + pkg.name);
}
await rm(output, { recursive: true, force: true });
await mkdir(output, { recursive: true });
const sourceRoot = join(cache, "ucrt64"),
	chosen = new Set(),
	used = new Set();
const binFiles = new Map(
	(await readdir(join(sourceRoot, "bin"))).map((f) => [
		f.toLowerCase(),
		"bin/" + f,
	]),
);
function imports(data) {
	const pe = data.readUInt32LE(60),
		opt = pe + 24,
		count = data.readUInt16LE(pe + 6),
		sections = opt + data.readUInt16LE(pe + 20),
		dir = opt + (data.readUInt16LE(opt) === 0x20b ? 112 : 96);
	const offset = (rva) => {
		for (let i = 0; i < count; i++) {
			const o = sections + i * 40,
				v = data.readUInt32LE(o + 12);
			if (
				rva >= v &&
				rva < v + Math.max(data.readUInt32LE(o + 8), data.readUInt32LE(o + 16))
			)
				return data.readUInt32LE(o + 20) + rva - v;
		}
		throw Error("Invalid PE RVA");
	};
	const rva = data.readUInt32LE(dir + 8);
	if (!rva) return [];
	let at = offset(rva),
		names = [];
	while (data.readUInt32LE(at) || data.readUInt32LE(at + 12)) {
		const name = offset(data.readUInt32LE(at + 12));
		names.push(
			data.subarray(name, data.indexOf(0, name)).toString().toLowerCase(),
		);
		at += 20;
	}
	return names;
}
async function include(file) {
	if (chosen.has(file)) return;
	chosen.add(file);
	const owner = owners.get("ucrt64/" + file);
	if (!owner) throw Error("Unknown runtime provenance: " + file);
	used.add(owner);
	const data = await readFile(join(sourceRoot, file));
	for (const dll of imports(data)) {
		const local = binFiles.get(dll);
		if (local) await include(local);
	}
	await mkdir(resolve(output, file, ".."), { recursive: true });
	await cp(join(sourceRoot, file), join(output, file));
}
for (const file of [
	"bin/gst-launch-1.0.exe",
	"bin/gst-inspect-1.0.exe",
	"libexec/gstreamer-1.0/gst-plugin-scanner.exe",
	...[
		"coreelements",
		"d3d11",
		"videoconvertscale",
		"videorate",
		"x264",
		"videoparsersbad",
		"rtp",
		"rtponvif",
		"tcp",
	].map((n) => "lib/gstreamer-1.0/libgst" + n + ".dll"),
])
	await include(file);
await writeFile(
	join(cache, "selected-packages.json"),
	JSON.stringify([...used], null, 2),
);
console.log("Selected runtime packages:", used.size, "PE files:", chosen.size);
await cp(join(cache, "ucrt64/share/licenses"), join(output, "share/licenses"), {
	recursive: true,
});
for (const pkg of lock.filter((p) => used.has(p.name))) {
	if (!pkg.sourceUrl || !pkg.sourceSha256)
		throw Error("Missing corresponding source metadata: " + pkg.name);
	const { file } = await download(pkg.sourceUrl, pkg.sourceSha256);
	await mkdir(join(output, "sources"), { recursive: true });
	await cp(file, join(output, "sources", basename(file)));
}
await writeFile(
	join(output, "runtime-packages.json"),
	JSON.stringify(
		lock.filter((p) => used.has(p.name)),
		null,
		2,
	) + "\n",
);
await writeFile(
	join(output, "NOTICE.txt"),
	"Windows capture runtime from MSYS2 UCRT64. Exact binary/source package URLs, SHA-256 checksums and licenses: runtime-packages.json. Matching source archives and build recipes: sources/. License texts: share/licenses/. Runtime components remain independently replaceable.\n",
);
console.log("Staged checksum-verified Windows capture runtime.");
