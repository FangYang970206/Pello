import type { TerminalLibraryEntry } from './types'

export function terminalLibraryChildren(entries: TerminalLibraryEntry[]) {
  const children = new Map<string | null, TerminalLibraryEntry[]>()
  for (const entry of entries) {
    const siblings = children.get(entry.parentId)
    if (siblings) siblings.push(entry)
    else children.set(entry.parentId, [entry])
  }
  return children
}

export function terminalLibraryDescendants(children: ReturnType<typeof terminalLibraryChildren>, parentId: string | null): Set<string> {
  const pending = [parentId]
  const ids = new Set<string>()
  while (pending.length) {
    for (const entry of children.get(pending.pop()!) ?? []) {
      if (ids.has(entry.id)) continue
      ids.add(entry.id)
      if (entry.kind === 'category') pending.push(entry.id)
    }
  }
  return ids
}
