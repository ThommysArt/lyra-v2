const { contextBridge, ipcRenderer } = require("electron");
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
