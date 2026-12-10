import type { Database, ResourceScope } from './types'

export type PackageResourceKind = 'skills' | 'mcp'
export type PackageKind = 'texts' | 'hosts' | 'executors' | 'templates' | 'bindings' | PackageResourceKind
export type PackageScope = ResourceScope & { kind: PackageResourceKind }
export type PackageItem = {
  id: string
  kind: PackageKind
  name: string
  detail?: string
  source?: string
  agent?: string
  password?: boolean
  error?: string
}
export type PackageSource = { id: string; name: string; suggestedTarget: string }
export type PackageCatalog = {
  id: string
  name?: string
  items: PackageItem[]
  sources: PackageSource[]
}
export type PackageSelection = { ids: string[]; passwords: string[] }
export type PackageResourceBranch = { executorId: string; items: PackageItem[]; error?: string }
export type PackageImportSelection = PackageSelection & {
  targets: Record<string, string>
  replace: string[]
}
export type PackagePlanItem = PackageItem & {
  state: 'add' | 'keep' | 'replace' | 'blocked'
  reason?: string
}
export type PackagePlan = { id: string; items: PackagePlanItem[] }
export type PackageDatabase = Pick<Database, 'hosts' | 'custom' | 'templates' | 'templateBindings' | 'terminalLibrary'>
export type PackageResult = {
  applied: number
  skipped: number
  errors: { id: string; name: string; error: string }[]
  database: PackageDatabase
  undo?: string
}
