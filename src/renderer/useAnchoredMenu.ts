import { useLayoutEffect, useRef } from 'react'
import { mountMenuPopover } from './menu-interaction'

/** Native top-layer positioning keeps menus out of scrolling/clipped panels. */
export function useAnchoredMenu(open: boolean, close: () => void, config: { minWidth?: number; itemRole?: 'option' | 'menuitem'; alignTo?: string; trigger?: HTMLElement; widthFor?: (trigger: HTMLElement) => number } = {}) {
  const minWidth = config.minWidth || 0, itemRole = config.itemRole || 'option'
  const { alignTo, trigger, widthFor } = config
  const ref = useRef<HTMLDivElement>(null)
  const dismiss = useRef(close)
  dismiss.current = close
  useLayoutEffect(() => {
    const menu = ref.current
    const anchor = trigger ?? menu?.previousElementSibling as HTMLElement | null
    if (!open || !menu || !anchor) return
    const position = () => {
      if (!anchor.isConnected) { dismiss.current(); return }
      const box = anchor.getBoundingClientRect()
      const width = Math.min(widthFor?.(anchor) ?? Math.max(box.width, minWidth), innerWidth - 24)
      const left = widthFor ? box.right - width : alignTo ? anchor.closest(alignTo)?.getBoundingClientRect().left ?? box.left : box.left
      menu.style.width = `${width}px`
      const below = innerHeight - box.bottom - 12, above = box.top - 12
      const height = Math.min(Math.ceil(menu.scrollHeight + menu.offsetHeight - menu.clientHeight), 240, Math.max(below, above))
      Object.assign(menu.style, {
        left: `${Math.max(12, Math.min(left, innerWidth - width - 12))}px`,
        top: `${below >= height ? box.bottom + 4 : Math.max(12, box.top - height - 4)}px`,
        width: `${width}px`, maxHeight: `${height}px`
      })
    }
    const observe = [anchor, anchor.parentElement, anchor.parentElement?.parentElement].filter((element): element is HTMLElement => !!element)
    return mountMenuPopover(menu, { position, close: () => dismiss.current(), anchor, observe, listbox: itemRole === 'option', dismissTab: !!trigger, followScroll: true })
  }, [open, minWidth, itemRole, alignTo, trigger, widthFor])
  return ref
}
