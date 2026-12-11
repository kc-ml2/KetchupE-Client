const { contextBridge, ipcRenderer } = require('electron');

// v3 local RAG agent API — narrow surface, no paths or secrets cross this bridge.
function agentAPI() {
  const invoke = (channel, ...args) => ipcRenderer.invoke(channel, ...args);
  return {
  submitBusinessInput: (runId, actionId, input) => invoke('business:submit', runId, actionId, input),
  listBusinessArtifacts: (threadId) => invoke('business:artifacts', threadId),
  openBusinessArtifact: (id) => invoke('business:openArtifact', id),
  saveBusinessArtifact: (id) => invoke('business:saveArtifact', id),
  previewBusinessArtifact: (id) => invoke('business:previewArtifact', id),
  pickWorkFiles: (multiple) => invoke('work:pickFiles', multiple),
  getWorkspace: () => invoke('agent:getWorkspace'),
  setMemoryEnabled: (workspaceId, enabled) => invoke('agent:setMemoryEnabled', workspaceId, enabled),

  createThread: (workspaceId) => invoke('agent:createThread', workspaceId),
  listThreads: (workspaceId) => invoke('agent:listThreads', workspaceId),
  loadThread: (threadId, beforeMessageId, limit) => invoke('agent:loadThread', threadId, beforeMessageId, limit),
  renameThread: (threadId, title) => invoke('agent:renameThread', threadId, title),
  deleteThread: (threadId) => invoke('agent:deleteThread', threadId),
  openRun: (threadId) => invoke('agent:openRun', threadId),

  startRun: (input) => invoke('agent:startRun', input),
  resumeRun: (runId, text, files) => invoke('agent:resumeRun', runId, text, files),
  cancelRun: (runId) => invoke('agent:cancelRun', runId),
  switchWorkflow: (runId, text, mode) => invoke('agent:switchWorkflow', runId, text, mode),
  onAgentEvent: (listener) => {
    const handler = (_event, event) => listener(event);
    ipcRenderer.on('agent:event', handler);
    return () => ipcRenderer.removeListener('agent:event', handler);
  },
  recordInteraction: (runId, kind) => invoke('agent:recordInteraction', runId, kind),
  openCitation: (runId, evidenceId) => invoke('agent:openCitation', runId, evidenceId),

  listMemories: (workspaceId) => invoke('agent:listMemories', workspaceId),
  addMemory: (workspaceId, input) => invoke('agent:addMemory', workspaceId, input),
  updateMemory: (id, input) => invoke('agent:updateMemory', id, input),
  setMemoryPinned: (id, pinned) => invoke('agent:setMemoryPinned', id, pinned),
  confirmMemory: (id) => invoke('agent:confirmMemory', id),
  deleteMemory: (id) => invoke('agent:deleteMemory', id),

  startCanvas: (input) => invoke('canvas:start', input),
  canvasEdit: (runId, op, displayText) => invoke('canvas:edit', runId, op, displayText),
  canvasAnchorChoice: (runId, choice) => invoke('canvas:anchorChoice', runId, choice),
  loadCanvas: (runId) => invoke('canvas:load', runId),
  openCanvasSource: (canvasId, documentId) => invoke('canvas:openSource', canvasId, documentId),
};
}

contextBridge.exposeInMainWorld('agentAPI', agentAPI());
