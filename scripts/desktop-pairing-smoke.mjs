// Two real desktop engines and renderers, each with an isolated temporary profile.
// No real user profile, trust store or running installation is touched.
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { _electron as electron, expect } from "@playwright/test";
const apps = [];
const report = {
	passed: false,
	environment:
		"Two isolated Electron desktops on the same Linux host, real TLS engines; not a cross-machine network test",
};
const snapshot = (page) =>
	page.evaluate(() => window.lyra.command({ action: "snapshot" }));
const command = (page, value) =>
	page.evaluate((value) => window.lyra.command(value), value);
try {
	for (let i = 0; i < 2; i++) {
		const profile = await mkdtemp(join(tmpdir(), "lyra-pairing-"));
		const env = {
			...process.env,
			LYRA_TEST_DATA_DIR: profile,
			XDG_CONFIG_HOME: profile,
			LYRA_LISTEN_PORT: "0",
		};
		delete env.ELECTRON_RUN_AS_NODE;
		const app = await electron.launch({
			executablePath: resolve(
				"apps/desktop/node_modules/electron/dist/electron",
			),
			args: ["--no-sandbox", "apps/desktop"],
			env,
			timeout: 90000,
		});
		apps.push(app);
	}
	const [a, b] = await Promise.all(apps.map((app) => app.firstWindow()));
	for (const page of [a, b])
		await expect(
			page.getByRole("heading", { name: "Devices", exact: true }),
		).toBeVisible({ timeout: 90000 });
	const [sa, sb] = await Promise.all([snapshot(a), snapshot(b)]);
	assert.notEqual(sa.device.id, sb.device.id);
	assert.notEqual(sa.device.platform, "android");
	assert.notEqual(sb.device.platform, "android");
	// Observe real multicast resolution and pinned TLS reachability on this host.
	try {
		await expect
			.poll(
				async () => {
					const [x, y] = await Promise.all([snapshot(a), snapshot(b)]);
					return (
						x.nearby.some((d) => d.id === sb.device.id) &&
						y.nearby.some((d) => d.id === sa.device.id)
					);
				},
				{ timeout: 25000 },
			)
			.toBe(true);
		report.discovery =
			"Both desktops discovered each other via mDNS and pinned TLS probes on this host";
	} catch {
		report.discovery =
			"Mutual mDNS discovery was not observed within 25 seconds; this does not establish isolation between physical desktops";
	}
	await a.getByRole("button", { name: "Add device", exact: true }).click();
	const dialog = a.getByRole("dialog", { name: "Pair a device" });
	const input = dialog.getByRole("textbox", {
		name: "Other device pairing link",
	});
	await input.fill("abcd 1234 ef56");
	await dialog.getByRole("button", { name: "Connect", exact: true }).click();
	await expect(dialog.getByRole("alert")).toContainText(
		"verification code cannot locate a device",
	);
	assert.equal((await snapshot(b)).pairings.length, 0);
	await input.fill("lyra://pair/invalid");
	await dialog.getByRole("button", { name: "Connect", exact: true }).click();
	await expect(dialog.getByRole("alert")).toContainText(
		"Check that both devices",
	);
	await expect(dialog).toBeVisible();
	if (report.discovery.startsWith("Both")) {
		await dialog
			.locator(`[data-device-id="${sb.device.id}"]`)
			.getByRole("button", { name: "Request access" })
			.click();
	} else {
		// Exercise the same engine request/approval path if this host cannot multicast.
		await a.getByRole("button", { name: "Close pairing" }).click();
		await command(a, { action: "pair", device: sb.device });
	}
	await expect(
		b.getByRole("button", { name: "Codes match · Pair", exact: true }),
	).toBeVisible();
	let pending = await snapshot(b);
	assert.equal(
		pending.peers.length,
		0,
		"Nearby request must not grant trust before approval",
	);
	const request = pending.pairings.find((p) => p.device.id === sa.device.id);
	const outbound = (await snapshot(a)).pairings.find(
		(p) => p.device.id === sb.device.id,
	);
	assert.equal(request.code, outbound.code);
	assert.equal(request.approved, false);
	await b.getByRole("button", { name: "Cancel", exact: true }).click();
	await expect(
		b.getByRole("button", { name: "Codes match · Pair", exact: true }),
	).toHaveCount(0);
	await expect.poll(async () => (await snapshot(a)).pairings.length).toBe(0);
	assert.equal((await snapshot(a)).peers.length, 0);
	await command(a, { action: "pair", device: sb.device });
	await b
		.getByRole("button", { name: "Codes match · Pair", exact: true })
		.click();
	for (const [page, id] of [
		[a, sb.device.id],
		[b, sa.device.id],
	])
		await expect
			.poll(
				async () =>
					(await snapshot(page)).peers.some(
						(p) => p.device.id === id && p.confirmed,
					),
				{ timeout: 20000 },
			)
			.toBe(true);
	report.nearbyApprovalAndRejection = true;
	await a.getByRole("button", { name: "Settings", exact: true }).click();
	const automatic = a.getByRole("switch", {
		name: `Automatically approve screen sharing for ${sb.device.name}`,
		exact: true,
	});
	await expect(automatic).not.toBeChecked();
	await automatic.click();
	await expect(automatic).toBeChecked();
	await a.reload();
	await a.getByRole("button", { name: "Settings", exact: true }).click();
	await expect(automatic).toBeChecked();
	await automatic.click();
	await expect(automatic).not.toBeChecked();
	await a.getByRole("button", { name: "Devices", exact: true }).click();
	report.screenApprovalPersistence = true;
	await command(a, { action: "unpair", peerId: sb.device.id });
	await expect.poll(async () => (await snapshot(b)).peers.length).toBe(0);
	// Manual invite pairing does not depend on discovery. Uses the QR token's existing consent semantics.
	await a.getByRole("button", { name: "Add device", exact: true }).click();
	await b.getByRole("button", { name: "Add device", exact: true }).click();
	const remoteLink = await b
		.getByRole("textbox", { name: "This device pairing link" })
		.inputValue();
	assert.equal(remoteLink, (await snapshot(b)).invite);
	// A forged QR authorization must not be accepted.
	const forged = JSON.parse(
		Buffer.from(
			remoteLink.slice("lyra://pair/".length),
			"base64url",
		).toString(),
	);
	forged.pairToken = "invalid-token";
	await input.fill(
		`lyra://pair/${Buffer.from(JSON.stringify(forged)).toString("base64url")}`,
	);
	await dialog.getByRole("button", { name: "Connect", exact: true }).click();
	await expect(dialog.getByRole("alert")).toBeVisible();
	assert.equal((await snapshot(b)).peers.length, 0);
	await input.fill(`  ${remoteLink}  `);
	await dialog.getByRole("button", { name: "Connect", exact: true }).click();
	await expect(dialog).not.toBeVisible();
	for (const [page, id] of [
		[a, sb.device.id],
		[b, sa.device.id],
	])
		await expect
			.poll(
				async () =>
					(await snapshot(page)).peers.some(
						(p) => p.device.id === id && p.confirmed,
					),
				{ timeout: 20000 },
			)
			.toBe(true);
	report.manualInviteAndForgedTokenRejection = true;
	report.passed = true;
} catch (e) {
	report.error = e.stack;
	process.exitCode = 1;
} finally {
	for (const app of apps) await app.close();
	await mkdir("artifacts", { recursive: true });
	await writeFile(
		"artifacts/desktop-pairing-smoke.json",
		JSON.stringify(report, null, 2),
	);
	console.log(JSON.stringify(report, null, 2));
}
