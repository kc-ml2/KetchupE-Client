const { contextBridge, ipcRenderer } = require("electron");

// pi-durable bridge — renderer에 노출되는 최소 API 표면.
// contextIsolation이 켜져 있으므로 시크릿/경로는 절대 넘기지 않는다.
contextBridge.exposeInMainWorld("agentAPI", {
  submit: (input) => ipcRenderer.invoke("agent:submit", input),
  respondWorkflow: (input) => ipcRenderer.invoke("workflow:respond", input),
  onStream: (listener) => {
    const handler = (_event, event) => listener(event);
    ipcRenderer.on("agent:stream", handler);
    return () => ipcRenderer.removeListener("agent:stream", handler);
  },
});