const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { protectKey } = require("./protection.cjs");
const storage = {
	isEncryptionAvailable: () => true,
	getSelectedStorageBackend: () => "gnome_libsecret",
	encryptString: (key) => Buffer.from("encrypted:" + key),
	decryptString: (buffer) => buffer.toString().slice(10),
};
test("identity protection persists and reloads the original key", () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lyra-key-"));
	try {
		const first = protectKey(dir, storage, "linux");
		assert.equal(Buffer.from(first, "base64").length, 32);
		assert.equal(protectKey(dir, storage, "linux"), first);
		assert.equal(
			fs.statSync(path.join(dir, "protection.key")).mode & 0o777,
			0o600,
		);
	} finally {
		fs.rmSync(dir, { recursive: true, force: true });
	}
});
test("a changed or locked keyring cannot replace a saved identity key", () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lyra-key-"));
	try {
		const file = path.join(dir, "protection.key");
		fs.writeFileSync(file, "existing-ciphertext");
		assert.throws(
			() =>
				protectKey(
					dir,
					{
						...storage,
						decryptString() {
							throw Error("wrong keyring");
						},
					},
					"linux",
				),
			/original login keyring/,
		);
		assert.equal(fs.readFileSync(file, "utf8"), "existing-ciphertext");
		assert.throws(
			() =>
				protectKey(
					dir,
					{ ...storage, isEncryptionAvailable: () => false },
					"linux",
				),
			/Unlock/,
		);
		assert.equal(fs.readFileSync(file, "utf8"), "existing-ciphertext");
	} finally {
		fs.rmSync(dir, { recursive: true, force: true });
	}
});
