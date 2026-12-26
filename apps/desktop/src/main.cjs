const {
	app,
	BrowserWindow,
	ipcMain,
	dialog,
	Tray,
	Menu,
	Notification,
	powerMonitor,
	safeStorage,
	session,
	desktopCapturer,
	shell,
	nativeImage,
	clipboard,
} = require("electron");
const { execFile, spawn } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const readline = require("node:readline");
const crypto = require("node:crypto");
if (
	!app.isPackaged &&
	(process.env.LYRA_DEV_DATA_DIR || process.env.LYRA_TEST_DATA_DIR)
)
	app.setPath(
		"userData",
		path.resolve(
			process.env.LYRA_DEV_DATA_DIR || process.env.LYRA_TEST_DATA_DIR,
		),
	);
const viewerWindows = new Set();
const viewerGeometry = new WeakMap();
const playbackNotices = new Set();
let localEnginePin;
let window,
	tray,
	engine,
	quit = false,
	readyPromise,
	engineFailure,
	pendingFiles = [],
	lastEvent = 0;
app.setName("Lyra");
app.commandLine.appendSwitch("autoplay-policy", "no-user-gesture-required");
if (process.platform === "linux") app.setDesktopName("lyra.desktop");
if (process.platform === "win32") app.setAppUserModelId("app.lyra.share");
const waiting = new Map();
const approvedFiles = new Set();
const contentMetadata = new Map();
const { selectionStore, TEXT_LIMIT, textBytes } = require("./selection.cjs");
const selectionDirectory = path.join(app.getPath("userData"), "sources");
const selections = selectionStore(selectionDirectory);
function approveContent(item) {
	approvedFiles.add(item.path);
	contentMetadata.set(item.path, item);
	return item;
}
const accessory = require("./accessory.cjs").createAccessory({ command });
const usb = require("./usb.cjs").createUsb({ command });
const connectTailscale = require("./tailscale.cjs").createConnector();
const usbQueue = require("./usb.cjs").createQueue();
let serial = 0;
const lock = app.requestSingleInstanceLock();
if (!lock) app.quit();
function addresses() {
	return Object.entries(os.networkInterfaces())
		.sort(
			([a], [b]) =>
				Number(/^(docker|br-|veth|virbr|tun|tailscale)/.test(a)) -
				Number(/^(docker|br-|veth|virbr|tun|tailscale)/.test(b)),
		)
		.flatMap(([, entries]) => entries || [])
		.filter(
			(a) =>
				a &&
				a.family === "IPv4" &&
				!a.internal &&
				/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(a.address),
		)
		.map((a) => a.address);
}
function sharedArgs(args, cwd = process.cwd()) {
	const files = args.filter(a => !a.startsWith("-")).map(a => path.resolve(cwd, a))
		.filter(file => {
			try { return fs.statSync(file).isFile(); }
			catch { return false; }
		});
	files.forEach((file) => approvedFiles.add(file));
	return files;
}
app.on("second-instance", (_, args, cwd) => {
	const files = sharedArgs(args.slice(app.isPackaged ? 1 : 2), cwd);
	pendingFiles.push(...files);
	if (files.length || !args.includes("--hidden")) openWindow();
	if (files.length) window?.webContents.send("lyra:shared-files-ready");
});
function enginePath() {
	const executable =
		process.platform === "win32" ? "lyra-engine.exe" : "lyra-engine";
	return app.isPackaged
		? path.join(process.resourcesPath, "engine", executable)
		: path.resolve(__dirname, "../../../target/debug", executable);
}
const windowsGst = app.isPackaged
	? path.join(process.resourcesPath, "engine/gstreamer")
	: path.resolve(__dirname, "../engine/gstreamer");
const airplay = require("./airplay.cjs").createAirPlay({
	environment:
		process.platform === "win32"
			? {
					PATH:
						path.join(windowsGst, "bin") +
						path.delimiter +
						(process.env.PATH || ""),
					GST_PLUGIN_SYSTEM_PATH_1_0: path.join(
						windowsGst,
						"lib/gstreamer-1.0",
					),
					GST_PLUGIN_SCANNER: path.join(
						windowsGst,
						"libexec/gstreamer-1.0/gst-plugin-scanner.exe",
					),
					GST_REGISTRY: path.join(
						app.getPath("userData"),
						"gstreamer-registry.bin",
					),
				}
			: {},
	directory: path.join(app.getPath("userData"), "airplay"),
	executable: app.isPackaged
		? path.join(
				process.resourcesPath,
				"engine",
				process.platform === "win32" ? "doubletake.exe" : "doubletake",
			)
		: path.resolve(
				__dirname,
				process.platform === "win32"
					? "../engine/doubletake.exe"
					: "../engine/doubletake",
			),
});
ipcMain.handle("lyra:airplay", async (event, value) => {
	checkSender(event);
	return airplay.command(value);
});
const airplayReceiver = require("./airplay-receiver.cjs").createReceiver({
	executable: app.isPackaged
		? path.join(
				process.resourcesPath,
				"engine",
				process.platform === "win32" ? "lyra-airplay-receiver.exe" : "uxplay",
			)
		: path.resolve(
				__dirname,
				process.platform === "win32"
					? "../engine/lyra-airplay-receiver.exe"
					: "../engine/uxplay",
			),
	name: `Lyra ${os.hostname()}`,
});
ipcMain.handle("lyra:airplay-receiver", async (event, value) => {
	const main = event.sender === window?.webContents;
	const viewer = [...viewerWindows].some(
		(w) =>
			w.webContents === event.sender &&
			new URL(w.webContents.getURL()).searchParams.has("airplay"),
	);
	if (!value || (!main && !viewer)) throw new Error("Invalid window");
	if (value.cmd === "status") return airplayReceiver.status();
	if (value.cmd === "stop") {
		airplayReceiver.stop();
		return airplayReceiver.status();
	}
	if (value.cmd === "start" && main) return airplayReceiver.start();
	throw new Error("Invalid receiver command");
});
function protectKey() {
	return require("./protection.cjs").protectKey(
		app.getPath("userData"),
		safeStorage,
	);
}
let restartTimes = [];
function startEngine() {
	engineFailure = undefined;
	let identityMismatch = false;
	readyPromise = new Promise((resolve, reject) => {
		let key;
		try {
			key = protectKey();
		} catch (e) {
			engineFailure = e.message;
			reject(e);
			return;
		}
		engine = spawn(enginePath(), [], {
			stdio: ["pipe", "pipe", "pipe"],
			windowsHide: true,
		});
		engine.on("error", (e) => {
			engineFailure = e.message;
			reject(e);
		});
		engine.stderr.on("data", (b) => console.error("[engine]", b.toString()));
		readline.createInterface({ input: engine.stdout }).on("line", (line) => {
			try {
				const reply = JSON.parse(line);
				if (reply.ready) {
					if (localEnginePin && localEnginePin !== reply.snapshot.device.fingerprint) {
						identityMismatch = true;
						engineFailure = "The restarted connection service has a different identity.";
						reject(new Error(engineFailure));
						engine.stdin.end();
						return;
					}
					localEnginePin = reply.snapshot.device.fingerprint;
					resolve(reply.snapshot);
					return;
				}
				const p = waiting.get(reply.requestId);
				if (p) {
					clearTimeout(p.timer);
					waiting.delete(reply.requestId);
					reply.error
						? p.reject(new Error(reply.error))
						: p.resolve(reply.result);
				}
			} catch (e) {
				console.error("Invalid engine response", e);
			}
		});
		engine.on("exit", () => {
			engineFailure ??= "The connection service stopped. Restart Lyra.";
			for (const p of waiting.values()) {
				clearTimeout(p.timer);
				p.reject(new Error(engineFailure));
			}
			waiting.clear();
			reject(new Error(engineFailure));
			// Only recover an engine which previously opened this identity.
			// Wait for process exit so two engines never own the same journal.
			if (quit || identityMismatch || !localEnginePin) return;
			restartTimes = restartTimes.filter(t => Date.now() - t < 60000);
			if (restartTimes.length >= 3) return;
			const delay = 1000 * 2 ** restartTimes.length;
			restartTimes.push(Date.now());
			setTimeout(() => { if (!quit) startEngine(); }, delay).unref();
		});
		engine.stdin.write(
			JSON.stringify({
				config: {
					root: path.join(app.getPath("userData"), "engine"),
					downloads: path.join(app.getPath("downloads"), "lyra"),
					name: os.hostname(),
					platform: process.platform,
					port: process.env.LYRA_LISTEN_PORT
						? Number(process.env.LYRA_LISTEN_PORT)
						: 53328,
					advertisedHost: addresses()[0] || "127.0.0.1",
					disableDiscovery: false,
				},
				masterKey: key,
				deviceOnly: true,
			}) + "\n",
		);
		key = "";
	});
	readyPromise.catch(() => {});
}
async function command(cmd) {
	await readyPromise;
	if (engineFailure) throw new Error(engineFailure);
	const requestId = ++serial;
	return new Promise((resolve, reject) => {
		const timer = setTimeout(() => {
			waiting.delete(requestId);
			reject(new Error("Service request timed out"));
		}, 35000);
		waiting.set(requestId, { resolve, reject, timer });
		engine.stdin.write(JSON.stringify({ ...cmd, requestId }) + "\n");
	});
}
function openWindow(show = true) {
	if (quit || !app.isReady()) return;
	if (!window) {
		void makeWindow(show).catch((error) => {
			console.error("Could not load the Lyra window", error);
			window?.destroy();
		});
	} else if (show) {
		if (window.isMinimized()) window.restore();
		window.show();
	}
}
async function makeWindow(show) {
	window = new BrowserWindow({
		width: 1100,
		height: 780,
		minWidth: 760,
		minHeight: 600,
		backgroundColor: process.platform === "linux" ? "#00000000" : "#0a0a0a",
		transparent: process.platform === "linux",
		frame: false,
		roundedCorners: true,
		autoHideMenuBar: true,
		icon: path.join(__dirname, "../resources/icons/256x256.png"),
		show,
		webPreferences: {
			backgroundThrottling: false,
			preload: path.join(__dirname, "preload.cjs"),
			contextIsolation: true,
			nodeIntegration: false,
			sandbox: true,
		},
	});
	window.on("close", (e) => {
		if (!quit) {
			e.preventDefault();
			window.hide();
		}
	});
	window.on("closed", () => { window = undefined; });
	window.setMenu(null);
	window.webContents.setWindowOpenHandler(({ url }) => {
		const target = new URL(url),
			current = new URL(window.webContents.getURL());
		if (
			target.protocol !== current.protocol ||
			target.host !== current.host ||
			target.pathname !== current.pathname ||
			target.searchParams.get("viewer") !== "1"
		)
			return { action: "deny" };
		return {
			action: "allow",
			overrideBrowserWindowOptions: {
				frame: false,
				icon: path.join(__dirname, "../resources/icons/256x256.png"),
				hasShadow: false,
				roundedCorners: true,
				transparent: true,
				autoHideMenuBar: true,
				backgroundColor: "#00000000",
				width: 440,
				height: 760,
				minWidth: 260,
				minHeight: 240,
				webPreferences: {
					backgroundThrottling: false,
					preload: path.join(__dirname, "preload.cjs"),
					contextIsolation: true,
					nodeIntegration: false,
					sandbox: true,
				},
			},
		};
	});
	window.webContents.on("did-create-window", (child, details) => {
		viewerWindows.add(child);
		child.setMenu(null);
		const notifyPresentation = () =>
			child.webContents.send("lyra:presentation", child.isFullScreen());
		child.on("enter-full-screen", notifyPresentation);
		child.on("leave-full-screen", notifyPresentation);
		child.webContents.on("before-input-event", (event, input) => {
			if (input.type !== "keyDown" || input.isAutoRepeat) return;
			if (
				input.key === "F11" ||
				(input.key === "Escape" && child.isFullScreen())
			) {
				event.preventDefault();
				const entering = input.key === "F11" && !child.isFullScreen();
				if (!entering)
					void child.webContents
						.executeJavaScript(
							"document.fullscreenElement ? document.exitFullscreen() : undefined",
						)
						.catch(() => {});
				child.setFullScreen(entering);
			}
		});
		child.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
		child.webContents.on("will-navigate", (event, url) => {
			if (url !== details.url) event.preventDefault();
		});
		child.on("closed", () => {
			viewerWindows.delete(child);
			if (new URL(details.url).searchParams.has("airplay"))
				airplayReceiver.stop();
		});
	});
	window.webContents.on("will-navigate", (event, url) => {
		if (
			!url.startsWith("file:") &&
			!url.startsWith(process.env.LYRA_DEV_URL || "file:")
		)
			event.preventDefault();
	});
	session.defaultSession.setDisplayMediaRequestHandler(async (_, callback) => {
		try {
			const sources = await desktopCapturer.getSources({
				types: ["screen", "window"],
			});
			if (!sources.length) {
				callback({});
				return;
			}
			if (
				process.platform === "linux" &&
				process.env.XDG_SESSION_TYPE === "wayland"
			) {
				callback({
					video: sources[0],
					...(process.platform === "win32" ? { audio: "loopback" } : {}),
				});
				return;
			}
			const choice = await dialog.showMessageBox(window, {
				type: "question",
				title: "Choose what to share",
				message: "Select a screen or window",
				buttons: [...sources.map((s) => s.name), "Cancel"],
				cancelId: sources.length,
			});
			if (choice.response >= sources.length) {
				callback({});
				return;
			}
			callback({
				video: sources[choice.response],
				...(process.platform === "win32" ? { audio: "loopback" } : {}),
			});
		} catch {
			callback({});
		}
	});
	session.defaultSession.setCertificateVerifyProc((request, callback) => {
		if (request.hostname !== "127.0.0.1") return callback(-3);
		try {
			const fingerprint = new crypto.X509Certificate(
				request.certificate.data,
			).fingerprint256
				.replaceAll(":", "")
				.toLowerCase();
			callback(fingerprint === localEnginePin ? 0 : -2);
		} catch {
			callback(-2);
		}
	});

	if (process.env.LYRA_DEV_URL) await window.loadURL(process.env.LYRA_DEV_URL);
	else await window.loadFile(path.join(__dirname, "../dist/index.html"));
}
const allowed = new Set([
	...(!app.isPackaged && process.env.LYRA_TEST_DATA_DIR
		? ["setPeerAddress"]
		: []),
	"snapshot",
	"dashboard",
	"transferHistory",
	"invite",
	"pair",
	"approvePair",
	"rejectPair",
	"unpair",
	"playbackStart",
	"playbackAccept",
	"playbackControl",
	"playbackReport",
	"peerCapabilities",
	"setAutoAccept",
	"setAutoTailscale",
	"retryNow",
	"sendBatch",
	"setPeerNetwork",
	"setFileAccess",
	"setScreenApproval",
	"checkPeerConnection",
	"resolveScreenTarget",
	"send",
	"resume",
	"acceptTransfer",
	"cancel",
	"signal",
	"screenReceive",
	"screenClose",
]);
ipcMain.handle("lyra:command", async (event, cmd) => {
	if (event.sender !== window?.webContents || !cmd || !allowed.has(cmd.action))
		throw new Error("Invalid command");
	if (
		cmd.action === "playbackStart" &&
		cmd.source?.kind === "peer-media" &&
		!approvedFiles.has(cmd.source.path)
	)
		throw new Error("Choose this media before playing it");
	if (cmd.action === "sendBatch") {
		if (!Array.isArray(cmd.paths) || cmd.paths.length < 2 ||
			!cmd.paths.every((file) => approvedFiles.has(file))) throw Error("Choose files before bundling.");
		const batch = await selections.batch(cmd.paths.map((file) =>
			contentMetadata.get(file) ?? { path: file, name: path.basename(file) }));
		return command({action:"send",peerId:cmd.peerId,path:batch.path,name:batch.name,kind:"folder"});
	}
	if (cmd.action === "send" && !approvedFiles.has(cmd.path))
		throw new Error("Choose this file before sending it");
	if (cmd.action === "send") {
		const item = contentMetadata.get(cmd.path);
		cmd = {
			...cmd,
			kind: item?.kind ?? "file",
			name: item?.name ?? path.basename(cmd.path),
		};
	}
	return command(cmd);
});
ipcMain.handle("lyra:usb", (event, value) => {
	checkSender(event);
	return usbQueue(async () => {
		if (value?.action === "accessoryList")
			return { devices: accessory.list(), connection: accessory.status() };
		if (value?.action === "accessoryConnect") {
			await usb.disconnect(value.peerId);
			return accessory.connect(value.peerId, value.id);
		}
		if (value?.action === "accessoryDisconnect") return accessory.disconnect();
		if (value?.action === "autoConnect")
			return accessory.status()
				? usb.status().routes
				: usb.autoConnect(value.peerId);
		if (value?.action === "list")
			return { devices: await usb.refresh(), ...usb.status() };
		if (value?.action === "connect") {
			if (accessory.status()?.peerId === value.peerId)
				await accessory.disconnect();
			return usb.connect(value.peerId, value.serial);
		}
		if (value?.action === "disconnect") return usb.suspend(value.peerId);
		if (value?.action === "mirror") return usb.mirror(value.serial);
		throw new Error("Unknown USB action");
	});
});
ipcMain.handle("lyra:playback", async (event, cmd) => {
	const target = chromeSender(event);
	if (!viewerWindows.has(target)) throw new Error("Viewer only");
	const id = new URL(target.webContents.getURL()).searchParams.get("playback");
	if (!id) throw new Error("Playback viewer only");
	if (cmd?.action === "playbackSnapshot")
		return (await command({ action: "playbackSnapshot" })).filter(
			(s) => s.id === id,
		);
	if (
		!["playbackControl", "playbackReport"].includes(cmd?.action) ||
		cmd.id !== id
	)
		throw new Error("Invalid playback command");
	return command(cmd);
});
function checkSender(event) {
	if (event.sender !== window?.webContents) throw new Error("Invalid window");
}
ipcMain.handle("lyra:folder", async (event) => {
	checkSender(event);
	const result = await dialog.showOpenDialog(window, {
		properties: ["openDirectory", "createDirectory"],
	});
	if (result.canceled) return null;
	await command({ action: "setDownloads", path: result.filePaths[0] });
	return result.filePaths[0];
});
ipcMain.handle("lyra:pick-content", async (event, kind) => {
	checkSender(event);
	if (!["file", "media", "folder", "app"].includes(kind))
		throw new Error("Invalid content type");
	const result = await dialog.showOpenDialog(window, {
		properties:
			kind === "folder" ? ["openDirectory"] : ["openFile", "multiSelections"],
		...(kind === "media"
			? {
					filters: [
						{
							name: "Media",
							extensions: [
								"jpg",
								"jpeg",
								"png",
								"webp",
								"gif",
								"heic",
								"avif",
								"mp4",
								"mov",
								"mkv",
								"webm",
								"mp3",
								"wav",
								"flac",
								"m4a",
								"ogg",
							],
						},
					],
				}
			: kind === "app"
				? {
						filters: [
							{
								name: "App packages",
								extensions: [
									"apk",
									"apks",
									"exe",
									"msi",
									"AppImage",
									"deb",
									"rpm",
									"dmg",
									"pkg",
								],
							},
						],
					}
				: {}),
	});
	if (result.canceled) return [];
	const items = [];
	for (const file of result.filePaths)
		items.push(
			approveContent(
				kind === "folder"
					? await selections.folder(file)
					: await selections.file(file, kind),
			),
		);
	return items;
});
ipcMain.handle("lyra:stage-text", async (event, text) => {
	checkSender(event);
	return approveContent(await selections.text(text));
});
ipcMain.handle("lyra:paste", async (event) => {
	checkSender(event);
	const text = clipboard.readText();
	if (Buffer.byteLength(text) > TEXT_LIMIT)
		throw new Error("Clipboard text is larger than 256 KB");
	const image = clipboard.readImage(),
		files = [];
	if (!image.isEmpty())
		files.push(approveContent(await selections.image(image.toPNG())));
	// Clipboard content is only read on Paste, and is previewed before sending.
	return { text, files };
});
ipcMain.handle("lyra:read-text", async (event, id) => {
	checkSender(event);
	const transfer = await command({ action: "transferDetails", id });
	if (!transfer?.destination || transfer.kind !== "text" ||
		transfer.direction !== "receive" || transfer.state !== "complete" ||
		transfer.size > TEXT_LIMIT)
		throw new Error("Text is not ready");
	const handle = await fs.promises.open(transfer.destination, "r");
	try {
		const bytes = Buffer.alloc(TEXT_LIMIT + 1);
		const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
		if (bytesRead > TEXT_LIMIT) throw new Error("Text is too large");
		return bytes.subarray(0, bytesRead).toString("utf8");
	} finally {
		await handle.close();
	}
});
ipcMain.handle("lyra:copy-text", (event, text) => {
	checkSender(event);
	textBytes(text);
	clipboard.writeText(text);
});
ipcMain.handle("lyra:files", async (event) => {
	checkSender(event);
	const result = await dialog.showOpenDialog(window, {
		properties: ["openFile", "multiSelections"],
	});
	const files = result.canceled ? [] : result.filePaths;
	files.forEach((file) => approvedFiles.add(file));
	return files;
});
ipcMain.on("lyra:drop", (event, paths) => {
	checkSender(event);
	const files = sharedArgs(paths);
	pendingFiles.push(...files);
	event.sender.send("lyra:shared-files-ready");
	if (files.length !== paths.length || !files.length)
		event.sender.send("lyra:drop-error");
});
ipcMain.handle("lyra:shared-files", (event) => {
	checkSender(event);
	const files = pendingFiles;
	pendingFiles = [];
	return files;
});
ipcMain.handle("lyra:reveal", async (event, id) => {
	checkSender(event);
	const t = await command({ action: "transferDetails", id });
	if (t?.destination && t.state === "complete" && t.direction === "receive")
		shell.showItemInFolder(t.destination);
});
ipcMain.handle("lyra:settings", async (event, value) => {
	checkSender(event);
	if (typeof value?.startAtLogin === "boolean") {
		if (process.platform === "win32")
			app.setLoginItemSettings({
				openAtLogin: value.startAtLogin,
				args: ["--hidden"],
			});
		else {
			const dir = path.join(os.homedir(), ".config/autostart");
			fs.mkdirSync(dir, { recursive: true });
			const dest = path.join(dir, "lyra.desktop");
			if (value.startAtLogin)
				fs.writeFileSync(
					dest,
					`[Desktop Entry]\nType=Application\nName=Lyra\nExec="${process.env.APPIMAGE || process.execPath}" --hidden\nTerminal=false\n`,
				);
			else if (fs.existsSync(dest)) fs.unlinkSync(dest);
		}
	}
	return {
		startAtLogin:
			process.platform === "win32"
				? app.getLoginItemSettings().openAtLogin
				: fs.existsSync(
						path.join(os.homedir(), ".config/autostart/lyra.desktop"),
					),
	};
});
function chromeSender(event) {
	const target = BrowserWindow.fromWebContents(event.sender);
	if (!target || (target !== window && !viewerWindows.has(target)))
		throw new Error("Invalid window");
	return target;
}
let chromeSide;
function windowControlsSide() {
	chromeSide ??= process.platform === "linux"
		? new Promise((resolve) => {
			execFile("gsettings", ["get", "org.gnome.desktop.wm.preferences", "button-layout"],
				{ timeout: 1000 }, (error, layout) => {
					resolve(!error && layout.split(":")[0].includes("close") ? "left" : "right");
				});
		})
		: Promise.resolve(process.platform === "darwin" ? "left" : "right");
	return chromeSide;
}
ipcMain.handle("lyra:chrome-info", async (event) => {
	const target = chromeSender(event);
	const side = await windowControlsSide();
	return {
		side,
		platform: process.platform,
		maximized: target.isMaximized(),
		fullscreen: target.isFullScreen(),
		label: require("../package.json").lyraRelease.label,
	};
});
ipcMain.handle("lyra:window-action", (event, action) => {
	const target = chromeSender(event);
	if (action === "close") target.close();
	else if (action === "minimize") target.minimize();
	else if (action === "maximize")
		target.isMaximized() ? target.unmaximize() : target.maximize();
	else if (action === "fullscreen" && viewerWindows.has(target))
		target.setFullScreen(!target.isFullScreen());
	else if (action === "exitFullscreen" && viewerWindows.has(target)) {
		void target.webContents
			.executeJavaScript(
				"document.fullscreenElement ? document.exitFullscreen() : undefined",
			)
			.catch(() => {});
		target.setFullScreen(false);
	} else throw new Error("Unknown window action");
});
ipcMain.handle("lyra:viewer-size", (event, value) => {
	const target = chromeSender(event);
	if (!viewerWindows.has(target)) throw new Error("Viewer only");
	if (target.isFullScreen() || target.isMaximized()) return;
	const { width, height, phone, insetX = 18, insetY = 76 } = value || {};
	if (
		!Number.isFinite(width) ||
		!Number.isFinite(height) ||
		width < 1 ||
		height < 1 ||
		width > 16384 ||
		height > 16384 ||
		![insetX, insetY].every((n) => Number.isFinite(n) && n >= 0 && n <= 512)
	)
		return;
	const geometry = `${width}:${height}:${phone === true}`;
	if (viewerGeometry.get(target) === geometry) return;
	viewerGeometry.set(target, geometry);
	const { screen } = require("electron");
	const current = target.getBounds();
	const area = screen.getDisplayMatching(current).workArea;
	const ratio = width / height;
	let h = Math.min(area.height * 0.86, phone ? 860 : 720),
		w = (h - insetY) * ratio + insetX;
	if (w > area.width * 0.85) {
		w = area.width * 0.85;
		h = (w - insetX) / ratio + insetY;
	}
	w = Math.round(Math.max(280, w));
	h = Math.round(Math.max(260, h));
	// The renderer fits the video during free resizing; a fixed outer-window
	// ratio would stretch streams when the fixed-height controls are included.
	target.setAspectRatio(0);
	target.setBounds(
		{
			x: Math.max(
				area.x,
				Math.min(
					area.x + area.width - w,
					Math.round(current.x + current.width / 2 - w / 2),
				),
			),
			y: Math.max(
				area.y,
				Math.min(
					area.y + area.height - h,
					Math.round(current.y + current.height / 2 - h / 2),
				),
			),
			width: w,
			height: h,
		},
		true,
	);
});
app
	.whenReady()
	.then(async () => {
		if (!lock) return;
		Menu.setApplicationMenu(null);
		pendingFiles.push(...sharedArgs(process.argv.slice(app.isPackaged ? 1 : 2)));
		startEngine();
		if (process.platform === "linux") {
			try { require("./cli.cjs").listen(app.getPath("userData"), command); }
			catch (error) { console.error("Lyra CLI:", error.message); }
		}
		if (!process.argv.includes("--hidden") || pendingFiles.length) openWindow();
		const discoverUsb = async () => {
			if (quit) return;
			try {
				await usbQueue(async () => {
					if (!quit && !accessory.status()) await usb.autoConnect();
				});
			} catch {
				/* ADB is optional; accessory mode remains available. */
			}
			if (!quit) setTimeout(discoverUsb, usb.status().routes.length ? 3000 : 12000).unref();
		};
		if (
			!process.env.LYRA_TEST_DATA_DIR &&
			process.env.LYRA_DISABLE_USB_AUTOCONNECT !== "1"
		)
			void discoverUsb();

		const icon = nativeImage
			.createFromPath(path.join(__dirname, "../resources/tray.png"))
			.resize({ width: 24, height: 24 });
		if (process.platform === "darwin") icon.setTemplateImage(true);
		tray = new Tray(icon);
		tray.setToolTip("Lyra");
		tray.setContextMenu(
			Menu.buildFromTemplate([
				{ label: "Open Lyra", click: () => openWindow() },
				{
					label: "Quit Lyra",
					click: () => {
						quit = true;
						app.quit();
					},
				},
			]),
		);
		tray.on("click", () => openWindow());
		const interfaceKey = () => Object.values(os.networkInterfaces()).flat().filter(a=>a?.family==="IPv4").map(a=>a.address).sort().join(",");
		let interfaces = interfaceKey();
		const refreshAddress = setInterval(async () => {
			try {
				const host = addresses()[0] || "127.0.0.1";
				if (interfaceKey() !== interfaces) {
					await command({ action: "setAddress", host });
					interfaces = interfaceKey();
				}
			} catch {}
		}, 5000);
		refreshAddress.unref();
		powerMonitor.on("resume", () => {
			if (!quit) void command({ action: "setAddress", host: addresses()[0] || "127.0.0.1" }).catch(() => {});
		});
		let revision, instance, waitMs = 0;
		const background = async () => {
			try {
				const s = await command({ action: "backgroundSnapshot", revision, instance, afterEvent: lastEvent, waitMs });
				if (instance !== s.instance || s.events.length)
					window?.webContents.send("lyra:state-changed");
				if (instance !== s.instance) lastEvent = 0;
				instance = s.instance;
				waitMs = s.playback?.length ? 800 : 15000;
				const incoming = new Set(
					(s.playback ?? [])
						.filter((p) => p.status === "incoming")
						.map((p) => p.id),
				);
				for (const id of playbackNotices)
					if (!incoming.has(id)) playbackNotices.delete(id);
				for (const session of s.playback ?? [])
					if (
						session.status === "incoming" &&
						!playbackNotices.has(session.id)
					) {
						playbackNotices.add(session.id);
						if (Notification.isSupported()) {
							const notice = new Notification({
								title: "Playback request",
								body: session.title,
							});
							notice.on("click", () => {
								openWindow();
							});
							notice.show();
						}
					}
				// Keep prepared archives for resume; remove only app-owned sources
				// once every transfer using them has reached a terminal state.
				let sourcesClean = true;
				for (const source of s.finishedSources ?? []) {
					if (
						path.dirname(source) !== selectionDirectory ||
						!/^[-a-f0-9]{36}\.(zip|txt|png)$/.test(path.basename(source))
					) continue;
					try {
						await fs.promises.rm(source, { force: true });
						approvedFiles.delete(source);
						contentMetadata.delete(source);
					} catch {
						sourcesClean = false;
					}
				}
				if (sourcesClean) revision = s.revision;
				for (const e of s.events) {
					lastEvent = e.seq;
					if (e.kind === "connectTailscale" && Date.now()/1000-e.data.at < 20) {
						const state = await command({action:"dashboard"});
						if (state.autoTailscale && state.peers.some(p=>p.confirmed && p.device.id===e.data.peerId && p.network.allowTailscale)) {
							void connectTailscale().then(()=>command({action:"retryNow"})).catch(error=>{
								if (Notification.isSupported()) new Notification({title:"Lyra",body:error.message}).show();
							});
						}
					}
					// The renderer owns the media controller. Start it for incoming
					// requests even when Lyra was launched in the tray.
					if (e.kind === "signal" && ["share-request", "view-request"].includes(e.data.message?.type))
						openWindow(false);
					if (
						(["pairRequest", "transferOffer", "transferComplete"].includes(
							e.kind,
						) ||
							(e.kind === "signal" &&
								["share-request", "view-request"].includes(
									e.data.message?.type,
								))) &&
						Notification.isSupported()
					) {
						const n = new Notification({
							title:
								e.kind === "pairRequest"
									? "Pairing request"
									: e.kind === "transferOffer"
										? "Incoming file"
										: e.kind === "signal"
											? "Screen-sharing request"
											: "Transfer complete",
							body: e.data.name || e.data.device?.name || "Open Lyra to review",
						});
						n.on("click", () => openWindow());
						n.show();
					}
				}
			} catch {}
			if (!quit) setTimeout(background, engineFailure ? 3000 : 200).unref();
		};
		void background();
	})
	.catch((e) => {
		dialog.showErrorBox("Lyra could not start", e.message);
		quit = true;
		app.quit();
	});
let stoppingUsb = false;
app.on("before-quit", (event) => {
	quit = true;
	if (!stoppingUsb) {
		event.preventDefault();
		stoppingUsb = true;
		// Route cleanup can wait on an unreachable phone. Quitting must still
		// close the app instead of waiting for the engine's request timeout.
		const deadline = setTimeout(() => app.quit(), 3000);
		void Promise.allSettled([accessory.disconnect(), usb.close()]).finally(
			() => {
				clearTimeout(deadline);
				setImmediate(() => app.quit());
			},
		);
		return;
	}
	airplay.stop();
	airplayReceiver.stop();
	engine?.stdin.end();
});
app.on("window-all-closed", () => {});
app.on("activate", (_, hasVisibleWindows) => {
	if (!hasVisibleWindows) openWindow();
});
