import type { MenuPoint } from '../shared/api'

export function isContextMenuKey(event: { key: string; shiftKey: boolean }) {
  return event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')
}

export function contextMenuPoint(event: { currentTarget: Element } | { currentTarget: Element; clientX: number; clientY: number }, owner = event.currentTarget): MenuPoint {
  if ('clientX' in event) return { x: event.clientX, y: event.clientY }
  const box = owner.getBoundingClientRect()
  return { x: box.left + 8, y: box.bottom }
}

export function mountMenuPopover(menu: HTMLDivElement, { position, close, anchor, observe, listbox, horizontal, dismissTab, followScroll }: {
  position: () => void
  close: (restore?: boolean) => void
  anchor?: HTMLElement
  observe: Element[]
  listbox?: boolean
  horizontal?: boolean
  dismissTab?: boolean
  followScroll?: boolean
}) {
  menu.showPopover()
  const selector = listbox ? '[role=option]' : '[role=menuitem], [role=menuitemcheckbox], [role=menuitemradio]'
  const options = () => [...menu.querySelectorAll<HTMLButtonElement>(selector)].filter((item) => !item.disabled && item.getAttribute('aria-disabled') !== 'true')
  const key = (event: KeyboardEvent) => {
    if (event.isComposing) return
    if (event.key === 'Escape' || (event.key === 'Tab' && dismissTab)) {
      event.preventDefault()
      event.stopPropagation()
      close(true)
      anchor?.focus()
      return
    }
    const back = event.key === 'ArrowUp' || (horizontal && event.key === 'ArrowLeft')
    const forward = event.key === 'ArrowDown' || (horizontal && event.key === 'ArrowRight')
    if (!back && !forward && event.key !== 'Home' && event.key !== 'End') return
    event.preventDefault()
    event.stopPropagation()
    const items = options()
    const index = items.indexOf(document.activeElement as HTMLButtonElement)
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : (index + (back ? -1 : 1) + items.length) % items.length
    items[next]?.focus()
  }
  const outside = (event: PointerEvent) => {
    const target = event.target as Node
    if (!menu.contains(target) && !anchor?.contains(target)) close(false)
  }
  position()
  const resize = new ResizeObserver(position)
  for (const element of observe) resize.observe(element)
  const items = options()
  const initial = items.find((item) => item.getAttribute('aria-selected') === 'true') || items[0]
  initial?.focus()
  window.addEventListener('resize', position)
  if (followScroll) document.addEventListener('scroll', position, true)
  document.addEventListener('keydown', key, true)
  document.addEventListener('pointerdown', outside, true)
  return () => {
    if (menu.matches(':popover-open')) menu.hidePopover()
    resize.disconnect()
    if (anchor?.isConnected && (document.activeElement === document.body || menu.contains(document.activeElement))) anchor.focus()
    window.removeEventListener('resize', position)
    if (followScroll) document.removeEventListener('scroll', position, true)
    document.removeEventListener('keydown', key, true)
    document.removeEventListener('pointerdown', outside, true)
  }
}
