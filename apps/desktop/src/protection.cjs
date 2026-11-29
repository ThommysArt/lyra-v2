const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
function protectKey(dir, safeStorage, platform = process.platform) {
	fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
	const keyPath = path.join(dir, "protection.key");
	if (
		!safeStorage.isEncryptionAvailable() ||
		(platform === "linux" &&
			safeStorage.getSelectedStorageBackend() === "basic_text")
	)
		throw new Error(
			"Unlock your desktop keyring to protect Lyra’s identity, then restart Lyra.",
		);
	if (fs.existsSync(keyPath)) {
		try {
			return safeStorage.decryptString(fs.readFileSync(keyPath));
		} catch {
			throw new Error(
				"Lyra cannot unlock its saved identity with the current desktop keyring. Unlock the original login keyring, then restart Lyra. Your identity and pairings have been preserved.",
			);
		}
	}
	const key = crypto.randomBytes(32).toString("base64");
	fs.writeFileSync(keyPath, safeStorage.encryptString(key), { mode: 0o600 });
	return key;
}
module.exports = { protectKey };
