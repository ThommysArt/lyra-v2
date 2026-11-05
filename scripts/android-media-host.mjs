import { _electron as electron, expect } from "@playwright/test";
import { mkdtemp, writeFile, readFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
const serial = process.env.ANDROID_SERIAL;
if (!serial)
	throw new Error("Open emulator in Device panel and set ANDROID_SERIAL");
const adb =
	process.env.ADB ||
	`${process.env.ANDROID_HOME || process.env.HOME + "/Android/Sdk"}/platform-tools/adb`;
const env = {
	...process.env,
	LYRA_TEST_DATA_DIR: await mkdtemp(join(tmpdir(), "lyra-media-ui-")),
	LYRA_LISTEN_PORT: "0",
};
delete env.ELECTRON_RUN_AS_NODE;
const app = await electron.launch({
	executablePath: resolve("apps/desktop/node_modules/electron/dist/electron"),
	args: ["--no-sandbox", "apps/desktop"],
	env,
	timeout: 90000,
});
const page = await app.firstWindow();
await expect(
	page.getByRole("heading", { name: "Devices", exact: true }),
).toBeVisible({ timeout: 90000 });
const snapshot = await page.evaluate(() =>
	window.lyra.command({ action: "snapshot" }),
);
const device = {
	...snapshot.device,
	name: "Desktop QA",
	address: snapshot.device.address.replace(/\/\/[^:]+:/, "//10.0.2.2:"),
};
const invite =
	"lyra://pair/" + Buffer.from(JSON.stringify(device)).toString("base64url");
const statusPath = "/tmp/lyra-media-ui.json",
	controlPath = "/tmp/lyra-media-control.json";
execFileSync(adb, ["-s", serial, "forward", "tcp:53331", "tcp:53328"]);
await writeFile(controlPath, JSON.stringify({ action: "idle" }));
await writeFile(statusPath, JSON.stringify({ invite, phase: "waiting-pair" }));
console.log("Host ready", statusPath);
let done = false,
	last = "",
	lastVideo = "",
	peerId;
const seen = new Set();
try {
	while (!done) {
		const state = await page.evaluate(() =>
			window.lyra.command({ action: "snapshot" }),
		);
		for (const pairing of state.pairings.filter(
			(p) => !p.outbound && !p.approved,
		)) {
			await page.evaluate(
				({ id, peerId }) =>
					window.lyra.command({
						action: "setPeerAddress",
						peerId,
						address: "https://127.0.0.1:53331",
					}),
				{ id: pairing.id, peerId: pairing.device.id },
			);
			await page.evaluate(
				(id) => window.lyra.command({ action: "approvePair", id }),
				pairing.id,
			);
		}
		peerId = state.peers.find((p) => p.confirmed)?.device.id;
		if (peerId && !seen.has(peerId)) {
			seen.add(peerId);
			await writeFile(
				statusPath,
				JSON.stringify({ invite, phase: "paired", peerId }),
			);
		}
		if (
			await page
				.getByRole("button", { name: "Allow", exact: true })
				.isVisible()
				.catch(() => false)
		)
			await page.getByRole("button", { name: "Allow", exact: true }).click();
		for (const popup of page
			.context()
			.pages()
			.filter((p) => p.url().includes("viewer=1"))) {
			const video = await popup
				.evaluate(() => {
					const v = document.querySelector("video");
					return v
						? {
								width: v.videoWidth,
								height: v.videoHeight,
								readyState: v.readyState,
							}
						: null;
				})
				.catch(() => null);
			if (video?.width && JSON.stringify(video) !== lastVideo) {
				lastVideo = JSON.stringify(video);
				await mkdir("artifacts", { recursive: true });
				await popup.screenshot({ path: "artifacts/android-sender-viewer.png" });
				await writeFile(
					statusPath,
					JSON.stringify({ invite, phase: "receiving", video }),
				);
				console.log("Received phone screen", video);
			}
		}
		const command = JSON.parse(await readFile(controlPath, "utf8"));
		const token = JSON.stringify(command);
		if (token !== last) {
			last = token;
			if (command.action === "exit") {
				done = true;
				continue;
			}
			if (command.action === "stop") {
				const stop = page.getByRole("button", { name: "Stop", exact: true });
				if (await stop.isVisible()) await stop.click();
				lastVideo = "";
				await writeFile(
					statusPath,
					JSON.stringify({ invite, phase: "paired" }),
				);
			}
			if (command.action === "share") {
				await page.evaluate(() => {
					navigator.mediaDevices.getDisplayMedia = async () => {
						const canvas = document.createElement("canvas");
						canvas.width = 1280;
						canvas.height = 720;
						const c = canvas.getContext("2d");
						let count = 0;
						const timer = setInterval(() => {
							c.fillStyle = "#eeeeee";
							c.fillRect(0, 0, 1280, 720);
							c.fillStyle = "#151515";
							c.font = "52px sans-serif";
							c.fillText("Lyra desktop screen", 60, 100);
							c.font = "38px monospace";
							c.fillText(`Frame ${++count}`, 60, 180);
							c.fillRect((count * 4) % 1180, 350, 100, 100);
						}, 50);
						const stream = canvas.captureStream(20);
						stream
							.getTracks()[0]
							.addEventListener("ended", () => clearInterval(timer));
						return stream;
					};
				});
				await page
					.getByRole("button", { name: "Share screen", exact: true })
					.first()
					.click();
				await writeFile(
					statusPath,
					JSON.stringify({ invite, phase: "sharing-request" }),
				);
			}
		}
		await new Promise((r) => setTimeout(r, 500));
	}
} finally {
	await app.close();
	execFileSync(adb, ["-s", serial, "forward", "--remove", "tcp:53331"]);
}
