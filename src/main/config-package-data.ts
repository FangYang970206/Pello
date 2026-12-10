import { randomUUID } from 'node:crypto'
import type { PackageDatabase, PackageImportSelection, PackageItem, PackagePlanItem } from '../shared/config-package'
import { t } from '../shared/i18n'
import { PRESETS, hostDisplayName, type Database, type Host, type ResourceScope } from '../shared/types'
import { bindTemplate, putTemplate } from './executor-templates'
import { updateTerminalLibrary } from './terminal-library'
import type { ArchiveManifest, ArchiveResource, PackageMachine } from './config-package-format'

export const hostIdentity = (host: Pick<Host, 'addr' | 'port' | 'user'>) => JSON.stringify([host.addr.toLowerCase(), host.port || 22, host.user])
export const transferData = ({ hosts, custom, templates, templateBindings, terminalLibrary }: Database): PackageDatabase =>
  ({ hosts, custom, templates, templateBindings, terminalLibrary })
export const knownExecutor = (data: Pick<Database, 'custom'>, id: string) => [...PRESETS, ...data.custom].find((entry) => entry.id === id)
const bindKey = (scope: ResourceScope) => scope.hostId + ':' + scope.executorId
export const keyOf = (kind: PackageItem['kind'], index: string) => kind + ':' + index
const hostDescription = (host: PackageMachine) => host.user + '@' + host.addr + ':' + host.port + ' · ' +
  (host.auth === 'password' ? t("密码") : host.auth === 'agent' ? 'SSH Agent' : t("密钥"))
const conflict = () => t("同名或同身份的配置已存在")
const missing = () => t("请先选择对应的机器、执行器或模板")
const errorText = (error: unknown) => error instanceof Error ? error.message : String(error)

export function packageItems(manifest: ArchiveManifest, passwordHosts = new Set(Object.keys(manifest.hostPasswords ?? {}))): PackageItem[] {
  const texts = new Map(manifest.texts.map((item) => [item.id, item]))
  function parents(id: string | null) {
    const names = []
    let current = id ? texts.get(id) : undefined
    while (current) {
      names.unshift(current.name)
      current = current.parentId ? texts.get(current.parentId) : undefined
    }
    return names.join(' / ')
  }
  return [
    ...manifest.texts.map((entry) => ({ id: keyOf('texts', entry.id), kind: 'texts' as const, name: entry.name, detail: parents(entry.parentId) })),
    ...manifest.hosts.map((entry) => ({ id: keyOf('hosts', entry.id), kind: 'hosts' as const, name: entry.name, detail: hostDescription(entry), password: passwordHosts.has(entry.id) })),
    ...manifest.executors.map((entry) => ({ id: keyOf('executors', entry.id), kind: 'executors' as const, name: entry.name, detail: entry.cmd })),
    ...manifest.templates.map((entry) => ({ id: keyOf('templates', entry.id), kind: 'templates' as const, name: entry.name, source: entry.hostId,
      detail: [entry.skillPath, entry.mcpPath].filter(Boolean).join(' · ') })),
    ...manifest.bindings.map((entry) => ({ id: keyOf('bindings', bindKey(entry)), kind: 'bindings' as const,
      name: manifest.templates.find(({ id }) => id === entry.templateId)?.name || entry.templateId, source: entry.hostId, agent: entry.executorId })),
    ...manifest.resources.map((entry) => ({ id: keyOf(entry.kind, entry.id), kind: entry.kind, name: entry.name, source: entry.scope.hostId, agent: entry.scope.executorId }))
  ]
}

export function packageSources(manifest: ArchiveManifest, database: Database) {
  return manifest.sources.filter((source) => source.id !== 'local').map((source) => {
    const remote = manifest.hosts.find(({ id }) => id === source.id)
    const existing = database.hosts.find((host) => remote ? hostIdentity(host) === hostIdentity(remote) : host.id === source.id)
    return { ...source, suggestedTarget: existing?.id || (remote ? '$new' : '') }
  })
}

export function databaseManifest(database: Database): ArchiveManifest {
  return {
    format: 'pello-config', version: 1, resources: [],
    sources: database.hosts.map((host) => ({ id: host.id, name: hostDisplayName(host) })),
    agents: [...PRESETS, ...database.custom].map(({ id, name }) => ({ id, name })),
    hosts: database.hosts.filter((host) => host.id !== 'local'),
    executors: database.custom, templates: database.templates, bindings: database.templateBindings,
    texts: database.terminalLibrary
  }
}

export function assembleConfiguration(database: Database, manifest: ArchiveManifest, options: PackageImportSelection) {
  const draft = structuredClone(database), planned: PackagePlanItem[] = [], passwordsToSave: Host[] = []
  const selected = new Set(options.ids), replace = new Set(options.replace), selectedPasswords = new Set(options.passwords)
  const items = new Map(packageItems(manifest).map((item) => [item.id, item]))
  const hostIds = new Map<string, string>([['local', 'local']])
  const executorIds = new Map(PRESETS.map(({ id }) => [id, id]))
  const templateIds = new Map<string, string>()
  const textIds = new Map<string, string>()
  const add = (key: string, reason?: string) => planned.push({ ...items.get(key)!, state: reason ? 'blocked' : 'add', reason })
  const state = (key: string, old: unknown, reason = conflict()) => {
    if (old) planned.push({ ...items.get(key)!, state: replace.has(key) ? 'replace' : 'keep', reason })
    else add(key)
  }
  const allocated = (preferred: string, collection: { id: string }[]) =>
    collection.some((entry) => entry.id === preferred) ? randomUUID() : preferred

  for (const source of packageSources(manifest, database)) {
    const target = options.targets[source.id] ?? source.suggestedTarget
    if (target && target !== '$new' && database.hosts.some((host) => host.id === target)) hostIds.set(source.id, target)
  }
  for (const entry of manifest.hosts) {
    const key = keyOf('hosts', entry.id)
    const existing = draft.hosts.find((host) => host.id !== 'local' && hostIdentity(host) === hostIdentity(entry))
    if (!selected.has(key)) continue
    state(key, existing)
    if (existing && !replace.has(key)) continue
    const id = existing?.id || allocated(entry.id, draft.hosts)
    const password = selectedPasswords.has(key) ? manifest.hostPasswords?.[entry.id] : undefined
    const host: Host = { ...entry, id, addr: existing?.addr ?? entry.addr, on: true,
      hasPassword: entry.auth === 'password' && (password !== undefined || !!existing?.hasPassword) }
    if (password !== undefined && entry.auth === 'password') passwordsToSave.push({ ...host, password })
    if (existing) draft.hosts = draft.hosts.map((entry) => entry.id === id ? host : entry)
    else draft.hosts.push(host)
    if ((options.targets[entry.id] ?? '$new') === '$new') hostIds.set(entry.id, id)
  }
  for (const source of manifest.agents) {
    const current = knownExecutor(draft, source.id)
    if (current) executorIds.set(source.id, current.id)
  }
  for (const entry of manifest.executors) {
    const key = keyOf('executors', entry.id)
    const existing = draft.custom.find((item) => item.id === entry.id || item.name === entry.name)
    if (existing) executorIds.set(entry.id, existing.id)
    if (!selected.has(key)) continue
    state(key, existing)
    if (existing && !replace.has(key)) continue
    const id = existing?.id || allocated(entry.id, [...draft.custom, ...PRESETS, { id: 'shell' }])
    const inherited = existing?.env.filter((row) => row.secret) ?? []
    const hosts = Object.fromEntries(Object.entries(entry.hosts || {}).flatMap(([host, launch]) => {
      const target = hostIds.get(host)
      return target ? [[target, launch]] : []
    }))
    const next = { ...entry, id, hosts: { ...existing?.hosts, ...hosts }, env: [...entry.env.filter((row) => !inherited.some(({ k }) => k === row.k)), ...inherited] }
    if (existing) draft.custom = draft.custom.map((item) => item.id === id ? next : item)
    else draft.custom.push(next)
    executorIds.set(entry.id, id)
  }
  for (const entry of manifest.templates) {
    const key = keyOf('templates', entry.id), hostId = hostIds.get(entry.hostId)
    const existing = draft.templates.find((item) => item.hostId === hostId && (item.id === entry.id || item.name === entry.name))
    if (existing) templateIds.set(entry.id, existing.id)
    if (!selected.has(key)) continue
    if (!hostId) { add(key, missing()); continue }
    if (!existing || replace.has(key)) {
      try {
        const env = existing?.env.filter((row) => row.secret) || []
        const next = putTemplate(draft, { ...entry, hostId, id: existing?.id || '',
          env: [...entry.env.filter((row) => !env.some(({ k }) => k === row.k)), ...env] })
        templateIds.set(entry.id, next.id)
      } catch (error) { add(key, errorText(error)); continue }
    }
    state(key, existing)
  }
  for (const binding of manifest.bindings) {
    const key = keyOf('bindings', bindKey(binding))
    if (!selected.has(key)) continue
    const hostId = hostIds.get(binding.hostId), executorId = executorIds.get(binding.executorId)
    const templateId = templateIds.get(binding.templateId) || draft.templates.find((entry) => entry.id === binding.templateId && entry.hostId === hostId)?.id
    if (!hostId || !executorId || !templateId) { add(key, missing()); continue }
    const existing = draft.templateBindings.find((item) => item.hostId === hostId && item.executorId === executorId)
    if (!existing || replace.has(key)) {
      try { bindTemplate(draft, { hostId, executorId }, templateId) }
      catch (error) { add(key, errorText(error)); continue }
    }
    state(key, existing)
  }

  const texts = new Map(manifest.texts.map((entry) => [entry.id, entry]))
  function mergeText(id: string): string {
    const matched = textIds.get(id)
    if (matched) return matched
    const entry = texts.get(id)!
    const parentId = entry.parentId === null ? null : mergeText(entry.parentId)
    const key = keyOf('texts', id)
    const existing = draft.terminalLibrary.find((item) => item.parentId === parentId && item.kind === entry.kind && item.name === entry.name)
    const target = existing?.id || allocated(id, draft.terminalLibrary)
    if (!existing) {
      draft.terminalLibrary = updateTerminalLibrary(draft.terminalLibrary, { action: 'create', entry: { ...entry, id: target, parentId } })
    } else if (entry.kind === 'text' && replace.has(key)) {
      draft.terminalLibrary = updateTerminalLibrary(draft.terminalLibrary, { action: 'edit', id: target, text: entry.text })
    }
    textIds.set(id, target)
    if (selected.has(key)) state(key, existing)
    return target
  }
  for (const entry of manifest.texts) if (selected.has(keyOf('texts', entry.id))) mergeText(entry.id)

  const resourceTarget = (resource: ArchiveResource, scope?: ResourceScope) => {
    if (scope) return scope
    const hostId = hostIds.get(resource.scope.hostId), executorId = executorIds.get(resource.scope.executorId)
    return hostId && executorId ? { hostId, executorId } : undefined
  }
  return { database: draft, planned, passwordsToSave, resourceTarget }
}
