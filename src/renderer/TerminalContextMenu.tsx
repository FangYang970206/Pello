import { useLayoutEffect, useRef, type CSSProperties } from 'react'
import { t } from '../shared/i18n'
import { MenuItem, MenuSurface } from './MenuSurface'
import { mountMenuPopover } from './menu-interaction'

export const HIGHLIGHT_COLORS = [
  { id: 'amber', get name() { return t("黄色") } }, { id: 'green', get name() { return t("绿色") } },
  { id: 'cyan', get name() { return t("青色") } }, { id: 'blue', get name() { return t("蓝色") } },
  { id: 'magenta', get name() { return t("紫色") } }, { id: 'red', get name() { return t("红色") } }
]

export type TerminalMenuState = { x: number; y: number; selection: string }

export function TerminalContextMenu({ state, highlighted, selectedColor, onAction, onClose }: {
  state: TerminalMenuState; highlighted: boolean; selectedColor?: string
  onAction: (action: string) => void; onClose: (restore?: boolean) => void
}) {
  const ref = useRef<HTMLDivElement>(null), dismiss = useRef(onClose)
  dismiss.current = onClose
  useLayoutEffect(() => {
    const menu = ref.current
    const host = menu?.closest('.termhost')
    if (!menu || !host) return
    const position = () => {
      menu.style.maxWidth = `${Math.min(innerWidth - 16, Math.max(216, host.clientWidth - 16))}px`
      const box = menu.getBoundingClientRect()
      menu.style.left = `${Math.max(8, Math.min(state.x, innerWidth - box.width - 8))}px`
      menu.style.top = `${Math.max(8, Math.min(state.y, innerHeight - box.height - 8))}px`
    }
    return mountMenuPopover(menu, { position, close: (restore) => dismiss.current(restore), observe: [menu, host], dismissTab: true })
  }, [state])
  return <MenuSurface ref={ref} horizontal className="terminal-context-menu" label={t("终端文字操作")}>
    <MenuItem role="menuitem" data-command="copy" disabled={!state.selection} onClick={() => onAction('copy')}>{t("复制")}</MenuItem>
    <MenuItem role="menuitem" data-command="paste" onClick={() => onAction('paste')}>{t("粘贴")}</MenuItem>
    <MenuItem role="menuitem" data-command="select-all" onClick={() => onAction('select-all')}>{t("全选")}</MenuItem>
    <MenuItem role="menuitem" data-command="search" onClick={() => onAction('search')}>{t("搜索")}</MenuItem>
    <div role="separator" className="menu-separator" />
    <div className="terminal-highlight-label">{t("高亮所选文本")}</div>
    <div className="terminal-highlight-colors" role="group" aria-label={t("高亮所选文本")}>
      {HIGHLIGHT_COLORS.map((color) => <MenuItem key={color.id} role="menuitemradio" aria-checked={selectedColor === color.id}
        data-command={`highlight-${color.id}`} disabled={!state.selection} aria-label={color.name} title={color.name}
        style={{ '--highlight-color': `var(--${color.id})` } as CSSProperties} onClick={() => onAction(`highlight-${color.id}`)}>
        <span className="terminal-color-ball" />
      </MenuItem>)}
    </div>
    <MenuItem role="menuitem" data-command="clear-highlight" disabled={!highlighted} onClick={() => onAction('clear-highlight')}>{t("清除高亮")}</MenuItem>
  </MenuSurface>
}
