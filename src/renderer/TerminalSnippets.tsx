import { contextMenuPoint, isContextMenuKey } from './menu-interaction'
import { Fragment, useLayoutEffect, useRef, useState, type CSSProperties, type DragEvent, type FormEvent, type KeyboardEvent, type MouseEvent } from 'react'
import { t } from '../shared/i18n'
import { terminalLibraryChildren, terminalLibraryDescendants } from '../shared/terminal-library'
import type { TerminalLibraryChange, TerminalLibraryEntry } from '../shared/types'
import { FileOperationDialog } from './FileOperationDialog'
import { InlineNameForm } from './InlineNameForm'
import { Icon } from './icons'

type Operation =
  | { action: 'add-category' | 'add-text'; parentId: string | null }
  | { action: 'rename' | 'delete'; entry: TerminalLibraryEntry }

const SNIPPET_DRAG_TYPE = 'application/x-pello-snippet'

function unavailableParents(entry: TerminalLibraryEntry, children: ReturnType<typeof terminalLibraryChildren>) {
  const unavailable = new Set<string | null>([entry.parentId])
  if (entry.kind === 'category') {
    unavailable.add(entry.id)
    for (const id of terminalLibraryDescendants(children, entry.id)) unavailable.add(id)
    for (const [parent, siblings] of children) {
      if (siblings.some((sibling) => sibling.kind === 'category' && sibling.name === entry.name)) unavailable.add(parent)
    }
  }
  return unavailable
}

function libraryRows(children: ReturnType<typeof terminalLibraryChildren>, collapsed: ReadonlySet<string>) {
  const rows: { entry: TerminalLibraryEntry; depth: number }[] = []
  const pending = [...(children.get(null) ?? [])].reverse().map((entry) => ({ entry, depth: 0 }))
  while (pending.length) {
    const row = pending.pop()!
    rows.push(row)
    if (row.entry.kind !== 'category' || collapsed.has(row.entry.id)) continue
    const nested = children.get(row.entry.id) ?? []
    for (let index = nested.length - 1; index >= 0; index--) {
      const entry = nested[index]
      pending.push({ entry, depth: row.depth + 1 })
    }
  }
  return rows
}

export function TerminalSnippets({ entries, activeId, onChange, onOpen, onPaste }: {
  entries: TerminalLibraryEntry[]
  activeId?: string
  onChange: (change: TerminalLibraryChange) => Promise<TerminalLibraryEntry[]>
  onOpen: (entry: Extract<TerminalLibraryEntry, { kind: 'text' }>) => void
  onPaste: (text: string) => void
}) {
  const root = useRef<HTMLDivElement>(null)
  const drag = useRef<{ id: string; unavailable: Set<string | null> } | null>(null)
  const moving = useRef(false)
  const pendingFocus = useRef<string | null | undefined>(undefined)
  const [operation, setOperation] = useState<Operation>()
  const [menuError, setMenuError] = useState('')
  const [draggedId, setDraggedId] = useState<string>()
  const [dropTarget, setDropTarget] = useState<string | null>()
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set())
  const children = terminalLibraryChildren(entries)
  const rows = libraryRows(children, collapsed)
  const focusEntry = (id: string | null) => {
    const row = id ? root.current?.querySelector<HTMLButtonElement>(`[data-entry-id="${CSS.escape(id)}"]`) : undefined
    ;(row ?? root.current)?.focus()
  }
  useLayoutEffect(() => {
    if (pendingFocus.current === undefined) return
    focusEntry(pendingFocus.current)
    pendingFocus.current = undefined
  }, [entries, operation])
  const toggle = (id: string, hide: boolean) => setCollapsed((current) => {
    const next = new Set(current)
    if (hide) next.add(id)
    else next.delete(id)
    return next
  })

  function showMenu(event: MouseEvent<HTMLElement> | KeyboardEvent<HTMLElement>, entry?: TerminalLibraryEntry) {
    event.preventDefault()
    event.stopPropagation()
    if (moving.current || drag.current) return
    setMenuError('')
    const owner = event.currentTarget
    owner.focus({ preventScroll: true })
    const { x, y } = contextMenuPoint(event)
    const top = !entry && !('clientY' in event) ? owner.getBoundingClientRect().top + 8 : y
    void window.awb.terminalLibraryMenu(entry?.kind ?? 'root', x, top).then((action) => {
      if (!action || !owner.isConnected || moving.current || drag.current) return
      if (action === 'add-category' || action === 'add-text') {
        if (entry) toggle(entry.id, false)
        setOperation({ action, parentId: entry?.id ?? null })
      } else if (action === 'edit' && entry?.kind === 'text') onOpen(entry)
      else if (entry && (action === 'rename' || action === 'delete')) setOperation({ action, entry })
    }).catch((error) => { if (owner.isConnected) setMenuError(String(error)) })
  }

  function rowKey(event: KeyboardEvent<HTMLButtonElement>, entry: TerminalLibraryEntry) {
    if (isContextMenuKey(event)) { showMenu(event, entry); return }
    if (event.key === 'ArrowLeft') {
      event.preventDefault()
      if (entry.kind === 'category' && !collapsed.has(entry.id)) toggle(entry.id, true)
      else focusEntry(entry.parentId)
    } else if (event.key === 'ArrowRight' && entry.kind === 'category') {
      event.preventDefault()
      if (collapsed.has(entry.id)) toggle(entry.id, false)
      else if (children.get(entry.id)?.length) focusEntry(children.get(entry.id)![0].id)
    }
  }

  function finish(change: TerminalLibraryChange, saved: TerminalLibraryEntry[]) {
    const id = change.action === 'create' ? change.entry.id : change.id
    if (change.action === 'create' || change.action === 'move') {
      const byId = new Map(saved.map((entry) => [entry.id, entry]))
      const parentId = byId.get(id)?.parentId
      setCollapsed((current) => {
        const next = new Set(current)
        for (let parent = parentId; parent; parent = byId.get(parent)?.parentId) next.delete(parent)
        return next
      })
    }
    pendingFocus.current = change.action === 'delete' ? entries.find((entry) => entry.id === id)?.parentId ?? null : id
    setOperation(undefined)
  }

  async function apply(change: TerminalLibraryChange) {
    const saved = await onChange(change)
    finish(change, saved)
    if (change.action === 'create' && change.entry.kind === 'text') onOpen(change.entry)
  }

  function nameRow(depth: number, parentId: string | null, entry?: TerminalLibraryEntry) {
    if (!operation || operation.action === 'delete') return null
    const rename = operation.action === 'rename'
    if ('entry' in operation ? operation.entry.id !== entry?.id : entry || operation.parentId !== parentId) return null
    const folder = entry ? entry.kind === 'category' : operation.action === 'add-category'
    return <InlineNameForm operation={rename ? 'rename' : 'create'} initialName={entry?.name} maxLength={80}
      label={rename ? (folder ? t("重命名分类") : t("重命名常用文本")) : (folder ? t("添加分类") : t("添加常用文本"))}
      icon={<Icon name={folder ? 'folder' : 'file'} className="s" />} style={{ '--snippet-depth': depth } as CSSProperties}
      validate={(name) => !name.trim() || /\p{Cc}/u.test(name) ? t("请输入有效的名称") : ''}
      failure={rename ? t("重命名失败") : t("创建失败")}
      onCancel={(restore) => { if (restore) pendingFocus.current = entry?.id ?? parentId; setOperation(undefined) }}
      onSubmit={(name) => {
        if (entry) return apply({ action: 'rename', id: entry.id, name: name.trim() })
        const fields = { id: crypto.randomUUID(), parentId, name: name.trim() }
        return apply({ action: 'create', entry: folder ? { ...fields, kind: 'category' } : { ...fields, kind: 'text', text: '' } })
      }} />
  }

  function startDrag(event: DragEvent<HTMLButtonElement>, entry: TerminalLibraryEntry) {
    if (operation || moving.current) { event.preventDefault(); return }
    drag.current = { id: entry.id, unavailable: unavailableParents(entry, children) }
    event.dataTransfer.setData(SNIPPET_DRAG_TYPE, entry.id)
    event.dataTransfer.effectAllowed = 'move'
    setMenuError('')
    setDraggedId(entry.id)
  }

  function clearDrag() {
    drag.current = null
    setDraggedId(undefined)
    setDropTarget(undefined)
  }

  function destinationAt(event: DragEvent<HTMLDivElement>): string | null | undefined {
    const row = (event.target as Element).closest('.snippet-line')?.querySelector<HTMLButtonElement>('[data-entry-id]')
    if (!row) return null
    return row.hasAttribute('aria-expanded') ? row.dataset.entryId : undefined
  }

  function dragOver(event: DragEvent<HTMLDivElement>) {
    if (!drag.current || !event.dataTransfer.types.includes(SNIPPET_DRAG_TYPE)) return
    const target = destinationAt(event)
    if (target === undefined || drag.current.unavailable.has(target)) { setDropTarget(undefined); return }
    event.preventDefault()
    event.dataTransfer.dropEffect = 'move'
    setDropTarget(target)
  }

  function drop(event: DragEvent<HTMLDivElement>) {
    const source = drag.current
    if (!source || event.dataTransfer.getData(SNIPPET_DRAG_TYPE) !== source.id) return
    event.preventDefault()
    const parentId = destinationAt(event)
    clearDrag()
    if (parentId === undefined || source.unavailable.has(parentId) || moving.current) return
    const change: TerminalLibraryChange = { action: 'move', id: source.id, parentId }
    moving.current = true
    void apply(change).catch((error) => setMenuError(String(error)))
      .finally(() => { moving.current = false })
  }

  return <div className="snippet-panel" onDragOver={dragOver} onDrop={drop} onDragLeave={(event) => {
    if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setDropTarget(undefined)
  }}>
    <div ref={root} className="rlist snippet-list" role="group" aria-label={t("常用文本")} tabIndex={0} onContextMenu={(event) => showMenu(event)} onKeyDown={(event) => {
      if (event.target === event.currentTarget && isContextMenuKey(event)) showMenu(event)
    }}>
      {menuError ? <p role="alert" className="bad">{menuError}</p> : null}
      {!entries.length && !operation ? <p className="snippet-empty">{t("右键添加分类和常用文本")}</p> : null}
      {nameRow(0, null)}
      {rows.map(({ entry, depth }) => {
        const folder = entry.kind === 'category'
        const open = folder && !collapsed.has(entry.id)
        const editor = nameRow(depth, entry.parentId, entry)
        return <Fragment key={entry.id}>
          {editor || <div className="snippet-line" data-active={activeId === entry.id || undefined}>
            <button type="button" className="snippet-row" data-entry-id={entry.id} aria-current={activeId === entry.id || undefined}
              aria-expanded={folder ? open : undefined} style={{ '--snippet-depth': depth } as CSSProperties} title={entry.name} draggable
              data-dragging={draggedId === entry.id || undefined} data-drop-target={dropTarget === entry.id || undefined}
              onDragStart={(event) => startDrag(event, entry)} onDragEnd={clearDrag}
              onContextMenu={(event) => showMenu(event, entry)} onKeyDown={(event) => rowKey(event, entry)}
              onClick={() => { if (folder) toggle(entry.id, open); else onOpen(entry) }}>
              {folder ? <><Icon name="chev" className={`s snippet-chevron${open ? ' open' : ''}`} /><Icon name={open ? 'folder-open' : 'folder'} className="s" /></> : <Icon name="file" className="s snippet-text-icon" />}
              <span>{entry.name}</span>
            </button>
            {!folder ? <button type="button" className="ib snippet-send" disabled={!entry.text.trim()} onContextMenu={(event) => showMenu(event, entry)}
              onKeyDown={(event) => { if (isContextMenuKey(event)) showMenu(event, entry) }}
              aria-label={t("发送常用文本 {{0}}", entry.name)} title={t("发送常用文本 {{0}}", entry.name)} onClick={() => onPaste(entry.text)}><Icon name="send" className="s" /></button> : null}
          </div>}
          {open ? nameRow(depth + 1, entry.id) : null}
        </Fragment>
      })}
    </div>
    {draggedId && !drag.current?.unavailable.has(null) ? <div className="snippet-root-drop" data-drop-target={dropTarget === null || undefined}>{t("常用文本根目录")}</div> : null}
    {operation?.action === 'delete' ? <DeleteSnippetDialog entry={operation.entry} descendants={terminalLibraryDescendants(children, operation.entry.id).size}
      onClose={() => setOperation(undefined)} onDelete={() => apply({ action: 'delete', id: operation.entry.id })} /> : null}
  </div>
}

function DeleteSnippetDialog({ entry, descendants, onClose, onDelete }: {
  entry: TerminalLibraryEntry
  descendants: number
  onClose: () => void
  onDelete: () => Promise<void>
}) {
  const [error, setError] = useState(''), [busy, setBusy] = useState(false)
  const pending = useRef(false)

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (pending.current) return
    pending.current = true
    setBusy(true)
    setError('')
    try { await onDelete() }
    catch (error) { setError(error instanceof Error ? error.message : String(error)) }
    finally { pending.current = false; setBusy(false) }
  }

  return <FileOperationDialog title={entry.kind === 'category' ? t("删除分类？") : t("删除常用文本？")} busy={busy} onClose={onClose} onSubmit={(event) => void submit(event)} footer={<>
    <button type="button" className="btn" disabled={busy} onClick={onClose}>{t("取消")}</button>
    <button type="submit" className="btn danger" disabled={busy}>{t("删除")}</button>
  </>}>
    <p>{entry.name}</p>{descendants ? <p>{t("同时删除该分类下的 {{0}} 个条目。", descendants)}</p> : null}
    {error ? <p role="alert" className="bad">{error}</p> : null}
  </FileOperationDialog>
}
