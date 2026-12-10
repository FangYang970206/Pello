import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { dialog, ipcMain, type BrowserWindow } from 'electron'
import { ConflictPolicy } from '../shared/file-conflicts'
import { t } from '../shared/i18n'
import type { TransferSnapshot, TreeEntry } from '../shared/types'
import { DownloadManager } from './downloads'
import type { FilePublication } from './file-publication'
import { checkedTreeEntries, treePath } from './project-paths'
import type { ProjectTarget, ProjectTargets } from './project-target'
import { uploadRemoteSources, type UploadChoice, type UploadConflict } from './remote-file'
import { TransferManager } from './transfer'

type UploadRetry = { source: string; parent: string }
type UploadTask = {
  projectId: string; identity: string; entries: UploadRetry[]; conflicts: UploadRetry[]; complete: boolean
  controller: AbortController; decide?: (choice: UploadChoice, applyToBatch: boolean) => void; completion?: Promise<void>
}

export class ProjectTransfers {
  private readonly uploads = new Map<string, UploadTask>()
  private readonly imports: TransferManager
  private readonly downloads: DownloadManager

  constructor(private readonly targets: ProjectTargets, private readonly publication: FilePublication, private readonly getWindow: () => BrowserWindow | null) {
    this.imports = new TransferManager((snapshot) => this.emit(snapshot),
      (id, destination, run, signal) => publication.guardReplacement(id, destination, run, signal))
    this.downloads = new DownloadManager((id) => {
      const { target, identity } = targets.resolve(id)
      return { target, identity }
    }, (snapshot) => this.emit(snapshot))
  }

  private emit(snapshot: TransferSnapshot): void {
    const window = this.getWindow()
    if (window && !window.isDestroyed()) window.webContents.send('transfer:update', snapshot)
  }

  private startImport(captured: ProjectTarget, parent: string, sources: string[]): string {
    const { target, host, project } = captured
    if (host.id !== 'local') return this.startRemoteUpload(project.id, parent, sources)
    const destination = treePath(target, parent).full
    if (!fs.statSync(destination).isDirectory()) throw new Error(t("目标不是目录"))
    return this.imports.start(sources, destination, project.id, () => this.targets.assertCurrent(captured))
  }

  private validateImport(id: string): void {
    const context = this.imports.context(id)
    const { target, host } = this.targets.resolve(context.projectId)
    if (host.id !== 'local') throw new Error(t("项目环境已更改"))
    const projectRoot = fs.realpathSync(target.cwd)
    const resolved = treePath(target, path.relative(projectRoot, context.root)).full
    if (!fs.statSync(resolved).isDirectory()) throw new Error(t("目标不是目录"))
  }

  private startRemoteUpload(projectId: string, parent: string, sources: string[], retryEntries?: UploadRetry[], keepBoth = false): string {
    const { target, host, identity } = this.targets.resolve(projectId)
    if (host.id === 'local') throw new Error(t("项目环境已更改"))
    const destination = treePath(target, parent).full
    const id = randomUUID(), controller = new AbortController()
    for (const [key, history] of this.uploads) if (this.uploads.size >= 50 && history.complete) this.uploads.delete(key)
    const history: UploadTask = { projectId, identity, entries: [], conflicts: [], complete: false, controller }
    this.uploads.set(id, history)
    const snapshot: TransferSnapshot = { id, projectId, state: 'running', current: '', destination, bytes: 0, total: 0, items: [], direction: 'upload', overallBytes: 0, phase: 'preparing' }
    const emit = () => this.emit(snapshot)
    history.completion = new Promise<void>((done) => setImmediate(() => {
      emit()
      let last = 0
      let previousBytes = 0
      let progressTimer: ReturnType<typeof setTimeout> | undefined
      const policy = new ConflictPolicy()
      const progress = (source: string, bytes: number, total: number) => {
        if (bytes === 0) previousBytes = 0
        snapshot.overallBytes = (snapshot.overallBytes || 0) + Math.max(0, bytes - previousBytes)
        previousBytes = bytes; snapshot.phase = 'transferring'
        snapshot.current = source; snapshot.bytes = bytes; snapshot.total = total
        const remaining = 100 - (Date.now() - last)
        if (remaining <= 0) { if (progressTimer) clearTimeout(progressTimer); progressTimer = undefined; last = Date.now(); emit() }
        else if (!progressTimer) progressTimer = setTimeout(() => { progressTimer = undefined; last = Date.now(); emit() }, remaining)
      }
      const result = (source: string, rel: string, error?: string, skipped = false) => {
        const separator = target.platform === 'windows' ? '\\' : '/'
        const itemPath = `${target.cwd.replace(/[\\/]+$/, '')}${separator}${rel.replaceAll('/', separator)}`
        if (error && error !== '部分内容未能上传') (skipped ? history.conflicts : history.entries).push({ source, parent: rel.split('/').slice(0, -1).join('/') })
        snapshot.items.push({ source, destination: itemPath, status: skipped ? 'conflict' : error ? 'failed' : 'done', ...(error ? { error } : {}) }); emit()
      }
      const decide = async (conflict: UploadConflict): Promise<UploadChoice> => {
        if (controller.signal.aborted) throw new Error(t("传输已取消"))
        if (keepBoth) return 'keep'
        const remembered = policy.get(conflict)
        if (remembered) return remembered
        const pending = { source: conflict.source, destination: treePath(target, conflict.relative).full, status: 'conflict' as const, mergeable: conflict.mergeable, replaceable: conflict.replaceable }
        snapshot.items.push(pending); snapshot.state = 'conflicts'
        const choice = await new Promise<UploadChoice>((resolve) => {
          const abort = () => finish('cancel', false)
          const finish = (value: UploadChoice, apply: boolean) => {
            policy.validate(conflict, value)
            if (apply) policy.remember(conflict, value)
            controller.signal.removeEventListener('abort', abort); history.decide = undefined; resolve(value)
          }
          history.decide = finish; controller.signal.addEventListener('abort', abort, { once: true }); emit()
        })
        snapshot.items = snapshot.items.filter((item) => item !== pending)
        if (choice === 'cancel') controller.abort()
        else {
          this.targets.requireIdentity(projectId, history.identity)
          snapshot.state = 'running'; emit()
        }
        return choice
      }
      const operation = async () => {
        const replace = (relative: string, write: () => Promise<void>, directory = false) => {
          this.targets.requireIdentity(projectId, history.identity)
          return this.publication.guardReplacement(projectId, relative, write, controller.signal, directory)
        }
        const options = {
          validate: () => this.targets.requireIdentity(projectId, history.identity),
          automatic: !keepBoth,
          planned: (bytes: number) => { snapshot.overallTotal = (snapshot.overallTotal || 0) + bytes; emit() },
          publishing: () => { snapshot.phase = 'publishing'; emit() },
          file: (relative: string) => { snapshot.destination = treePath(target, relative.split('/').slice(0, -1).join('/')).full },
          warning: (message: string) => { snapshot.warnings = [...(snapshot.warnings || []), message]; emit() },
        }
        const upload = (folder: string, items: string[]) =>
          uploadRemoteSources(target, folder, items, controller.signal, progress, result, decide, replace, options)
        if (retryEntries) {
          for (const entry of retryEntries) await upload(entry.parent, [entry.source])
        } else await upload(parent, sources)
      }
      void operation().then(() => { snapshot.state = 'completed' }).catch((error: unknown) => {
        snapshot.state = controller.signal.aborted ? 'cancelled' : 'completed'
        if (!controller.signal.aborted) snapshot.items.push({ source: '', destination, status: 'failed', error: error instanceof Error ? error.message : t("上传失败") })
      }).finally(() => { if (progressTimer) clearTimeout(progressTimer); history.complete = true; emit(); done() })
    }))
    return id
  }

  async shutdown(): Promise<void> {
    const pending = [...this.uploads.values()].filter((task) => !task.complete)
    for (const task of pending) task.controller.abort()
    await Promise.allSettled([this.imports.shutdown(), this.downloads.shutdown(), ...pending.map((task) => task.completion)])
  }

  registerIpc(): void {
    ipcMain.handle('transfer:pick', async (_e, projectId: string, parent: string, kind: 'files' | 'directory') => {
      const captured = this.targets.resolve(projectId)
      const win = this.getWindow()
      if (!win || (kind !== 'files' && kind !== 'directory')) throw new Error(t("导入参数无效"))
      const choice = await dialog.showOpenDialog(win, { title: t("选择导入来源"), properties: kind === 'files' ? ['openFile', 'multiSelections'] : ['openDirectory'] })
      if (choice.canceled || !choice.filePaths.length) return null
      return this.startImport(this.targets.assertCurrent(captured), parent, choice.filePaths)
    })
    ipcMain.handle('transfer:cancel', (_e, id: string) => {
      if (typeof id !== 'string') return
      this.imports.cancel(id)
      const upload = this.uploads.get(id)
      if (!upload?.complete) upload?.controller.abort()
      this.downloads.cancel(id)
    })
    ipcMain.handle('transfer:download', async (_e, projectId: string, rel: string, directory = false) => {
      const win = this.getWindow()
      if (!win || typeof rel !== 'string' || typeof directory !== 'boolean') throw new Error(t("下载参数无效"))
      const captured = this.targets.resolve(projectId)
      const { target, host } = captured
      if (host.id === 'local' || treePath(target, rel).relative === '.') throw new Error(t("请选择远程对象"))
      let destination: string
      if (directory) {
        const choice = await dialog.showOpenDialog(win, { title: t("选择下载位置"), properties: ['openDirectory', 'createDirectory'] })
        if (choice.canceled || !choice.filePaths[0]) return null
        destination = choice.filePaths[0]
      } else {
        const choice = await dialog.showSaveDialog(win, { title: t("下载文件"), defaultPath: rel.split('/').pop(), properties: ['createDirectory', 'showOverwriteConfirmation'] })
        if (choice.canceled || !choice.filePath) return null
        destination = choice.filePath
      }
      this.targets.assertCurrent(captured)
      return this.downloads.start(projectId, rel, destination, directory, captured.identity)
    })
    ipcMain.handle('transfer:download-many', async (_e, projectId: string, entries: TreeEntry[]) => {
      const win = this.getWindow()
      if (!win) throw new Error(t("窗口不可用"))
      const captured = this.targets.resolve(projectId)
      if (captured.host.id === 'local') throw new Error(t("请选择远程对象"))
      const sources = checkedTreeEntries(captured.target, entries)
      const choice = await dialog.showOpenDialog(win, { title: t("选择下载位置"), properties: ['openDirectory', 'createDirectory'] })
      if (choice.canceled || !choice.filePaths[0]) return null
      this.targets.assertCurrent(captured)
      return this.downloads.startMany(projectId, sources, choice.filePaths[0], captured.identity)
    })
    ipcMain.handle('transfer:decide', (_e, id: string, choice: UploadChoice, applyToBatch = false) => {
      if (!['skip', 'keep', 'cancel', 'merge', 'overwrite'].includes(choice) || typeof applyToBatch !== 'boolean') throw new Error(t("冲突处理方式无效"))
      const remote = this.uploads.get(id)?.decide
      if (remote) { remote(choice, applyToBatch); return }
      if (choice !== 'cancel') this.validateImport(id)
      this.imports.decide(id, choice, applyToBatch)
    })
    ipcMain.handle('transfer:dismiss', (_e, id: string) => {
      if (typeof id !== 'string') return
      this.imports.dismiss(id)
      this.downloads.dismiss(id)
      if (this.uploads.get(id)?.complete) this.uploads.delete(id)
    })
    ipcMain.handle('transfer:retry', (_e, id: string) => {
      if (this.downloads.has(id)) return this.downloads.retry(id)
      const remote = this.uploads.get(id)
      if (remote) {
        if (!remote.complete || !remote.entries.length) throw new Error(t("没有可重试的失败项"))
        this.targets.requireIdentity(remote.projectId, remote.identity)
        return this.startRemoteUpload(remote.projectId, '', [], remote.entries)
      }
      this.validateImport(id)
      return this.imports.retry(id)
    })
    ipcMain.handle('transfer:keep-both', (_e, id: string) => {
      const remote = this.uploads.get(id)
      if (remote) {
        if (!remote.complete || !remote.conflicts.length) throw new Error(t("没有同名冲突项"))
        this.targets.requireIdentity(remote.projectId, remote.identity)
        return this.startRemoteUpload(remote.projectId, '', [], remote.conflicts, true)
      }
      this.validateImport(id); return this.imports.keepBoth(id)
    })
    ipcMain.handle('transfer:drop', (_e, projectId: string, parent: string, sources: string[]) => {
      const captured = this.targets.resolve(projectId)
      if (!Array.isArray(sources) || !sources.length || sources.length > 1000 || sources.some((item) => typeof item !== 'string' || !path.isAbsolute(item) || item.includes('\0'))) throw new Error(t("无法读取拖入文件的本机路径"))
      return this.startImport(captured, parent, sources)
    })
  }
}
