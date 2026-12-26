import { Text } from '@codemirror/state'
import { lcs, splitLines, type SideRow } from '../shared/diff'
import { lineEdits } from './diff-detail'

type Row = { row: SideRow; beforeStart?: number; afterStart?: number }
type Side = 'before' | 'after'

// Index contiguous runs, not individual DOM rows. The same mapping is used
// for rendering, F7 and search hits on either side of the comparison.
export function unifiedDiff(base: string, work: string) {
  const before = splitLines(base), after = splitLines(work)
  const a = Text.of(before.length ? before : ['']), b = Text.of(after.length ? after : [''])
  const runs: { start: number; left: number; right: number; length: number; kind: '' | 'del' | 'add' }[] = []
  const starts: number[] = []
  let left = 0, right = 0, length = 0, adds = 0, dels = 0
  function append(kind: '' | 'del' | 'add', size: number) {
    if (!size) return
    const last = runs.at(-1)
    if (kind && !last?.kind) starts.push(length)
    if (last?.kind === kind) last.length += size
    else runs.push({ start: length, left, right, length: size, kind })
    if (kind === 'add') adds += size
    else left += size
    if (kind === 'del') dels += size
    else right += size
    length += size
  }

  if (before.length + after.length <= 8000) {
    for (const [kind] of lcs(before, after)) append(kind, 1)
  } else if (!before.length || !after.length) {
    append('del', before.length)
    append('add', after.length)
  } else {
    // Avoid a quadratic decision table for large files with repeated lines.
    for (const edit of lineEdits(before, after)) {
      append('', edit.fromA - left)
      append('del', edit.toA - left)
      append('add', edit.toB - right)
    }
    append('', before.length - left)
  }

  function findRun(value: number, field: 'start' | 'left' | 'right') {
    let low = 0, high = runs.length
    while (low + 1 < high) {
      const mid = (low + high) >>> 1
      if (runs[mid][field] <= value) low = mid
      else high = mid
    }
    return low
  }
  function searchRow(side: Side, offset: number) {
    if (!length) return 0
    const doc = side === 'before' ? a : b, field = side === 'before' ? 'left' : 'right'
    const line = doc.lineAt(Math.min(offset, doc.length)).number - 1
    const run = runs[findRun(line, field)]
    return run.start + line - run[field]
  }
  function rowAt(index: number): Row {
    const id = findRun(index, 'start'), run = runs[id], { kind } = run
    const offset = index - run.start, i = run.left + offset, j = run.right + offset
    const peer = kind === 'del' ? runs[id + 1] : runs[id - 1]
    let peers: string[] | undefined
    if (kind && peer?.kind && peer.kind !== kind) {
      const source = kind === 'del' ? after : before
      const start = kind === 'del' ? peer.right : peer.left
      const pos = Math.min(offset, peer.length - 1)
      peers = source.slice(start + Math.max(0, pos - 8), start + Math.min(peer.length, pos + 8))
    }
    return {
      row: { kind, n: (kind === 'del' ? i : j) + 1, text: kind === 'del' ? before[i] : after[j], peers },
      beforeStart: kind === 'add' ? undefined : a.line(i + 1).from,
      afterStart: kind === 'del' ? undefined : b.line(j + 1).from
    }
  }
  return { length, starts, adds, dels, rowAt, searchRow, before: before.length, after: after.length }
}
