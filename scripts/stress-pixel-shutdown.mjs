import { chromium } from "@playwright/test";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readFile, readlink, writeFile } from "node:fs/promises";
const run = promisify(execFile),
	port = process.env.LYRA_QA_INSPECTOR_PORT,
	serial = process.env.ANDROID_SERIAL,
	peer = process.env.LYRA_PEER_ID;
if (!port || !serial || !peer)
	throw Error(
		"Set isolated LYRA_QA_INSPECTOR_PORT, physical ANDROID_SERIAL and paired LYRA_PEER_ID",
	);
const [target] = await (
	await fetch(`http://127.0.0.1:${port}/json/list`)
).json();
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
	ws.onopen = resolve;
	ws.onerror = reject;
});
const info = await new Promise((resolve, reject) => {
	ws.onmessage = (e) => {
		const m = JSON.parse(e.data);
		if (m.id === 1) {
			if (m.result?.exceptionDetails || m.error)
				reject(Error(JSON.stringify(m)));
			else resolve(m.result.result.value);
		}
	};
	ws.send(
		JSON.stringify({
			id: 1,
			method: "Runtime.evaluate",
			params: {
				returnByValue: true,
				expression:
					'(()=>{if(process.env.LYRA_QA_ISOLATED_DISPLAY!=="1")throw Error("Shutdown stress requires an isolated display");return {pid:process.pid,display:process.env.DISPLAY}})()',
			},
		}),
	);
});
ws.close();
const b = await chromium.connectOverCDP("http://127.0.0.1:9332");
const p = b
	.contexts()[0]
	.pages()
	.find((p) => !p.url().includes("viewer="));
const report = {
	passed: false,
	release: "dev0.0.13",
	device: "Pixel 6",
	isolatedDisplay: info.display,
};
let engine, route;
const resumeEngine = () => {
	if (engine)
		try {
			process.kill(engine, "SIGCONT");
		} catch {}
};
const interrupted = () => {
	resumeEngine();
	process.exit(130);
};
const terminated = () => {
	resumeEngine();
	process.exit(143);
};
process.once("SIGINT", interrupted);
process.once("SIGTERM", terminated);
const alive = async (pid) => {
	try {
		const stat = await readFile(`/proc/${pid}/stat`, "utf8");
		return stat.slice(stat.lastIndexOf(")") + 2).split(" ")[0] !== "Z";
	} catch (e) {
		if (e.code === "ENOENT") return false;
		throw e;
	}
};
try {
	const routes = await p.evaluate(
		({ peer, serial }) =>
			window.lyra.usb({ action: "connect", peerId: peer, serial }),
		{ peer, serial },
	);
	route = routes.find((r) => r.peerId === peer && r.serial === serial);
	if (!route) throw Error("Pinned USB route not established");
	const children = (
		await readFile(`/proc/${info.pid}/task/${info.pid}/children`, "utf8")
	)
		.trim()
		.split(/\s+/)
		.filter(Boolean);
	for (const child of children) {
		try {
			if (
				(await readlink(`/proc/${child}/exe`)).endsWith(
					"/resources/engine/lyra-engine",
				)
			)
				engine = Number(child);
		} catch {}
	}
	if (!engine) throw Error("Isolated app engine child not found");
	process.kill(engine, "SIGSTOP");
	const start = Date.now();
	process.kill(info.pid, "SIGTERM");
	while (await alive(info.pid)) {
		if (Date.now() - start > 5000)
			throw Error(
				"Quitting waited more than five seconds for the frozen engine",
			);
		await new Promise((r) => setTimeout(r, 50));
	}
	report.shutdownMs = Date.now() - start;
	report.enginePaused = true;
	const forward = (await run("adb", ["-s", serial, "forward", "--list"]))
			.stdout,
		reverse = (await run("adb", ["-s", serial, "reverse", "--list"])).stdout;
	if (
		forward
			.split("\n")
			.some(
				(line) =>
					line.startsWith(serial + " ") &&
					line.split(/\s+/)[1] === `tcp:${route.forward}`,
			) ||
		reverse
			.split("\n")
			.some((line) => line.split(/\s+/)[1] === `tcp:${route.reverse}`)
	)
		throw Error("Shutdown leaked its owned ADB mappings");
	report.ownedMappingsRemoved = true;
	report.passed = true;
} catch (error) {
	report.error = error.message;
	throw error;
} finally {
	process.removeListener("SIGINT", interrupted);
	process.removeListener("SIGTERM", terminated);
	if (engine)
		try {
			process.kill(engine, "SIGCONT");
		} catch (e) {
			if (e.code !== "ESRCH") throw e;
		}
	if (route) {
		await Promise.allSettled([
			run("adb", ["-s", serial, "forward", "--remove", `tcp:${route.forward}`]),
			run("adb", ["-s", serial, "reverse", "--remove", `tcp:${route.reverse}`]),
		]);
	}
	await writeFile(
		"artifacts/stress-pixel-shutdown.json",
		JSON.stringify(report, null, 2),
	);
	await b.close();
	console.log(report);
}
