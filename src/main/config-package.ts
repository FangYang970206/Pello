import { randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { app, dialog, ipcMain, type BrowserWindow, type IpcMainInvokeEvent } from 'electron'
import type { PackageCatalog, PackageDatabase, PackageImportSelection, PackageItem, PackagePlan, PackagePlanItem, PackageResourceBranch, PackageResourceKind, PackageResult, PackageScope, PackageSelection } from '../shared/config-package'
import { executorTemplate } from '../shared/executor'
import { t } from '../shared/i18n'
import type { Host, ResourceScope, ResourceSourceItem } from '../shared/types'
import { applyPackagePasswords, hostPassword, publicHost } from './credentials'
import { assembleConfiguration, databaseManifest, keyOf, knownExecutor, packageItems, packageSources, transferData } from './config-package-data'
import { portableExecutor, portableMachine, portableMcp, portableTemplate, readConfigArchive, writeConfigArchive,
  type ArchiveResource } from './config-package-format'
import { ScopedResources } from './resource-scopes'
import { withSkillWorkspace } from './skill-package'
import { db, mutate } from './store'

type Archive = Awaited<ReturnType<typeof readConfigArchive>>
type ResourceChoice = { item: PackageItem; scope: PackageScope; sourceId: string }
type ExportSession = { id: string; scope?: PackageScope; snapshot: string; resources: Map<string, ResourceChoice> }
type PlannedResource = { entry: ArchiveResource; target: ResourceScope; replace: boolean }
type ImportSession = Archive & {
  id: string
  name: string
  scope?: PackageScope
  pending?: string
  errors: Map<string, string>
  plan?: { view: PackagePlan; snapshot: string; configuration: ReturnType<typeof assembleConfiguration>; resources: PlannedResource[] }
}
type Undo = { id: string; after: string; database: PackageDatabase; passwords: Host[] }
const refresh = () => new Error(t("配置已更改，请刷新预览后重试"))
const invalid = () => new Error(t("无效的配置包选择"))
const formatError = (error: unknown) => error instanceof Error ? error.message : String(error)
const active = (item: PackagePlanItem) => item.state === 'add' || item.state === 'replace'
const scopesEqual = (a: ResourceScope, b: ResourceScope) => a.hostId === b.hostId && a.executorId === b.executorId
const snapshot = () => JSON.stringify(transferData(db()))
const availablePasswords = (hosts: Archive['manifest']['hosts']) => new Set(hosts
  .filter((host) => host.auth === 'password' && !!hostPassword({ ...host, on: true })).map((host) => host.id))

function validIds(entries: unknown): entries is string[] {
  return Array.isArray(entries) && entries.length <= 10000 && entries.every((id) => typeof id === 'string' && id.length <= 600)
}

function selected(settings: PackageSelection, allowed: PackageItem[]) {
  if (!settings || !validIds(settings.ids) || !validIds(settings.passwords)) throw invalid()
  const ids = new Set(settings.ids)
  if (allowed.filter((item) => ids.has(item.id) && !item.error).length !== ids.size ||
    settings.passwords.some((id) => !ids.has(id) || !allowed.some((item) => item.id === id && item.password))) throw invalid()
  return ids
}

function checkScope(scope: PackageScope | undefined) {
  if (scope && (!['skills', 'mcp'].includes(scope.kind) || typeof scope.hostId !== 'string' || typeof scope.executorId !== 'string' ||
    !db().hosts.some((host) => host.id === scope.hostId) || !knownExecutor(db(), scope.executorId))) throw invalid()
}

class ConfigurationPackages {
  private resources = new ScopedResources(app.getPath('userData'), db)
  private exporting?: ExportSession
  private importing?: ImportSession
  private undoing?: Undo
  private busy = false

  begin(scope?: PackageScope): PackageCatalog {
    checkScope(scope)
    this.exporting = { id: randomUUID(), scope, snapshot: snapshot(), resources: new Map() }
    const manifest = databaseManifest(db())
    return { id: this.exporting.id, sources: [], items: scope ? [] : packageItems(manifest, availablePasswords(manifest.hosts)) }
  }

  private getExport(id: string) {
    const session = this.exporting
    if (!session || session.id !== id || session.snapshot !== snapshot()) throw refresh()
    return session
  }

  async scanResourceTree(id: string, kind: PackageResourceKind, hostId: string): Promise<PackageResourceBranch[]> {
    const session = this.getExport(id)
    if ((kind !== 'skills' && kind !== 'mcp') || typeof hostId !== 'string' || !db().hosts.some((host) => host.id === hostId && host.on) ||
      (session.scope && (session.scope.kind !== kind || session.scope.hostId !== hostId))) throw invalid()
    const branches = await this.resources.scanPackageResourceTree(kind, hostId, session.scope?.executorId)
    this.getExport(id)
    return branches.map(({ executorId, entries, error }) => ({
      executorId, error, items: this.rememberResources(session, { kind, hostId, executorId }, entries)
    }))
  }

  private rememberResources(session: ExportSession, scope: PackageScope, entries: ResourceSourceItem[]) {
    for (const [key, choice] of session.resources) if (choice.scope.kind === scope.kind && scopesEqual(choice.scope, scope)) session.resources.delete(key)
    return entries.map((entry) => {
      const item = { id: keyOf(scope.kind, randomUUID()), kind: scope.kind, name: entry.name, source: scope.hostId, agent: scope.executorId, error: entry.error }
      session.resources.set(item.id, { item, scope, sourceId: entry.id })
      return item
    })
  }

  async export(win: BrowserWindow, id: string, selection: PackageSelection) {
    const session = this.getExport(id), source = databaseManifest(db())
    const allowed = session.scope ? [] : packageItems(source, availablePasswords(source.hosts))
    const chosen = selected(selection, [...allowed, ...[...session.resources.values()].map(({ item }) => item)])
    if (!chosen.size) throw invalid()
    const date = new Date()
    const dateLabel = [date.getFullYear(), date.getMonth() + 1, date.getDate()].map((part) => String(part).padStart(2, '0')).join('-')
    const result = await dialog.showSaveDialog(win, { defaultPath: 'Pello-' + dateLabel + '.pello.zip',
      filters: [{ name: t("ZIP 压缩包"), extensions: ['zip'] }], properties: ['showOverwriteConfirmation', 'createDirectory'] })
    if (result.canceled || !result.filePath) return null
    const destination = result.filePath
    this.getExport(id)
    return withSkillWorkspace(async (directory) => {
      const texts = new Set(source.texts.filter((entry) => chosen.has(keyOf('texts', entry.id))).map(({ id }) => id))
      const textParents = new Map(source.texts.map((entry) => [entry.id, entry.parentId]))
      for (const text of texts) {
        const parent = textParents.get(text)
        if (parent) texts.add(parent)
      }
      const manifest: Archive['manifest'] = {
        ...source, hosts: source.hosts.filter((entry) => chosen.has(keyOf('hosts', entry.id))).map((entry) => portableMachine({ ...entry, on: true })),
        executors: source.executors.filter((entry) => chosen.has(keyOf('executors', entry.id))).map(portableExecutor),
        templates: source.templates.filter((entry) => chosen.has(keyOf('templates', entry.id))).map(portableTemplate),
        bindings: source.bindings.filter((entry) => chosen.has(keyOf('bindings', entry.hostId + ':' + entry.executorId))),
        texts: source.texts.filter((entry) => texts.has(entry.id))
      }
      const entries = [...session.resources.values()].filter(({ item }) => chosen.has(item.id))
      const scopes = new Map<string, ResourceChoice[]>()
      for (const candidate of entries) {
        const { scope } = candidate, key = JSON.stringify([scope.kind, scope.hostId, scope.executorId])
        const group = scopes.get(key)
        if (group) group.push(candidate)
        else scopes.set(key, [candidate])
      }
      const files: Record<string, Uint8Array> = {}
      let bytes = 0
      for (const candidates of scopes.values()) {
        const scope = candidates[0].scope
        if (scope.kind === 'mcp') {
          const listing = await this.resources.packageMcp(scope)
          for (const candidate of candidates) {
            const entry = listing.find((item) => item.id === candidate.sourceId)
            if (!entry?.config || entry.error) throw new Error(entry?.error || t("资源已改变或不属于当前 Agent，请刷新后重试"))
            manifest.resources.push({ id: randomUUID(), kind: 'mcp', name: entry.name, enabled: entry.enabled,
              scope: { hostId: scope.hostId, executorId: scope.executorId }, config: portableMcp(entry.name, entry.config) })
          }
        } else {
          for (const entry of await this.resources.packageSkills(scope, candidates.map(({ sourceId }) => sourceId), directory)) {
            const id = randomUUID(), file = 'skills/' + id + '.zip'
            bytes += (await fs.stat(entry.file)).size
            if (bytes > 220 * 1024 * 1024) throw new Error(t("配置包超过大小或条目数量限制"))
            files[file] = await fs.readFile(entry.file)
            manifest.resources.push({ id, kind: 'skills', name: entry.name, enabled: entry.enabled, scope: { hostId: scope.hostId, executorId: scope.executorId }, file })
          }
        }
      }
      const usedHosts = new Set([...manifest.hosts.map(({ id }) => id), ...manifest.templates.map(({ hostId }) => hostId),
        ...manifest.bindings.map(({ hostId }) => hostId), ...manifest.resources.map(({ scope }) => scope.hostId),
        ...manifest.executors.flatMap(({ hosts }) => Object.keys(hosts || {}))])
      const usedAgents = new Set([...manifest.executors.map(({ id }) => id), ...manifest.bindings.map(({ executorId }) => executorId), ...manifest.resources.map(({ scope }) => scope.executorId)])
      manifest.sources = source.sources.filter(({ id }) => usedHosts.has(id))
      manifest.agents = source.agents.filter(({ id }) => usedAgents.has(id))
      if (selection.passwords.length) {
        const passwords: Record<string, string> = Object.create(null)
        for (const host of manifest.hosts) if (selection.passwords.includes(keyOf('hosts', host.id))) {
          const value = hostPassword({ ...host, on: true })
          if (!value) throw refresh()
          passwords[host.id] = value
        }
        manifest.hostPasswords = passwords
      }
      this.getExport(id)
      await writeConfigArchive(destination, manifest, files)
      return path.basename(destination)
    })
  }

  async open(win: BrowserWindow, scope?: PackageScope): Promise<PackageCatalog | null> {
    checkScope(scope)
    const result = await dialog.showOpenDialog(win, { filters: [{ name: t("ZIP 压缩包"), extensions: ['zip'] }], properties: ['openFile'] })
    if (result.canceled || !result.filePaths[0]) return null
    const file = result.filePaths[0]
    const archive = await readConfigArchive(file)
    const errors = new Map<string, string>()
    if (!scope || scope.kind === 'skills') await withSkillWorkspace(async (directory) => {
      for (const entry of archive.manifest.resources) {
        if (entry.kind !== 'skills') continue
        const staged = path.join(directory, entry.id + '.zip')
        try {
          await fs.writeFile(staged, archive.files[entry.file], { flag: 'wx' })
          await this.resources.checkPackagedSkill(staged, entry.name)
        } catch (error) { errors.set(entry.id, formatError(error)) }
        finally { await fs.unlink(staged).catch(() => {}) }
      }
    })
    this.importing = { ...archive, id: randomUUID(), name: path.basename(file), scope, errors }
    return this.catalog(this.importing)
  }

  private catalog(session: ImportSession): PackageCatalog {
    const { manifest, scope, id, name } = session
    const items = packageItems(manifest).filter((item) => !scope || item.kind === scope.kind).map((item) => ({
      ...item, error: item.kind === 'skills' ? session.errors.get(item.id.slice('skills:'.length)) : undefined
    }))
    if (!items.length) throw new Error(t("配置包中没有可导入的条目"))
    return { id, name, items, sources: scope ? [] : packageSources(manifest, db()) }
  }

  private getImport(id: string) {
    if (this.importing?.id !== id) throw refresh()
    return this.importing
  }

  async preview(id: string, options: PackageImportSelection): Promise<PackagePlan> {
    const session = this.getImport(id), basis = snapshot(), allowed = this.catalog(session).items
    const ids = selected(options, allowed)
    if (!validIds(options.replace) || !options.replace.every((id) => ids.has(id)) || !options.targets || typeof options.targets !== 'object') throw invalid()
    const pending = session.pending = randomUUID()
    session.plan = undefined
    const plan = assembleConfiguration(db(), session.manifest, options)
    const configured = new ScopedResources(app.getPath('userData'), () => plan.database)
    const resources: PlannedResource[] = []
    const checks = new Map<string, ReturnType<ScopedResources['scanAgent']>>()
    const destinations = new Set<string>()
    const rows = [...plan.planned]
    for (const entry of session.manifest.resources) {
      const item = allowed.find((item) => item.id === keyOf(entry.kind, entry.id))
      if (!item || !ids.has(item.id)) continue
      const target = plan.resourceTarget(entry, session.scope)
      try {
        if (!target) throw new Error(t("请先选择对应的机器、执行器或模板"))
        const destination = JSON.stringify([entry.kind, target.hostId, target.executorId, entry.name.toLowerCase()])
        if (destinations.has(destination)) throw new Error(t("多个条目指向同一个目标资源"))
        destinations.add(destination)
        const template = executorTemplate(plan.database, target.hostId, target.executorId)
        const existingHost = db().hosts.find((host) => host.id === target.hostId)
        // Never connect to an address from a package while only previewing.
        const host = plan.database.hosts.find((host) => host.id === target.hostId)
        const sameConnection = host && existingHost && host.addr === existingHost.addr &&
          host.user === existingHost.user && host.port === existingHost.port && host.auth === existingHost.auth
        const key = JSON.stringify([entry.kind, target.hostId, target.executorId])
        let collision = false
        if (sameConnection) {
          if (!checks.has(key)) checks.set(key, configured.scanAgent(entry.kind, target))
          const existing = await checks.get(key)!
          if (existing.some(({ error }) => error)) throw new Error(existing.find(({ error }) => error)?.error)
          collision = existing.some(({ name }) => name.toLowerCase() === entry.name.toLowerCase())
        } else if (template && !(entry.kind === 'skills' ? template.skillPath : template.mcpPath)) throw new Error(t("请先设置执行器的资源路径"))
        const replace = collision && options.replace.includes(item.id)
        rows.push({ ...item, state: collision ? (replace ? 'replace' : 'keep') : 'add',
          reason: collision ? t("目标已有同名资源") : undefined })
        if (!collision || replace) resources.push({ entry, target, replace })
      } catch (error) { rows.push({ ...item, state: 'blocked', reason: formatError(error) }) }
    }
    if (basis !== snapshot() || this.getImport(id) !== session || session.pending !== pending) throw refresh()
    const view = { id: randomUUID(), items: rows }
    session.plan = { view, snapshot: basis, configuration: plan, resources }
    return view
  }

  async commit(id: string, planId: string): Promise<PackageResult> {
    const session = this.getImport(id), plan = session.plan
    if (!plan || plan.view.id !== planId || plan.snapshot !== snapshot() || !plan.view.items.some(active)) throw refresh()
    session.plan = undefined
    const before = transferData(db())
    const { database, passwordsToSave } = plan.configuration
    const previousPasswords = passwordsToSave.map((host) => ({ ...host, password: hostPassword({ ...host, password: undefined }) || '' }))
    const hasConfig = plan.view.items.some((row) => active(row) && row.kind !== 'mcp' && row.kind !== 'skills')
    if (hasConfig) applyPackagePasswords(passwordsToSave, () => mutate((draft) => {
      Object.assign(draft, transferData(database))
      draft.hosts = draft.hosts.map(publicHost)
    }))
    const errors: PackageResult['errors'] = []
    await withSkillWorkspace(async (directory) => {
      for (const { entry, target, replace } of plan.resources) {
        const id = keyOf(entry.kind, entry.id)
        try {
          const file = path.join(directory, entry.id + '.zip')
          if (entry.kind === 'skills') await fs.writeFile(file, session.files[entry.file], { flag: 'wx' })
          const results = entry.kind === 'mcp' ? await this.resources.installPackagedMcp(entry.name, entry.config, entry.enabled, target, replace) :
            await this.resources.installPackagedSkill(file, entry.name, entry.enabled, target, replace)
          const result = results[0]
          if (!result?.ok) throw new Error(result?.error || t("无效配置"))
        } catch (error) { errors.push({ id, name: entry.name, error: formatError(error) }) }
      }
    })
    const count = plan.view.items.filter(active).length
    if (hasConfig && !plan.resources.length) this.undoing = { id: randomUUID(), after: snapshot(), database: before, passwords: previousPasswords }
    else this.undoing = undefined
    return { applied: count - errors.length, skipped: plan.view.items.length - count, errors, database: transferData(db()), undo: this.undoing?.id }
  }

  undo(id: string) {
    const undo = this.undoing
    if (!undo || undo.id !== id || undo.after !== snapshot()) throw refresh()
    const restored = applyPackagePasswords(undo.passwords, () => mutate((draft) => {
      Object.assign(draft, undo.database)
      draft.hosts = draft.hosts.map(publicHost)
    }))
    this.undoing = undefined
    return transferData(restored)
  }

  close(id: string) {
    if (this.exporting?.id === id) this.exporting = undefined
    if (this.importing?.id === id) this.importing = undefined
    if (this.undoing?.id === id) this.undoing = undefined
  }

  exclusive<T>(callback: () => Promise<T>) {
    if (this.busy) throw new Error(t("配置包操作正在进行"))
    this.busy = true
    return callback().finally(() => { this.busy = false })
  }
}

export function registerConfigPackageIpc(getWindow: () => BrowserWindow | null, isClosing: () => boolean) {
  const packages = new ConfigurationPackages()
  const window = (event: IpcMainInvokeEvent) => {
    const win = getWindow()
    if (!win || isClosing() || event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame) throw invalid()
    return win
  }
  ipcMain.handle('config-package:begin', (event, scope) => { window(event); return packages.begin(scope) })
  ipcMain.handle('config-package:resource-tree', (event, id, kind, hostId) => { window(event); return packages.scanResourceTree(id, kind, hostId) })
  ipcMain.handle('config-package:export', (event, id, selection) =>
    packages.exclusive(() => packages.export(window(event), id, selection)))
  ipcMain.handle('config-package:open', (event, scope) => packages.exclusive(() => packages.open(window(event), scope)))
  ipcMain.handle('config-package:preview', (event, id, options) => { window(event); return packages.preview(id, options) })
  ipcMain.handle('config-package:commit', (event, id, planId) =>
    packages.exclusive(() => { window(event); return packages.commit(id, planId) }))
  ipcMain.handle('config-package:undo', (event, id) => { window(event); return packages.undo(id) })
  ipcMain.handle('config-package:close', (event, id) => { window(event); packages.close(id) })
}
