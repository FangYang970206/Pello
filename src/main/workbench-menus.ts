import { ipcMain, type BrowserWindow, type MenuItemConstructorOptions } from 'electron'
import fs from 'node:fs'
import { t } from '../shared/i18n'
import type { MenuPoint, PaneLayoutOptions, PaneMenuOptions } from '../shared/api'
import { installedEditors } from './external-editors'
import { nativeMenuAction, popupNativeMenu } from './native-context-menu'
import { treePath } from './project-paths'
import type { ProjectTargets } from './project-target'
import { db } from './store'

export function registerWorkbenchMenus(projectTargets: ProjectTargets, getWindow: () => BrowserWindow | null): void {
  ipcMain.handle('tree:menu', (_e, projectId: string, rel: string, directory: boolean, point?: MenuPoint, options?: { multiple?: boolean; paste?: boolean }) => new Promise<string | null>((resolve) => {
    const { target, host } = projectTargets.resolve(projectId)
    const resolved = treePath(target, rel)
    const local = host.id === 'local'
    if (local && fs.statSync(resolved.full).isDirectory() !== directory) throw new Error(t("文件类型已更改，请刷新目录"))
    const action = nativeMenuAction(resolve)
    const download = !local && resolved.relative !== '.' ? [action(t("下载…"), 'download')] : []
    const copyMenu: MenuItemConstructorOptions = { label: t("复制"), submenu: [
      action(t("复制名称"), 'copy-name'), action(t("复制引用"), 'copy-reference'), action(t("复制文件或文件夹"), 'copy')
    ] }
    if (options?.multiple && resolved.relative !== '.') {
      popupNativeMenu(getWindow(), [copyMenu, action(t("移动到…"), 'move'), ...download, { type: 'separator' }, action(t("删除"), 'trash')], () => resolve(null), point)
      return
    }
    const template: MenuItemConstructorOptions[] = []
    if (directory) {
      template.push(action(t("新建文件"), 'create-file'), action(t("新建文件夹"), 'create-directory'))
      template.push(action(local ? t("导入文件…") : t("上传文件…"), 'import-files'), action(local ? t("导入文件夹…") : t("上传文件夹…"), 'import-directory'))
      template.push({ type: 'separator' })
    }
    if (!directory) template.push(action(t("打开"), 'open'), action(t("刷新文件"), 'reload'), action(t("引用到当前终端"), 'reference'), { type: 'separator' })
    if (resolved.relative !== '.') template.push(action(t("重命名"), 'rename'), action(t("移动到…"), 'move'))
    if (resolved.relative !== '.') template.push(action(t("删除"), 'trash'))
    if (resolved.relative !== '.') template.push(copyMenu)
    if (directory && options?.paste) template.push(action(t("粘贴到此处"), 'paste'))
    template.push({ label: t("复制路径"), submenu: [action(t("复制完整路径"), 'copy-full'), action(t("复制项目相对路径"), 'copy-relative')] })
    if (local) {
      template.push(action(directory ? t("在资源管理器中打开") : t("在资源管理器中显示"), 'reveal'))
      if (!directory) {
        const editors = installedEditors(resolved.full)
        template.push({ label: t("打开方式"), submenu: [action(t("默认应用"), 'open-default'), ...editors.map((editor) => action(editor.name, `editor:${editor.id}`))] }, action(t("另存为…"), 'save-as'))
      }
    }
    template.push(...download)
    popupNativeMenu(getWindow(), template, () => resolve(null), point)
  }))
  ipcMain.handle('sidebar:menu', (_e, projectId: string, kind: string, x: number, y: number) => new Promise<string | null>((resolve) => {
    const project = db().projects.find((item) => item.id === projectId)
    if (!getWindow() || !project || !['project', 'session', 'terminal'].includes(kind)) { resolve(null); return }
    const action = nativeMenuAction(resolve)
    const separator = { type: 'separator' as const }
    const items = kind === 'project' ? [
      ...(project.host === 'local' ? [action(t("在资源管理器中打开"), 'reveal')] : []),
      action(t("复制路径"), 'copy-full'), separator,
      action(project.pinned ? t("取消置顶") : t("置顶项目"), 'pin'), action(t("重命名项目"), 'rename'),
      separator, action(t("移除项目"), 'remove')
    ] : kind === 'session' ? [action(t("重命名会话"), 'rename'), action(t("删除会话"), 'remove')]
      : [action(t("重命名终端"), 'rename'), action(t("删除终端"), 'remove')]
    popupNativeMenu(getWindow(), items, () => resolve(null), { x, y })
  }))
  ipcMain.handle('terminal-library:menu', (_e, kind: string, x: number, y: number) => new Promise<string | null>((resolve) => {
    if (!getWindow() || !['root', 'category', 'text'].includes(kind)) { resolve(null); return }
    const action = nativeMenuAction(resolve)
    const items: MenuItemConstructorOptions[] = kind === 'text'
      ? [action(t("重命名"), 'rename'), action(t("编辑常用文本"), 'edit')]
      : [action(t("添加分类"), 'add-category'), action(t("添加常用文本"), 'add-text')]
    if (kind === 'category') items.push({ type: 'separator' }, action(t("重命名"), 'rename'))
    if (kind !== 'root') items.push(action(t("删除"), 'delete'))
    popupNativeMenu(getWindow(), items, () => resolve(null), { x, y })
  }))
  const layoutMenuItems = (options: PaneLayoutOptions, resolve: (command: string) => void): MenuItemConstructorOptions[] => {
    const action = nativeMenuAction(resolve)
    return [action(t("向左分栏"), 'split-left', options.horizontal), action(t("向右分栏"), 'split-right', options.horizontal), action(t("向上分栏"), 'split-up', options.vertical), action(t("向下分栏"), 'split-down', options.vertical), { type: 'separator' }, action(t("撤销分栏（合并）"), 'merge', options.merge)]
  }
  ipcMain.handle('file:menu', (_e, options: { markdown: boolean; visual: boolean; undo: boolean; redo: boolean; editable: boolean; json?: boolean; layout?: PaneLayoutOptions }, point?: MenuPoint) => new Promise<string | null>((resolve) => {
    const action = nativeMenuAction(resolve)
    const template: MenuItemConstructorOptions[] = [
      ...(options.json ? [] : [action(options.visual ? t("源码模式") : t("渲染模式"), 'mode'), { type: 'separator' as const }]),
      action(t("撤销"), 'undo', options.undo), action(t("重做"), 'redo', options.redo),
      { type: 'separator' }, { role: 'cut', label: t("剪切"), enabled: options.editable }, { role: 'copy', label: t("复制") },
      { role: 'paste', label: t("粘贴"), enabled: options.editable }, { role: 'pasteAndMatchStyle', label: t("粘贴为纯文本"), enabled: options.editable },
      { role: 'selectAll', label: t("全选") }
    ]
    if (options.markdown && options.visual && options.editable) template.push({ type: 'separator' },
      { label: t("格式"), submenu: [action(t("加粗"), 'bold'), action(t("斜体"), 'italic'), action(t("行内代码"), 'code')] },
      { label: t("段落"), submenu: [action(t("一级标题"), 'heading'), action(t("引用"), 'quote'), action(t("无序列表"), 'bullet'), action(t("有序列表"), 'ordered'), action(t("代码块"), 'codeblock'), action(t("插入表格"), 'table')] })
    if (options.json && options.editable) template.push({ type: 'separator' }, action(t("格式化 JSON"), 'json-format'), action(t("压缩 JSON"), 'json-compact'))
    template.push({ type: 'separator' }, action(t("保存"), 'save', options.editable), action(t("重新读取"), 'reload'), action(t("切换文件面板"), 'panel'))
    if (options.layout) template.push({ type: 'separator' }, ...layoutMenuItems(options.layout, resolve))
    popupNativeMenu(getWindow(), template, () => resolve(null), point)
  }))

  ipcMain.handle('workspace:menu', (_e, options: PaneMenuOptions, point?: MenuPoint) => new Promise<string | null>((resolve) => {
    const action = nativeMenuAction(resolve)
    const separator = { type: 'separator' as const }
    const close = [
      ...(options.closeFiles ? [action(t("关闭所有文件"), 'close-files')] : []),
      ...(options.closeTerminals ? [action(t("关闭所有终端"), 'close-terminals')] : [])
    ]
    const items = options.terminal
      ? [...(options.reconnect ? [action(t("重新连接会话"), 'reconnect'), separator] : []), action(t("重命名终端"), 'rename'), action(t("导出完整终端记录"), 'export-history')]
      : [action(t("刷新文件"), 'reload')]
    popupNativeMenu(getWindow(), [...items, separator, ...layoutMenuItems(options, resolve), ...(close.length ? [separator, ...close] : [])], () => resolve(null), point)
  }))
}
