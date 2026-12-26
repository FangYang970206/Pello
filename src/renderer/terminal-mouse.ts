import type { IBufferRange, Terminal } from '@xterm/xterm'
import { terminalFileAt, type TerminalFile } from './terminal-file'

const DRAG_THRESHOLD = 4

export function installTerminalMouse(term: Terminal, onClipboardError: (reason: unknown) => void, openFile: (file: TerminalFile) => void): () => void {
  const element = term.element!
  const lifetime = new AbortController()
  const mac = navigator.platform.startsWith('Mac')
  let gesture: AbortController | undefined
  let link: { uri: string; range: IBufferRange } | undefined
  // OSC 8 labels may differ from the path. Only the trusted gesture below can open one.
  term.options.linkHandler = {
    allowNonHttpProtocols: true,
    activate: () => {},
    hover: (_, uri, range) => { link = { uri, range } },
    leave: () => { link = undefined }
  }
  const fileGesture = (event: MouseEvent | KeyboardEvent) => event.ctrlKey && !event.altKey && !event.shiftKey && !event.metaKey

  const start = (down: MouseEvent) => {
    if (down.button === 2) {
      down.preventDefault()
      down.stopImmediatePropagation()
      return
    }
    if (down.button !== 0 || !down.isTrusted || !(down.target instanceof Element)) return
    const target = down.target
    const screen = target.closest('.xterm-screen')
    if (!screen) return
    gesture?.abort()

    const tracking = term.modes.mouseTrackingMode !== 'none'
    const forcedSelection = tracking
      ? (mac ? !!term.options.macOptionClickForcesSelection && down.altKey : down.shiftKey)
      : down.shiftKey
    const file = fileGesture(down) ? terminalFileAt(term, screen, down, link) : undefined
    let pendingClick = !!file || (tracking && !down.altKey && !down.shiftKey)
    if (tracking && !pendingClick && !forcedSelection) return
    if (pendingClick) {
      down.preventDefault()
      down.stopImmediatePropagation()
      term.focus()
    }

    const input = new AbortController()
    gesture = input
    const capture = { capture: true, signal: input.signal }
    const distance = (event: MouseEvent) => Math.hypot(event.clientX - down.clientX, event.clientY - down.clientY)
    let mouseSelection = down.detail > 1 || forcedSelection

    const replayDown = (select: boolean) => {
      // Reuse xterm's selection gesture and mouse encoder for the two paths.
      const forceOption = select && mac
      const original = term.options.macOptionClickForcesSelection
      if (forceOption) term.options.macOptionClickForcesSelection = true
      try {
        const dispatchTarget = target.isConnected ? target : screen.isConnected ? screen : element
        dispatchTarget.dispatchEvent(new MouseEvent('mousedown', {
          bubbles: true, cancelable: true, view: window,
          clientX: down.clientX, clientY: down.clientY, button: 0, buttons: down.buttons,
          detail: select ? 1 : down.detail, shiftKey: select && !mac,
          altKey: forceOption, ctrlKey: down.ctrlKey, metaKey: down.metaKey
        }))
      } finally {
        if (forceOption) term.options.macOptionClickForcesSelection = original
      }
    }

    window.addEventListener('mousemove', (event) => {
      const movement = distance(event)
      mouseSelection ||= movement > 0
      if (!pendingClick || movement < DRAG_THRESHOLD) return
      pendingClick = false
      replayDown(term.modes.mouseTrackingMode !== 'none')
    }, capture)
    window.addEventListener('mouseup', (event) => {
      if (event.button !== 0) return
      input.abort()
      if (pendingClick) {
        if (!(event.target instanceof Node) || !screen.contains(event.target) || distance(event) >= DRAG_THRESHOLD) return
        if (file) {
          event.preventDefault()
          event.stopImmediatePropagation()
          if (!element.closest('[inert]') && element.getClientRects().length) openFile(file)
          return
        }
        term.clearSelection()
        // xterm receives this press before it sees the real release on document.
        replayDown(false)
        return
      }
      if (!mouseSelection || !element.getClientRects().length || element.closest('[inert]')) return
      const text = term.getSelection()
      if (text) void navigator.clipboard.writeText(text).catch((reason) => {
        if (!lifetime.signal.aborted) onClipboardError(reason)
      })
    }, capture)
    const cancel = () => {
      input.abort()
      if (!pendingClick) term.clearSelection()
    }
    window.addEventListener('blur', cancel, { signal: input.signal })
    window.addEventListener('pointercancel', cancel, capture)
  }

  element.addEventListener('mousedown', start, { capture: true, signal: lifetime.signal })
  // At fractional DPI xterm 5.5 can ignore a real scroll after rounding a
  // programmatic scrollTop. Once the thumb hits bottom no further scroll event
  // fires. Check after xterm handles the wheel, only for local scrollback.
  const viewport = element.querySelector<HTMLElement>('.xterm-viewport')!
  element.addEventListener('wheel', (event) => {
    if (event.deltaY <= 0 || term.modes.mouseTrackingMode !== 'none') return
    const buffer = term.buffer.active
    if (buffer.type !== 'normal' || buffer.viewportY >= buffer.baseY) return
    if (viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop <= 1) term.scrollToBottom()
  }, { passive: true, signal: lifetime.signal })
  const screen = element.querySelector<HTMLElement>('.xterm-screen')!
  let pointer: MouseEvent | undefined
  const updatePointer = (event: MouseEvent | KeyboardEvent) => {
    const hit = pointer && !pointer.buttons && fileGesture(event) && terminalFileAt(term, screen, pointer, link)
    screen.style.cursor = hit ? 'pointer' : ''
  }
  screen.addEventListener('mouseenter', (event) => {
    pointer = event
    const hover = new AbortController()
    const leave = () => { hover.abort(); pointer = undefined; screen.style.cursor = '' }
    window.addEventListener('keydown', updatePointer, { signal: hover.signal })
    window.addEventListener('keyup', updatePointer, { signal: hover.signal })
    window.addEventListener('blur', () => { screen.style.cursor = '' }, { signal: hover.signal })
    screen.addEventListener('mouseleave', leave, { signal: hover.signal })
    lifetime.signal.addEventListener('abort', leave, { signal: hover.signal })
  }, { signal: lifetime.signal })
  element.addEventListener('mousemove', (event) => {
    pointer = event
    updatePointer(event)
    // xterm treats SGR hover reports as user input and would clear the selection.
    if (!event.buttons && !event.altKey && term.modes.mouseTrackingMode === 'any' && term.hasSelection()) event.stopImmediatePropagation()
  }, { capture: true, signal: lifetime.signal })
  return () => {
    gesture?.abort()
    lifetime.abort()
  }
}
