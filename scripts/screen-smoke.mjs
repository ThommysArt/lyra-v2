import { _electron as electron, expect } from "@playwright/test";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
const root = await mkdtemp(join(tmpdir(), "lyra-screen-"));
const apps = [];
const report = {
	passed: false,
	errors: [],
	environment:
		"Two real Electron instances and native TLS signaling on Ubuntu; synthetic canvas capture, not OS capture or hardware latency",
};
async function launch(name) {
	const env = {
		...process.env,
		LYRA_TEST_DATA_DIR: join(root, name),
		LYRA_LISTEN_PORT: "0",
	};
	delete env.ELECTRON_RUN_AS_NODE;
	const app = await electron.launch({
		executablePath: resolve("apps/desktop/node_modules/electron/dist/electron"),
		args: ["--no-sandbox", "apps/desktop"],
		env,
		timeout: 30000,
	});
	apps.push(app);
	app.on("window", (page) => {
		page.on("pageerror", (e) => report.errors.push(e.message));
		page.on("console", (m) => {
			if (m.type() === "error") report.errors.push(m.text());
		});
	});
	const page = await app.firstWindow();
	await expect(
		page.getByRole("heading", { name: "Devices", exact: true }),
	).toBeVisible({
		timeout: 30000,
	});
	return page;
}
try {
	const a = await launch("a"),
		b = await launch("b");
	const bState = await b.evaluate(() =>
		window.lyra.command({ action: "snapshot" }),
	);
	await a.evaluate(
		(device) => window.lyra.command({ action: "pair", device }),
		bState.device,
	);
	await expect(
		b.getByRole("button", { name: "Codes match · Pair" }),
	).toBeVisible();
	await b.getByRole("button", { name: "Codes match · Pair" }).click();
	await expect(
		a.getByRole("button", { name: "Share screen", exact: true }),
	).toBeEnabled({ timeout: 30000 });
	async function media(sender, receiver) {
		await sender.evaluate(() => {
			navigator.mediaDevices.getDisplayMedia = async () => {
				const canvas = document.createElement("canvas");
				canvas.width = 640;
				canvas.height = 360;
				const ctx = canvas.getContext("2d");
				let frame = 0;
				const timer = setInterval(() => {
					ctx.fillStyle = frame++ % 2 ? "#bddb91" : "#7291da";
					ctx.fillRect(0, 0, 640, 360);
					ctx.fillStyle = "black";
					ctx.font = "40px sans-serif";
					ctx.fillText(`Lyra ${frame}`, 30, 90);
				}, 60);
				window.__captureCanvas = canvas;
				const stream = canvas.captureStream(15);
				stream
					.getTracks()[0]
					.addEventListener("ended", () => clearInterval(timer));
				return stream;
			};
		});
		await sender
			.getByRole("button", { name: "Share screen", exact: true })
			.click();
		await sender.getByRole("button", {name:"Share via Wi-Fi / network", exact:true}).click();
		await expect(
			receiver.getByRole("button", { name: "Allow", exact: true }),
		).toBeVisible({ timeout: 15000 });
		await receiver.getByRole("button", { name: "Allow", exact: true }).click();
		await expect
			.poll(
				() =>
					receiver
						.context()
						.pages()
						.filter((p) => p.url().includes("viewer=1")).length,
				{ timeout: 30000 },
			)
			.toBeGreaterThan(0);
		const popup = receiver
			.context()
			.pages()
			.find((p) => p.url().includes("viewer=1"));
		await expect
			.poll(
				() =>
					popup.evaluate(
						() => document.querySelector("video")?.videoWidth || 0,
					),
				{ timeout: 30000 },
			)
			.toBeGreaterThan(0);
		const size = await popup.evaluate(() => {
			const v = document.querySelector("video");
			return {
				width: v.videoWidth,
				height: v.videoHeight,
				readyState: v.readyState,
			};
		});
		// Rotate the source without changing the authenticated screen session.
		await sender.evaluate(() => {
			window.__captureCanvas.width = 360;
			window.__captureCanvas.height = 640;
		});
		await expect
			.poll(
				() =>
					popup.evaluate(
						() => document.querySelector("video")?.videoHeight || 0,
					),
				{ timeout: 20000 },
			)
			.toBe(640);
		await expect
			.poll(() => popup.evaluate(() => innerHeight > innerWidth), {
				timeout: 15000,
			})
			.toBe(true);
		size.orientationResize = true;
		await sender.getByRole("button", { name: "Stop", exact: true }).click();
		await expect.poll(() => popup.isClosed(), { timeout: 15000 }).toBe(true);
		return size;
	}
	report.aToB = await media(a, b);
	report.bToA = await media(b, a);
	report.passed = true;
} catch (e) {
	report.error = e.stack;
	report.states = await Promise.all(
		apps.map(async (app) => {
			const p = await app.firstWindow();
			return {
				body: await p.locator("body").innerText(),
				pages: await Promise.all(
					p
						.context()
						.pages()
						.map(async (pg) => ({
							url: pg.url(),
							body: await pg
								.locator("body")
								.innerText()
								.catch(() => "closed"),
						})),
				),
				events: await p.evaluate(async () => {
					const s = await window.lyra.command({ action: "snapshot" });
					return s.events
						.filter((e) => e.kind === "signal")
						.map((e) => ({
							type: e.data.message.type,
							sdpKeys: Object.keys(e.data.message.sdp ?? {}),
							hasCandidate: !!e.data.message.candidate,
						}));
				}),
			};
		}),
	);
	process.exitCode = 1;
} finally {
	await mkdir("artifacts", { recursive: true });
	await writeFile(
		"artifacts/screen-smoke.json",
		JSON.stringify(report, null, 2),
	);
	for (const app of apps) await app.close();
}
console.log(report);
