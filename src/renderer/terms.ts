import type { Terminal } from '@xterm/xterm'
import { hasMessageFragment, t } from '../shared/i18n'
import type { ThemeName } from '../shared/types'
import { workbenchTheme } from '../shared/themes'
import { SerializeAddon } from '@xterm/addon-serialize'

const terms = new Map<string, Terminal>()
const buffers = new Map<string, string>()
const historyTimers = new Map<string, ReturnType<typeof setTimeout>>()
const historyHolds = new Set<string>()
const retainedHistories = new Map<string, string>()
const replaying = new Map<string, string[]>()
type HistoryRestore = { history: Promise<string>; timer?: ReturnType<typeof setTimeout>; replay?: Promise<void> }
const historyRestores = new Map<string, HistoryRestore>()
let historyEnabled = true

export function setTerminalHistoryEnabled(enabled: boolean): void {
  historyEnabled = enabled
  if (!enabled) {
    for (const timer of historyTimers.values()) clearTimeout(timer)
    historyTimers.clear()
  }
}

export function bindTerm(id: string, term: Terminal): void {
  const pending = buffers.get(id)
  if (pending) {
    term.write(pending)
    buffers.delete(id)
    scheduleSnapshot(id)
  }
  terms.set(id, term)
}

export function unbindTerm(id: string, term: Terminal): void {
  if (terms.get(id) === term) terms.delete(id)
  const timer = historyTimers.get(id)
  if (timer) clearTimeout(timer)
  historyTimers.delete(id)
}

export function syncTermSize(id: string): void {
  const term = terms.get(id)
  if (term) window.awb.ptyResize(id, term.cols, term.rows)
}

export function visibleTerminal(id: string): Terminal | undefined {
  const term = terms.get(id)
  return term?.element?.closest('.pane:not([hidden])') && term.element.getClientRects().length ? term : undefined
}

export function resetDisconnectedTerminal(id: string): Promise<void> {
  const term = terms.get(id)
  if (!term) return Promise.resolve()
  return new Promise((resolve) => term.write('', () => {
    if (terms.get(id) === term) {
      let reset = '\x1b[!p\x1b[?1000;1002;1003;1004;1005;1006;1016l'
      if (term.buffer.active.type === 'alternate') {
        const alternate = bufferText(term.buffer.active)
        const normal = term.buffer.normal
        let row = term.rows - 1
        while (row > normal.cursorY && !normal.getLine(normal.baseY + row)?.translateToString(true).trim()) row--
        // xterm copies the alternate cursor into the normal buffer on exit.
        // Append below the latest normal-screen text to preserve both screens.
        reset = `\x1b[?47l${reset}\x1b[${row + 1};1H\r\n${alternate ? `${alternate.replaceAll('\n', '\r\n')}\r\n` : ''}`
      }
      writeTerm(id, reset)
    }
    resolve()
  }))
}

export function writeTerm(id: string, data: string): void {
  const pending = replaying.get(id)
  if (pending) { pending.push(data); return }
  const term = terms.get(id)
  if (term) {
    term.write(data)
    scheduleSnapshot(id)
  }
  else {
    buffers.set(id, (buffers.get(id) || '') + data)
  }
}

export function dropTerm(id: string): void {
  terms.delete(id)
  buffers.delete(id)
  historyHolds.delete(id)
  retainedHistories.delete(id)
  replaying.delete(id)
  clearTimeout(historyRestores.get(id)?.timer)
  historyRestores.delete(id)
  const timer = historyTimers.get(id)
  if (timer) clearTimeout(timer)
  historyTimers.delete(id)
}

function bufferText(buffer: Terminal['buffer']['active']): string {
  const lines: string[] = []
  for (let index = 0; index < buffer.length; index++) lines.push(buffer.getLine(index)?.translateToString(true) ?? '')
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop()
  return lines.join('\n')
}

function termSnapshot(term: Terminal): string {
  // The alternate buffer holds TUI conversations while the normal buffer keeps
  // shell history. Restore both so an Agent screen does not erase earlier work.
  const active = term.buffer.active
  const current = bufferText(active)
  const normal = active.type === 'alternate' ? bufferText(term.buffer.normal) : ''
  const text = [normal, current].filter((part) => part.trim()).join('\n')
  return text
}

export function snapshotTerm(id: string): void {
  const text = snapshotText(id)
  if (text?.trim()) window.awb.saveTerminalHistory(id, text)
}

function snapshotText(id: string) {
  if (!historyEnabled) return
  if (historyHolds.has(id) || terms.get(id)?.options.disableStdin) return
  const term = terms.get(id)
  if (!term) return
  const current = termSnapshot(term)
  const previous = retainedHistories.get(id) || ''
  // A TUI can clear either screen, and xterm has bounded in-memory scrollback.
  // Keep the previous launch's history outside that mutable screen buffer.
  const text = previous && !hasMessageFragment(current, '── 上次会话记录 ──') ? `${previous}\n${current}` : current
  return text
}

/** Keep the persisted copy until a restored buffer is visible and repainted. */
export async function prepareTerminalHistory(id: string): Promise<void> {
  historyHolds.add(id)
  const entry: HistoryRestore = { history: window.awb.terminalHistory(id).catch(() => '') }
  historyRestores.set(id, entry)
  const text = await entry.history
  if (historyRestores.get(id) !== entry) return
  if (text) retainedHistories.set(id, text)
  else { historyRestores.delete(id); historyHolds.delete(id) }
}

export function scheduleTerminalHistoryReplay(id: string): void {
  const entry = historyRestores.get(id)
  // Keep startup screen setup out of the historical scrollback transaction.
  if (entry && !entry.replay && !entry.timer) entry.timer = setTimeout(() => { void replayTerminalHistory(id) }, 1200)
}

export function replayTerminalHistory(id: string): Promise<void> {
  const entry = historyRestores.get(id)
  if (!entry) return Promise.resolve()
  if (entry.replay) return entry.replay
  clearTimeout(entry.timer)
  entry.replay = entry.history.then(async (text) => {
    if (text && historyRestores.get(id) === entry) await prependTermHistory(id, text)
  }).finally(() => {
    if (historyRestores.get(id) !== entry) return
    historyRestores.delete(id)
    historyHolds.delete(id)
    scheduleSnapshot(id)
  })
  return entry.replay
}

/** Insert old output into normal scrollback without changing the live TUI,
 * cursor, alternate screen, or input modes. Incoming PTY output stays ordered. */
function prependTermHistory(id: string, text: string): Promise<void> {
  const term = terms.get(id)
  if (!term) { writeTerm(id, restoreHistoryText(text)); return Promise.resolve() }
  const pending: string[] = []
  replaying.set(id, pending)
  return new Promise<void>((resolve) => term.write('', () => {
    if (terms.get(id) !== term) {
      if (replaying.get(id) === pending) replaying.delete(id)
      resolve()
      return
    }
    const serializer = new SerializeAddon()
    term.loadAddon(serializer)
    const screen = serializer.serialize({ scrollback: 0 })
    serializer.dispose()
    // Leave the alternate screen without clearing it, scroll the history out
    // of the current viewport, then restore the serialized live screen/cursor.
    const history = restoreHistoryText(text)
    term.write(`\x1b[?47l\x1b[H\x1b[2J${history}${'\r\n'.repeat(term.rows)}\x1b[H${screen}`, () => {
      if (terms.get(id) === term && replaying.get(id) === pending) {
        replaying.delete(id)
        for (const data of pending) writeTerm(id, data)
        term.scrollToBottom()
      }
      resolve()
    })
  }))
}

export async function snapshotTerms(): Promise<void> {
  await Promise.all([...historyRestores.keys()].map(replayTerminalHistory))
  await Promise.all([...terms].map(([id, term]) => new Promise<void>((resolve) => {
    term.write('', () => { snapshotTerm(id); resolve() })
  })))
}

export function bindTerminalHistorySnapshots(): () => void {
  const unloading = () => { void snapshotTerms() }
  window.addEventListener('beforeunload', unloading)
  const unsubscribe = window.awb.onFlushTerminalHistory(snapshotTerms)
  const off = window.awb.onSleepSnapshot(async (id, token) => {
    await replayTerminalHistory(id)
    const term = terms.get(id)
    if (!term) { window.awb.sleepSnapshot(token, null); return }
    term.write('', () => {
      const hidden = term.element?.closest('.pane[hidden]') && terms.get(id) === term
      window.awb.sleepSnapshot(token, hidden ? snapshotText(id) ?? '' : null)
    })
  })
  return () => { window.removeEventListener('beforeunload', unloading); unsubscribe(); off() }
}

export function queueSnapshot(id: string): void {
  scheduleSnapshot(id)
}

function scheduleSnapshot(id: string): void {
  if (!historyEnabled || historyTimers.has(id)) return
  const timer = setTimeout(() => {
    historyTimers.delete(id)
    snapshotTerm(id)
  }, 2500)
  historyTimers.set(id, timer)
}

export function restoreHistoryText(text: string): string {
  const normalized = text.replaceAll('\r\n', '\n').replaceAll('\r', '\n').trimEnd()
  if (!normalized) return ''
  const body = normalized.split('\n').join('\r\n')
  return `\x1b[38;5;244m${t('── 上次会话记录 ──')}\x1b[0m\r\n${body}\r\n\x1b[38;5;244m${t('── 会话已恢复，下面连接新进程 ──')}\x1b[0m\r\n`
}

export function termPlain(id: string): string {
  const term = terms.get(id)
  if (!term) return ''
  const buffer = term.buffer.active
  const lines: string[] = []
  for (let i = 0; i < buffer.length; i++) lines.push(buffer.getLine(i)?.translateToString(true) ?? '')
  return lines.join('\n')
}

if (typeof window !== 'undefined') {
  window.__awbBuffer = termPlain
  window.__awbGeometry = (id) => {
    const term = terms.get(id)
    if (!term) return null
    const buffer = term.buffer.active
    const visibleText = Array.from({ length: term.rows }, (_, row) => buffer.getLine(buffer.viewportY + row)?.translateToString(true) || '').join('\n')
    return { cols: term.cols, rows: term.rows, viewportY: buffer.viewportY, baseY: buffer.baseY, cursorY: buffer.cursorY, visibleText, buffer: buffer.type, mouse: term.modes.mouseTrackingMode, selection: term.getSelection() }
  }
}

function ink(theme: ThemeName, tone: 'faint' | 'amber' | 'red') {
  const hex = workbenchTheme(theme).colors[tone].slice(1)
  return [0, 2, 4].map((start) => Number.parseInt(hex.slice(start, start + 2), 16)).join(';')
}

export function paint(theme: ThemeName, tone: 'faint' | 'amber' | 'red', text: string): string {
  return `\r\n\x1b[38;2;${ink(theme, tone)}m${text}\x1b[0m\r\n`
}

/** Exit notice. Skip a leading break when the cursor is already at column 0, so the prompt can follow on the next line. */
export function writeNotice(id: string, theme: ThemeName, tone: 'faint' | 'amber' | 'red', text: string): void {
  const term = terms.get(id)
  const atStart = term ? term.buffer.active.cursorX === 0 : true
  const body = `\x1b[38;2;${ink(theme, tone)}m${text}\x1b[0m\r\n`
  writeTerm(id, (atStart ? '' : '\r\n') + body)
}
