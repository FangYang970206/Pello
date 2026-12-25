import type { IBufferRange, Terminal } from '@xterm/xterm'

export type TerminalFile = { path: string; line?: number; column?: number }

function parseReference(value: string, explicit = false): TerminalFile | undefined {
  let path = value.replace(/^@/, '').replace(/[.,;:!?]+$/, '')
  const position = /(?::(\d+)(?::(\d+))?|#L(\d+)(?:C(\d+))?(?:-L?\d+)?|\((\d+),(\d+)\))$/i.exec(path)
  if (position) path = path.slice(0, position.index)
  if (/^file:\/\//i.test(path)) {
    try {
      const url = new URL(path)
      if (url.hostname || url.search || url.hash) return
      path = decodeURIComponent(url.pathname).replace(/^\/([a-z]:\/)/i, '$1')
    } catch { return }
  } else if (/^[a-z][\w+.-]+:|^[/\\]{2}|^~[/\\]/i.test(path)) return
  if (!path || /[/\\:]$/.test(path) || /^(?:\.{1,2}|\d+(?:\.\d+)*)$/.test(path)) return
  if (!explicit && !position && !value.startsWith('@') && !/[./\\]/.test(path) && !/^(?:Dockerfile|Makefile|LICENSE|README|CHANGELOG|Gemfile|Procfile)$/i.test(path)) return
  if (!position) return { path }
  const line = Number(position[1] || position[3] || position[5])
  const column = Number(position[2] || position[4] || position[6] || 1)
  return Number.isSafeInteger(line) && line > 0 && Number.isSafeInteger(column) && column > 0 ? { path, line, column } : { path }
}

function referenceAt(text: string, index: number) {
  // Prefer a whole quoted name or Markdown link over words inside its label.
  const tokens = /\[[^[\]]*\]\(([^)]+)\)|(["'\x60])([^\n]*?)\2(:\d+(?::\d+)?)?|[^\s"'\x60<>()[\]{}|，。；：“”‘’（）【】]+(?:\(\d+,\d+\))?/gu
  for (const match of text.matchAll(tokens)) {
    if (match.index! > index) break
    if (match.index! + match[0].length <= index) continue
    const [, href, quote, name, location] = match
    if (href) {
      try { return parseReference(/^file:/i.test(href) ? href : decodeURIComponent(href), true) } catch { return }
    }
    return quote ? parseReference(name + (location || ''), true) : parseReference(match[0])
  }
}

/** Read just the logical line under the pointer, including soft-wrapped wide cells. */
export function terminalFileAt(term: Terminal, screen: Element, event: MouseEvent, link?: { uri: string; range: IBufferRange }) {
  const rect = screen.getBoundingClientRect()
  const col = Math.floor((event.clientX - rect.left) * term.cols / rect.width)
  const buffer = term.buffer.active
  const row = buffer.viewportY + Math.floor((event.clientY - rect.top) * term.rows / rect.height)
  if (col < 0 || col >= term.cols || row < buffer.viewportY || row >= buffer.viewportY + term.rows) return
  if (link && link.range.start.y === row + 1 && link.range.start.x <= col + 1 && link.range.end.x >= col + 1) {
    return /^file:\/\//i.test(link.uri) ? parseReference(link.uri) : undefined
  }
  let first = row
  while (first > 0 && buffer.getLine(first)?.isWrapped) {
    first--
    if ((row - first) * term.cols > 8192) return
  }
  let text = '', index = -1
  for (let y = first; ; y++) {
    const line = buffer.getLine(y)
    if (!line || text.length > 8192) return
    if (y === row) {
      const start = line.getCell(col)?.getWidth() === 0 ? col - 1 : col
      index = text.length + line.translateToString(false, 0, start).length
    }
    const next = buffer.getLine(y + 1)
    const last = line.getCell(term.cols - 1)
    const pad = next?.isWrapped && !last?.getCode() && last?.getWidth() === 1 && next.getCell(0)?.getWidth() === 2
    text += line.translateToString(!next?.isWrapped, 0, term.cols - (pad ? 1 : 0))
    if (!next?.isWrapped) break
  }
  if (index >= 0 && text.length <= 8192) return referenceAt(text, index)
}
