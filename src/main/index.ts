import './app-paths'
import { APP_AUTHOR, APP_HOMEPAGE } from '../shared/app-info'
import { createAppUpdates } from './app-updates'
import { ProjectSearch } from './project-search'
import { UpdateScheduler } from './update-scheduler'
import { t } from '../shared/i18n'
import { app, BrowserWindow, ipcMain, nativeTheme, shell } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import type { Settings } from '../shared/types'
import { agentMemory } from './agent-memory'
import { db, saveSettings } from './store'
import { popupNativeMenu } from './native-context-menu'
import { workbenchTheme } from '../shared/themes'
import { registerGitIpc } from './git-ipc'
import { registerFileIpc, treeIgnored } from './file-ipc'
import { registerExecutorIpc } from './executor-ipc'
import { registerMachineIpc } from './machine-ipc'
import { registerConfigPackageIpc } from './config-package'
import { ResourceIpc } from './resource-ipc'
import { closeAllSessions } from './pty'
import { closeRemoteReaders } from './remote-read'
import { clearAssetSnapshots } from './asset-snapshots'
import { ProjectTargets } from './project-target'
import { FilePublication } from './file-publication'
import { isPreviewUrl } from './preview'
import { ProjectTransfers } from './project-transfers'
import { registerWorkspaceIpc } from './workspace-ipc'
import { windowsTaskbarIcon } from './app-icon'
import { cancelDiagramRenderer, DiagramCancelled, disposeDiagramRenderer, renderMermaid } from './diagram-renderer'
import { pruneTerminalHistory } from './terminal-history'
import { flushRendererHistory, registerTerminalIpc } from './terminal-ipc'
import { registerWorkbenchMenus } from './workbench-menus'
import { AppShutdown } from './app-shutdown'

const windowsAppId = app.isPackaged ? 'com.pello.app' : 'com.pello.app.dev'
if (process.platform === 'win32') app.setAppUserModelId(windowsAppId)

app.setName('Pello')
if (process.env.AWB_CAPTURE) {
  app.commandLine.appendSwitch('force-device-scale-factor', '1')
  app.disableHardwareAcceleration()
}

let win: BrowserWindow | null = null
const resources = new ResourceIpc(() => win)
const projectTargets = new ProjectTargets(() => shutdown.closing)
const appUpdates = createAppUpdates((state) => { if (win && !win.isDestroyed()) win.webContents.send('app:update', state) })
const automaticUpdates = new UpdateScheduler(() => appUpdates.check(() => {
  const { autoCheckUpdates, autoDownloadUpdates } = db().settings
  return autoCheckUpdates && autoDownloadUpdates
}))
const filePublication = new FilePublication(projectTargets, () => win)
const transfers = new ProjectTransfers(projectTargets, filePublication, () => win)
const searches = new ProjectSearch(projectTargets, treeIgnored)
const shutdown = new AppShutdown(() => win, flushRendererHistory, async () => {
  searches.cancelAll()
  resources.cancelListing()
  const results = await Promise.allSettled([closeAllSessions(), transfers.shutdown(), filePublication.shutdown()])
  const failure = results.find((result) => result.status === 'rejected')
  if (failure) throw failure.reason
})

function broadcastTheme(theme: Settings['theme']): void {
  const color = workbenchTheme(theme).colors.side
  win?.setBackgroundColor(color)
  nativeTheme.themeSource = workbenchTheme(theme).mode
}

function createWindow(): void {
  const theme = db().settings.theme
  const iconDirectory = app.isPackaged ? process.resourcesPath : path.join(app.getAppPath(), 'assets')
  const windowsIconPath = process.platform === 'win32'
    ? windowsTaskbarIcon(path.join(iconDirectory, 'pello-rounded.ico'), app.getPath('userData')) : ''
  win = new BrowserWindow({
    icon: process.platform === 'win32' ? windowsIconPath : path.join(iconDirectory, 'pello-rounded.png'),
    width: 1440,
    height: 900,
    minWidth: 1024,
    minHeight: 680,
    useContentSize: true,
    x: process.env.AWB_CAPTURE ? 0 : undefined,
    y: process.env.AWB_CAPTURE ? 0 : undefined,
    frame: false,
    backgroundColor: workbenchTheme(theme).colors.side,
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false
    }
  })
  if (process.platform === 'win32') {
    // The taskbar group uses Shell relaunch metadata independently of WM_SETICON.
    win.setAppDetails({
      appId: windowsAppId,
      appIconPath: windowsIconPath,
      appIconIndex: 0,
      relaunchCommand: app.isPackaged ? `"${process.execPath}"` : `"${process.execPath}" "${app.getAppPath()}"`,
      relaunchDisplayName: 'Pello'
    })
  }
  win.once('ready-to-show', () => win?.show())
  // Reserve close-tab before Electron's native Window > Close accelerator.
  // Renderer preventDefault alone does not cover native key events in dialogs.
  win.webContents.on('before-input-event', (event, input) => {
    if (input.key.toLowerCase() !== 'w' || !(input.control || input.meta) || input.alt || input.shift) return
    event.preventDefault()
    if (input.type === 'keyDown' && !input.isAutoRepeat) win?.webContents.send('app:close-tab')
  })
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (event) => event.preventDefault())
  win.webContents.on('will-frame-navigate', (event) => { if (!event.isMainFrame && !isPreviewUrl(event.url)) event.preventDefault() })
  win.webContents.on('context-menu', (_event, params) => {
    // Controls with a dedicated context menu prevent the Chromium default.
    // Keep clipboard access inside native roles, including for password inputs.
    if (params.isEditable && params.frame === win?.webContents.mainFrame) {
      const flags = params.editFlags
      popupNativeMenu(win, [
        { role: 'cut', label: t("剪切"), enabled: flags.canCut },
        { role: 'copy', label: t("复制"), enabled: flags.canCopy },
        { role: 'paste', label: t("粘贴"), enabled: flags.canPaste },
        { type: 'separator' },
        { role: 'selectAll', label: t("全选"), enabled: flags.canSelectAll }
      ], undefined, params)
      return
    }
    if (!isPreviewUrl(params.frameURL)) return
    popupNativeMenu(win, [
      { id: 'source', label: t("源码模式"), click: () => win?.webContents.send('file:preview-command', params.frameURL, 'source') },
      { id: 'reload', label: t("刷新文件"), click: () => win?.webContents.send('file:preview-command', params.frameURL, 'reload') },
      { type: 'separator' }, { role: 'copy', label: t("复制") }, { role: 'selectAll', label: t("全选") }
    ], undefined, params)
  })
  const devUrl = process.env.ELECTRON_RENDERER_URL
  if (devUrl) {
    const url = process.env.AWB_CAPTURE ? devUrl + (devUrl.includes('?') ? '&' : '?') + 'capture=1' : devUrl
    void win.loadURL(url)
  } else {
    void win.loadFile(path.join(__dirname, '../renderer/index.html'), {
      query: process.env.AWB_CAPTURE ? { capture: '1' } : undefined
    })
  }
  shutdown.attach(win)
  win.on('closed', () => {
    resources.cancelListing()
    closeRemoteReaders()
    clearAssetSnapshots()
    searches.cancelAll()
    disposeDiagramRenderer()
    win = null
  })

}

function registerIpc(): void {
  for (const [channel, action] of Object.entries({
    'app:update-state': () => appUpdates.state,
    'app:update-check': () => appUpdates.check(() => db().settings.autoDownloadUpdates),
    'app:update-download': () => appUpdates.download(),
    'app:update-install': () => appUpdates.install(() => shutdown.prepareUpdate())
  })) ipcMain.handle(channel, (event) => {
    if (event.sender !== win?.webContents || event.senderFrame !== win.webContents.mainFrame) throw new Error(t("不允许此更新请求"))
    return action()
  })
  ipcMain.handle('diagram:mermaid', (event, source: string) => {
    if (!win || win.isDestroyed() || shutdown.closing) throw new Error(t("工作台正在关闭"))
    if (event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame) throw new Error(t("不允许此图表请求"))
    return renderMermaid(win, source).catch((error) => { if (error instanceof DiagramCancelled) return ''; throw error })
  })
  ipcMain.handle('diagram:cancel', (event) => {
    if (event.sender === win?.webContents && event.senderFrame === win?.webContents.mainFrame) cancelDiagramRenderer()
  })
  shutdown.register()
  ipcMain.handle('db:settings', (_e, settings: Settings) => {
    const next = saveSettings(settings)
    agentMemory.configure(next.settings.agentMemory)
    automaticUpdates.setEnabled(next.settings.autoCheckUpdates)
    broadcastTheme(settings.theme)
    return next
  })
  registerWorkspaceIpc(() => win)
  registerMachineIpc()
  registerConfigPackageIpc(() => win, () => shutdown.closing)
  registerExecutorIpc(() => shutdown.closing)
  resources.registerIpc()
  registerGitIpc(projectTargets, filePublication)
  registerFileIpc(projectTargets, filePublication, () => win)
  transfers.registerIpc()
  searches.registerIpc()
  registerWorkbenchMenus(projectTargets, () => win)
  agentMemory.configure(db().settings.agentMemory)
  registerTerminalIpc(() => win, () => shutdown.closing)
  ipcMain.handle('win:min', () => win?.minimize())
  ipcMain.handle('win:max', () => {
    if (!win) return
    if (win.isMaximized()) win.unmaximize()
    else win.maximize()
  })
  ipcMain.handle('win:close', () => win?.close())
  ipcMain.handle('win:resize', (_e, width: number, height: number) => {
    if (!win) return
    win.setSize(Math.max(1024, width), Math.max(680, height))
  })
  ipcMain.handle('app:shot', async (_e, name: string) => {
    if (!process.env.AWB_SHOTS || !win) return false
    const safe = path.basename(String(name)).replace(/[^\w.-]+/g, '_')
    const dir = process.env.AWB_SHOTS
    fs.mkdirSync(dir, { recursive: true })
    win.webContents.sendInputEvent({ type: 'mouseMove', x: 4, y: 4 })
    await new Promise((resolve) => setTimeout(resolve, 40))
    const image = await win.capturePage()
    fs.writeFileSync(path.join(dir, safe.endsWith('.png') ? safe : safe + '.png'), image.toPNG())
    return true
  })
  ipcMain.handle('app:homepage', () => shell.openExternal(APP_HOMEPAGE))
  ipcMain.handle('app:meta', () => ({
    version: app.getVersion(),
    author: APP_AUTHOR[db().settings.language || 'zh-CN'],
    homepage: APP_HOMEPAGE,
    capture: process.env.AWB_CAPTURE === '1',
    platform: process.platform,
    shots: !!process.env.AWB_SHOTS
  }))
}

app.whenReady().then(() => {
  registerIpc()
  pruneTerminalHistory(Object.values(db().sessions).flat().map((term) => term.id))
  createWindow()
  broadcastTheme(db().settings.theme)
  automaticUpdates.setEnabled(db().settings.autoCheckUpdates)
  app.once('will-quit', () => automaticUpdates.dispose())
})

app.on('window-all-closed', () => {
  app.quit()
})
