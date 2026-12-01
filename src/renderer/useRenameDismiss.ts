import { useEffect, useRef } from 'react'

export function useRenameDismiss(busy: boolean, onCancel: (restoreFocus: boolean) => void) {
  const ref = useRef<HTMLFormElement>(null)
  useEffect(() => {
    if (busy) return
    let frame = 0
    const outside = (event: Event) => {
      if (event.target instanceof Node && ref.current && !ref.current.contains(event.target)) onCancel(false)
    }
    const leave = (event: FocusEvent) => {
      if (event.relatedTarget || !(event.target instanceof Node) || !ref.current?.contains(event.target)) return
      // Focus entering a sandboxed iframe does not emit focusin in this document.
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        if (ref.current && document.activeElement instanceof HTMLIFrameElement) onCancel(false)
      })
    }
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('focusin', outside, true)
    document.addEventListener('focusout', leave, true)
    return () => {
      cancelAnimationFrame(frame)
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('focusin', outside, true)
      document.removeEventListener('focusout', leave, true)
    }
  }, [busy, onCancel])
  return ref
}
