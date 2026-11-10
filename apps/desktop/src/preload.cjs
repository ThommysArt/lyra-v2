const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("lyra", {
	airplayReceiver: (value) => ipcRenderer.invoke("lyra:airplay-receiver",value),
 airplay: (value) => ipcRenderer.invoke("lyra:airplay", value),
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
});
