import { dialog, ipcMain, type BrowserWindow } from 'electron'
import { t } from '../shared/i18n'
import type { Project, SavedTerm, WorkSession } from '../shared/types'
import { installedExecutors } from './executor-ipc'
import { db, mutate, writeSessions } from './store'
import { updateTerminalLibrary } from './terminal-library'
import { configureTemporaryDirectory, createTemporarySession, temporaryDirectory } from './temporary-sessions'

export function registerWorkspaceIpc(getWindow: () => BrowserWindow | null): void {
  ipcMain.handle('temporary:directory', (_event, hostId?: string) => temporaryDirectory(hostId))
  ipcMain.handle('temporary:configure', (_event, root: string, hostId?: string) => {
    if (typeof root !== 'string') throw new Error(t("临时目录无效"))
    return configureTemporaryDirectory(root, hostId)
  })
  ipcMain.handle('temporary:create', (_event, root?: string, hostId?: string, directoryName?: string) => {
    if (root !== undefined && typeof root !== 'string') throw new Error(t("临时目录无效"))
    return createTemporarySession(root, hostId, directoryName)
  })
  ipcMain.handle('db:get', async () => ({ db: db(), installed: await installedExecutors() }))
  ipcMain.handle('db:terminal-library', (_e, change: unknown) => mutate((draft) => {
    draft.terminalLibrary = updateTerminalLibrary(draft.terminalLibrary, change)
  }).terminalLibrary)
  ipcMain.handle('db:projects', (_e, projects: Project[]) => mutate((draft) => {
    draft.projects = projects
    if (draft.treeIgnores) for (const id of Object.keys(draft.treeIgnores)) if (!projects.some((project) => project.id === id)) delete draft.treeIgnores[id]
  }))
  ipcMain.handle('db:sessions', (_e, projectId: string, terms: SavedTerm[], activeId?: string | null, groups?: WorkSession[], selected?: string) => mutate((draft) => {
    const project = draft.projects.find((item) => item.id === projectId)
    if (!project) {
      delete draft.sessions[projectId]; delete draft.activeTab[projectId]
      if (draft.workSessions) delete draft.workSessions[projectId]
      if (draft.activeSession) delete draft.activeSession[projectId]
      return
    }
    // Sleep ownership lives in the main process. A stale renderer save must not wake or retarget a terminal.
    const sleeping = new Map(draft.sessions[projectId]?.filter(term => term.sleepKey).map(term => [term.id, term]))
    writeSessions(draft, project, terms, activeId, groups, selected)
    for (const term of draft.sessions[projectId] || []) {
      const saved = sleeping.get(term.id)
      if (saved) Object.assign(term, { sleepKey: saved.sleepKey, kind: saved.kind, shell: saved.shell, agentSessionId: saved.agentSessionId })
      else delete term.sleepKey
    }
  }))
  ipcMain.handle('db:branch', (_e, projectId: string, branch: string) => mutate((draft) => {
    const project = draft.projects.find((p) => p.id === projectId)
    if (project) project.branch = branch
  }))

  ipcMain.handle('dialog:directory', async () => {
    const win = getWindow()
    if (!win) return null
    const result = await dialog.showOpenDialog(win, { properties: ['openDirectory'] })
    if (result.canceled || !result.filePaths[0]) return null
    return result.filePaths[0]
  })

}
