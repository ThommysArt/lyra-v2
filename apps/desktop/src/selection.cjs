const fs = require("node:fs/promises");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { createWriteStream } = require("node:fs");
const { pipeline } = require("node:stream/promises");
const { ZipFile } = require("yazl");
const TEXT_LIMIT = 256 * 1024;
function textBytes(value) {
	if (typeof value !== "string" || !value.length)
		throw new Error("Enter some text first");
	const bytes = Buffer.from(value, "utf8");
	if (bytes.length > TEXT_LIMIT) throw new Error("Text is larger than 256 KB");
	return bytes;
}
function safeName(name) {
	if (!name || name === "." || name === ".." || /[\\/\0]/.test(name))
		throw new Error("Unsupported file name in folder");
	return name;
}
function selectionStore(root) {
	async function allocate(extension) {
		await fs.mkdir(root, { recursive: true, mode: 0o700 });
		return path.join(root, randomUUID() + extension);
	}
	async function file(source, kind = "file") {
		const stat = await fs.stat(source);
		if (!stat.isFile()) throw new Error("Select a regular file");
		return { path: source, name: path.basename(source), size: stat.size, kind };
	}
	async function text(value) {
		const bytes = textBytes(value);
		const dest = await allocate(".txt");
		await fs.writeFile(dest, bytes, { mode: 0o600, flag: "wx" });
		return {
			path: dest,
			name: `Text-${Date.now()}.txt`,
			size: bytes.length,
			kind: "text",
		};
	}
	async function image(bytes) {
		const dest = await allocate(".png");
		await fs.writeFile(dest, bytes, { mode: 0o600, flag: "wx" });
		return {
			...(await file(dest, "media")),
			name: `Clipboard-${Date.now()}.png`,
		};
	}
	async function folder(source, batch) {
		if (!batch && !(await fs.lstat(source)).isDirectory())
			throw new Error("Select a folder");
		const dest = await allocate(".zip"),
			zip = new ZipFile();
		zip.on("error", (error) => zip.outputStream.destroy(error));
		const writing = pipeline(
			zip.outputStream,
			createWriteStream(dest, { flags: "wx", mode: 0o600 }),
		);
		writing.catch(() => {});
		try {
			async function walk(dir, prefix = "", depth = 0) {
				if (depth > 64) throw new Error("Folder is nested too deeply");
				const entries = await fs.readdir(dir, { withFileTypes: true });
				if (!entries.length && prefix) zip.addEmptyDirectory(prefix);
				for (const entry of entries) {
					const name = safeName(entry.name),
						sourceFile = path.join(dir, name),
						relative = prefix ? `${prefix}/${name}` : name;
					if (entry.isSymbolicLink()) continue;
					if (entry.isDirectory()) await walk(sourceFile, relative, depth + 1);
					else if (entry.isFile())
						zip.addFile(sourceFile, relative, { compress: false });
				}
			}
			if (batch) {
				const used = new Set();
				for (const item of batch) {
					if (!(await fs.lstat(item.path)).isFile())
						throw Error("Choose regular files to bundle.");
					const original = safeName(item.name);
					if (original.includes(":")) throw Error("Unsupported archive name");
					let name = original;
					for (let n = 2; used.has(name.toLowerCase()); n++)
						name = n + "-" + original;
					used.add(name.toLowerCase());
					zip.addFile(item.path, name, { compress: false });
				}
			} else await walk(source);
			zip.end();
			await writing;
			return {
				...(await file(dest, "folder")),
				name: safeName(path.basename(source)) + ".zip",
			};
		} catch (error) {
			zip.outputStream.destroy(error);
			await writing.catch(() => {});
			await fs.rm(dest, { force: true });
			throw error;
		}
	}
	return {
		file,
		text,
		image,
		folder,
		batch: (items) => folder("Lyra files", items),
	};
}
module.exports = { selectionStore, textBytes, TEXT_LIMIT };
