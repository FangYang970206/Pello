import { Menu, type BrowserWindow, type MenuItemConstructorOptions } from 'electron'

export function nativeMenuAction(select: (id: string) => void) {
  return (label: string, id: string, enabled = true): MenuItemConstructorOptions => ({ id, label, enabled, click: () => select(id) })
}

export function popupNativeMenu(window: BrowserWindow | null, items: MenuItemConstructorOptions[], dismiss?: () => void, point?: { x: number; y: number }) {
  if (!window || window.isDestroyed()) { dismiss?.(); return }
  const [width, height] = window.getContentSize()
  const position = point && Number.isFinite(point.x) && Number.isFinite(point.y) ? {
    x: Math.max(0, Math.min(width - 1, Math.round(point.x))),
    y: Math.max(0, Math.min(height - 1, Math.round(point.y)))
  } : {}
  Menu.buildFromTemplate(items).popup({ window, ...position, callback: dismiss })
}
