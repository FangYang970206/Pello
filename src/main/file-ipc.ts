import { clipboard, dialog, ipcMain, shell, type BrowserWindow } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import type { TreeTextCopyFormat } from '../shared/api'
import { t } from '../shared/i18n'
import type { ShellKind, TreeEntry } from '../shared/types'
import { installedEditors, launchEditor } from './external-editors'
import { readFile } from './file-content'
import { copyLocalTreeEntry, copyToNewFile } from './file-copy'
import type { FilePublication } from './file-publication'
import { bashQuote, psQuote } from './platform'
import { invalidatePreview, openHtmlPreview, previewUrl } from './preview'
import { checkedTreeEntries, treePath, validateEntryName, type Target } from './project-paths'
import { readRemoteEntry } from './remote-read'
import type { ProjectTarget, ProjectTargets } from './project-target'
import { copyRemoteTreeEntry } from './remote-replace'
import { createTreeEntry, fileTree, removeRemoteEntry, TREE_DEFAULT_IGNORE } from './project-tree'
import { db, mutate, validTreeIgnores } from './store'

export function treeIgnored(projectId: string): Set<string> {
  return new Set(db().treeIgnores?.[projectId] ?? TREE_DEFAULT_IGNORE)
}

async function terminalFile(target: Target, input: string): Promise<string> {
  if (typeof input !== 'string' || !input || input.length > 8192 || /[\0\r\n]/.test(input)) throw new Error(t("非法文件路径"))
  const windows = target.platform === 'windows'
  const paths = windows ? path.win32 : path.posix
  let name = input.replaceAll('\\', '/')
  // Git Bash and WSL print drive paths as /c/... and /mnt/c/...
  if (windows) name = name.replace(/^\/(?:mnt\/)?([a-z])\//i, '$1:/')
  if (/^[a-z]:/i.test(name) && (!windows || name[2] !== '/')) throw new Error(t("非法文件路径"))
  const rel = paths.relative(target.cwd, paths.resolve(target.cwd, name)).replaceAll('\\', '/')
  if (!rel || rel === '..' || rel.startsWith('../') || paths.isAbsolute(rel)) throw new Error(t("路径超出项目目录"))
  for (const part of rel.split('/')) validateEntryName(part, target.platform)
  try {
    const { full } = treePath(target, rel)
    if (target.host) {
      // Probe through the same bounded SSH reader. LARGE also proves a regular file exists.
      await readRemoteEntry(target, rel, 1)
      return rel
    }
    if (!(await fs.promises.stat(full)).isFile()) throw new Error(t("不是普通文件"))
    return path.relative(fs.realpathSync.native(target.cwd), full).replaceAll('\\', '/')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new Error(t("文件不存在"), { cause: error })
    throw error
  }
}

export function registerFileIpc(projectTargets: ProjectTargets, filePublication: FilePublication, getWindow: () => BrowserWindow | null): void {
  const projectTarget = (projectId: string) => projectTargets.resolve(projectId)
  let copied: { captured: ProjectTarget; entries: TreeEntry[] } | undefined
  ipcMain.handle('tree:copy', (_e, projectId: string, entries: TreeEntry[]) => {
    const captured = projectTarget(projectId)
    copied = { captured, entries: checkedTreeEntries(captured.target, entries) }
  })
  ipcMain.handle('tree:copy-text', (_e, projectId: string, paths: string[], format: TreeTextCopyFormat) => {
    if (!Array.isArray(paths) || !paths.length || (format !== 'name' && format !== 'reference')) throw new Error(t("文件选择无效"))
    const { target } = projectTarget(projectId)
    const values = paths.map((relative) => {
      if (typeof relative !== 'string' || !relative) throw new Error(t("文件选择无效"))
      const resolved = treePath(target, relative)
      if (resolved.relative === '.' || resolved.relative !== relative) throw new Error(t("文件选择无效"))
      return format === 'name' ? path.posix.basename(relative) : `@${relative}`
    })
    clipboard.writeText(values.join(' '))
  })
  ipcMain.handle('tree:paste', async (_e, projectId: string, rel: string) => {
    if (!copied || copied.captured.project.id !== projectId || typeof rel !== 'string') throw new Error(t("文件选择无效"))
    const { captured, entries } = copied
    const { target, host } = projectTargets.assertCurrent(captured)
    const parent = treePath(target, rel).relative
    const folder = parent === '.' ? '' : parent
    if (folder !== rel) throw new Error(t("非法文件路径"))
    const comparable = (value: string) => target.platform === 'windows' ? value.toLowerCase() : value
    const names = entries.map((entry) => entry.path.split('/').at(-1)!)
    if (new Set(names.map(comparable)).size !== names.length) throw new Error(t("多个选中项在目标目录中同名"))
    const failures: { path: string; error: string }[] = []
    for (const [index, entry] of entries.entries()) {
      try {
        const destination = [folder, names[index]].filter(Boolean).join('/')
        const source = comparable(entry.path)
        if (comparable(destination) === source || (entry.dir && comparable(destination).startsWith(source + '/'))) throw new Error(t("不能复制到自身或子目录"))
        const validate = () => { projectTargets.assertCurrent(captured) }
        if (host.id === 'local') await copyLocalTreeEntry(target, entry, target, folder, validate)
        else await copyRemoteTreeEntry(target, entry.path, destination, entry.dir, validate)
      } catch (error) {
        failures.push({ path: entry.path, error: error instanceof Error ? error.message : t("复制失败") })
      }
    }
    return failures
  })
  ipcMain.handle('git:tree', (_e, projectId: string, rel = '') =>
    projectTargets.read(projectId, ({ target }) => fileTree(target, rel, treeIgnored(projectId))))
  ipcMain.handle('tree:ignore-get', (_e, projectId: string) => {
    projectTarget(projectId)
    return db().treeIgnores?.[projectId] ?? TREE_DEFAULT_IGNORE
  })
  ipcMain.handle('tree:ignore-set', (_e, projectId: string, rules: string[]) => {
    projectTarget(projectId)
    if (!validTreeIgnores(rules)) throw new Error(t("请输入有效的目录名称"))
    mutate((draft) => { draft.treeIgnores ??= {}; draft.treeIgnores[projectId] = [...new Set(rules)] })
  })
  ipcMain.handle('tree:create', async (_e, projectId: string, parent: string, name: string, directory: boolean) => {
    if (typeof parent !== 'string' || typeof name !== 'string' || typeof directory !== 'boolean') throw new Error(t("创建参数无效"))
    return createTreeEntry(projectTarget(projectId).target, parent, name, directory)
  })
  ipcMain.handle('tree:rename', async (_e, projectId: string, rel: string, name: string, directory: boolean) => {
    if (typeof rel !== 'string' || typeof name !== 'string' || typeof directory !== 'boolean') throw new Error(t("重命名参数无效"))
    return filePublication.rename(projectId, rel, name, directory)
  })
  ipcMain.handle('tree:move', async (_e, projectId: string, rel: string, parent: string, directory: boolean) => {
    if (typeof rel !== 'string' || typeof parent !== 'string' || typeof directory !== 'boolean') throw new Error(t("移动参数无效"))
    return filePublication.move(projectId, rel, parent, directory)
  })
  async function trashEntry(captured: ProjectTarget, rel: string, directory: boolean) {
    const { project, target, host } = projectTargets.assertCurrent(captured)
    const resolved = treePath(target, rel)
    if (resolved.relative === '.') throw new Error(t("不能删除项目根目录"))
    if (host.id !== 'local') {
      await removeRemoteEntry(target, resolved.relative, directory)
      invalidatePreview(project.id, resolved.relative)
      return
    }
    const raw = path.resolve(fs.realpathSync(target.cwd), resolved.relative)
    const same = process.platform === 'win32' ? raw.toLowerCase() === resolved.full.toLowerCase() : raw === resolved.full
    const info = fs.lstatSync(raw)
    if (!same || info.isSymbolicLink()) throw new Error(t("不能通过符号链接删除项目文件"))
    if (info.isDirectory() !== directory || (!info.isDirectory() && !info.isFile())) throw new Error(t("文件类型已更改，请刷新目录"))
    await shell.trashItem(raw)
    invalidatePreview(project.id, resolved.relative)
  }
  ipcMain.handle('tree:trash', async (_e, projectId: string, rel: string, directory: boolean) => {
    if (typeof rel !== 'string' || typeof directory !== 'boolean') throw new Error(t("删除参数无效"))
    await trashEntry(projectTarget(projectId), rel, directory)
  })
  ipcMain.handle('tree:trash-many', async (_e, projectId: string, entries: TreeEntry[]) => {
    const captured = projectTarget(projectId)
    const results: { path: string; error?: string }[] = []
    for (const entry of checkedTreeEntries(captured.target, entries)) {
      try { await trashEntry(captured, entry.path, entry.dir); results.push({ path: entry.path }) }
      catch (error) { results.push({ path: entry.path, error: error instanceof Error ? error.message : t("删除失败") }) }
    }
    return results
  })
  ipcMain.handle('git:read', (_e, projectId: string, rel: string) =>
    projectTargets.read(projectId, ({ target }) => readFile(target, rel)))
  ipcMain.handle('file:terminal', (_e, projectId: string, input: string) =>
    projectTargets.read(projectId, ({ target }) => terminalFile(target, input)))
  ipcMain.handle('git:refresh', (_e, projectId: string, rel: string, stamp?: string) =>
    projectTargets.read(projectId, ({ target }) => readFile(target, rel, typeof stamp === 'string' ? stamp : undefined)))
  ipcMain.handle('git:write', (_e, projectId: string, rel: string, text: string, version: string | null) =>
    filePublication.save(projectId, rel, text, version))
  filePublication.registerIpc()
  ipcMain.handle('file:preview-url', (_e, projectId: string, rel: string, draft?: string, assetToken?: string) =>
    projectTargets.read(projectId, ({ target }) => previewUrl(projectId, target, rel, draft, assetToken)))
  ipcMain.handle('file:open-html', async (_e, projectId: string, rel: string) => openHtmlPreview(projectId, projectTarget(projectId).target, rel))
  ipcMain.handle('tree:action', async (_e, projectId: string, rel: string, directory: boolean, action: string) => {
    const { target, host } = projectTarget(projectId)
    const resolved = treePath(target, rel)
    if (action === 'copy-full' || action === 'copy-relative') {
      clipboard.writeText(action === 'copy-full' ? resolved.full : resolved.relative)
      return
    }
    if (host.id !== 'local') throw new Error(t("远程项目不支持本机打开"))
    if (fs.statSync(resolved.full).isDirectory() !== directory) throw new Error(t("文件类型已更改，请刷新目录"))
    if (!directory && action.startsWith('editor:')) {
      const editor = installedEditors(resolved.full).find((item) => `editor:${item.id}` === action)
      if (!editor) throw new Error(t("该编辑器不可用，请重新打开菜单"))
      await launchEditor(editor, resolved.full)
      return
    }
    if (action === 'save-as' && !directory) {
      const win = getWindow()
      if (!win) throw new Error(t("窗口不可用"))
      const choice = await dialog.showSaveDialog(win, { title: t("另存为（请选择新文件名）"), defaultPath: resolved.full, properties: ['createDirectory'] })
      if (choice.canceled || !choice.filePath) return
      // Re-resolve the source after the picker, which may have been open for a long time.
      const source = treePath(projectTarget(projectId).target, rel).full
      if (!fs.statSync(source).isFile()) throw new Error(t("源文件已更改"))
      try { await copyToNewFile(source, choice.filePath) }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new Error(t("目标已存在，请选择新的文件名"), { cause: error })
        throw error
      }
      return
    }
    if (action === 'reveal' && !directory) { shell.showItemInFolder(resolved.full); return }
    if ((action === 'reveal' && directory) || (action === 'open-default' && !directory)) {
      const error = await shell.openPath(resolved.full)
      if (error) throw new Error(error)
      return
    }
    throw new Error(t("不支持此操作"))
  })
  ipcMain.handle('tree:reference', (_e, projectId: string, rel: string, kind: string, termShell: ShellKind) => {
    const { target, host } = projectTarget(projectId)
    const resolved = treePath(target, rel)
    if (!rel || [...resolved.full].some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)) throw new Error(t("此路径包含终端控制字符，无法引用"))
    if (host.id === 'local' && !fs.statSync(resolved.full).isFile()) throw new Error(t("请选择文件"))
    if (kind !== 'shell') return resolved.full
    if (termShell === 'pwsh') return psQuote(resolved.full)
    if (termShell === 'cmd') {
      if (/[%!"]/.test(resolved.full)) throw new Error(t("此路径无法安全引用到 CMD"))
      return `"${resolved.full}"`
    }
    if (termShell === 'bash' || termShell === 'zsh') return bashQuote(host.id === 'local' && target.platform === 'windows' ? resolved.full.replaceAll('\\', '/') : resolved.full)
    throw new Error(t("不支持此终端"))
  })
  ipcMain.handle('file:link', async (_event, projectId: string, source: string, href: string) => {
    if (typeof href !== 'string' || href.length > 8192) throw new Error(t("无效的链接"))
    if (/^[a-z][a-z\d+.-]*:/i.test(href) || href.startsWith('//')) {
      const url = new URL(href.startsWith('//') ? `https:${href}` : href)
      if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) throw new Error(t("仅支持网页链接和项目内文件链接"))
      await shell.openExternal(url.href)
      return null
    }
    const { target } = projectTarget(projectId)
    const from = treePath(target, source).relative
    const hash = href.indexOf('#')
    const link = decodeURIComponent((hash < 0 ? href : href.slice(0, hash)).split('?')[0])
    const anchor = hash < 0 ? undefined : decodeURIComponent(href.slice(hash + 1))
    const relative = !link ? from : path.posix.normalize(link.startsWith('/') ? link.slice(1) : path.posix.join(path.posix.dirname(from), link))
    return { path: treePath(target, relative).relative, anchor }
  })
}
