import { dialog, ipcMain, type BrowserWindow } from 'electron'
import fs from 'node:fs'
import { t } from '../shared/i18n'
import type { ShellKind } from '../shared/types'
import { closeAllSessions, closeSession, createSession, interruptSession, killSession, redactTerminalHistory, resizeSession, restartSession, writeSession, writeSessionShiftEnter } from './pty'
import { db } from './store'
import { clearAgentNotice, notifyAgent } from './agent-notification'
import { deleteTerminalHistory, flushTerminalRecording, loadTerminalHistory, saveTerminalHistory, terminalRecording } from './terminal-history'

export function flushRendererHistory(window: BrowserWindow | null): Promise<void> {
  if (!window || window.isDestroyed()) return Promise.resolve()
  return new Promise((resolve) => {
    const finish = () => { clearTimeout(timer); ipcMain.removeListener('terminal:history-flushed', listener); resolve() }
    const listener = (event: Electron.IpcMainEvent) => { if (event.sender === window.webContents) finish() }
    const timer = setTimeout(finish, 3000)
    ipcMain.on('terminal:history-flushed', listener)
    window.webContents.send('terminal:history-flush')
  })
}

export function registerTerminalIpc(getWindow: () => BrowserWindow | null, isClosing: () => boolean): void {
  ipcMain.handle('terminal:export', async (_event, id: string) => {
    if (typeof id !== 'string' || !Object.values(db().sessions).flat().some((term) => term.id === id)) throw new Error(t("终端不存在"))
    const win = getWindow()
    if (!win) throw new Error(t("窗口不可用"))
    await flushTerminalRecording(id)
    const source = terminalRecording(id)
    if (!fs.existsSync(source)) throw new Error(t("此终端尚无完整记录"))
    const choice = await dialog.showSaveDialog(win, { defaultPath: 'terminal-history.ansi', filters: [{ name: t("ANSI 终端记录"), extensions: ['ansi'] }] })
    if (!choice.canceled && choice.filePath) { await flushTerminalRecording(id); await fs.promises.copyFile(source, choice.filePath) }
  })

  ipcMain.handle('pty:create', (_e, req: { id: string; projectId: string; kind: string; shell: ShellKind; agentSessionId?: string }) => {
    if (isClosing()) throw new Error(t("工作台正在关闭"))
    return createSession((data) => {
      const window = getWindow()
      if (!window || window.isDestroyed()) return
      if (data.type === 'completed') {
        if (!isClosing()) notifyAgent(window, req.projectId, data.id)
        return
      }
      window.webContents.send('pty:event', data)
    }, req)
  })
  ipcMain.handle('terminal:history', (_e, id: string) => typeof id === 'string' && id ? loadTerminalHistory(id) : '')
  ipcMain.on('terminal:history-save', (_e, id: string, text: string) => {
    if (typeof id === 'string' && id && typeof text === 'string') saveTerminalHistory(id, redactTerminalHistory(id, text))
  })
  ipcMain.on('pty:write', (_e, id: string, data: string, binary = false) => { if (!isClosing()) writeSession(id, String(data), !!binary) })
  ipcMain.on('pty:shift-enter', (_e, id: string) => { if (!isClosing()) writeSessionShiftEnter(id) })
  ipcMain.on('pty:resize', (_e, id: string, cols: number, rows: number) => { if (!isClosing()) resizeSession(id, cols, rows) })
  ipcMain.handle('pty:interrupt', (_e, id: string) => isClosing() ? 'signal' : interruptSession(id))
  ipcMain.handle('pty:kill', (_e, id: string) => { if (!isClosing()) return killSession(id) })
  ipcMain.handle('pty:restart', (_e, id: string) => {
    if (isClosing()) throw new Error(t("工作台正在关闭"))
    return restartSession(id)
  })
  ipcMain.handle('pty:close', async (_e, id: string) => {
    if (isClosing()) return closeAllSessions()
    await closeSession(id)
    clearAgentNotice(id)
    await deleteTerminalHistory(id)
  })

}
