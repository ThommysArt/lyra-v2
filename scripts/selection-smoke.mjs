import { _electron as electron, expect } from "@playwright/test";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { EngineProcess, until } from "./engine-process.mjs";
const root = await mkdtemp(join(tmpdir(), "lyra-content-ui-"));
const env = {
	...process.env,
	LYRA_TEST_DATA_DIR: join(root, "profile", "Lyra"),
	XDG_CONFIG_HOME: join(root, "profile"),
	LYRA_LISTEN_PORT: "0",
};
delete env.ELECTRON_RUN_AS_NODE;
const packagedExecutable = process.env.LYRA_DESKTOP_EXECUTABLE;
const app = await electron.launch({
	executablePath: resolve(
		packagedExecutable || "apps/desktop/node_modules/electron/dist/electron",
	),
	args: ["--no-sandbox", ...(packagedExecutable ? [] : ["apps/desktop"])],
	env,
	timeout: 90000,
});
const peer = new EngineProcess({
	root: join(root, "peer", "state"),
	downloads: join(root, "peer", "downloads"),
	name: "Test phone",
	binary: resolve("target/debug/lyra-engine"),
});
const report = {
	environment: "real isolated Electron UI + second native TLS engine on Ubuntu",
	cases: [],
	packaged: !!packagedExecutable,
};
try {
	const page = await app.firstWindow();
	const errors = [];
	page.on("pageerror", (e) => errors.push(e.message));
	await expect(
		page.getByRole("heading", { name: "Devices", exact: true }),
	).toBeVisible({ timeout: 90000 });
	await peer.ready;
	await peer.command({ action: "setAutoAccept", enabled: true });
	const initial = await page.evaluate(() =>
		window.lyra.command({ action: "snapshot" }),
	);
	await page.evaluate(
		(invite) => window.lyra.command({ action: "pair", invite }),
		peer.initial.invite,
	);
	await expect(
		page.getByRole("button", { name: "Choose files", exact: true }),
	).toBeVisible({ timeout: 15000 });
	const destination = page.getByRole("combobox", {
		name: "Destination device",
	});
	if (process.platform === "linux") {
		const cli = (...args) =>
			promisify(execFile)(resolve("scripts/lyra-cli"), args, {
				env,
				timeout: 30000,
			});
		const id = peer.initial.device.id;
		assert.ok((await cli("devices")).stdout.includes(id));
		const samples = ["Example report.docx", "Example copy.txt"].map((name) =>
			join(root, name),
		);
		for (const file of samples) await writeFile(file, "Generated test content");
		await assert.rejects(cli("send", "--to", "unknown", ...samples), {
			code: 3,
		});
		await assert.rejects(cli("send", "--to", id, ...samples, root), {
			code: 2,
		});
		if (packagedExecutable) {
			const actionEnv = { ...env, XDG_DATA_HOME: join(root, "data") };
			const launcher = join(root, "test launcher");
			await writeFile(
				launcher,
				'#!/bin/sh\nexec "$LYRA_DESKTOP_EXECUTABLE" --no-sandbox "$@"\n',
				{ mode: 0o755 },
			);
			await promisify(execFile)(
				"bash",
				["scripts/install-nautilus-action.sh", launcher],
				{ env: actionEnv },
			);
			await promisify(execFile)(
				join(actionEnv.XDG_DATA_HOME, "nautilus/scripts/Send with Lyra"),
				["Example report.docx", samples[1]],
				{ cwd: root, env: actionEnv, timeout: 15000 },
			);
			await expect(
				page.getByRole("button", { name: "Remove", exact: true }),
			).toHaveCount(2);
			report.cases.push(
				"Nautilus action forwards relative and absolute paths to the running app",
			);
		}
		const session = await page.context().newCDPSession(page);
		for (const type of ["dragEnter", "dragOver", "drop"]) {
			await session.send("Input.dispatchDragEvent", {
				type,
				x: 400,
				y: 350,
				data: { items: [], files: samples, dragOperationsMask: 1 },
			});
		}
		await expect(
			page.getByRole("button", { name: "Remove", exact: true }),
		).toHaveCount(2);
		assert.equal(
			(await peer.command({ action: "snapshot" })).transfers.length,
			0,
		);
		for (let index = 0; index < samples.length; index++)
			await page
				.getByRole("button", { name: "Remove", exact: true })
				.first()
				.click();
		const result = await cli("send", "--to", id, ...samples);
		assert.equal(result.stdout.match(/ complete /g)?.length, 2);
		const received = (await peer.command({ action: "snapshot" })).transfers;
		assert.equal(received.length, 2);
		for (const item of received)
			assert.equal(
				await readFile(item.destination, "utf8"),
				"Generated test content",
			);
		await peer.command({ action: "setAutoAccept", enabled: false });
		const declined = assert.rejects(cli("send", "--to", id, samples[0]), {
			code: 4,
		});
		const offer = await until(
			() => peer.command({ action: "snapshot" }),
			(s) => s.transfers.some((t) => t.state === "offered"),
		);
		await peer.command({
			action: "cancel",
			id: offer.transfers.find((t) => t.state === "offered").id,
		});
		await declined;
		await peer.command({ action: "setAutoAccept", enabled: true });
		report.cases.push(
			"Multi-file drop requires Send, CLI validates peer, transfers both files and reports rejection",
		);
	}
	await destination.click();
	await page.getByRole("option", { name: "Test phone", exact: true }).click();
	// Mock the clipboard APIs only inside this isolated Electron process, leaving the user's clipboard untouched.
	await app.evaluate(({ clipboard, nativeImage }) => {
		clipboard.readText = () => "Pasted text 🪁\nSecond line";
		clipboard.readImage = () => nativeImage.createEmpty();
		clipboard.writeText = (value) => {
			globalThis.__copied = value;
		};
	});
	await page.getByRole("button", { name: "Paste", exact: true }).click();
	await expect(page.getByRole("textbox", { name: "Text to send" })).toHaveValue(
		"Pasted text 🪁\nSecond line",
	);
	await page.getByRole("button", { name: "Send", exact: true }).click();
	const receivedText = await until(
		() => peer.command({ action: "snapshot" }),
		(s) => s.transfers.some((t) => t.kind === "text" && t.state === "complete"),
	);
	assert.equal(
		await readFile(
			receivedText.transfers.find((t) => t.kind === "text").destination,
			"utf8",
		),
		"Pasted text 🪁\nSecond line",
	);
	report.cases.push(
		"paste text -> stage -> paired TLS send -> exact received UTF-8 bytes",
	);
	const folder = join(root, "Album");
	await mkdir(join(folder, "empty"), { recursive: true });
	await writeFile(join(folder, "photo.txt"), "folder payload");
	await app.evaluate(({ dialog }, folder) => {
		dialog.showOpenDialog = async () => ({
			canceled: false,
			filePaths: [folder],
		});
	}, folder);
	await page.getByRole("button", { name: "Folder", exact: true }).click();
	await expect(page.getByText("Album.zip", { exact: false })).toBeVisible();
	await page.getByRole("button", { name: "Send", exact: true }).click();
	const folders = await until(
		() => peer.command({ action: "snapshot" }),
		(s) =>
			s.transfers.some((t) => t.kind === "folder" && t.state === "complete"),
	);
	const zip = await readFile(
		folders.transfers.find((t) => t.kind === "folder").destination,
	);
	assert(
		zip.includes(Buffer.from("photo.txt")) &&
			zip.includes(Buffer.from("folder payload")),
	);
	report.cases.push("native folder dialog -> ZIP -> paired TLS send");
	const staged = (
		await page.evaluate(() => window.lyra.command({ action: "snapshot" }))
	).transfers.find((t) => t.kind === "folder").source;
	await expect
		.poll(
			async () => {
				try {
					await readFile(staged);
					return false;
				} catch (e) {
					if (e.code === "ENOENT") return true;
					throw e;
				}
			},
			{ timeout: 15000 },
		)
		.toBe(true);
	assert.equal(
		await readFile(join(folder, "photo.txt"), "utf8"),
		"folder payload",
	);
	report.cases.push(
		"completed app-generated archives cleaned; selected source folder retained",
	);
	const picture = join(root, "Photo.png");
	await writeFile(
		picture,
		await readFile("apps/desktop/resources/icons/32x32.png"),
	);
	await app.evaluate(({ dialog }, file) => {
		dialog.showOpenDialog = async () => ({
			canceled: false,
			filePaths: [file],
		});
	}, picture);
	await page.getByRole("button", { name: "Media", exact: true }).click();
	await expect(page.getByText("Photo.png", { exact: false })).toBeVisible();
	await page.getByRole("button", { name: "Send", exact: true }).click();
	const media = await until(
		() => peer.command({ action: "snapshot" }),
		(s) =>
			s.transfers.some((t) => t.kind === "media" && t.state === "complete"),
	);
	assert.deepEqual(
		await readFile(media.transfers.find((t) => t.kind === "media").destination),
		await readFile(picture),
	);
	report.cases.push(
		"native media selection -> content metadata -> exact PNG bytes",
	);
	const incoming = join(root, "incoming.txt");
	await writeFile(incoming, "Text received from the phone");
	await page.evaluate(() =>
		window.lyra.command({ action: "setAutoAccept", enabled: true }),
	);
	await peer.command({
		action: "send",
		peerId: initial.device.id,
		path: incoming,
		name: "Message.txt",
		kind: "text",
	});
	await expect(
		page.getByRole("button", { name: "View text", exact: true }),
	).toBeVisible({ timeout: 15000 });
	await page.getByRole("button", { name: "View text", exact: true }).click();
	await expect(
		page.getByRole("textbox", { name: "Received text", exact: true }),
	).toHaveValue("Text received from the phone");
	await page.getByRole("button", { name: "Copy text", exact: true }).click();
	await expect
		.poll(() => app.evaluate(() => globalThis.__copied))
		.toBe("Text received from the phone");
	report.cases.push(
		"incoming text metadata -> in-app preview -> explicit Copy",
	);
	await page.screenshot({ path: "artifacts/dev006-content-preview.png" });
	await page.keyboard.press("Escape");
	await page.screenshot({
		path: "artifacts/dev006-content-composer.png",
		fullPage: true,
	});
	assert.deepEqual(errors, []);
	report.passed = true;
	console.log(JSON.stringify(report, null, 2));
} finally {
	peer.stop();
	await app.evaluate(({ app }) => app.quit()).catch(() => {});
	await app.close().catch(() => {});
	await rm(root, { recursive: true, force: true });
}
