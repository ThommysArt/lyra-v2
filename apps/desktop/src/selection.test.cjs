const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const { join } = require("node:path");
const { tmpdir } = require("node:os");
const { selectionStore, textBytes } = require("./selection.cjs");
test("text is bounded by UTF-8 byte count", () => {
	assert.equal(textBytes("Hi 🪁").length, 7);
	assert.throws(() => textBytes(""));
	assert.throws(() => textBytes("🪁".repeat(65537)));
});
test("folder archive preserves nested files, empty directories, and excludes symlinks", async () => {
	const root = await fs.mkdtemp(join(tmpdir(), "lyra-selection-"));
	try {
		const source = join(root, "Photos");
		await fs.mkdir(join(source, "empty"), { recursive: true });
		await fs.mkdir(join(source, "nested"));
		await fs.writeFile(join(source, "nested", "a.txt"), "file bytes");
		await fs.writeFile(join(root, "private.txt"), "not shared");
		if (process.platform !== "win32")
			await fs.symlink(join(root, "private.txt"), join(source, "link"));
		const store = selectionStore(join(root, "staged"));
		const item = await store.folder(source);
		assert.equal(item.name, "Photos.zip");
		assert.equal(item.kind, "folder");
		const zip = await fs.readFile(item.path);
		let names = [],
			position = 0;
		while (
			(position = zip.indexOf(
				Buffer.from([0x50, 0x4b, 0x01, 0x02]),
				position,
			)) >= 0
		) {
			const length = zip.readUInt16LE(position + 28);
			names.push(
				zip.subarray(position + 46, position + 46 + length).toString(),
			);
			position += 46 + length;
		}
		assert.deepEqual(names.sort(), ["empty/", "nested/a.txt"]);
		assert(zip.includes(Buffer.from("file bytes")));
		assert(!zip.includes(Buffer.from("not shared")));
		const text = await store.text("Hello\nworld");
		assert.equal(text.kind, "text");
		assert.equal(await fs.readFile(text.path, "utf8"), "Hello\nworld");
		assert.equal(
			(await fs.stat(text.path)).mode & 0o777,
			process.platform === "win32" ? 0o666 : 0o600,
		);
	} finally {
		await fs.rm(root, { recursive: true, force: true });
	}
});
test("batch keeps both files when display names collide", async () => {
	const root = await fs.mkdtemp(join(tmpdir(), "lyra-batch-"));
	try {
		const store = selectionStore(root);
		const first = await store.text("first document");
		const second = await store.text("second document");
		const item = await store.batch([
			{ ...first, name: "file.txt" },
			{ ...second, name: "File.txt" },
		]);
		const zip = await fs.readFile(item.path);
		for (const text of [
			"file.txt",
			"2-File.txt",
			"first document",
			"second document",
		])
			assert(zip.includes(Buffer.from(text)));
		await assert.rejects(store.batch([{ ...first, name: "../outside" }]));
	} finally {
		await fs.rm(root, { recursive: true, force: true });
	}
});
