import * as DropdownMenu from '@radix-ui/react-dropdown-menu'
import { useRef } from 'react'
import { t } from '../shared/i18n'
import { Icon } from './icons'

export function ResourceItemMenu({ open, onOpenChange, name, disabled, onOpen, onDelete }: { open: boolean; onOpenChange: (open: boolean) => void; name: string; disabled: boolean; onOpen: () => void; onDelete: () => void }) {
  const trigger = useRef<HTMLButtonElement>(null)
  const openedDialog = useRef(false)
  return <DropdownMenu.Root open={open} onOpenChange={onOpenChange} modal={false}>
    <DropdownMenu.Trigger ref={trigger} className="ib" aria-label={t("Skill 菜单 {{0}}", name)} disabled={disabled}>
      <Icon name="more" />
    </DropdownMenu.Trigger>
    <DropdownMenu.Portal>
      <DropdownMenu.Content className="menu-surface radix-menu resource-menu" aria-label={t("{{0}} 操作", name)}
        align="start" sideOffset={4} collisionPadding={12} loop
        onCloseAutoFocus={(event) => {
          if (openedDialog.current) {
            event.preventDefault()
            openedDialog.current = false
          }
        }}
        onContextMenu={(event) => { event.preventDefault(); event.stopPropagation() }}>
        <DropdownMenu.Item asChild onSelect={onOpen}>
          <button type="button">{t("在资源管理器打开")}</button>
        </DropdownMenu.Item>
        <DropdownMenu.Item asChild onSelect={() => { openedDialog.current = true; trigger.current?.focus(); onDelete() }}>
          <button type="button" className="danger">{t("删除")}</button>
        </DropdownMenu.Item>
      </DropdownMenu.Content>
    </DropdownMenu.Portal>
  </DropdownMenu.Root>
}
