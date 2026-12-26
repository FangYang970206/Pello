import { Change, diff, type MergeView } from '@codemirror/merge'
import { Decoration, EditorView } from '@codemirror/view'
import type { Line, Range } from '@codemirror/state'

// CodeMirror's bounded diff works on UTF-16 units. Keep one non-surrogate
// token per line even for very large files, and verify every candidate
// match against the original lines before treating it as unchanged.
export function lineEdits(a: string[], b: string[]): Change[] {
  const ids = new Map<string, number>()
  function token(line: string) {
    if (!ids.has(line)) ids.set(line, ids.size % 0xd800)
    return String.fromCharCode(ids.get(line)!)
  }
  // Allow a scan across the full line range even for sparse changes far
  // apart. Retain the time budget for unrelated or heavily rewritten files.
  const scanLimit = Math.max(2000, Math.ceil(Math.min(a.length, b.length) / 8) + 2)
  const edits = diff(a.map(token).join(''), b.map(token).join(''), { scanLimit, timeout: 40 })
  const result: Change[] = []
  let left = 0, right = 0
  function checkAligned(fromA: number, fromB: number, toA: number) {
    for (let i = fromA, j = fromB; i < toA; i++, j++) {
      if (a[i] !== b[j]) continue
      if (left < i || right < j) result.push(new Change(left, i, right, j))
      left = i + 1
      right = j + 1
    }
  }
  for (const edit of edits) {
    checkAligned(left, right, edit.fromA)
    // The scan budget may group a dense replacement into one edit. Keep
    // unchanged rows inside an aligned block available for navigation.
    if (edit.toA - edit.fromA === edit.toB - edit.fromB) checkAligned(edit.fromA, edit.fromB, edit.toA)
    if (left < edit.toA || right < edit.toB) result.push(new Change(left, edit.toA, right, edit.toB))
    left = edit.toA
    right = edit.toB
  }
  checkAligned(left, right, a.length)
  if (left < a.length || right < b.length) result.push(new Change(left, a.length, right, b.length))
  return result
}

export function lineChanges(a: string, b: string): readonly Change[] {
  function index(text: string) {
    const offsets = [0], lines: string[] = []
    for (let from = 0; from < text.length;) {
      const newline = text.indexOf('\n', from)
      const end = newline < 0 ? text.length : newline + 1
      lines.push(text.slice(from, end))
      offsets.push(end)
      from = end
    }
    return { lines, offsets }
  }
  const left = index(a), right = index(b)
  return lineEdits(left.lines, right.lines).map(c =>
    new Change(left.offsets[c.fromA], left.offsets[c.toA], right.offsets[c.fromB], right.offsets[c.toB]))
}

export type DiffSummary = { adds: number; dels: number; count: number }
const mark = Decoration.mark({ class: 'cm-changedText' })

// Look ahead only on the longer side. An inserted row in a dense block
// shouldn't offset every subsequent comparison or require an N x M table.
function skipRows(line: Line, candidate: (offset: number) => Line, extra: number) {
  const a = line.text.trim()
  let best = -1, skip = 0
  for (let i = 0; i <= Math.min(extra, 12); i++) {
    const b = candidate(i).text.trim()
    if (a === b) return i
    const length = Math.min(a.length, b.length)
    let prefix = 0, suffix = 0
    while (prefix < length && a[prefix] === b[prefix]) prefix++
    while (suffix < length - prefix && a[a.length - suffix - 1] === b[b.length - suffix - 1]) suffix++
    const score = (prefix + suffix) / Math.max(a.length, b.length)
    if (!i || (score > best && score >= 0.4)) { skip = i; best = score }
  }
  return skip
}

export function detail(view: MergeView) {
  const left: Range<Decoration>[] = [], right: Range<Decoration>[] = []
  const summary = { adds: 0, dels: 0, count: view.chunks.length }
  const a = view.a.state.doc, b = view.b.state.doc
  const compare = (x: string, y: string, startA: number, startB: number) => {
    for (const c of diff(x, y, { scanLimit: 256, timeout: 8 })) {
      if (c.fromA < c.toA) left.push(mark.range(startA + c.fromA, startA + c.toA))
      if (c.fromB < c.toB) right.push(mark.range(startB + c.fromB, startB + c.toB))
    }
  }
  for (const chunk of view.chunks) {
    const { fromA, fromB, toA, toB } = chunk
    const firstA = a.lineAt(fromA).number, firstB = b.lineAt(fromB).number
    const rowsA = fromA === toA ? 0 : a.lineAt(toA - 1).number - firstA + 1
    const rowsB = fromB === toB ? 0 : b.lineAt(toB - 1).number - firstB + 1
    summary.dels += rowsA
    summary.adds += rowsB
    // A pure insertion or deletion already has an unambiguous line background.
    if (!rowsA || !rowsB) continue
    let i = 0, j = 0
    while (i < rowsA && j < rowsB) {
      const extra = (rowsA - i) - (rowsB - j)
      if (extra > 0) i += skipRows(b.line(firstB + j), k => a.line(firstA + i + k), extra)
      if (extra < 0) j += skipRows(a.line(firstA + i), k => b.line(firstB + j + k), -extra)
      const x = a.line(firstA + i++), y = b.line(firstB + j++)
      compare(x.text, y.text, x.from, y.from)
    }
  }
  return { summary, left: EditorView.decorations.of(Decoration.set(left)), right: EditorView.decorations.of(Decoration.set(right)) }
}

export function revealChange(view: MergeView, index: number) {
  const chunk = view.chunks[index]
  if (!chunk) return
  const editor = chunk.fromB === chunk.toB ? view.a : view.b
  const anchor = Math.min(editor.state.doc.length, editor === view.a ? chunk.fromA : chunk.fromB)
  editor.dispatch({ selection: { anchor }, effects: EditorView.scrollIntoView(anchor, { y: 'center', x: 'start' }) })
  editor.focus()
}
