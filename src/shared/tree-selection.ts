import type { TreeEntry } from './types'

export function topLevelTreeEntries(entries: TreeEntry[], caseInsensitive: boolean): TreeEntry[] {
  const key = (path: string) => caseInsensitive ? path.toLowerCase() : path
  const unique = new Map(entries.map((entry) => [key(entry.path), entry]))
  return [...unique].flatMap(([path, entry]) => {
    for (let slash = path.lastIndexOf('/'); slash > 0; slash = path.lastIndexOf('/', slash - 1)) {
      if (unique.get(path.slice(0, slash))?.dir) return []
    }
    return [entry]
  })
}
