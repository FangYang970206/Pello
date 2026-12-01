import type { IDecoration, IMarker, Terminal } from '@xterm/xterm'
import type { ShellKind, ThemeName } from '../shared/types'
import { workbenchTheme } from '../shared/themes'

type SyntaxKind = 'command' | 'option' | 'variable' | 'string' | 'operator' | 'number' | 'comment'
type Span = { start: number; end: number; kind: SyntaxKind }

const patterns: Partial<Record<ShellKind, RegExp>> = {
  bash: /"(?:\\.|[^"\\])*"?|'[^']*'?|\$\{[^}]*\}?|\$[\w?#!@$*-]+|#[^\r\n]*|--?[\w][\w-]*|&&|\|\||[|;&<>]|[^\s|;&<>"'$]+/g,
  cmd: /"[^"]*"?|%[^%\s]+%|![^!\s]+!|\/[A-Za-z][\w:-]*|&&|\|\||[|&<>]|[^\s|&<>"%!]+/g,
  pwsh: /"(?:`.|[^"`])*"?|'(?:''|[^'])*'?|\$\{[^}]*\}?|\$[\w:]+|#[^\r\n]*|-[A-Za-z][\w-]*|&&|\|\||[|;&<>]|[^\s|;&<>"'$]+/g
}

function syntax(text: string, shell: ShellKind): Span[] {
  const pattern = patterns[shell]
  if (!pattern) return []
  const spans: Span[] = []
  let expectCommand = true
  for (const match of text.matchAll(pattern)) {
    const token = match[0], start = match.index
    let kind: SyntaxKind | undefined
    if (token[0] === '"' || token[0] === "'") kind = 'string'
    else if (/^[|;&<>]+$/.test(token)) kind = 'operator'
    else if (token.startsWith('#') && (start === 0 || /\s/.test(text[start - 1]))) kind = 'comment'
    else if (expectCommand && shell === 'cmd' && /^(rem|::)/i.test(token) && /^(rem(?:\s|$)|::)/i.test(text.slice(start))) {
      spans.push({ start, end: text.length, kind: 'comment' })
      break
    } else if (/^(\$|%|!)/.test(token)) kind = 'variable'
    else if (/^--?\w/.test(token) || (shell === 'cmd' && /^\/[A-Za-z]/.test(token))) kind = 'option'
    else if (/^\d+(\.\d+)?$/.test(token)) kind = 'number'
    else if (expectCommand) kind = 'command'
    if (kind) spans.push({ start, end: start + token.length, kind })
    expectCommand = kind === 'operator' && /^[|;&]/.test(token)
  }
  return spans
}

/** Color cells in the active shell input without editing its buffer or ANSI stream. */
export function installTerminalSyntax(term: Terminal, state: () => { shell: ShellKind; enabled: boolean; theme: ThemeName }) {
  let start: { marker: IMarker; col: number } | undefined
  let decorations: IDecoration[] = []
  let rowMarkers: IMarker[] = []
  let previous = ''
  function clear() {
    if (!previous && !decorations.length && !rowMarkers.length) return
    for (const decoration of decorations) decoration.dispose()
    for (const marker of rowMarkers) marker.dispose()
    decorations = []
    rowMarkers = []
    previous = ''
  }
  function paint() {
    const { enabled, shell, theme } = state()
    const buffer = term.buffer.active
    if (!enabled || !patterns[shell] || !start || start.marker.isDisposed || buffer.type !== 'normal') { clear(); return }
    const line = start.marker.line
    if (buffer.baseY + buffer.cursorY < line) { clear(); return }
    // A prompt can move above the live row when the input wraps. Limit work to
    // its first few wrapped rows and stop as soon as output reaches a new line.
    const rows: { row: number; cells: { col: number; width: number; offset: number; defaultColor: boolean }[] }[] = []
    const reusableCell = buffer.getNullCell()
    let text = ''
    const cursor = buffer.baseY + buffer.cursorY
    for (let row = line; row <= cursor && rows.length < 8; row++) {
      const bufferLine = buffer.getLine(row)
      if (!bufferLine || (row > line && !bufferLine.isWrapped)) {
        start.marker.dispose()
        start = undefined
        clear()
        return
      }
      const col = row === line ? start.col : 0
      const cells = []
      for (let column = col, end = Math.min(term.cols, bufferLine.length); column < end; column++) {
        const cell = bufferLine.getCell(column, reusableCell)
        const width = cell?.getWidth()
        if (!cell || !width) continue
        cells.push({ col: column, width, offset: text.length, defaultColor: cell.isFgDefault() && !cell.isInverse() && !cell.isInvisible() })
        text += cell.getChars() || ' '
      }
      rows.push({ row, cells })
    }
    text = text.trimEnd()
    const signature = JSON.stringify([line, shell, theme, text, rows.map(({ cells }) => cells.map((cell) => cell.defaultColor))])
    if (signature === previous) return
    clear()
    previous = signature
    if (!text.trim()) return
    const colors = workbenchTheme(theme).colors
    const palette = { command: colors.cyan, option: colors.blue, variable: colors.magenta, string: colors.green, operator: colors.amber, number: colors.amber, comment: colors.muted }
    const spans = syntax(text, shell)
    let current = 0
    for (const { row, cells } of rows) {
      let run: { col: number; end: number; kind: SyntaxKind } | undefined
      const marker = row === line ? start.marker : term.registerMarker(row - cursor)
      const finish = () => {
        if (!run) return
        const { col, end, kind } = run
        const decoration = term.registerDecoration({ marker, x: col, width: end - col, foregroundColor: palette[kind] })
        if (decoration) {
          decoration.onRender((element) => { element.dataset.terminalSyntax = kind })
          decorations.push(decoration)
        }
        run = undefined
      }
      for (const cell of cells) {
        while (current < spans.length && cell.offset >= spans[current].end) current++
        const kind = cell.defaultColor && cell.offset >= (spans[current]?.start ?? Infinity) ? spans[current].kind : undefined
        if (run?.kind !== kind) finish()
        if (!kind) continue
        const end = cell.col + cell.width
        if (run) run.end = end
        else run = { col: cell.col, end, kind }
      }
      finish()
      if (marker !== start.marker) rowMarkers.push(marker)
    }
  }
  const prompt = term.parser.registerOscHandler(133, (data) => {
    if (data !== 'B') return false
    start?.marker.dispose()
    start = term.buffer.active.type === 'normal' ? { marker: term.registerMarker(), col: term.buffer.active.cursorX } : undefined
    clear()
    return true
  })
  const output = term.onWriteParsed(paint)
  const resize = term.onResize(clear)
  return { paint, dispose() { prompt.dispose(); output.dispose(); resize.dispose(); start?.marker.dispose(); clear() } }
}
