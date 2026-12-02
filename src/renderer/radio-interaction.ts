import type { KeyboardEvent } from 'react'

export function activateRadioOnEnter(event: KeyboardEvent<HTMLDivElement>, beforeActivate?: (item: HTMLButtonElement) => void) {
  const item = event.target
  if (event.key !== 'Enter' || event.nativeEvent.isComposing || !(item instanceof HTMLButtonElement) || item.getAttribute('role') !== 'radio') return
  event.preventDefault()
  beforeActivate?.(item)
  item.click()
}
