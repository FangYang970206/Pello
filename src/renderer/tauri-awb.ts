import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import type { WorkbenchApi } from '../shared/api'

type Handler = (payload: unknown) => void
const listeners = new Map<string, Set<Handler>>()
let listening = false
let bridgeReady = Promise.resolve()
const droppedPaths = new WeakMap<File, string>()
const terminalWrites = new Map<string, Promise<unknown>>()
const historyWrites = new Map<string, Promise<unknown>>()

function orderedCall(queue: Map<string, Promise<unknown>>, id: string, channel: string, args: unknown[]) {
  const pending = (queue.get(id) ?? Promise.resolve()).catch(() => {}).then(() => call(channel, args))
  queue.set(id, pending)
  void pending.finally(() => { if (queue.get(id) === pending) queue.delete(id) }).catch(() => {})
  return pending
}

function publish(channel: string, payload: unknown) {
  listeners.get(channel)?.forEach((callback) => callback(payload))
}

function subscribe(channel: string, callback: Handler) {
  const set = listeners.get(channel) ?? new Set<Handler>()
  set.add(callback)
  listeners.set(channel, set)
  return () => { set.delete(callback) }
}

let unsavedWrite = Promise.resolve()

async function call<T>(channel: string, args: unknown[] = []): Promise<T> {
  try {
    await bridgeReady
    return await invoke<T>('awb', { channel, args })
  } catch (error) {
    const message = typeof error === 'string' ? error : error instanceof Error ? error.message : String(error)
    throw new Error(message, { cause: error })
  }
}

const api: WorkbenchApi = {
  appUpdateState: () => call('app:update-state'),
  checkAppUpdate: () => call('app:update-check'),
  downloadAppUpdate: () => call('app:update-download'),
  installAppUpdate: async () => { await unsavedWrite; return call('app:update-install') },
  onAppUpdate: (callback) => subscribe('app:update', (payload) => callback(payload as Parameters<typeof callback>[0])),
  getState: () => call('db:get'),
  updateTerminalLibrary: (change) => call('db:terminal-library', [change]),
  terminalLibraryMenu: (kind, x, y) => call('terminal-library:menu', [kind, x, y]),
  localShells: () => call('shells:local'),
  saveSettings: (settings) => call('db:settings', [settings]),
  saveProjects: (projects) => call('db:projects', [projects]),
  saveCustom: (custom, bindings) => call('db:custom', bindings === undefined ? [custom] : [custom, bindings]),
  saveHosts: (hosts) => call('db:hosts', [hosts]),
  saveTemplate: (template) => call('templates:save', [template]),
  bindTemplate: (scope, templateId) => call('templates:bind', [scope, templateId]),
  deleteTemplate: (id) => call('templates:delete', [id]),
  resourceTargets: (hostId) => call('resources:targets', hostId === undefined ? [] : [hostId]),
  resourceList: (kind, agent, page, query) => call('resources:list', [kind, agent, page, query]),
  resourceToggle: (kind, agent, item, enabled) => call('resources:toggle', [kind, agent, item, enabled]),
  resourceDetail: (kind, agent, item) => call('resources:detail', [kind, agent, item]),
  openSkillFolder: (agent, item) => call('resources:skill-open', [agent, item]),
  deleteSkill: (agent, item) => call('resources:skill-delete', [agent, item]),
  addMcp: (name, config, agents) => call('resources:mcp', [name, config, agents]),
  openSkillRecommendation: (id) => call('resources:open-recommendation', [id]),
  scanResources: (kind, source, hostId) => call('resources:scan', hostId === undefined ? [kind, source] : [kind, source, hostId]),
  importMcpConfig: (source, agents, ids, hostId) => call('resources:import-mcp', hostId === undefined ? [source, agents, ids] : [source, agents, ids, hostId]),
  importSkills: (source, agents, names) => call('resources:skills', [source, agents, names]),
  pickResource: (kind) => call('resources:pick', [kind]),
  saveSessions: (projectId, terms, activeId, groups, selected) => call('db:sessions', [projectId, terms, activeId ?? null, groups, selected]),
  saveBranch: (projectId, branch) => call('db:branch', [projectId, branch]),
  setUnsavedChanges: (dirty) => { unsavedWrite = unsavedWrite.then(() => call('files:dirty', [dirty])).then(() => {}, () => {}) },
  pickDirectory: () => call('dialog:directory'),
  temporaryDirectory: (hostId) => call('temporary:directory', [hostId ?? 'local']),
  configureTemporaryDirectory: (root, hostId) => call('temporary:configure', [root, hostId ?? 'local']),
  createTemporarySession: (root, hostId) => call('temporary:create', [root ?? null, hostId ?? 'local']),
  checkPath: (hostId, input) => call('path:check', [hostId, input]),
  listDir: (hostId, input) => call('path:list', [hostId, input]),
  browseResources: (hostId, input, files) => call('resources:browse', [hostId, input, files]),
  gitStatus: (projectId, rescan) => call('git:status', [projectId, rescan ?? false]),
  gitDiff: (projectId, rel, untracked) => call('git:diff', [projectId, rel, untracked]),
  gitDiscard: (projectId, rel, untracked) => call('git:discard', [projectId, rel, untracked]),
  gitIgnore: (projectId, path, directory, repository) => call('git:ignore', [projectId, path, directory, repository]),
  gitTree: (projectId, rel) => call('git:tree', [projectId, rel ?? '']),
  treeIgnoreGet: (projectId) => call('tree:ignore-get', [projectId]),
  treeIgnoreSet: (projectId, rules) => call('tree:ignore-set', [projectId, rules]),
  treeCreate: (projectId, parent, name, directory) => call('tree:create', [projectId, parent, name, directory]),
  treeRename: (projectId, rel, name, directory) => call('tree:rename', [projectId, rel, name, directory]),
  treeMove: (projectId, rel, parent, directory) => call('tree:move', [projectId, rel, parent, directory]),
  treeTrash: (projectId, rel, directory) => call('tree:trash', [projectId, rel, directory]),
  transferPick: (projectId, parent, kind) => call('transfer:pick', [projectId, parent, kind]),
  droppedFilePath: (file) => droppedPaths.get(file) ?? '',
  transferDrop: async (projectId, parent, sources) => { await unsavedWrite; return call('transfer:drop', [projectId, parent, sources]) },
  transferCancel: (id) => call('transfer:cancel', [id]),
  transferDownload: (projectId, rel, directory) => call('transfer:download', [projectId, rel, directory ?? false]),
  transferDecide: (id, choice, applyToBatch) => call('transfer:decide', [id, choice, applyToBatch ?? false]),
  onReplacement: (callback) => subscribe('file:replacement', (payload) => callback(payload as Parameters<typeof callback>[0])),
  replacementReady: (id, allow) => { void call('file:replacement-ready', [id, allow]) },
  transferRetry: (id) => call('transfer:retry', [id]),
  transferKeepBoth: (id) => call('transfer:keep-both', [id]),
  transferDismiss: (id) => call('transfer:dismiss', [id]),
  onTransfer: (callback) => subscribe('transfer:update', (payload) => callback(payload as Parameters<typeof callback>[0])),
  treeSearchStart: (projectId, id, query) => call('tree:search-start', [projectId, id, query]),
  treeSearchNext: (id) => call('tree:search-next', [id]),
  treeSearchCancel: (id) => call('tree:search-cancel', [id]),
  contentSearchStart: (projectId, id, query, sensitive, regex, whole) => call('content:search-start', [projectId, id, query, sensitive, regex ?? false, whole ?? false]),
  contentSearchNext: (id) => call('content:search-next', [id]),
  contentSearchCancel: (id) => call('content:search-cancel', [id]),
  gitRead: (projectId, rel) => call('git:read', [projectId, rel]),
  gitRefresh: (projectId, rel, stamp) => call('git:refresh', [projectId, rel, stamp ?? null]),
  gitWrite: (projectId, rel, text, version) => call('git:write', [projectId, rel, text, version]),
  previewUrl: (projectId, rel, draft, assetToken) => call('file:preview-url', [projectId, rel, draft, assetToken]),
  renderMermaid: (source) => call('diagram:mermaid', [source]),
  cancelDiagrams: () => call('diagram:cancel'),
  openHtmlPreview: (projectId, rel) => call('file:open-html', [projectId, rel]),
  treeMenu: (projectId, rel, directory, point) => call('tree:menu', [projectId, rel, directory, point]),
  sidebarMenu: (projectId, kind, x, y) => call('sidebar:menu', [projectId, kind, x, y]),
  treeAction: (projectId, rel, directory, action) => call('tree:action', [projectId, rel, directory, action]),
  treeReference: (projectId, rel, kind, shell) => call('tree:reference', [projectId, rel, kind, shell]),
  documentMenu: (options, point) => call('file:menu', [options, point]),
  documentLink: (projectId, source, href) => call('file:link', [projectId, source, href]),
  paneMenu: (options, point) => call('workspace:menu', [options, point]),
  onPreviewCommand: (callback) => subscribe('file:preview-command', (payload) => { const value = payload as { url: string; command: 'source' | 'reload' }; callback(value.url, value.command) }),
  ptyCreate: (request) => call('pty:create', [request]),
  ptyWrite: (id, data, binary) => { void orderedCall(terminalWrites, id, 'pty:write', [id, data, binary ?? false]).catch(() => {}) },
  ptyShiftEnter: (id) => { void orderedCall(terminalWrites, id, 'pty:shift-enter', [id]).catch(() => {}) },
  ptyResize: (id, cols, rows) => { void call('pty:resize', [id, cols, rows]) },
  ptyInterrupt: (id) => call('pty:interrupt', [id]),
  ptyKill: (id) => call('pty:kill', [id]),
  ptyRestart: (id) => call('pty:restart', [id]),
  ptyClose: (id) => call('pty:close', [id]),
  terminalHistory: async (id) => { await historyWrites.get(id); return call('terminal:history', [id]) },
  exportTerminalHistory: async (id) => { await historyWrites.get(id); return call('terminal:export', [id]) },
  saveTerminalHistory: (id, text) => { void orderedCall(historyWrites, id, 'terminal:history-save', [id, text]).catch(() => {}) },
  onFlushTerminalHistory: (callback) => subscribe('terminal:history-flush', () => { void callback().then(() => Promise.all([...historyWrites.values()])).finally(() => { void call('terminal:history-flushed') }) }),
  onPty: (callback) => subscribe('pty:event', (payload) => callback(payload as Parameters<typeof callback>[0])),
  testExec: (request) => call('exec:test', [request]),
  testHost: (host) => call('host:test', [host]),
  winMin: () => call('win:min'),
  winMax: () => call('win:max'),
  winClose: async () => { await unsavedWrite; return call('win:close') },
  onCloseTab: (callback) => subscribe('workspace:close-tab', () => callback()),
  winResize: (width, height) => call('win:resize', [width, height]),
  shot: (name) => call('app:shot', [name]),
  meta: () => call('app:meta'),
  openHomepage: () => call('app:homepage')
}

/**
 * Keep the keyboard in the page when Tab would leave it at an end.
 *
 * The page is the only control in the window, but WebView2 is made for a window that has others: past the last control, or before the first with Shift+Tab, it hands the keyboard focus to the window around it and takes it back on the next key. Electron's window hands it straight back. Here one Tab at an end reached nothing, and a second was needed to get to the other end. So at an end the page turns the focus round itself, in the scope the focus is in: an open modal dialog, or the page when none is.
 *
 * Two listeners, one for each scope, because each has to be at the other end of the key's way. A native file dialog keeps the key to itself and stops it on its way up, so a listener that waits for the key to bubble to the page never hears it: the dialog's scope is heard on the way down. On the page a control may take Tab for its own use, as the source editor does for two spaces, and it is heard before anything above it only on the way up: there the listener is the last, and a key that was taken is left alone.
 */
function turnTabRoundAtEnds(): void {
  const modal = 'dialog[open], [role=dialog][aria-modal=true]'
  const controls = (scope: ParentNode): HTMLElement[] => [...scope.querySelectorAll<HTMLElement>('button, input, select, textarea, a[href], [tabindex]')]
    .filter((node) => !((node as HTMLButtonElement).disabled) && node.tabIndex >= 0 && !node.closest('[inert]') && node.getClientRects().length > 0)
  const topDialog = (): Element | undefined => [...document.querySelectorAll(modal)].pop()
  const turn = (event: KeyboardEvent, scope: ParentNode) => {
    const order = controls(scope)
    const index = order.findIndex((node) => node === document.activeElement)
    const atEnd = event.shiftKey ? index <= 0 : index === -1 || index === order.length - 1
    if (!atEnd || order.length === 0) return
    event.preventDefault()
    ;(event.shiftKey ? order[order.length - 1] : order[0]).focus()
  }
  const taken = (event: KeyboardEvent) => event.defaultPrevented || event.isComposing || event.ctrlKey || event.altKey || event.metaKey
  // On the way down: only inside the dialog that is on top.
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Tab' || taken(event)) return
    const dialog = topDialog()
    if (!dialog || !dialog.contains(document.activeElement)) return
    turn(event, dialog)
  }, true)
  // On the way up, after the control the key was typed in: only on the page,
  // with no dialog on top of it.
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Tab' || taken(event) || topDialog()) return
    turn(event, document)
  })
}

/** Install `window.awb` when the page is hosted by Tauri. Electron keeps using the preload bridge. */
export function installTauriWorkbench(): boolean {
  if (!('__TAURI_INTERNALS__' in window)) return false
  if (!listening) {
    listening = true
    let files: File[] = []
    let previous: Element | null = null
    const drag = (type: string, position?: { x: number; y: number }) => {
      const x = (position?.x ?? 0) / devicePixelRatio, y = (position?.y ?? 0) / devicePixelRatio
      const target = type === 'dragleave' ? previous : document.elementFromPoint(x, y)
      if (!target) return
      const dataTransfer = new DataTransfer()
      for (const file of files) dataTransfer.items.add(file)
      if (previous && target !== previous) previous.dispatchEvent(new DragEvent('dragleave', { bubbles: true, cancelable: true, dataTransfer, clientX: x, clientY: y }))
      target.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer, clientX: x, clientY: y }))
      previous = type === 'drop' || type === 'dragleave' ? null : target
      if (!previous) files = []
    }
    bridgeReady = Promise.all([
      listen<{ channel: string; payload: unknown }>('awb', (event) => publish(event.payload.channel, event.payload.payload)),
      listen<{ paths: string[]; position: { x: number; y: number } }>('tauri://drag-enter', (event) => {
        files = event.payload.paths.map((path) => {
          const file = new File([], path.split(/[\\/]/).pop() ?? path)
          droppedPaths.set(file, path)
          return file
        })
        drag('dragenter', event.payload.position)
        drag('dragover', event.payload.position)
      }),
      listen<{ position: { x: number; y: number } }>('tauri://drag-over', (event) => drag('dragover', event.payload.position)),
      listen<{ position: { x: number; y: number } }>('tauri://drag-drop', (event) => drag('drop', event.payload.position)),
      listen('tauri://drag-leave', () => drag('dragleave'))
    ]).then(() => {})
  }
  window.awb = api
  document.addEventListener('keydown', (event) => {
    if (!event.ctrlKey || event.altKey || event.metaKey || event.key.toLowerCase() !== 'w') return
    event.preventDefault()
    event.stopImmediatePropagation()
    if (!event.repeat && !event.isComposing) publish('workspace:close-tab', null)
  }, true)
  window.addEventListener('message', (event) => {
    if (event.data?.type !== 'pello-preview-context') return
    const frame = [...document.querySelectorAll('iframe')].find((frame) => frame.contentWindow === event.source)
    if (!frame || !frame.getClientRects().length) return
    const url = frame.src
    void call<string | null>('preview:menu').then((command) => {
      if (frame.src === url && (command === 'source' || command === 'reload')) publish('file:preview-command', { url, command })
    })
  })
  turnTabRoundAtEnds()
  return true
}
