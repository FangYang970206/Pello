import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { dialog, ipcMain, type BrowserWindow } from 'electron'
import { t } from '../shared/i18n'
import type { ReplacementEvent } from '../shared/types'
import { treePath, validateEntryName, type Target } from './project-paths'
import { moveTreeEntry, renameTreeEntry } from './project-tree'
import { writeFile } from './file-content'
import { invalidatePreview } from './preview'
import type { ProjectTargets, ProjectTarget } from './project-target'
import { replaceTreeMove, treeEntryVersion } from './remote-replace'
import { db } from './store'

type WriteScope = { machine: string; full: string; directory: boolean; platform: Target['platform'] }

function writeScope(target: Target, relative: string, directory: boolean, missing: boolean): WriteScope {
  const paths = target.platform === 'windows' ? path.win32 : path.posix
  let full: string
  if (missing) {
    const parts = relative.replaceAll('\\', '/').split('/'), name = parts.pop()!
    validateEntryName(name, target.platform)
    full = paths.join(treePath(target, parts.join('/')).full, name)
  } else full = treePath(target, relative).full
  const { host } = target
  return {
    machine: host && host.id !== 'local' ? JSON.stringify([host.addr, host.port, host.user]) : 'local',
    full: target.platform === 'windows' ? full.toLowerCase() : full,
    directory,
    platform: target.platform,
  }
}

function includesPath(root: string, candidate: string, paths: typeof path.posix): boolean {
  const relative = paths.relative(root, candidate)
  return relative !== '..' && !relative.startsWith('..' + paths.sep) && !paths.isAbsolute(relative)
}

function overlaps(a: WriteScope, b: WriteScope): boolean {
  if (a.machine !== b.machine || a.platform !== b.platform) return false
  const paths = a.platform === 'windows' ? path.win32 : path.posix
  return a.full === b.full || (a.directory && includesPath(a.full, b.full, paths)) || (b.directory && includesPath(b.full, a.full, paths))
}

function replacementTargets({ project: owner, target, host }: ProjectTarget, resolved: ReturnType<typeof treePath>, directory: boolean) {
  const targets = [{ projectId: owner.id, path: resolved.relative }]
  const { projects, hosts } = db()
  const paths = target.platform === 'windows' ? path.win32 : path.posix
  for (const project of projects) {
    if (project.id === owner.id) continue
    const alias = hosts.find((item) => item.id === project.host)
    const same = alias && (host.id === 'local' ? alias.id === 'local' :
      alias.id !== 'local' && alias.addr === host.addr && alias.port === host.port && alias.user === host.user && alias.platform === host.platform)
    if (!same) continue
    let root = project.path
    if (host.id === 'local') { try { root = fs.realpathSync(root) } catch { continue } }
    if (includesPath(root, resolved.full, paths)) {
      targets.push({ projectId: project.id, path: paths.relative(root, resolved.full).replaceAll('\\', '/') })
    } else if (directory && includesPath(resolved.full, root, paths)) {
      targets.push({ projectId: project.id, path: '' })
    }
  }
  return targets
}

export class FilePublication {
  private readonly locks = new Set<WriteScope>()
  private readonly running = new Set<Promise<unknown>>()
  private readonly answers = new Map<string, (allow: boolean) => void>()
  private readonly dialogs = new Set<AbortController>()

  constructor(private readonly targets: ProjectTargets, private readonly getWindow: () => BrowserWindow | null) {}

  registerIpc(): void {
    ipcMain.on('file:replacement-ready', (event, id: string, allow: boolean) => {
      if (event.sender === this.getWindow()?.webContents && typeof allow === 'boolean') this.answers.get(id)?.(allow)
    })
  }

  private async locked<Result>(scope: WriteScope, busy: string, run: () => Promise<Result>): Promise<Result> {
    if ([...this.locks].some((active) => overlaps(scope, active))) throw new Error(busy)
    this.locks.add(scope)
    const operation = Promise.resolve().then(run)
    this.running.add(operation)
    try { return await operation }
    finally { this.running.delete(operation); this.locks.delete(scope) }
  }

  write<Result>(captured: ProjectTarget, relative: string, missing: boolean, run: () => Promise<Result>): Promise<Result> {
    return this.locked(writeScope(captured.target, relative, false, missing), t("文件正在进行其他写入操作"), () => {
      this.targets.assertCurrent(captured)
      return run()
    })
  }

  save(projectId: string, relative: string, text: string, version: string | null) {
    const captured = this.targets.resolve(projectId)
    return this.write(captured, relative, version === null, () => writeFile(captured.target, relative, text, version))
  }

  async rename(projectId: string, relative: string, name: string, directory: boolean): Promise<string> {
    const captured = this.targets.resolve(projectId)
    const { target } = captured
    return this.locked(writeScope(target, relative, directory, false), t("文件正在保存或进行其他操作"), async () => {
      this.targets.assertCurrent(captured)
      const next = await renameTreeEntry(target, relative, name, directory)
      invalidatePreview(projectId, relative.replaceAll('\\', '/'))
      return next
    })
  }

  async move(projectId: string, relative: string, parent: string, directory: boolean): Promise<string | null> {
    const captured = this.targets.resolve(projectId)
    const { target, host } = captured
    const source = treePath(target, relative).relative
    return this.locked(writeScope(target, source, directory, false), t("文件正在保存或进行其他操作"), async () => {
      this.targets.assertCurrent(captured)
      const next = await moveTreeEntry(target, source, parent, directory)
      if (next.conflict) {
        const signal = new AbortController().signal
        const [fromVersion, toVersion] = await Promise.all([treeEntryVersion(target, source, signal), treeEntryVersion(target, next.path, signal)])
        const kind = directory ? 'd:' : 'f:'
        if (!fromVersion.startsWith(kind) || !toVersion.startsWith(kind)) throw new Error(t("移动冲突：文件类型不同或对象已更改"))
        this.targets.assertCurrent(captured)
        const win = this.getWindow()
        if (!win || win.isDestroyed()) return null
        const dialogController = new AbortController()
        this.dialogs.add(dialogController)
        const answer = await dialog.showMessageBox(win, {
          type: 'warning', title: t("覆盖同名对象？"),
          message: t("目标已存在：{{0}}", next.path),
          detail: directory ? t("覆盖将替换整个目标文件夹及其内容。") : t("覆盖将替换目标文件的内容。"),
          buttons: [t("取消"), t("覆盖")], defaultId: 0, cancelId: 0, noLink: true, signal: dialogController.signal,
        }).finally(() => this.dialogs.delete(dialogController))
        if (answer.response !== 1) return null
        this.targets.assertCurrent(captured)
        let warning: string | undefined
        await this.guardReplacement(projectId, host.id === 'local' ? treePath(target, next.path).full : next.path, async () => {
          warning = await replaceTreeMove(target, source, next.path, fromVersion, toVersion)
        }, signal, directory)
        if (warning) void dialog.showMessageBox(win, { type: 'warning', message: warning })
      }
      invalidatePreview(projectId, source)
      return next.path
    })
  }

  async guardReplacement(projectId: string, destination: string, operation: () => Promise<void>, signal: AbortSignal, directory = false): Promise<void> {
    const captured = this.targets.resolve(projectId)
    const { target, host } = captured
    const relative = host.id === 'local' ? path.relative(fs.realpathSync(target.cwd), fs.realpathSync(destination)).replaceAll('\\', '/') : destination
    const resolved = treePath(target, relative)
    if (resolved.relative === '.' || (host.id === 'local' && !(directory ? fs.lstatSync(destination).isDirectory() : fs.lstatSync(destination).isFile()))) {
      throw new Error(t("不能覆盖项目根目录或不支持的对象"))
    }
    const targets = replacementTargets(captured, resolved, directory)
    const event: ReplacementEvent = { id: randomUUID(), projectId, path: resolved.relative, directory, caseInsensitive: target.platform === 'windows', targets, phase: 'prepare' }
    await this.locked(writeScope(target, resolved.relative, directory, false), t("文件正在保存或进行其他操作"), async () => {
      let success = false
      try {
        const window = this.getWindow()
        if (!window || window.isDestroyed() || signal.aborted) throw new Error(t("覆盖已取消"))
        const allowed = await new Promise<boolean>((resolve) => {
          const abort = () => finish(false)
          const finish = (allow: boolean) => {
            signal.removeEventListener('abort', abort)
            this.answers.delete(event.id)
            resolve(allow)
          }
          this.answers.set(event.id, finish)
          signal.addEventListener('abort', abort, { once: true })
          window.webContents.send('file:replacement', event)
        })
        if (!allowed || signal.aborted) throw new Error(t("覆盖已取消，原文件和草稿已保留"))
        this.targets.assertCurrent(captured)
        await operation()
        success = true
        for (const item of targets) invalidatePreview(item.projectId, item.path)
      } finally {
        this.answers.get(event.id)?.(false)
        const window = this.getWindow()
        if (window && !window.isDestroyed()) window.webContents.send('file:replacement', { ...event, phase: 'finish', success } satisfies ReplacementEvent)
      }
    })
  }

  async shutdown(): Promise<void> {
    for (const controller of this.dialogs) controller.abort()
    for (const answer of this.answers.values()) answer(false)
    await Promise.allSettled(this.running)
  }
}
