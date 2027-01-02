const { contextBridge, ipcRenderer, webUtils } = require("electron");
contextBridge.exposeInMainWorld("lyra", {
	airplayReceiver: (value) => ipcRenderer.invoke("lyra:airplay-receiver",value),
 airplay: (value) => ipcRenderer.invoke("lyra:airplay", value),
 usb: (value) => ipcRenderer.invoke("lyra:usb", value),
 playback: (cmd) => ipcRenderer.invoke("lyra:playback", cmd),
 onPresentation: (callback) => { const listener = (_event, value) => callback(value); ipcRenderer.on("lyra:presentation", listener); return () => ipcRenderer.removeListener("lyra:presentation", listener); },
 chromeInfo: () => ipcRenderer.invoke("lyra:chrome-info"),
	windowAction: (action) => ipcRenderer.invoke("lyra:window-action", action),
	viewerSize: (value) => ipcRenderer.invoke("lyra:viewer-size", value),
	command: (cmd) => ipcRenderer.invoke("lyra:command", cmd),
	downloadRemoteFile: (peerId, path, grant) => ipcRenderer.invoke("lyra:download-remote", peerId, path, grant),
	chooseFolder: () => ipcRenderer.invoke("lyra:folder"),
 pickContent: (kind) => ipcRenderer.invoke("lyra:pick-content",kind),
 stageText: (text) => ipcRenderer.invoke("lyra:stage-text",text),
 pasteContent: () => ipcRenderer.invoke("lyra:paste"),
 readText: (id) => ipcRenderer.invoke("lyra:read-text",id),
 copyText: (text) => ipcRenderer.invoke("lyra:copy-text",text),
 chooseFiles: () => ipcRenderer.invoke("lyra:files"),
	reveal: (id) => ipcRenderer.invoke("lyra:reveal", id),
	settings: (value) => ipcRenderer.invoke("lyra:settings", value),
	takeSharedFiles: () => ipcRenderer.invoke("lyra:shared-files"),
	onSharedFiles: (callback) => {
		const listener = () => callback();
		ipcRenderer.on("lyra:shared-files-ready", listener);
		return () => ipcRenderer.removeListener("lyra:shared-files-ready", listener);
	},
});

// Resolve only OS-backed files from trusted drops in the isolated preload.
window.addEventListener("dragover", (event) => {
	if (!event.dataTransfer.types.includes("Files")) return;
	event.preventDefault();
	event.dataTransfer.dropEffect = "copy";
	document.body.classList.add("file-drag");
});
window.addEventListener("dragleave", (event) => {
	if (!event.relatedTarget) document.body.classList.remove("file-drag");
});
window.addEventListener("drop", (event) => {
	document.body.classList.remove("file-drag");
	if (!event.dataTransfer.types.includes("Files")) return;
	event.preventDefault();
	if (!event.isTrusted || !document.querySelector(".app-shell")) return;
	const paths = Array.from(event.dataTransfer.files, file => webUtils.getPathForFile(file));
	ipcRenderer.send("lyra:drop", paths.filter(Boolean));
});
ipcRenderer.on("lyra:drop-error", () => window.dispatchEvent(new Event("lyra-drop-error")));
