import * as Switch from '@radix-ui/react-switch'
import type { ComponentProps } from 'react'

export function SettingsSwitch(props: Omit<ComponentProps<typeof Switch.Root>, 'className' | 'children'>) {
  return <Switch.Root {...props} className="switch"><Switch.Thumb className="switch-thumb" /></Switch.Root>
}
