import type { Terminal } from '@xterm/xterm'

const DRAG_THRESHOLD = 4

export function installTerminalMouse(term: Terminal, onClipboardError: (reason: unknown) => void): () => void {
  const element = term.element!
  const lifetime = new AbortController()
  const mac = navigator.platform.startsWith('Mac')
  let gesture: AbortController | undefined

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
    let pendingClick = tracking && !down.altKey && !down.shiftKey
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
  element.addEventListener('mousemove', (event) => {
    // xterm treats SGR hover reports as user input and would clear the selection.
    if (!event.buttons && !event.altKey && term.modes.mouseTrackingMode === 'any' && term.hasSelection()) event.stopImmediatePropagation()
  }, { capture: true, signal: lifetime.signal })
  return () => {
    gesture?.abort()
    lifetime.abort()
  }
}
