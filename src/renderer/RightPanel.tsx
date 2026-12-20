import * as RadioGroup from '@radix-ui/react-radio-group'
import * as Toggle from '@radix-ui/react-toggle'
import { activateRadioOnEnter } from './radio-interaction'
import { contextMenuPoint, isContextMenuKey } from './menu-interaction'
import { MenuItem, MenuSurface } from './MenuSurface'
import { t } from '../shared/i18n'
import type { MenuPoint } from '../shared/api'
import type { GitFile, GitPanel, Host, Project, ProjectSearchOptions, SearchLocation, TerminalLibraryEntry, TransferSnapshot, TreeEntry, TreeNode } from '../shared/types'
import { hostDisplayName } from '../shared/types'
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { topLevelTreeEntries } from '../shared/tree-selection'
import { Icon } from './icons'
import type { TermTab } from './Workspace'
import { FileOperationDialog } from './FileOperationDialog'
import { UploadStatus, transferNeedsAttention } from './UploadStatus'
import { ContentSearchResults } from './ContentSearchResults'
import { TerminalSnippets } from './TerminalSnippets'
import { VirtualFileRows } from './VirtualFileRows'
import { GitChangeRows } from './GitChangeRows'
import { FileIcon } from './FileIcon'
import { useAnchoredMenu } from './useAnchoredMenu'
import { InlineNameForm } from './InlineNameForm'
import type { ChangeRow } from './git-change-tree'

const NO_COLLAPSED_CHANGES: ReadonlySet<string> = new Set()

function gitMenuWidth(trigger: HTMLElement): number {
  const width = trigger.closest('.rlist')?.clientWidth ?? 240
  return Math.max(80, Math.min(140, Math.round(width / 3)))
}

function MoveEntryDialog({ projectId, entries, onCancel, onMove }: { projectId: string; entries: TreeEntry[]; onCancel: () => void; onMove: (parent: string) => Promise<void> }) {
  const [parent, setParent] = useState('')
  const [nodes, setNodes] = useState<TreeNode[]>([])
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [loadError, setLoadError] = useState('')
  useEffect(() => {
    let current = true
    setLoading(true); setError(''); setLoadError('')
    void window.awb.gitTree(projectId, parent).then((items) => { if (current) setNodes(items.filter((item) => item.dir)) }).catch((reason: unknown) => { if (current) setLoadError(reason instanceof Error ? reason.message : t("无法读取目录")) }).finally(() => { if (current) setLoading(false) })
    return () => { current = false }
  }, [projectId, parent])
  const unchanged = entries.every((entry) => entry.path.split('/').slice(0, -1).join('/') === parent)
  return <FileOperationDialog title={t("移动到")} busy={busy} onClose={onCancel} onSubmit={(event) => { event.preventDefault(); if (busy || loading || loadError || unchanged) return; setBusy(true); setError(''); void onMove(parent).catch((reason: unknown) => setError(reason instanceof Error ? reason.message : t("移动失败"))).finally(() => setBusy(false)) }}
    footer={<><button type="button" className="btn" disabled={busy} onClick={onCancel}>{t("取消")}</button><button className="btn pri" disabled={busy || loading || !!loadError || unchanged}>{busy ? t("正在移动…") : t("移动到此处")}</button></>}>
      <p>{entries.length === 1 ? <>{t("对象：")}{entries[0].path}</> : t("选中 {{0}} 项", entries.length)}</p><p>{t("目标：")}{parent || t("项目根目录")}</p>
      <button type="button" className="btn sm" disabled={!parent || busy} onClick={() => setParent(parent.split('/').slice(0, -1).join('/'))}>{t("上一级")}</button>
      <div className="move-directories" aria-label={t("目标文件夹")}>{loading ? <p role="status">{t("正在读取…")}</p> : nodes.map((node) => <button type="button" className="row" key={node.path} disabled={busy || entries.some(({ path, dir }) => dir && (node.path === path || node.path.startsWith(`${path}/`)))} onClick={() => setParent(node.path)}><Icon name="folder" className="s" />{node.name}</button>)}</div>
      {loadError || error ? <p role="alert" className="bad">{loadError || error}</p> : null}
  </FileOperationDialog>
}

function RenameRow({ path, directory, padding, onCancel, onSubmit }: { path: string; directory: boolean; padding: number; onCancel: (restoreFocus: boolean) => void; onSubmit: (name: string) => Promise<void> }) {
  return <InlineNameForm operation="rename" label={t("文件新名称")} initialName={path.split('/').pop()}
    icon={<Icon name={directory ? 'folder' : 'file'} className="s" />} style={{ paddingLeft: padding }}
    failure={t("重命名失败")} onCancel={onCancel} onSubmit={onSubmit} />
}

function ReferenceDialog({ projectId, path, terms, onCancel, onConfirm }: { projectId: string; path: string; terms: TermTab[]; onCancel: () => void; onConfirm: (id: string, text: string) => void }) {
  const [id, setId] = useState(terms[0]?.id || '')
  const [result, setResult] = useState<{ id: string; text: string } | null>(null)
  const [error, setError] = useState('')
  const term = terms.find((item) => item.id === id)
  const preview = result?.id === id ? result.text : ''
  useEffect(() => {
    let current = true
    setResult(null); setError('')
    if (term) void window.awb.treeReference(projectId, path, term.kind, term.shell).then((value) => { if (current) setResult({ id: term.id, text: value }) }).catch((reason: unknown) => { if (current) setError(reason instanceof Error ? reason.message : t("无法引用此文件")) })
    return () => { current = false }
  }, [projectId, path, term?.id, term?.kind, term?.shell])
  return <FileOperationDialog title={t("引用到当前终端")} onClose={onCancel} onSubmit={(event) => { event.preventDefault(); if (term && preview) onConfirm(term.id, preview) }}
    footer={<><button type="button" className="btn" onClick={onCancel}>{t("取消")}</button><button className="btn pri" disabled={!term || !preview}>{t("粘贴引用")}</button></>}>
      <label className="fld"><span>{t("目标终端")}</span><select className="sel" value={id} onChange={(event) => setId(event.target.value)}>{terms.map((item) => <option key={item.id} value={item.id}>{item.name || `${item.kind} · ${item.id}`}</option>)}</select></label>
      {!terms.length ? <p role="alert">{t("此项目没有可用终端")}</p> : null}
      <p>{t("将粘贴以下路径，不会自动回车：")}</p><pre className="mono">{preview || (term && !error ? t("正在解析…") : '')}</pre>
      {error ? <p role="alert" className="bad">{error}</p> : null}
  </FileOperationDialog>
}

function createNameProblem(name: string, windows: boolean, siblings: TreeNode[]) {
  if (name === '.' || name === '..' || /[\\/\0]/.test(name) || (windows && (/[<>:"|?*]/.test(name) || [...name].some((char) => char.charCodeAt(0) < 32) || /[. ]$/.test(name) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name)))) return t("名称无效")
  return siblings.some(({ name: sibling }) => windows ? sibling.toLocaleLowerCase() === name.toLocaleLowerCase() : sibling === name) ? t("已存在同名文件或文件夹") : ''
}

export type RightPanelMode = 'files' | 'changes' | 'search' | 'snippets'

export type PanelQueries = {
  names: Record<string, string>
  content: Record<string, string>
  options: Record<string, ProjectSearchOptions>
}

// While the search results cover the file tree, keep its scroll container but
// skip reconciling invisible rows on every keypress and streamed batch.
const TreeRows = memo(function TreeRows({ render }: {
  render: () => React.ReactNode; hidden: boolean; projectId: string; editing: boolean
}) { return render() }, (previous, next) =>
  next.hidden && !previous.editing && !next.editing && previous.projectId === next.projectId)

export function RightPanel({
  project,
  context,
  host,
  mode,
  files,
  loaded,
  isRepo,
  branch,
  repositories = [],
  errors = [],
  tree,
  treeRevision,
  treeLoaded,
  treeChildren,
  openDirs,
  panelQueries,
  searchFocus,
  selections,
  setSelections,
  copiedProject,
  setCopiedProject,
  scrollPositions,
  width,
  placement = 'right',
  onResize,
  activePath,
  activeSnippetId,
  onMode,
  terminalLibrary,
  onSnippetsChange,
  onOpenSnippet,
  onPasteSnippet,
  onToggleDir,
  onOpenDiff,
  onRevertChanges,
  onIgnoreChange,
  onOpenFile,
  onReloadFile,
  onRevealFile,
  onTreeRulesChanged,
  referenceTerms,
  onReference,
  onTrash,
  onTrashEntries,
  onRename,
  onMove,
  transfers,
  onDismissTransfer,
  onCollapse,
  onRescan
}: {
  project: Project
  context?: import('../shared/types').TerminalContext | null
  host: Host
  mode: RightPanelMode
  files: GitFile[]
  loaded: boolean
  isRepo: boolean
  branch: string
  repositories?: GitPanel['repositories']
  errors?: string[]
  tree: TreeNode[]
  treeRevision: number
  treeLoaded: boolean
  treeChildren: Record<string, TreeNode[]>
  openDirs: Record<string, boolean>
  panelQueries: React.RefObject<PanelQueries>
  searchFocus: { mode: 'files' | 'search'; sequence: number }
  terminalLibrary: TerminalLibraryEntry[]
  onSnippetsChange: (change: import('../shared/types').TerminalLibraryChange) => Promise<TerminalLibraryEntry[]>
  onOpenSnippet: (entry: Extract<TerminalLibraryEntry, { kind: 'text' }>) => void
  onPasteSnippet: (text: string) => void
  selections: Record<string, TreeEntry[]>
  setSelections: React.Dispatch<React.SetStateAction<Record<string, TreeEntry[]>>>
  copiedProject?: string
  setCopiedProject: (id: string) => void
  scrollPositions: React.RefObject<Record<string, number>>
  width: number
  placement?: 'left' | 'right'
  onResize: (width: number) => void
  activePath?: string
  activeSnippetId?: string
  onMode: (mode: RightPanelMode) => void
  onToggleDir: (path: string) => void
  onOpenDiff: (path: string) => void
  onRevertChanges: (target: string, paths: string[]) => void
  onIgnoreChange: (target: string, path: string, directory: boolean, repository: string) => void
  onOpenFile: (path: string, anchor?: string, location?: SearchLocation) => void
  onReloadFile: (projectId: string, path: string) => void
  onRevealFile: (projectId: string, path: string) => Promise<boolean>
  onTreeRulesChanged: () => void
  referenceTerms: TermTab[]
  onReference: (id: string, text: string) => void
  onTrash: (projectId: string, path: string, directory: boolean) => void
  onTrashEntries: (projectId: string, entries: TreeEntry[]) => void
  onRename: (projectId: string, path: string, name: string, directory: boolean) => Promise<void>
  onMove: (projectId: string, path: string, parent: string, directory: boolean) => Promise<boolean>
  transfers: TransferSnapshot[]
  onDismissTransfer: (id: string) => void
  onCollapse: () => void
  onRescan: () => Promise<void>
}) {
  // Keep typing local to the panel. The owner remembers committed values
  // across collapse, settings and project changes without rerendering editors.
  const [queries, setQueries] = useState(() => panelQueries.current.names)
  const [contentQueries, setContentQueries] = useState(() => panelQueries.current.content)
  const [searchOptions, setSearchOptions] = useState(() => panelQueries.current.options)
  useLayoutEffect(() => {
    panelQueries.current = { names: queries, content: contentQueries, options: searchOptions }
  }, [panelQueries, queries, contentQueries, searchOptions])
  const drag = useRef<{ x: number; width: number } | null>(null)
  const [repositoryFilter, setRepositoryFilter] = useState('')
  const [rescanning, setRescanning] = useState(false)
  const [changeViews, setChangeViews] = useState<Record<string, boolean>>({})
  const [collapsedChanges, setCollapsedChanges] = useState<Record<string, ReadonlySet<string>>>({})
  const changeTree = changeViews[project.id] ?? true
  const changeScope = JSON.stringify([project.id, repositoryFilter, changeTree])
  const [changeMenu, setChangeMenu] = useState<{ scope: string; row: ChangeRow; repository: string; trigger: HTMLButtonElement; point?: MenuPoint }>()
  const menu = mode === 'changes' && changeMenu?.scope === changeScope ? changeMenu : undefined
  const menuRef = useAnchoredMenu(!!menu, () => setChangeMenu(undefined), { trigger: menu?.trigger, point: menu?.point, itemRole: 'menuitem', widthFor: gitMenuWidth })
  const menuPaths = menu ? files.filter((file) => (file.repository || '') === menu.repository &&
    (menu.row.file ? file.path === menu.row.path : file.path.startsWith(menu.row.path))).map((file) => file.path) : []
  const collapsed = collapsedChanges[project.id] || NO_COLLAPSED_CHANGES
  function toggleChangeDirectory(path: string) {
    setCollapsedChanges((state) => {
      const next = new Set(state[project.id])
      if (next.has(path)) next.delete(path); else next.add(path)
      return { ...state, [project.id]: next }
    })
  }
  const [treeError, setTreeError] = useState('')
  const searchInput = useRef<HTMLInputElement>(null)
  const contentInput = useRef<HTMLInputElement>(null)
  const searchButton = useRef<HTMLButtonElement>(null)
  const sensitive = searchOptions[project.id]?.sensitive || false
  const regex = searchOptions[project.id]?.regex || false
  const whole = searchOptions[project.id]?.whole || false
  function updateSearch(options: Partial<ProjectSearchOptions>) {
    setSearchOptions((current) => ({ ...current, [project.id]: { sensitive, regex, whole, ...options } }))
  }
  const [creating, setCreating] = useState<{ projectId: string; parent: string; directory: boolean; owner: HTMLElement } | null>(null)
  const draft = mode === 'files' && creating?.projectId === project.id ? creating : null
  const currentTree = useRef({ projectId: project.id, mode })
  currentTree.current = { projectId: project.id, mode }
  useEffect(() => { setCreating(null); setTreeError('') }, [project.id, mode])
  const [referencePath, setReferencePath] = useState<string | null>(null)
  const [renaming, setRenaming] = useState<{ projectId: string; path: string; dir: boolean } | null>(null)
  const [moving, setMoving] = useState<{ projectId: string; entries: TreeEntry[] } | null>(null)
  const [renameFocus, setRenameFocus] = useState<{ projectId: string; path: string } | null>(null)
  const [dropTarget, setDropTarget] = useState<string | null>(null)
  const [movingDrop, setMovingDrop] = useState(false)
  const treeDrag = useRef<{ projectId: string; anchor: string; entries: TreeEntry[] } | null>(null)
  const movingBatch = useRef(false)
  const attention = transfers.filter(transferNeedsAttention)
  const query = queries[project.id] || ''
  const contentQuery = contentQueries[project.id] || ''
  const searching = useRef(false)
  useLayoutEffect(() => {
    if (mode === searchFocus.mode && searchFocus.sequence) {
      const input = mode === 'files' ? searchInput.current : contentInput.current
      input?.focus(); input?.select()
    }
  }, [searchFocus, mode, project.id])
  const focusContentOnModeChange = useRef(false)
  useLayoutEffect(() => {
    if (mode === 'search' && focusContentOnModeChange.current) contentInput.current?.focus()
    focusContentOnModeChange.current = false
  }, [mode])
  function focusContentSearch() {
    if (mode === 'search') contentInput.current?.focus()
    else focusContentOnModeChange.current = true
  }
  const [search, setSearch] = useState<{ projectId: string; query: string; items: TreeNode[]; loading: boolean; error: string }>({ projectId: '', query: '', items: [], loading: false, error: '' })
  useEffect(() => {
    if (!query.trim() || mode !== 'files') return
    let cancelled = false
    const id = crypto.randomUUID()
    let started = false
    setSearch({ projectId: project.id, query, items: [], loading: true, error: '' })
    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          started = true
          await window.awb.treeSearchStart(project.id, id, query)
          if (cancelled) { await window.awb.treeSearchCancel(id); return }
          let done = false
          while (!done && !cancelled) {
            const batch = await window.awb.treeSearchNext(id)
            done = batch.done
            if (!cancelled && (batch.items.length || done)) setSearch((state) => ({ ...state, items: [...state.items, ...batch.items], loading: !done }))
          }
        } catch (error) {
          if (!cancelled) setSearch((state) => ({ ...state, loading: false, error: error instanceof Error ? error.message : t("搜索失败") }))
        }
      })()
    }, host.id === 'local' ? 45 : 90)
    return () => { cancelled = true; window.clearTimeout(timer); if (started) void window.awb.treeSearchCancel(id) }
  }, [project.id, host.id, query, mode, treeRevision])
  const selected = selections[project.id]
  const selectedPaths = useMemo(() => new Set(selected?.map((entry) => entry.path)), [selected])
  const selection = selected?.at(-1)
  const normalizePath = (value: string) => host.platform === 'windows' ? value.toLowerCase() : value
  const selectionAt = (path: string, dir: boolean) => selectedPaths.has(path) ? selected! : [{ path, dir }]
  const entriesAt = (path: string, dir: boolean) => topLevelTreeEntries(selectionAt(path, dir), host.platform === 'windows')
  function parentOf(file: string) { const index = file.lastIndexOf('/'); return index < 0 ? '' : file.slice(0, index) }
  function dragDirectory(element: EventTarget | null, internal = false): string {
    const row = element instanceof Element ? element.closest<HTMLElement>('[data-a="tog"], [data-a="preview"], [data-a="search-file"]') : null
    if (row?.dataset.id !== undefined) return row.dataset.a === 'tog' ? row.dataset.id : parentOf(row.dataset.id)
    if (internal) return ''
    return selection ? (selection.dir ? selection.path : parentOf(selection.path)) : ''
  }
  const treeDragType = 'application/x-pello-tree-entry'
  function dragEntry(path: string, dir: boolean) {
    return {
      draggable: true,
      onDragStart: (event: React.DragEvent) => {
        treeDrag.current = { projectId: project.id, anchor: path, entries: entriesAt(path, dir) }
        event.dataTransfer.setData(treeDragType, path)
        event.dataTransfer.effectAllowed = 'move'
        setMovingDrop(true)
      },
      onDragEnd: () => { treeDrag.current = null; setDropTarget(null); setMovingDrop(false) }
    }
  }
  function validMove(parent: string) {
    const source = treeDrag.current
    if (!source || source.projectId !== project.id) return false
    const to = normalizePath(parent)
    return source.entries.some((entry) => parentOf(normalizePath(entry.path)) !== to) && source.entries.every((entry) => {
      const from = normalizePath(entry.path)
      const destination = [to, from.split('/').at(-1)].filter(Boolean).join('/')
      return (!entry.dir || (to !== from && !to.startsWith(`${from}/`))) && !from.startsWith(`${destination}/`)
    })
  }
  async function moveEntries(projectId: string, entries: TreeEntry[], destination: string, onMoved?: (path: string) => void) {
    if (movingBatch.current) throw new Error(t("文件操作正在进行"))
    const to = normalizePath(destination)
    const paths = entries.map((entry) => {
      const from = normalizePath(entry.path)
      return { from, target: [to, from.split('/').at(-1)].filter(Boolean).join('/'), dir: entry.dir }
    })
    if (new Set(paths.map((entry) => entry.target)).size !== paths.length) throw new Error(t("多个选中项在目标目录中同名"))
    if (paths.some(({ from, dir }) => dir && (to === from || to.startsWith(from + '/')))) throw new Error(t("不能移入自身或子目录"))
    const destinations = new Set(paths.map((entry) => entry.target))
    for (const { from } of paths) {
      for (let parent = parentOf(from); parent; parent = parentOf(parent)) {
        if (destinations.has(parent)) throw new Error(t("不能覆盖包含来源的目录"))
      }
    }
    movingBatch.current = true
    const failures: string[] = []
    try {
      for (const entry of entries) {
        try {
          if (normalizePath(parentOf(entry.path)) === to) { onMoved?.(entry.path); continue }
          if (currentTree.current.projectId !== projectId) throw new Error(t("项目环境已更改"))
          if (await onMove(projectId, entry.path, destination, entry.dir)) onMoved?.(entry.path)
        } catch (error) { failures.push(t("{{0}}：{{1}}", entry.path, error instanceof Error ? error.message : t("移动失败"))) }
      }
    } finally { movingBatch.current = false }
    if (failures.length) throw new Error(failures.join('\n'))
  }
  function onTreeDragOver(event: React.DragEvent<HTMLDivElement>) {
    const internal = event.dataTransfer.types.includes(treeDragType)
    if (!internal && !event.dataTransfer.types.includes('Files')) return
    event.preventDefault()
    const destination = dragDirectory(event.target, internal)
    const allowed = !internal || validMove(destination)
    event.dataTransfer.dropEffect = allowed ? internal ? 'move' : 'copy' : 'none'
    setDropTarget(allowed ? destination : null)
  }
  function onTreeDrop(event: React.DragEvent<HTMLDivElement>) {
    const internal = event.dataTransfer.types.includes(treeDragType)
    if (!internal && !event.dataTransfer.types.includes('Files')) return
    event.preventDefault()
    const destination = dragDirectory(event.target, internal)
    setDropTarget(null)
    if (internal) {
      const source = treeDrag.current
      if (!source || !validMove(destination) || event.dataTransfer.getData(treeDragType) !== source.anchor) return
      setTreeError('')
      void moveEntries(source.projectId, source.entries, destination).catch((error: unknown) => setTreeError(error instanceof Error ? error.message : t("移动失败")))
      return
    }
    try {
      const paths = Array.from(event.dataTransfer.files, (file) => window.awb.droppedFilePath(file))
      if (!paths.length || paths.some((value) => !value)) throw new Error(t("无法读取拖入文件的本机路径"))
      void window.awb.transferDrop(project.id, destination, paths).catch((error: unknown) => setTreeError(error instanceof Error ? error.message : t("导入失败")))
    } catch (error) { setTreeError(error instanceof Error ? error.message : t("导入失败")) }
  }
  const dropHandlers = { onDragOver: onTreeDragOver, onDrop: onTreeDrop, onDragLeave: (event: React.DragEvent<HTMLDivElement>) => { if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setDropTarget(null) } }
  const treeList = useRef<HTMLDivElement>(null)
  const searchProject = useRef(project.id)
  const previousQuery = useRef(query)
  const clearRestore = useRef<number | null>(null)
  const restoreFrame = useRef(0)
  function restoreTreeScroll(top: number) {
    clearRestore.current = top
    restoreFrame.current = 0
    const step = () => {
      const list = treeList.current
      if (!list || clearRestore.current === null) return
      if (list.scrollTop !== top) list.scrollTop = top
      if (++restoreFrame.current < 30) requestAnimationFrame(step)
      else clearRestore.current = null
    }
    requestAnimationFrame(step)
  }
  useLayoutEffect(() => {
    const active = !!query.trim()
    if (searchProject.current !== project.id) {
      clearRestore.current = null
      restoreFrame.current = 0
    }
    if (searchProject.current === project.id && previousQuery.current.trim() && !active) {
      restoreTreeScroll(scrollPositions.current[project.id] || 0)
    }
    searchProject.current = project.id
    previousQuery.current = query
  }, [query, project.id, treeLoaded])
  useLayoutEffect(() => {
    if (!renameFocus || renameFocus.projectId !== project.id || renaming) return
    const row = [...(treeList.current?.querySelectorAll<HTMLButtonElement>('[data-a="preview"], [data-a="tog"]') || [])].find((item) => item.dataset.id === renameFocus.path)
    if (row) { row.focus(); setRenameFocus(null) }
  }, [renameFocus, renaming, project.id, tree, treeChildren])
  const scrollRestore = useRef<{ projectId: string; top: number } | null>({ projectId: project.id, top: scrollPositions.current[project.id] || 0 })
  const scrollProject = useRef(project.id)
  if (scrollProject.current !== project.id) {
    scrollProject.current = project.id
    scrollRestore.current = { projectId: project.id, top: scrollPositions.current[project.id] || 0 }
  }
  useLayoutEffect(() => {
    const pending = scrollRestore.current, list = treeList.current
    if (!pending || !list || !treeLoaded || pending.projectId !== project.id || query.trim()) return
    if (pending.top === 0 || list.scrollHeight - list.clientHeight >= pending.top) {
      list.scrollTop = pending.top
      scrollRestore.current = null
    }
  })
  function selectNode({ path, dir }: TreeEntry, toggle = false) {
    setSelections((current) => {
      const entries = current[project.id] ?? []
      return { ...current, [project.id]: !toggle ? [{ path, dir }] : entries.some((entry) => entry.path === path)
        ? entries.filter((entry) => entry.path !== path) : [...entries, { path, dir }] }
    })
  }
  async function copyEntries(entries: TreeEntry[]) {
    await window.awb.treeCopy(project.id, entries)
    setCopiedProject(project.id)
  }
  async function pasteEntries(parent: string) {
    const failures = await window.awb.treePaste(project.id, parent)
    onTreeRulesChanged()
    if (failures.length) throw new Error(failures.map(({ path, error }) => t("{{0}}：{{1}}", path, error)).join('\n'))
  }
  function reportTreeError(error: unknown) {
    setTreeError(error instanceof Error ? error.message : t("文件操作失败"))
  }
  async function treeMenu(path: string, dir: boolean, owner: HTMLElement, point: MenuPoint) {
    const menuSelection = path ? selectionAt(path, dir) : []
    const entries = topLevelTreeEntries(menuSelection, host.platform === 'windows')
    if (path && !selectedPaths.has(path)) selectNode({ path, dir })
    setTreeError('')
    try {
      const action = await window.awb.treeMenu(project.id, path, dir, point, { multiple: menuSelection.length > 1, paste: copiedProject === project.id })
      if (!owner.isConnected || currentTree.current.projectId !== project.id || currentTree.current.mode !== 'files') return
      if (action === 'open') onOpenFile(path)
      else if (action === 'reload') onReloadFile(project.id, path)
      else if (action === 'reference') setReferencePath(path)
      else if (action === 'trash') onTrashEntries(project.id, entries)
      else if (action === 'rename') setRenaming({ projectId: project.id, path, dir })
      else if (action === 'move') setMoving({ projectId: project.id, entries })
      else if (action === 'copy') await copyEntries(entries)
      else if (action === 'copy-name' || action === 'copy-reference') await window.awb.treeCopyText(project.id, menuSelection.map((entry) => entry.path), action === 'copy-name' ? 'name' : 'reference')
      else if (action === 'paste') await pasteEntries(path)
      else if (action === 'download') {
        if (entries.length > 1) await window.awb.transferDownloadMany(project.id, entries)
        else await window.awb.transferDownload(project.id, entries[0].path, entries[0].dir)
      }
      else if (action === 'create-file' || action === 'create-directory') {
        if (path && !openDirs[`${project.id}:${path}`]) onToggleDir(path)
        setRenaming(null)
        setCreating({ projectId: project.id, parent: path, directory: action === 'create-directory', owner })
      }
      else if (action === 'import-files' || action === 'import-directory') await window.awb.transferPick(project.id, path, action === 'import-files' ? 'files' : 'directory')
      else if (action) await window.awb.treeAction(project.id, path, dir, action)
    } catch (error) { reportTreeError(error) }
  }
  function treeBackgroundContext(event: React.MouseEvent<HTMLDivElement>) {
    if (event.target instanceof Element && event.target.closest('.row')) return
    event.preventDefault(); event.currentTarget.focus(); void treeMenu('', true, event.currentTarget, contextMenuPoint(event))
  }
  function treeBackgroundKey(event: React.KeyboardEvent<HTMLDivElement>) {
    if (event.target === event.currentTarget) menuKey(event, '', true)
    if (event.defaultPrevented || event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) return
    if (event.key === 'Escape' && selectedPaths.size) {
      event.preventDefault()
      setSelections((current) => ({ ...current, [project.id]: [] }))
    }
    if (!event.ctrlKey || event.altKey || event.shiftKey || event.metaKey) return
    const row = (event.target as Element).closest<HTMLButtonElement>('button[data-id]')
    const path = row?.dataset.id || ''
    if (event.key.toLowerCase() === 'c' && (path || selected?.length)) {
      event.preventDefault()
      setTreeError('')
      const entries = path ? entriesAt(path, row?.dataset.a === 'tog') : topLevelTreeEntries(selected!, host.platform === 'windows')
      void copyEntries(entries).catch(reportTreeError)
    } else if (event.key.toLowerCase() === 'v' && copiedProject === project.id) {
      event.preventDefault()
      setTreeError('')
      void pasteEntries(row?.dataset.a === 'tog' ? path : parentOf(path)).catch(reportTreeError)
    }
  }
  function menuKey(event: React.KeyboardEvent<HTMLElement>, path: string, dir: boolean) {
    if (isContextMenuKey(event)) {
      event.preventDefault()
      void treeMenu(path, dir, event.currentTarget, contextMenuPoint(event))
    }
  }
  async function rescan() {
    setRescanning(true)
    try { await onRescan() } finally { setRescanning(false) }
  }
  const filter = repositories.some((repo) => repo.path === repositoryFilter) ? repositoryFilter : ''
  const byRepository = useMemo(() => {
    const groups = new Map<string, GitFile[]>()
    for (const file of files) {
      if (!file.repository) continue
      let group = groups.get(file.repository)
      if (!group) groups.set(file.repository, group = [])
      group.push(file)
    }
    return groups
  }, [files])
  const renderChanges = (items: GitFile[], repository = '') => <GitChangeRows files={items} repository={repository} tree={changeTree} collapsed={collapsed} onToggle={toggleChangeDirectory} activePath={activePath} onOpen={onOpenDiff}
    virtual={files.length > 300} menuPath={menu?.row.path} onMenu={(row, repository, trigger, point) => setChangeMenu(!point && menu?.trigger === trigger ? undefined : { scope: changeScope, row, repository, trigger, point })} />
  const changed = useMemo(() => new Map(files.map((file) => [file.path, file])), [files])
  function renderDraft(parent: string, depth: number, siblings: TreeNode[]) {
    if (!draft || draft.parent !== parent) return null
    return <InlineNameForm operation="create" label={draft.directory ? t("新建文件夹") : t("新建文件")}
      icon={<Icon name={draft.directory ? 'folder' : 'file'} className="s" />} style={{ paddingLeft: 26 + depth * 14 }}
      validate={(name) => createNameProblem(name, host.platform === 'windows', siblings)} failure={t("创建失败")}
      onCancel={(restoreFocus) => {
        setCreating(null)
        if (restoreFocus) requestAnimationFrame(() => draft.owner.focus())
      }} onSubmit={async (name) => {
        const path = await window.awb.treeCreate(draft.projectId, parent, name, draft.directory)
        setCreating((current) => current === draft ? null : current)
        onTreeRulesChanged()
        if (currentTree.current.projectId !== draft.projectId || currentTree.current.mode !== 'files') return
        const visible = await onRevealFile(draft.projectId, draft.directory ? `${path}/_` : path).catch((error: unknown) => { setTreeError(error instanceof Error ? error.message : t("已创建，但无法定位")); return false })
        if (!visible || currentTree.current.projectId !== draft.projectId || currentTree.current.mode !== 'files') return
        selectNode({ path, dir: draft.directory })
        if (draft.directory && !query.trim()) setRenameFocus({ projectId: draft.projectId, path })
        if (!draft.directory) onOpenFile(path)
      }} />
  }
  const renderTree = (nodes: TreeNode[], depth: number) =>
    nodes.map((node) => {
      const pad = 6 + depth * 14
      const editor = renaming?.projectId === project.id && renaming.path === node.path ? <RenameRow path={node.path} directory={node.dir} padding={node.dir ? pad : 26 + depth * 14} onCancel={(restoreFocus) => { setRenaming(null); if (restoreFocus) setRenameFocus({ projectId: project.id, path: node.path }) }} onSubmit={async (name) => { await onRename(project.id, node.path, name, node.dir); setRenaming(null); setRenameFocus({ projectId: project.id, path: [node.path.split('/').slice(0, -1).join('/'), name].filter(Boolean).join('/') }) }} /> : null
      if (node.dir) {
        const key = `${project.id}:${node.path}`
        const open = !!openDirs[key]
        return (
          <div key={node.path}>
            {editor || <button {...dragEntry(node.path, true)} className={`row ${selectedPaths.has(node.path) ? 'on' : ''} ${dropTarget === node.path ? 'drop-target' : ''}`} style={{ paddingLeft: pad }} data-a="tog" data-id={node.path} title={node.path} aria-expanded={open} aria-pressed={selectedPaths.has(node.path)} onClick={(event) => selectNode(node, event.ctrlKey)} onDoubleClick={(event) => { if (!event.ctrlKey) onToggleDir(node.path) }} onContextMenu={(event) => { event.preventDefault(); event.currentTarget.focus(); void treeMenu(node.path, true, event.currentTarget, contextMenuPoint(event)) }} onKeyDown={(event) => {
              menuKey(event, node.path, true)
              if (event.key === 'F2') { event.preventDefault(); selectNode(node); setRenaming({ projectId: project.id, path: node.path, dir: true }) }
              if ((event.key === 'ArrowRight' && !open) || (event.key === 'ArrowLeft' && open)) { event.preventDefault(); onToggleDir(node.path) }
            }}>
              <span onClick={(event) => { if (!event.ctrlKey) { event.stopPropagation(); selectNode(node); onToggleDir(node.path) } }}><Icon name="chev" className={`s chev${open ? ' open' : ''}`} /></span>
              <Icon name="folder" className="s" />
              <span className="nm">{node.name}</span>
            </button>}
            {renderDraft(node.path, depth + 1, treeChildren[key] || [])}
            {open ? treeChildren[key] ? renderTree(treeChildren[key], depth + 1) : <div className="tree-loading" style={{ paddingLeft: pad + 20 }}>{t("正在读取…")}</div> : null}
          </div>
        )
      }
      const change = changed.get(node.path)
      if (editor) return <div key={node.path}>{editor}</div>
      return (
        <button
          key={node.path}
          {...dragEntry(node.path, false)}
          className={`row ${selectedPaths.has(node.path) ? 'on' : ''}`}
          style={{ paddingLeft: 26 + depth * 14 }}
          data-a="preview"
          data-id={node.path}
          aria-pressed={selectedPaths.has(node.path)}
          onClick={(event) => { selectNode(node, event.ctrlKey); if (!event.ctrlKey) onOpenFile(node.path) }}
          onContextMenu={(event) => { event.preventDefault(); event.currentTarget.focus(); void treeMenu(node.path, false, event.currentTarget, contextMenuPoint(event)) }}
          onKeyDown={(event) => { menuKey(event, node.path, false); if (event.key === 'F2') { event.preventDefault(); selectNode(node); setRenaming({ projectId: project.id, path: node.path, dir: false }) } }}
          title={node.path}
        >
          <FileIcon path={node.path} />
          <span className="nm grow" style={change ? { color: change.st === 'A' ? 'var(--green)' : change.st === 'D' ? 'var(--red)' : 'var(--amber)' } : undefined}>
            {node.name}
          </span>
          {change ? <span className={`st ${change.st}`}>{change.st}</span> : null}
        </button>
      )
    })

  let body
  if (mode === 'changes') {
    if (!loaded) {
      body = <div className="rmeta">{t("正在读取…")}</div>
    } else if (!isRepo && !repositories.length) {
      body = (
        <div className="empty" style={{ background: 'none' }}>
          <div className="in">
            <div className="glyph">
              <Icon name="folder" />
            </div>
            {!errors.length ? <><p style={{ marginTop: 8 }}>{t("不是 Git 仓库")}</p>
            </> : null}
            {errors.map((error) => <p role="alert" className="bad" key={error}>{error}</p>)}
          </div>
        </div>
      )
    } else if (!files.length && !repositories.length) {
      body = (
        <div className="empty" style={{ background: 'none' }}>
          <div className="in">
            <div className="glyph">
              <Icon name="check" />
            </div>
            <p style={{ marginTop: 8 }}>{t("工作区干净")}</p>
            <p style={{ fontSize: 11, color: 'var(--faint)' }}>{branch || t("当前分支")} {t(" 上没有未提交的变更")}</p>
          </div>
        </div>
      )
    } else {
      body = (
        <>
          {repositories.length ? <label className="repository-filter"><span className="vh">{t("选择仓库")}</span><select className="sel" aria-label={t("选择仓库")} value={filter} onChange={(event) => setRepositoryFilter(event.target.value)}>
            <option value="">{t("所有仓库")}</option>{repositories.map((repo) => <option key={repo.path} value={repo.path}>{repo.path} · {repo.count} {t(" 项变更")}</option>)}
          </select></label> : null}
          {errors.map((error) => <p role="alert" className="repository-help bad" key={error}>{error}</p>)}
          <div className="rlist">
            {repositories.length ? repositories.filter((repo) => !filter || repo.path === filter).map((repo) => <details className="repository-group" key={`${project.id}:${repo.path}`} data-repository={repo.path} open>
              <summary><Icon name="branch" className="s" /><span className="grow">{repo.path}</span><small>{repo.branch || 'HEAD'} · {repo.count}</small></summary>
              {renderChanges(byRepository.get(repo.path) ?? [], repo.path)}
              {!repo.count ? <p className="repository-help">{t("工作区干净")}</p> : null}
            </details>) : renderChanges(files)}
          </div>
        </>
      )
    }
    body = <><div className="rmeta git-toolbar">
      <span className="br grow"><Icon name="branch" className="s" />{repositories.length ? t("{{0}} 个仓库", repositories.length) : branch || (isRepo ? 'HEAD' : t("变更"))}</span>
      <button type="button" className="ib" data-a="git-view" title={changeTree ? t("切换为平铺列表") : t("切换为树状结构")} aria-label={changeTree ? t("切换为平铺列表") : t("切换为树状结构")} aria-pressed={changeTree} onClick={() => setChangeViews((state) => ({ ...state, [project.id]: !changeTree }))}><Icon name={changeTree ? 'tree' : 'list'} className="s" /></button>
      <button type="button" className="ib" data-a="git-refresh" title={rescanning ? t("正在扫描…") : t("重新扫描仓库")} aria-label={t("重新扫描仓库")} aria-busy={rescanning} disabled={rescanning} onClick={() => void rescan()}><Icon name="refresh" className={`s${rescanning ? ' git-scanning' : ''}`} /></button>
    </div>{body}</>
  } else if (mode === 'search') {
    body = <>
      <div className="project-search" role="search" aria-label={t("内容搜索区域")} onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return
        if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); searchButton.current?.focus() }
        else if (event.key === 'Enter' && event.target === contentInput.current) { event.preventDefault(); window.document.querySelector<HTMLButtonElement>('[data-a="content-hit"]')?.focus() }
      }}>
        <div className="project-search-input">
          <input ref={contentInput} aria-label={t("搜索内容")} placeholder={t("搜索")} maxLength={500} value={contentQuery} onChange={(event) => {
            const value = event.target.value
            setContentQueries((current) => ({ ...current, [project.id]: value }))
          }} />
          <div className="project-search-options" role="group" aria-label={t("搜索选项")}>
            <Toggle.Root className="ib" aria-label={t("区分大小写")} title={t("区分大小写")} pressed={sensitive} onPressedChange={(sensitive) => updateSearch({ sensitive })}><Icon name="match-case" /></Toggle.Root>
            <Toggle.Root className="ib" aria-label={t("全字匹配")} title={t("全字匹配")} pressed={whole} onPressedChange={(whole) => updateSearch({ whole })}><Icon name="whole-word" /></Toggle.Root>
            <Toggle.Root className="ib" aria-label={t("使用正则表达式")} title={t("使用正则表达式")} pressed={regex} onPressedChange={(regex) => updateSearch({ regex })}><Icon name="regex" /></Toggle.Root>
          </div>
        </div>
      </div>
      {contentQuery.trim() ? <ContentSearchResults projectId={project.id} query={contentQuery} sensitive={sensitive} regex={regex} whole={whole} onOpen={(path, location) => onOpenFile(path, undefined, location)} />
        : <div className="rlist"><p className="repository-help">{t("输入搜索词以搜索项目文件内容")}</p></div>}
    </>
  } else if (mode === 'snippets') {
    body = <TerminalSnippets entries={terminalLibrary} activeId={activeSnippetId} onChange={onSnippetsChange} onOpen={onOpenSnippet} onPaste={onPasteSnippet} />
  } else {
    body = (
      <>
        {treeError ? <p role="alert" className="repository-help tree-operation-error bad">{treeError}</p> : null}
        <div className="project-search file-name-search" role="search" aria-label={t("文件搜索区域")}>
          <input ref={searchInput} className="tx" aria-label={t("搜索文件")} maxLength={500} value={query} onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return
            if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); setQueries((current) => ({ ...current, [project.id]: '' })); treeList.current?.focus() }
            else if (event.key === 'Enter') { event.preventDefault(); window.document.querySelector<HTMLButtonElement>('[data-a="search-file"]')?.focus() }
          }} onChange={(event) => {
            const value = event.target.value
            if (value.trim() && !searching.current && treeList.current) scrollPositions.current[project.id] = treeList.current.scrollTop
            if (value.trim()) clearRestore.current = null
            searching.current = !!value.trim()
            setQueries((current) => ({ ...current, [project.id]: value }))
          }} />
        </div>
        {dropTarget !== null ? <div className="tree-drop-hint" role="status">{movingDrop ? t("移动到 {{0}}", dropTarget || t("项目根目录")) : host.id !== 'local' ? t("松开以上传") : <>{t("复制到 · ")}{project.path}{dropTarget ? `${host.platform === 'windows' ? '\\' : '/'}${dropTarget.replaceAll('/', host.platform === 'windows' ? '\\' : '/')}` : ''}</>}</div> : null}
        {query.trim() ? <div className={`rlist ${draft ? 'tree-searching' : ''}`} role="group" aria-label={t("文件搜索结果")} tabIndex={0} {...dropHandlers} onContextMenu={treeBackgroundContext} onKeyDown={treeBackgroundKey}>
          {search.projectId === project.id && search.query === query ? <>
            <VirtualFileRows key={`${project.id}:${query}`} items={search.items} render={(node) => <button {...dragEntry(node.path, false)} className={`row ${selectedPaths.has(node.path) ? 'on' : ''}`} aria-pressed={selectedPaths.has(node.path)} data-a="search-file" onContextMenu={(event) => { event.preventDefault(); event.currentTarget.focus(); void treeMenu(node.path, false, event.currentTarget, contextMenuPoint(event)) }} onKeyDown={(event) => menuKey(event, node.path, false)} data-id={node.path} key={node.path} title={node.path} onClick={(event) => {
              selectNode(node, event.ctrlKey)
              if (!event.ctrlKey) onOpenFile(node.path)
            }}><FileIcon path={node.path} /><span className="nm">{node.path}</span></button>} />
            {search.loading ? <p role="status" className="repository-help">{t("正在搜索…")}</p> : null}
            {search.error ? <p role="alert" className="repository-help bad">{search.error}</p> : null}
            {!search.loading && !search.error && !search.items.length ? <p className="repository-help">{t("没有匹配的文件")}</p> : null}
          </> : <p role="status" className="repository-help">{t("正在搜索…")}</p>}
        </div> : null}
        <div ref={treeList} role="group" aria-label={t("文件树")} aria-busy={!treeLoaded} data-project={project.id} tabIndex={0} onContextMenu={treeBackgroundContext} onKeyDown={treeBackgroundKey} className={`rlist ${dropTarget === '' ? 'drop-target' : ''} ${query.trim() && !draft ? 'tree-searching' : ''}`} {...dropHandlers} onScroll={(event) => { if (!scrollRestore.current && !searching.current && clearRestore.current === null) scrollPositions.current[project.id] = event.currentTarget.scrollTop }} onWheel={() => { scrollRestore.current = null; clearRestore.current = null }} onPointerDown={() => { scrollRestore.current = null; clearRestore.current = null }}>
          {renderDraft('', 0, tree)}
          {!treeLoaded ? <p role="status" className="repository-help">{t("正在读取文件树…")}</p> : tree.length ? <TreeRows projectId={project.id} hidden={!!query.trim()} editing={!!draft || !!renaming} render={() => renderTree(tree, 0)} /> : draft ? null : <p style={{ fontSize: 12, color: 'var(--faint)', padding: '4px 8px' }}>{t("目录是空的")}</p>}
        </div>
      </>
    )
  }

  return (
    <aside className="right" data-placement={placement} aria-label={t("文件面板")}>
      <div className="right-resize" role="separator" aria-label={t("调整文件面板宽度")} aria-orientation="vertical" aria-valuenow={width} aria-valuemin={220} tabIndex={0}
        onPointerDown={(event) => {
          event.preventDefault()
          event.currentTarget.setPointerCapture(event.pointerId)
          drag.current = { x: event.clientX, width }
        }}
        onPointerMove={(event) => {
          if (drag.current) onResize(drag.current.width + (drag.current.x - event.clientX) * (placement === 'left' ? -1 : 1))
        }}
        onPointerUp={(event) => { drag.current = null; event.currentTarget.releasePointerCapture(event.pointerId) }}
        onPointerCancel={() => { drag.current = null }}
        onLostPointerCapture={() => { drag.current = null }}
        onKeyDown={(event) => {
          if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
            event.preventDefault()
            onResize(width + (event.key === 'ArrowLeft' ? 20 : -20) * (placement === 'left' ? -1 : 1))
          }
        }} />
      <div className="rh">
        <RadioGroup.Root className="mode-cluster seg plain-seg" aria-label={t("文件面板模式")} orientation="horizontal" value={mode} onValueChange={(value) => onMode(value as RightPanelMode)}
          onKeyDown={(event) => activateRadioOnEnter(event, (item) => {
            if (item === searchButton.current) focusContentSearch()
          })}>
          <RadioGroup.Item value="files" className={mode === 'files' ? 'on' : ''} aria-label={t("文件")} title={t("文件")} data-a="rmode" data-id="files">
            <Icon name="file" className="s" />
          </RadioGroup.Item>
          <RadioGroup.Item value="changes" className={mode === 'changes' ? 'on' : ''} aria-label={t("变更")} title={t("变更")} data-a="rmode" data-id="changes">
            <Icon name="changes" className="s" />
          </RadioGroup.Item>
          <RadioGroup.Item ref={searchButton} value="search" className={mode === 'search' ? 'on' : ''} data-a="file-search" aria-label={t("搜索内容")} title={t("搜索内容")} onClick={(event) => { if (event.detail > 0) focusContentSearch() }}
            onKeyDown={(event) => {
              if (event.key === ' ' && !event.nativeEvent.isComposing) {
                event.preventDefault()
                focusContentSearch()
                onMode('search')
              }
            }}>
            <Icon name="search" className="s" />
          </RadioGroup.Item>
          <RadioGroup.Item value="snippets" className={mode === 'snippets' ? 'on' : ''} data-a="rmode" data-id="snippets" aria-label={t("常用文本")} title={t("常用文本")}>
            <Icon name="snippets" className="s" />
          </RadioGroup.Item>
        </RadioGroup.Root>
        <span className="grow" />
        <button className="ib" data-a="right" title={t("收起面板")} aria-label={t("收起文件面板")} onClick={onCollapse}>
          <Icon name="panel" />
        </button>
      </div>
      {context && mode !== 'snippets' ? <div className="terminal-file-context" role="status" title={`${context.user}@${context.hostname} · ${context.cwd}`}><Icon name="server" className="s" /><span>{context.user}@{context.hostname}<small>{context.cwd}</small></span></div> : null}
      {menu ? <MenuSurface ref={menuRef} className="git-change-menu" label={t("Git 变更操作")}>
        <MenuItem type="button" className="row" role="menuitem" disabled={!menuPaths.length} onClick={() => {
          setChangeMenu(undefined)
          onRevertChanges(project.id, menuPaths)
        }}>{t("还原")}</MenuItem>
        <MenuItem type="button" className="row" role="menuitem" disabled={!menuPaths.length} onClick={() => {
          setChangeMenu(undefined)
          onTrash(project.id, menu.row.path.replace(/\/$/, ''), !menu.row.file)
        }}>{t("删除")}</MenuItem>
        <MenuItem type="button" className="row" role="menuitem" disabled={!menuPaths.length} onClick={() => {
          setChangeMenu(undefined)
          onIgnoreChange(project.id, menu.row.path.replace(/\/$/, ''), !menu.row.file, menu.repository)
        }}>{t("忽略")}</MenuItem>
      </MenuSurface> : null}
      {body}
      {moving?.projectId === project.id ? <MoveEntryDialog projectId={moving.projectId} entries={moving.entries} onCancel={() => setMoving(null)} onMove={async (parent) => {
        await moveEntries(moving.projectId, moving.entries, parent, (path) => setMoving((pending) => pending?.projectId === moving.projectId
          ? { ...pending, entries: pending.entries.filter((entry) => entry.path !== path) } : pending))
        setMoving(null)
      }} /> : null}
      {transfers.length ? <section className="transfer-list" aria-label={t("传输任务")}>
        {transfers.filter((task) => !transferNeedsAttention(task)).map((task) => <UploadStatus key={task.id} tasks={[task]} onDismiss={onDismissTransfer} />)}
        {attention.length ? <UploadStatus key="attention" tasks={attention} onDismiss={onDismissTransfer} /> : null}
      </section> : null}
      {referencePath !== null ? <ReferenceDialog projectId={project.id} path={referencePath} terms={referenceTerms} onCancel={() => setReferencePath(null)} onConfirm={(id, value) => { onReference(id, value); setReferencePath(null) }} /> : null}
      <div className="rfoot">
        <Icon name={host.id === 'local' ? 'laptop' : 'server'} className="s" />
        <span>{hostDisplayName(host)}</span>
        <span>·</span>
        <span>{host.os}</span>
      </div>
    </aside>
  )
}
