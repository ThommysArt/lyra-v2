import { chromium } from "@playwright/test";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { writeFile } from "node:fs/promises";
const run = promisify(execFile),
	port = process.env.LYRA_QA_INSPECTOR_PORT,
	serial = process.env.ANDROID_SERIAL;
if (!port || !serial)
	throw Error(
		"Set LYRA_QA_INSPECTOR_PORT and explicit physical ANDROID_SERIAL",
	);
const b = await chromium.connectOverCDP("http://127.0.0.1:9332");
const p = b
	.contexts()[0]
	.pages()
	.find((p) => p.url().includes("viewer=1"));
const report = {
	passed: false,
	release: "dev0.0.13",
	device: "Pixel 6",
	transport:
		"accessory USB; Wi-Fi off; only ADB mapping is synthetic source page",
	profile: "1920-pixel long edge with permitted app audio enabled",
	source:
		"synthetic moving canvas and visible clock; silence in playback capture",
	display: "isolated Xvfb",
	samples: [],
};
async function windowAction(action) {
	const [target] = await (
		await fetch(`http://127.0.0.1:${port}/json/list`)
	).json();
	const ws = new WebSocket(target.webSocketDebuggerUrl);
	await new Promise((resolve, reject) => {
		ws.onopen = resolve;
		ws.onerror = reject;
	});
	try {
		const result = new Promise((resolve, reject) => {
			ws.onmessage = (e) => {
				const m = JSON.parse(e.data);
				if (m.id === 1) resolve(m);
			};
			ws.onerror = reject;
		});
		ws.send(
			JSON.stringify({
				id: 1,
				method: "Runtime.evaluate",
				params: {
					returnByValue: true,
					expression: `(()=>{if(process.env.LYRA_QA_ISOLATED_DISPLAY!=="1")throw Error("Capture stress requires an isolated display");const e=process.getBuiltinModule("module").createRequire(process.resourcesPath+"/app.asar/package.json")("electron");const w=e.BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().includes("viewer=1"));${action};return true})()`,
				},
			}),
		);
		const response = await result;
		if (response.error || response.result?.exceptionDetails)
			throw Error(JSON.stringify(response));
		return response.result.result.value;
	} finally {
		ws.close();
	}
}
try {
	if (!p)
		throw Error("Start physical phone mirroring before running capture stress");
	const isolatedPid = await windowAction(
		"w.show();w.focus();return process.pid",
	);
	await p.evaluate(() => {
		window.__qaAudioBuffers = 0;
		window.__qaAudioScheduled = 0;
		window.__qaAudioLead = 0;
		const buffer = AudioContext.prototype.createBuffer;
		AudioContext.prototype.createBuffer = function (...a) {
			window.__qaAudioBuffers++;
			return buffer.apply(this, a);
		};
		const start = AudioBufferSourceNode.prototype.start;
		AudioBufferSourceNode.prototype.start = function (when, ...a) {
			window.__qaAudioScheduled++;
			window.__qaAudioLead = Math.max(
				window.__qaAudioLead,
				(when || 0) - this.context.currentTime,
			);
			return start.call(this, when, ...a);
		};
		const decode = VideoDecoder.prototype.decode;
		VideoDecoder.prototype.decode = function (chunk) {
			window.__qaLatestInput = chunk.timestamp;
			return decode.call(this, chunk);
		};
	});
	let hidden = false,
		stale = 0,
		lastPresented = -1;
	const start = Date.now();
	for (let i = 0; i < 150; i++) {
		if (i === 30) {
			await windowAction("w.hide()");
			hidden = true;
		}
		if (i === 35) {
			await windowAction("w.show();w.setAlwaysOnTop(true);w.focus()");
			hidden = false;
		}
		if (i === 60 || i === 90) {
			// Stall only the isolated application's USB callbacks. The phone must
			// recover from this pause without ending the accepted screen session.
			const resume = () => {
				try {
					process.kill(isolatedPid, "SIGCONT");
				} catch {}
			};
			const terminated = () => {
				resume();
				process.exit(143);
			};
			const interrupted = () => {
				resume();
				process.exit(130);
			};
			process.once("SIGTERM", terminated);
			process.once("SIGINT", interrupted);
			process.kill(isolatedPid, "SIGSTOP");
			try {
				await new Promise((r) => setTimeout(r, 3500));
			} finally {
				resume();
				process.removeListener("SIGTERM", terminated);
				process.removeListener("SIGINT", interrupted);
			}
			report.injectedHostPauses ??= [];
			report.injectedHostPauses.push({ sample: i, durationMs: 3500 });
		}
		await new Promise((r) => setTimeout(r, 2000));
		const s = await p.evaluate(() => {
			const c = document.querySelector("canvas");
			return {
				width: c.width,
				height: c.height,
				...c.dataset,
				audioBuffers: window.__qaAudioBuffers,
				audioScheduled: window.__qaAudioScheduled,
				audioLeadSeconds: window.__qaAudioLead,
				inputTimestamp: window.__qaLatestInput,
			};
		});
		s.elapsedMs = Date.now() - start;
		s.hidden = hidden;
		report.samples.push(s);
		if (!hidden) {
			stale = Number(s.presentedFrames) === lastPresented ? stale + 1 : 0;
			if (stale >= 5) throw Error("Viewer stopped presenting for 10 seconds");
		} else stale = 0;
		lastPresented = Number(s.presentedFrames);
		if (i % 15 === 0) {
			const t = await run("adb", [
				"-s",
				serial,
				"shell",
				"dumpsys",
				"thermalservice",
			]);
			s.thermalStatus = Number(
				t.stdout.match(/Thermal Status:\s*(\d+)/)?.[1] || 0,
			);
			console.log(
				JSON.stringify({
					sample: i,
					elapsedMs: s.elapsedMs,
					decoded: s.decodedFrames,
					presented: s.presentedFrames,
					audioBuffers: s.audioBuffers,
					audioScheduled: s.audioScheduled,
					thermalStatus: s.thermalStatus,
				}),
			);
			if (s.thermalStatus >= 3)
				throw Error("OS reports severe thermal throttling");
		}
	}
	const first = report.samples[0],
		last = report.samples.at(-1);
	report.durationMs = last.elapsedMs;
	report.decoded = Number(last.decodedFrames) - Number(first.decodedFrames);
	report.presented =
		Number(last.presentedFrames) - Number(first.presentedFrames);
	if (last.audioBuffers < 100 || last.audioScheduled < 100)
		throw Error("PCM capture or scheduling did not remain active");
	if (
		![
			[864, 1920],
			[576, 1280],
		].some(([w, h]) => last.width === w && last.height === h)
	)
		throw Error("Unexpected capture geometry");
	report.finalGeometry = [last.width, last.height];
	report.responsiveFallback = last.height === 1280;
	if (Number(last.inputTimestamp) - Number(last.presentedTimestamp) > 500000)
		throw Error("Viewer remained stale after restore");
	report.passed = true;
	await p.screenshot({ path: "artifacts/stress-pixel-soak.png" });
} catch (e) {
	report.error = e.message;
	throw e;
} finally {
	await writeFile(
		"artifacts/stress-pixel-soak.json",
		JSON.stringify(report, null, 2),
	);
	await b.close();
}
