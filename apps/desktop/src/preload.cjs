const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("lyra", {
	chromeInfo: () => ipcRenderer.invoke("lyra:chrome-info"),
	windowAction: (action) => ipcRenderer.invoke("lyra:window-action", action),
	viewerSize: (value) => ipcRenderer.invoke("lyra:viewer-size", value),
	command: (cmd) => ipcRenderer.invoke("lyra:command", cmd),
	chooseFolder: () => ipcRenderer.invoke("lyra:folder"),
 chooseFiles: () => ipcRenderer.invoke("lyra:files"),
	reveal: (id) => ipcRenderer.invoke("lyra:reveal", id),
	settings: (value) => ipcRenderer.invoke("lyra:settings", value),
	takeSharedFiles: () => ipcRenderer.invoke("lyra:shared-files"),
});
