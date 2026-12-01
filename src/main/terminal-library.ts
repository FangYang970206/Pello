import { randomUUID } from 'node:crypto'
import { t } from '../shared/i18n'
import { terminalLibraryChildren, terminalLibraryDescendants } from '../shared/terminal-library'
import type { TerminalLibraryEntry } from '../shared/types'

function validId(value: unknown): value is string {
  return typeof value === 'string' && /^[\w-]{1,80}$/.test(value)
}

function validName(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= 80 && !/\p{Cc}/u.test(value)
}

function validText(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 65_536 && !/[^\P{Cc}\r\n\t]/u.test(value)
}

function entryFrom(value: unknown): TerminalLibraryEntry | undefined {
  if (!value || typeof value !== 'object') return
  const { id, name, parentId, kind, text } = value as Record<string, unknown>
  if (!validId(id) || !validName(name) || (parentId !== null && !validId(parentId))) return
  if (kind === 'category') return { id, name: name.trim(), parentId, kind }
  if (kind === 'text' && validText(text)) return { id, name: name.trim(), parentId, kind, text }
}

export function loadTerminalLibrary(entries: unknown, legacy: unknown): TerminalLibraryEntry[] {
  const byId = new Map<string, TerminalLibraryEntry>()
  if (Array.isArray(entries)) {
    for (const value of entries) {
      const entry = entryFrom(value)
      if (entry && !byId.has(entry.id)) byId.set(entry.id, entry)
    }
    const normalized = [...byId.values()]
    const rooted = terminalLibraryDescendants(terminalLibraryChildren(normalized), null)
    return normalized.filter((entry) => rooted.has(entry.id))
  }
  if (!Array.isArray(legacy)) return []
  const categories = new Map<string, string>()
  for (const value of legacy) {
    if (!value || typeof value !== 'object') continue
    const { id, category, name, text } = value as Record<string, unknown>
    if (!validId(id) || !validName(category) || !validName(name) || !validText(text) || !text.trim()) continue
    let parentId = categories.get(category.trim())
    if (!parentId) {
      parentId = randomUUID()
      categories.set(category.trim(), parentId)
      byId.set(parentId, { id: parentId, parentId: null, name: category.trim(), kind: 'category' })
    }
    if (!byId.has(id)) byId.set(id, { id, parentId, name: name.trim(), kind: 'text', text })
  }
  return [...byId.values()]
}

export function updateTerminalLibrary(entries: TerminalLibraryEntry[], input: unknown): TerminalLibraryEntry[] {
  if (!input || typeof input !== 'object') throw new Error(t("无效的常用文本操作"))
  const change = input as Record<string, unknown>
  const requireCategory = (parentId: unknown) => {
    if (parentId === null || (validId(parentId) && entries.some((item) => item.id === parentId && item.kind === 'category'))) return parentId
    throw new Error(t("目标分类已不存在"))
  }
  const requireUniqueCategory = (entry: TerminalLibraryEntry) => {
    if (entry.kind === 'category' && entries.some((other) => other.kind === 'category' && other.id !== entry.id && other.parentId === entry.parentId && other.name === entry.name)) {
      throw new Error(t("同一级已存在同名分类"))
    }
  }
  if (change.action === 'create') {
    const entry = entryFrom(change.entry)
    if (!entry || entries.some((other) => other.id === entry.id)) throw new Error(t("请输入有效的名称和文本"))
    requireCategory(entry.parentId)
    requireUniqueCategory(entry)
    return [...entries, entry]
  }
  const entry = entries.find((item) => item.id === change.id)
  if (!entry) throw new Error(t("常用文本条目已不存在"))
  if (change.action === 'delete') {
    const removed = terminalLibraryDescendants(terminalLibraryChildren(entries), entry.id)
    removed.add(entry.id)
    return entries.filter((item) => !removed.has(item.id))
  }
  let updated: TerminalLibraryEntry
  if (change.action === 'rename') {
    if (!validName(change.name)) throw new Error(t("请输入有效的名称"))
    updated = { ...entry, name: change.name.trim() }
    requireUniqueCategory(updated)
  } else if (change.action === 'move') {
    const parentId = requireCategory(change.parentId)
    if (entry.kind === 'category' && parentId !== null && (parentId === entry.id || terminalLibraryDescendants(terminalLibraryChildren(entries), entry.id).has(parentId))) {
      throw new Error(t("不能将分类移到自身或其子分类"))
    }
    updated = { ...entry, parentId }
    requireUniqueCategory(updated)
  } else if (change.action === 'edit' && entry.kind === 'text') {
    if (!validText(change.text)) throw new Error(t("请输入有效的文本"))
    if (change.expectedText !== undefined && change.expectedText !== entry.text) throw new Error(t("常用文本已更改，请重新读取"))
    updated = { ...entry, text: change.text }
  } else throw new Error(t("无效的常用文本操作"))
  return entries.map((item) => item.id === entry.id ? updated : item)
}
