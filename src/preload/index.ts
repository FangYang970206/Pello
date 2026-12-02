import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type { PtyEvent } from '../shared/types'
import type { WorkbenchApi } from '../shared/api'

const api: WorkbenchApi = {
  openHomepage: () => ipcRenderer.invoke('app:homepage'),
  appUpdateState: () => ipcRenderer.invoke('app:update-state'),
  checkAppUpdate: () => ipcRenderer.invoke('app:update-check'),
  downloadAppUpdate: () => ipcRenderer.invoke('app:update-download'),
  installAppUpdate: () => ipcRenderer.invoke('app:update-install'),
  onAppUpdate: (cb) => {
    const listener = (_event: unknown, state: import('../shared/types').AppUpdateState) => cb(state)
    ipcRenderer.on('app:update', listener)
    return () => { ipcRenderer.removeListener('app:update', listener) }
  },
  getState: () => ipcRenderer.invoke('db:get'),
  updateTerminalLibrary: (change) => ipcRenderer.invoke('db:terminal-library', change),
  terminalLibraryMenu: (kind, x, y) => ipcRenderer.invoke('terminal-library:menu', kind, x, y),
  localShells: () => ipcRenderer.invoke('shells:local'),
  saveSettings: (settings) => ipcRenderer.invoke('db:settings', settings),
  saveProjects: (projects) => ipcRenderer.invoke('db:projects', projects),
  saveCustom: (custom, bindings) => ipcRenderer.invoke('db:custom', custom, bindings),
  saveHosts: (hosts) => ipcRenderer.invoke('db:hosts', hosts),
  resourceTargets: (hostId) => ipcRenderer.invoke('resources:targets', hostId),
  saveTemplate: (template) => ipcRenderer.invoke('templates:save', template),
  bindTemplate: (scope, templateId) => ipcRenderer.invoke('templates:bind', scope, templateId),
  deleteTemplate: (id) => ipcRenderer.invoke('templates:delete', id),
  resourceList: (kind, agent, page, query) => ipcRenderer.invoke('resources:list', kind, agent, page, query),
  resourceToggle: (kind, agent, item, enabled) => ipcRenderer.invoke('resources:toggle', kind, agent, item, enabled),
  resourceDetail: (kind, agent, item) => ipcRenderer.invoke('resources:detail', kind, agent, item),
  openSkillFolder: (agent, item) => ipcRenderer.invoke('resources:skill-open', agent, item),
  deleteSkill: (agent, item) => ipcRenderer.invoke('resources:skill-delete', agent, item),
  addMcp: (name, config, agents) => ipcRenderer.invoke('resources:mcp', name, config, agents),
  scanResources: (kind, source, hostId) => ipcRenderer.invoke('resources:scan', kind, source, hostId),
  importMcpConfig: (source, agents, ids, hostId) => ipcRenderer.invoke('resources:import-mcp', source, agents, ids, hostId),
  importSkills: (source, agents, names) => ipcRenderer.invoke('resources:skills', source, agents, names),
  openSkillRecommendation: (id) => ipcRenderer.invoke('resources:open-recommendation', id),
  pickResource: (kind) => ipcRenderer.invoke('resources:pick', kind),
  browseResources: (hostId, input, files) => ipcRenderer.invoke('resources:browse', hostId, input, files),
  saveSessions: (projectId, terms, activeId, groups, selected) => ipcRenderer.invoke('db:sessions', projectId, terms, activeId, groups, selected),
  saveBranch: (projectId, branch) => ipcRenderer.invoke('db:branch', projectId, branch),
  setUnsavedChanges: (dirty) => ipcRenderer.send('files:dirty', dirty),
  pickDirectory: () => ipcRenderer.invoke('dialog:directory'),
  temporaryDirectory: (hostId) => ipcRenderer.invoke('temporary:directory', hostId),
  configureTemporaryDirectory: (root, hostId) => ipcRenderer.invoke('temporary:configure', root, hostId),
  createTemporarySession: (root, hostId) => ipcRenderer.invoke('temporary:create', root, hostId),
  checkPath: (hostId, input) => ipcRenderer.invoke('path:check', hostId, input),
  listDir: (hostId, input) => ipcRenderer.invoke('path:list', hostId, input),
  gitStatus: (projectId, rescan) => ipcRenderer.invoke('git:status', projectId, rescan),
  gitDiff: (projectId, rel, untracked) => ipcRenderer.invoke('git:diff', projectId, rel, untracked),
  gitDiscard: (projectId, rel, untracked) => ipcRenderer.invoke('git:discard', projectId, rel, untracked),
  gitIgnore: (projectId, path, directory, repository) => ipcRenderer.invoke('git:ignore', projectId, path, directory, repository),
  gitTree: (projectId, rel) => ipcRenderer.invoke('git:tree', projectId, rel),
  treeIgnoreGet: (projectId) => ipcRenderer.invoke('tree:ignore-get', projectId),
  treeIgnoreSet: (projectId, rules) => ipcRenderer.invoke('tree:ignore-set', projectId, rules),
  treeCreate: (projectId, parent, name, directory) => ipcRenderer.invoke('tree:create', projectId, parent, name, directory),
  treeRename: (projectId, rel, name, directory) => ipcRenderer.invoke('tree:rename', projectId, rel, name, directory),
  treeMove: (projectId, rel, parent, directory) => ipcRenderer.invoke('tree:move', projectId, rel, parent, directory),
  treeTrash: (projectId, rel, directory) => ipcRenderer.invoke('tree:trash', projectId, rel, directory),
  transferPick: (projectId, parent, kind) => ipcRenderer.invoke('transfer:pick', projectId, parent, kind),
  droppedFilePath: (file) => webUtils.getPathForFile(file),
  transferDrop: (projectId, parent, sources) => ipcRenderer.invoke('transfer:drop', projectId, parent, sources),
  transferCancel: (id) => ipcRenderer.invoke('transfer:cancel', id),
  transferDownload: (projectId, rel, directory) => ipcRenderer.invoke('transfer:download', projectId, rel, directory),
  transferDecide: (id, choice, applyToBatch) => ipcRenderer.invoke('transfer:decide', id, choice, applyToBatch),
  replacementReady: (id, allow) => ipcRenderer.send('file:replacement-ready', id, allow),
  onReplacement: (cb) => {
    const listener = (_event: Electron.IpcRendererEvent, event: Parameters<typeof cb>[0]) => cb(event)
    ipcRenderer.on('file:replacement', listener)
    return () => { ipcRenderer.removeListener('file:replacement', listener) }
  },
  transferRetry: (id) => ipcRenderer.invoke('transfer:retry', id),
  transferKeepBoth: (id) => ipcRenderer.invoke('transfer:keep-both', id),
  transferDismiss: (id) => ipcRenderer.invoke('transfer:dismiss', id),
  onTransfer: (cb) => {
    const listener = (_event: unknown, payload: import('../shared/types').TransferSnapshot) => cb(payload)
    ipcRenderer.on('transfer:update', listener)
    return () => ipcRenderer.removeListener('transfer:update', listener)
  },
  treeSearchStart: (projectId, id, query) => ipcRenderer.invoke('tree:search-start', projectId, id, query),
  treeSearchNext: (id) => ipcRenderer.invoke('tree:search-next', id),
  treeSearchCancel: (id) => ipcRenderer.invoke('tree:search-cancel', id),
  contentSearchStart: (projectId, id, query, sensitive, regex, whole) => ipcRenderer.invoke('content:search-start', projectId, id, query, sensitive, regex, whole),
  contentSearchNext: (id) => ipcRenderer.invoke('content:search-next', id),
  contentSearchCancel: (id) => ipcRenderer.invoke('content:search-cancel', id),
  gitRefresh: (projectId, rel, stamp) => ipcRenderer.invoke('git:refresh', projectId, rel, stamp),
  gitRead: (projectId, rel) => ipcRenderer.invoke('git:read', projectId, rel),
  gitWrite: (projectId, rel, text, version) => ipcRenderer.invoke('git:write', projectId, rel, text, version),
  previewUrl: (projectId, rel, draft, assetToken) => ipcRenderer.invoke('file:preview-url', projectId, rel, draft, assetToken),
  renderMermaid: (source) => ipcRenderer.invoke('diagram:mermaid', source),
  cancelDiagrams: () => ipcRenderer.invoke('diagram:cancel'),
  openHtmlPreview: (projectId, rel) => ipcRenderer.invoke('file:open-html', projectId, rel),
  treeMenu: (projectId, rel, directory, point) => ipcRenderer.invoke('tree:menu', projectId, rel, directory, point),
  sidebarMenu: (projectId, kind, x, y) => ipcRenderer.invoke('sidebar:menu', projectId, kind, x, y),
  treeAction: (projectId, rel, directory, action) => ipcRenderer.invoke('tree:action', projectId, rel, directory, action),
  treeReference: (projectId, rel, kind, shell) => ipcRenderer.invoke('tree:reference', projectId, rel, kind, shell),
  documentMenu: (options, point) => ipcRenderer.invoke('file:menu', options, point),
  documentLink: (projectId, source, href) => ipcRenderer.invoke('file:link', projectId, source, href),
  paneMenu: (options, point) => ipcRenderer.invoke('workspace:menu', options, point),
  onPreviewCommand: (cb) => {
    const listener = (_event: Electron.IpcRendererEvent, url: string, command: 'source' | 'reload') => cb(url, command)
    ipcRenderer.on('file:preview-command', listener)
    return () => ipcRenderer.removeListener('file:preview-command', listener)
  },
  ptyCreate: (req) => ipcRenderer.invoke('pty:create', req),
  ptyWrite: (id, data, binary) => ipcRenderer.send('pty:write', id, data, binary),
  ptyShiftEnter: (id) => ipcRenderer.send('pty:shift-enter', id),
  ptyResize: (id, cols, rows) => ipcRenderer.send('pty:resize', id, cols, rows),
  ptyInterrupt: (id) => ipcRenderer.invoke('pty:interrupt', id),
  ptyKill: (id) => ipcRenderer.invoke('pty:kill', id),
  ptyRestart: (id) => ipcRenderer.invoke('pty:restart', id),
  ptyClose: (id) => ipcRenderer.invoke('pty:close', id),
  terminalHistory: (id) => ipcRenderer.invoke('terminal:history', id),
  exportTerminalHistory: (id) => ipcRenderer.invoke('terminal:export', id),
  saveTerminalHistory: (id, text) => ipcRenderer.send('terminal:history-save', id, text),
  onFlushTerminalHistory: (cb) => {
    const listener = () => { void cb().finally(() => ipcRenderer.send('terminal:history-flushed')) }
    ipcRenderer.on('terminal:history-flush', listener)
    return () => ipcRenderer.removeListener('terminal:history-flush', listener)
  },
  onPty: (cb) => {
    const listener = (_event: unknown, payload: PtyEvent) => cb(payload)
    ipcRenderer.on('pty:event', listener)
    return () => ipcRenderer.removeListener('pty:event', listener)
  },
  testExec: (req) => ipcRenderer.invoke('exec:test', req),
  testHost: (host) => ipcRenderer.invoke('host:test', host),
  winMin: () => ipcRenderer.invoke('win:min'),
  winMax: () => ipcRenderer.invoke('win:max'),
  winClose: () => ipcRenderer.invoke('win:close'),
  onCloseTab: (cb) => {
    const listener = () => cb()
    ipcRenderer.on('app:close-tab', listener)
    return () => { ipcRenderer.removeListener('app:close-tab', listener) }
  },
  winResize: (width, height) => ipcRenderer.invoke('win:resize', width, height),
  shot: (name) => ipcRenderer.invoke('app:shot', name),
  meta: () => ipcRenderer.invoke('app:meta')
}

contextBridge.exposeInMainWorld('awb', api)
