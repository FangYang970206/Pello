import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { useRenameDismiss } from './useRenameDismiss'

export function InlineNameForm({ label, icon, initialName = '', maxLength, style, operation, failure, validate, onCancel, onSubmit }: {
  label: string
  icon: ReactNode
  initialName?: string
  maxLength?: number
  style?: CSSProperties
  operation: 'create' | 'rename'
  failure: string
  validate?: (name: string) => string
  onCancel: (restoreFocus: boolean) => void
  onSubmit: (name: string) => Promise<void>
}) {
  const [name, setName] = useState(initialName)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const pending = useRef(false)
  const input = useRef<HTMLInputElement>(null)
  const ref = useRenameDismiss(busy, onCancel)
  const problem = error || (name && validate?.(name)) || ''

  useLayoutEffect(() => {
    input.current?.focus({ preventScroll: true })
    ref.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [ref])

  return <form ref={ref} className="tree-rename inline-name" data-inline-name={operation} style={style}
    onContextMenu={(event) => event.stopPropagation()} onSubmit={(event) => {
      event.preventDefault()
      if (pending.current || !name || validate?.(name)) return
      pending.current = true
      setBusy(true)
      setError('')
      void onSubmit(name).catch((reason: unknown) => {
        setError(reason instanceof Error ? reason.message : failure)
        input.current?.focus({ preventScroll: true })
      }).finally(() => { pending.current = false; setBusy(false) })
    }}>
    {icon}
    <input ref={input} className="tx" aria-label={label} aria-invalid={!!problem} value={name} maxLength={maxLength} readOnly={busy}
      onChange={(event) => { setName(event.target.value); setError('') }} onKeyDown={(event) => {
        if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) {
          if (event.key === 'Enter') event.preventDefault()
          return
        }
        if (event.key === 'Escape' && !pending.current) { event.preventDefault(); event.stopPropagation(); onCancel(true) }
      }} />
    {problem ? <small role="alert" className="bad">{problem}</small> : null}
  </form>
}
