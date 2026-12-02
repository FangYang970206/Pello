import * as RovingFocus from '@radix-ui/react-roving-focus'
import type { ComponentProps, ReactNode, Ref } from 'react'

export function MenuSurface({ ref, label, role = 'menu', className = '', horizontal = false, children }: {
  ref: Ref<HTMLDivElement>
  label?: string
  role?: 'menu' | 'listbox'
  className?: string
  horizontal?: boolean
  children: ReactNode
}) {
  return <RovingFocus.Root ref={ref} tabIndex={-1} orientation={horizontal ? undefined : "vertical"} loop className={`menu-surface ${className}`} role={role} aria-label={label} popover="manual"
    onContextMenu={(event) => { event.preventDefault(); event.stopPropagation() }}>{children}</RovingFocus.Root>
}

export function MenuItem({ disabled, ...props }: ComponentProps<'button'>) {
  return <RovingFocus.Item asChild focusable={!disabled && props['aria-disabled'] !== true}
    onKeyDown={(event) => { if (event.nativeEvent.isComposing) event.preventDefault() }}>
    <button {...props} type={props.type ?? 'button'} disabled={disabled} />
  </RovingFocus.Item>
}
