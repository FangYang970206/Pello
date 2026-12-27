import { codeFont } from '../shared/fonts'
import { workbenchTheme } from '../shared/themes'
import { useEffect, useLayoutEffect, useRef } from 'react'
import { Terminal, type IMarker } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { WebglAddon } from '@xterm/addon-webgl'
import '@xterm/xterm/css/xterm.css'
import type { ShellKind, ThemeName } from '../shared/types'
import { bindTerm, unbindTerm } from './terms'
import { useTerminalSearch } from './TerminalSearch'
import { installTerminalSyntax } from './terminal-syntax'


function xtermTheme(theme: ThemeName) {
  const { colors, mode } = workbenchTheme(theme)
  return { background: colors.panel, foreground: colors.text, cursor: colors.text, selectionBackground: `${colors.accent}38`,
    black: mode === 'light' ? colors.text : colors.elev, red: colors.red, green: colors.green, yellow: colors.amber, blue: colors.blue, magenta: colors.magenta, cyan: colors.cyan, white: colors.text,
    brightBlack: colors.faint, brightRed: colors.red, brightGreen: colors.green, brightYellow: colors.amber, brightBlue: colors.blue, brightMagenta: colors.magenta, brightCyan: colors.cyan, brightWhite: colors.text }
}

type ScrollAnchor = { following: true } | { following: false; marker: IMarker; offset: number }

function captureScroll(term: Terminal): ScrollAnchor | undefined {
  const buffer = term.buffer.active
  if (buffer.type !== 'normal') return
  if (buffer.viewportY >= buffer.baseY) return { following: true }
  // The first row of a wrapped line survives reflow when its continuation rows merge.
  let line = buffer.viewportY
  while (line > 0 && buffer.getLine(line)?.isWrapped) line--
  const marker = term.registerMarker(line - buffer.baseY - buffer.cursorY)
  if (marker) return { following: false, marker, offset: (buffer.viewportY - line) * term.cols }
}

function restoreScroll(term: Terminal, anchor: ScrollAnchor | undefined) {
  if (!anchor) return
  const buffer = term.buffer.active
  if (anchor.following) {
    if (buffer.type === 'normal') term.scrollToBottom()
    return
  }
  if (buffer.type === 'normal') {
    let line = Math.max(0, anchor.marker.line)
    const limit = Math.floor(anchor.offset / term.cols)
    for (let row = 0; !anchor.marker.isDisposed && row < limit && buffer.getLine(line + 1)?.isWrapped; row++) line++
    term.scrollToLine(line)
  }
  anchor.marker.dispose()
}

export function TerminalPane({
  id,
  fontSize,
  fontFamily,
  theme,
  shell,
  shellMode,
  visible,
  focused = visible,
  groupId,
  sleeping,
  onDisconnectEnter,
  onInterrupt,
  onAppKey,
  onOpenFile,
  onVisible
}: {
  id: string
  fontSize: number
  fontFamily?: string
  theme: ThemeName
  shell: ShellKind
  shellMode: boolean
  visible: boolean
  focused?: boolean
  groupId?: string
  sleeping?: boolean
  onDisconnectEnter?: (id: string) => void
  onInterrupt: (id: string) => void
  onAppKey: (key: string) => void
  onOpenFile: (file: import('./terminal-file').TerminalFile) => void
  onVisible?: (id: string) => void
}) {
  const shellSyntax = shellMode && !onDisconnectEnter
  const hostRef = useRef<HTMLDivElement>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  const termRef = useRef<Terminal | null>(null)
  const scheduleFit = useRef<() => void>(() => {})
  const interruptRef = useRef(onInterrupt)
  const keyRef = useRef(onAppKey)
  const reconnectRef = useRef(onDisconnectEnter)
  const syntaxRef = useRef<ReturnType<typeof installTerminalSyntax> | null>(null)
  const syntaxOptions = useRef({ shell, theme, enabled: visible && shellSyntax })
  const hiddenScroll = useRef<ScrollAnchor | undefined>(undefined)
  interruptRef.current = onInterrupt
  keyRef.current = onAppKey
  reconnectRef.current = onDisconnectEnter
  syntaxOptions.current = { shell, theme, enabled: visible && shellSyntax }

  useEffect(() => {
    const host = hostRef.current
    if (!host) return
    const term = new Terminal({
      fontFamily: codeFont(fontFamily),
      fontSize,
      lineHeight: 1,
      customGlyphs: true,
      rescaleOverlappingGlyphs: true,
      cursorBlink: true,
      scrollback: 5000,
      theme: xtermTheme(theme),
      allowProposedApi: true
    })
    const fit = new FitAddon()
    term.loadAddon(fit)
    term.open(host)
    // Draw box/block glyphs against cell edges, including at fractional DPI.
    // DOM text layout leaves font-ascent gaps between adjacent terminal rows.
    let webgl: WebglAddon | null = null
    try {
      webgl = new WebglAddon()
      webgl.onContextLoss(() => {
        webgl?.dispose()
        webgl = null
      })
      term.loadAddon(webgl)
      host.dataset.renderer = 'webgl'
    } catch {
      webgl?.dispose()
      webgl = null
      host.dataset.renderer = 'dom'
    }
    term.attachCustomKeyEventHandler((ev) => {
      if (ev.type !== 'keydown' || ev.altKey || ev.metaKey) return true
      if (ev.key === 'Enter' && reconnectRef.current && !ev.shiftKey && !ev.ctrlKey && !ev.isComposing && ev.keyCode !== 229) {
        ev.preventDefault()
        if (!ev.repeat && !document.querySelector('dialog[open], [aria-modal=true]')) reconnectRef.current(id)
        return false
      }
      if (ev.key === 'Enter' && ev.shiftKey && !ev.ctrlKey) {
        if (ev.isComposing) return false
        if (ev.keyCode === 229) return true
        ev.preventDefault()
        if (!term.options.disableStdin) {
          if (term.options.scrollOnUserInput) term.scrollToBottom()
          term.clearSelection()
          window.awb.ptyShiftEnter(id)
        }
        return false
      }
      if (!ev.ctrlKey) return true
      const key = ev.key.toLowerCase()
      if (key === 'c' && !ev.shiftKey) {
        if (term.hasSelection()) {
          void navigator.clipboard.writeText(term.getSelection()).catch(() => undefined)
          return false
        }
        interruptRef.current(id)
        return false
      }
      if (key === 'v') {
        // Returning false only bypasses xterm's key handling. Cancel the
        // browser paste too, or both paths forward the clipboard to the PTY.
        ev.preventDefault()
        void navigator.clipboard
          .readText()
          .then((text) => {
            if (termRef.current === term && text) term.paste(text)
          })
          .catch(() => undefined)
        return false
      }
      if (key === 'n' || key === 't' || key === 'b' || key === 'w' || key === ',') {
        keyRef.current(key)
        return false
      }
      return true
    })
    term.onData((data) => window.awb.ptyWrite(id, data))
    term.onBinary((data) => window.awb.ptyWrite(id, data, true))
    term.onResize(({ cols, rows }) => window.awb.ptyResize(id, cols, rows))
    const syntax = installTerminalSyntax(term, () => syntaxOptions.current)
    syntaxRef.current = syntax
    termRef.current = term
    if (!visible) hiddenScroll.current = captureScroll(term)
    bindTerm(id, term)
    if (visible && focused) term.focus()
    let frame = 0
    let intersecting = false
    const redraw = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        if (!intersecting || !host.clientWidth || !host.clientHeight || termRef.current !== term) return
        const anchor = hiddenScroll.current ?? captureScroll(term)
        hiddenScroll.current = undefined
        fit.fit()
        restoreScroll(term, anchor)
        if (term.rows > 0) term.refresh(0, term.rows - 1)
      })
    }
    scheduleFit.current = redraw
    const ro = new ResizeObserver(() => redraw())
    void document.fonts.ready.then(() => {
      if (termRef.current === term) redraw()
    })
    ro.observe(host)
    const io = new IntersectionObserver((entries) => {
      // Fit after xterm's own visibility observer resumes the renderer.
      intersecting = entries[entries.length - 1].isIntersecting
      if (intersecting) redraw()
    })
    io.observe(host)
    return () => {
      ro.disconnect()
      io.disconnect()
      cancelAnimationFrame(frame)
      scheduleFit.current = () => {}
      hiddenScroll.current = undefined
      unbindTerm(id, term)
      syntax.dispose()
      syntaxRef.current = null
      term.dispose()
      termRef.current = null
    }
    // The terminal instance is created once per tab id.
  }, [id])

  useEffect(() => {
    // Bash ls can put blue text on a green background for writable directories.
    // Let xterm adjust the foreground while retaining the ANSI background.
    if (termRef.current) termRef.current.options.minimumContrastRatio = shell === 'bash' && shellMode ? 4.5 : 1
  }, [id, shell, shellMode])

  useEffect(() => {
    if (termRef.current) termRef.current.options.disableStdin = !!sleeping
  }, [sleeping, id])

  useEffect(() => { syntaxRef.current?.paint() }, [shell, shellSyntax, theme, visible])

  useLayoutEffect(() => {
    const term = termRef.current
    if (!term) return
    if (!visible) {
      const saved = hiddenScroll.current
      if (saved && !saved.following) saved.marker.dispose()
      hiddenScroll.current = captureScroll(term)
    } else scheduleFit.current()
  }, [visible, id])

  useLayoutEffect(() => { if (visible) onVisible?.(id) }, [visible, id, onVisible])

  useEffect(() => {
    const term = termRef.current
    const host = hostRef.current
    if (!term) return
    const next = xtermTheme(theme)
    if (next.foreground.toLowerCase() === next.background.toLowerCase()) {
      next.foreground = workbenchTheme(theme).colors.text
    }
    term.options.fontSize = fontSize
    term.options.theme = next
    let stopped = false
    const applyFont = () => {
      if (stopped || termRef.current !== term) return
      term.options.fontFamily = codeFont(fontFamily)
      if (term.rows > 0) term.refresh(0, term.rows - 1)
      if (!visible || !host || host.offsetWidth < 2) return
      scheduleFit.current()
    }
    const font = `${fontSize}px "${fontFamily || 'Cascadia Mono'}"`
    if (document.fonts.check(font)) applyFont()
    else void document.fonts.load(font).then(applyFont, applyFont)
    return () => { stopped = true }
  }, [fontSize, fontFamily, theme, visible, id])

  // Parent modal/settings restoration runs after this layout effect. Font loads
  // only redraw; they must not take focus back from the restored control.
  useLayoutEffect(() => { if (visible && focused) termRef.current?.focus() }, [visible, focused, id, groupId])

  const search = useTerminalSearch({ root: rootRef, terminal: termRef, id, visible, focused, onOpenFile })
  return <div className="termhost" data-term={id} ref={rootRef} onContextMenu={(event) => {
    event.preventDefault()
    event.stopPropagation()
    if (event.isTrusted && event.button === 2 && event.ctrlKey && !event.altKey && !event.metaKey && !event.shiftKey
      && hostRef.current?.contains(event.target as Node)) {
      search.paste()
      return
    }
    search.menu(event.clientX, event.clientY)
  }}><div className="termframe" ref={hostRef} />{search.panel}</div>
}
