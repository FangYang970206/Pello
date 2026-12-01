import type { ReactNode, Ref } from 'react'

export function MenuSurface({ ref, label, role = 'menu', className = '', children }: {
  ref: Ref<HTMLDivElement>
  label?: string
  role?: 'menu' | 'listbox'
  className?: string
  children: ReactNode
}) {
  return <div ref={ref} className={`menu-surface ${className}`} role={role} aria-label={label} popover="manual"
    onContextMenu={(event) => { event.preventDefault(); event.stopPropagation() }}>{children}</div>
}
