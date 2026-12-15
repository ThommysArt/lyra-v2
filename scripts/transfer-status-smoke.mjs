import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EngineProcess, pair, until } from "./engine-process.mjs";

// Exercise Android's background view with actual paired engines, including the
// distinction between ongoing work and explicitly watched cleanup records.
const root = await mkdtemp(join(tmpdir(), "lyra-background-"));
const engine = (name) =>
	new EngineProcess({
		root: join(root, name),
		downloads: join(root, name, "downloads"),
		platform: "android",
		binary: process.env.LYRA_ENGINE_BINARY,
	});
const a = engine("a"),
	b = engine("b");
try {
	await pair(a, b);
	const path = join(root, "example.docx");
	await writeFile(path, "example");
	const { id } = await a.command({
		action: "send",
		peerId: b.initial.device.id,
		path,
	});
	const status = async (engine, watchTransfers = []) => {
		const { transfers } = await engine.command({
			action: "backgroundSnapshot",
			watchTransfers,
		});
		return transfers.find((t) => t.id === id)?.state;
	};
	await until(
		() => status(b),
		(state) => state === "offered",
	);
	assert.equal(await status(a), "offering");
	await a.command({ action: "cancel", id });
	await until(
		() => status(b),
		(state) => !state,
	);
	assert.equal(await status(a), undefined);
	assert.equal(await status(a, [id]), "cancelled");
	console.log(
		"Android transfer offers, cancellation and watched cleanup passed",
	);
} finally {
	a.stop();
	b.stop();
	await rm(root, { recursive: true, force: true });
}
