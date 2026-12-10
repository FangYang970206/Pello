import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { executorTemplate } from '../shared/executor'
import { t } from '../shared/i18n'
import { PRESETS, type Database, type Host, type ResourceItem, type ResourceResult, type ResourceScope, type ResourceSourceItem, type ResourceTarget } from '../shared/types'
import { machine, resourcePath } from './executor-templates'
import { ResourceManager, nativeResourceTargets } from './resources'
import { readMcpImport, parseMcpImport } from './mcp-import'
import { remoteResource, remoteSnapshot, type RemoteProfile } from './remote-resources'
import { createTreeEntry } from './project-tree'
import { targetFor, validateEntryName } from './project-paths'
import { publishRemoteStage, removeRemoteStage, treeEntryVersion } from './remote-replace'
import { uploadRemoteFile } from './remote-file'
import { downloadSkillPackage, unpackSkillPackage } from './remote-skill-package'
import { packStagedSkill, withSkillWorkspace } from './skill-package'

export type ResourceKind = 'mcp' | 'skills'
type ResolvedScope = { host: Host; target: ResourceTarget; home: string; guard: () => void }
const emptyPaths = { mcpPath: '', skillPath: '', format: 'standard' as const }
const rows = (db: Database) => [...PRESETS, ...db.custom]
export const scopeOf = (scope: ResourceScope | string): ResourceScope => typeof scope === 'string' ? { hostId: 'local', executorId: scope } : scope

function machineIdentity(host: Host): string {
  return JSON.stringify([host.id, host.addr, host.user, host.port, host.platform, host.auth])
}

function resolveBinding(db: Database, scope: ResourceScope) {
  const host = machine(db, scope.hostId, true)
  const executor = rows(db).find((item) => item.id === scope.executorId)
  if (!executor) throw new Error(t("执行器不存在"))
  return { host, executor, template: executorTemplate(db, host.id, executor.id) }
}

function localCanonical(input: string): string {
  try { return fs.realpathSync.native(input) }
  catch (error) {
    const parent = path.dirname(input)
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || parent === input) throw error
    return path.join(localCanonical(parent), path.basename(input))
  }
}

export class ScopedResources {
  private local: ResourceManager
  private distributing = false
  constructor(private data: string, private database: () => Database) { this.local = new ResourceManager(data) }

  private guard(scope: ResourceScope) {
    const identity = ({ host, template }: ReturnType<typeof resolveBinding>) => JSON.stringify([machineIdentity(host), template])
    const before = identity(resolveBinding(this.database(), scope))
    return () => {
      const current = resolveBinding(this.database(), scope)
      if (identity(current) !== before) throw new Error(t("资源目标已改变，请刷新后重试"))
      return current
    }
  }
  private async native(host: Host, signal?: AbortSignal) {
    if (host.id === 'local') return { targets: this.local.nativeTargets(), home: '' }
    const profile = await remoteResource<RemoteProfile>(host, { op: 'profile' }, undefined, signal)
    const paths = host.platform === 'windows' ? path.win32 : path.posix
    return { targets: nativeResourceTargets(profile.home, profile.env, paths, (file) => file === profile.jsonc), home: profile.home }
  }
  private describe({ host, executor, template }: ReturnType<typeof resolveBinding>, defaults: ResourceTarget[]): ResourceTarget {
    const { id, name } = executor
    const resources = template ? { mcpPath: template.mcpPath, skillPath: template.skillPath, skillConfigPath: template.skillConfigPath,
      format: template.format, skillAdapter: template.skillAdapter } : defaults.find((item) => item.id === id) || emptyPaths
    return { ...resources, id, name, hostId: host.id, templateName: template?.name }
  }
  async targets(hostId: string): Promise<ResourceTarget[]> {
    const db = this.database(), host = machine(db, hostId, true)
    const { targets } = await this.native(host)
    const current = this.database()
    const updatedHost = machine(current, hostId, true)
    if (machineIdentity(host) !== machineIdentity(updatedHost)) throw new Error(t("资源目标已改变，请刷新后重试"))
    return rows(current).map((executor) => this.describe({ host: updatedHost, executor, template: executorTemplate(current, hostId, executor.id) }, targets))
  }
  private async resolve(scope: ResourceScope, profiles = new Map<string, ReturnType<ScopedResources['native']>>(), guard = this.guard(scope), signal?: AbortSignal): Promise<ResolvedScope> {
    const { host, template } = guard()
    // An explicit template needs no profile lookup. Native targets share one per host and distribution.
    let profile = profiles.get(host.id)
    if (!profile && !template && PRESETS.some((item) => item.id === scope.executorId)) {
      profile = this.native(host, signal)
      profiles.set(host.id, profile)
    }
    const { targets, home } = profile ? await profile : { targets: [], home: '' }
    return { host, target: this.describe(guard(), targets), home, guard }
  }
  private async manager(context: ResolvedScope, kind: ResourceKind, signal?: AbortSignal) {
    const { host, target, home, guard } = context
    if (host.id === 'local') return { manager: this.local, publish: () => Promise.resolve() }
    const paths = host.platform === 'windows' ? path.win32 : path.posix
    const layout = new ResourceManager(this.data, home, undefined, paths)
    const files = kind === 'mcp' ? [target.mcpPath] : [layout.settingsFile(target)]
    const snapshot = await remoteSnapshot(host, files, kind === 'skills' ? layout.skillRoots(target) : [], guard, signal)
    guard()
    return { manager: new ResourceManager(this.data, home, snapshot, paths), publish: () => snapshot.publish(host, guard) }
  }
  async list(kind: ResourceKind, scope: ResourceScope, page: number, query: string, signal: AbortSignal) {
    const resolved = await this.resolve(scope, undefined, undefined, signal)
    const { target, guard } = resolved, { manager } = await this.manager(resolved, kind, signal)
    const result = await manager.listAsync([target], kind, target.id, page, query, false, signal)
    guard()
    return result
  }
  async detail(kind: ResourceKind, scope: ResourceScope, item: ResourceItem) {
    const resolved = await this.resolve(scope), { target, guard } = resolved
    const { manager } = await this.manager(resolved, kind)
    guard()
    return manager.detail([target], kind, target.id, item)
  }
  async toggle(kind: ResourceKind, scope: ResourceScope, item: ResourceItem, enabled: boolean) {
    const resolved = await this.resolve(scope), { target, guard } = resolved
    const { manager, publish } = await this.manager(resolved, kind)
    guard()
    manager.toggle([target], kind, target.id, item, enabled)
    await publish()
  }
  async skillDirectory(scope: ResourceScope, item: ResourceItem, removing = false) {
    const { host, target, guard } = await this.resolve(scope)
    if (host.id !== 'local') throw new Error(t("此操作仅适用于本机 Skill"))
    guard()
    return this.local.skillDirectory([target], target.id, item, removing)
  }
  private async sourceMcp(source: string, hostId: string) {
    const host = machine(this.database(), hostId, true)
    if (host.id === 'local') return readMcpImport(source)
    const file = resourcePath(source, host.platform)
    const snapshot = await remoteSnapshot(host, [file], [])
    const current = machine(this.database(), hostId, true)
    if (machineIdentity(host) !== machineIdentity(current)) throw new Error(t("资源目标已改变，请刷新后重试"))
    const content = snapshot.read(file)
    if (!snapshot.exists(file)) throw new Error(t("文件不存在"))
    return parseMcpImport(file, content)
  }
  async scan(kind: ResourceKind, source: string, hostId = 'local') {
    if (kind === 'skills') {
      if (hostId !== 'local') throw new Error(t("请选择本机 Skill 文件夹或 ZIP 压缩包"))
      return this.local.scanSkills(source)
    }
    return (await this.sourceMcp(source, hostId)).map(({ config: _config, ...item }) => item)
  }
  private async agentSource(kind: ResourceKind, scope: ResourceScope) {
    const source = await this.resolve(scope)
    if (!(kind === 'skills' ? source.target.skillPath : source.target.mcpPath)) throw new Error(t("请先设置执行器的资源路径"))
    return source
  }
  private async agentSkills({ host, target, home, guard }: ResolvedScope): Promise<ResourceSourceItem[]> {
    if (host.id === 'local') return this.local.agentSkills(target)
    const paths = host.platform === 'windows' ? path.win32 : path.posix
    const roots = new ResourceManager(this.data, home, undefined, paths).skillRoots(target)
    const entries = await remoteResource<[string, string][]>(host, { op: 'skillfolders', roots }, guard)
    return entries.map(([manifest, real]) => ({ id: JSON.stringify([manifest, real]), path: manifest, name: paths.basename(paths.dirname(manifest)) }))
      .sort((a, b) => a.name.localeCompare(b.name))
  }
  private async agentMcp(source: ResolvedScope) {
    const { manager } = await this.manager(source, 'mcp')
    return manager.agentMcp(source.target)
  }
  private async sourceItems(kind: ResourceKind, source: ResolvedScope) {
    const entries = kind === 'skills' ? await this.agentSkills(source) :
      (await this.agentMcp(source)).map(({ config: _config, ...item }) => item)
    source.guard()
    return entries
  }
  async scanAgent(kind: ResourceKind, sourceScope: ResourceScope) {
    return this.sourceItems(kind, await this.agentSource(kind, sourceScope))
  }
  async scanPackageResourceTree(kind: ResourceKind, hostId: string, executorId?: string) {
    const database = this.database(), profiles = new Map<string, ReturnType<ScopedResources['native']>>()
    const pathKey = kind === 'skills' ? 'skillPath' : 'mcpPath'
    const choices = rows(database).filter((agent) => {
      if (executorId && agent.id !== executorId) return false
      const template = executorTemplate(database, hostId, agent.id)
      return template ? !!template[pathKey] : PRESETS.some(({ id }) => id === agent.id)
    })
    const branches: { executorId: string; entries: ResourceSourceItem[]; error?: string }[] = []
    for (const { id } of choices) {
      try {
        const source = await this.resolve({ hostId, executorId: id }, profiles)
        const entries = source.target[pathKey] ? await this.sourceItems(kind, source) : []
        branches.push({ executorId: id, entries })
      } catch (error) {
        branches.push({ executorId: id, entries: [], error: error instanceof Error ? error.message : String(error) })
      }
    }
    return branches
  }
  async packageMcp(sourceScope: ResourceScope) {
    return this.agentMcp(await this.agentSource('mcp', sourceScope))
  }
  async packageSkills(sourceScope: ResourceScope, ids: string[], directory: string) {
    const source = await this.agentSource('skills', sourceScope)
    const skills = (await this.agentSkills(source)).filter((item) => !item.error && ids.includes(item.id))
    if (skills.length !== ids.length) throw new Error(t("请选择扫描结果中的 Skill"))
    const { target, guard } = source, { manager } = await this.manager(source, 'skills')
    const listing = await manager.listAsync([target], 'skills', target.id, 1, '', true)
    const files = []
    for (const item of skills) {
      const file = path.join(directory, randomUUID() + '.zip')
      const skill = await this.withAgentSkill(source, item.id, directory, async (folder, name) => {
        await packStagedSkill(folder, file, true)
        return name
      })
      const [manifest] = JSON.parse(item.id) as [string, string]
      const installed = listing.items.find((entry) => entry.path === manifest.replace(/\.awb-disabled$/i, ''))
      files.push({ id: item.id, name: skill, file, enabled: installed?.enabled ?? !/\.awb-disabled$/i.test(manifest) })
      guard()
    }
    return files
  }
  async checkPackagedSkill(file: string, name: string) {
    this.local.withSkills(file, (skills) => {
      if (!skills.some((skill) => skill.path === '.' && skill.name === name)) throw new Error(t("未找到包含有效 SKILL.md 的目录"))
    }, { transferred: true })
  }
  async installPackagedSkill(file: string, name: string, enabled: boolean, target: ResourceScope, replace: boolean) {
    return this.local.withSkills(file, (skills) => {
      const skill = skills.find((entry) => entry.path === '.' && entry.name === name)
      if (!skill) throw new Error(t("未找到包含有效 SKILL.md 的目录"))
      return this.distribute('skills', [skill], [target], async ({ folder }, scope, canonical) => {
        await this.installSkill(scope, canonical, folder, name, replace)
        if (!enabled || replace) {
          const { manager, publish } = await this.manager(scope, 'skills')
          const listing = await manager.listAsync([scope.target], 'skills', scope.target.id, 1, '', true)
          const paths = scope.host.platform === 'windows' ? path.win32 : path.posix
          const installed = listing.items.find((item) => item.path === paths.join(canonical, name, 'SKILL.md') ||
            item.path === paths.join(scope.target.skillPath, name, 'SKILL.md'))
          if (!installed) throw new Error(t("资源已改变或不属于当前 Agent，请刷新后重试"))
          if ((installed.enabled !== false) !== enabled) {
            scope.guard()
            manager.toggle([scope.target], 'skills', scope.target.id, installed, enabled)
            await publish()
          }
        }
      })
    }, { transferred: true })
  }
  installPackagedMcp(name: string, config: Record<string, unknown>, enabled: boolean, target: ResourceScope, replace: boolean) {
    return this.writeMcp([{ name, config, enabled }], [target], replace)
  }
  private async withAgentSkill<T>(source: ResolvedScope, id: string, directory: string, operation: (folder: string, name: string) => Promise<T>) {
    const { host, guard } = source
    const [manifest, real] = JSON.parse(id) as [string, string]
    const transferred = host.id !== 'local'
    let bundle = path.dirname(real)
    if (transferred) {
      bundle = path.join(directory, randomUUID() + '.zip')
      await downloadSkillPackage(host, manifest, real, bundle)
    } else if (fs.realpathSync.native(manifest) !== real || !fs.lstatSync(manifest).isFile()) {
      throw new Error(t("资源已改变或不属于当前 Agent，请刷新后重试"))
    }
    guard()
    return this.local.withSkills(bundle, async (staged, rejected) => {
      const skill = staged.find(({ path }) => path === '.')
      if (!skill) throw new Error(rejected.find((entry) => entry.path === 'SKILL.md')?.error || t("资源已改变或不属于当前 Agent，请刷新后重试"))
      return operation(skill.folder, skill.name)
    }, { transferred, restoreDisabledManifest: !transferred && path.basename(manifest).toLowerCase() === 'skill.md.awb-disabled' })
  }
  async importAgent(kind: ResourceKind, sourceScope: ResourceScope, scopes: ResourceScope[], ids: string[]) {
    if (scopes.some((scope) => scope.hostId === sourceScope.hostId && scope.executorId === sourceScope.executorId)) throw new Error(t("请选择与来源不同的目标执行器"))
    const source = await this.agentSource(kind, sourceScope), { host, guard } = source
    const chosen = new Set(ids)
    if (kind === 'mcp') {
      const entries = (await this.agentMcp(source)).filter((entry) => chosen.has(entry.id))
      guard()
      if (!chosen.size || entries.length !== chosen.size) throw new Error(t("请选择扫描结果中的 MCP"))
      return this.writeMcp(entries, scopes)
    }
    const skills = (await this.agentSkills(source)).filter((item) => !item.error && chosen.has(item.id))
    guard()
    if (!chosen.size || skills.length !== chosen.size) throw new Error(t("请选择扫描结果中的 Skill"))
    return withSkillWorkspace((directory) => {
      const downloads = new Map<string, Promise<string>>()
      return this.distribute('skills', skills, scopes, async (item, scope, canonical) => {
        guard()
        const [manifest, real] = JSON.parse(item.id) as [string, string]
        const transferred = host.id !== 'local'
        let bundle = path.dirname(real)
        if (transferred) {
          let download = downloads.get(item.id)
          if (!download) {
            const file = path.join(directory, randomUUID() + '.zip')
            download = downloadSkillPackage(host, manifest, real, file).then(() => file)
            downloads.set(item.id, download)
          }
          bundle = await download
        } else if (fs.realpathSync.native(manifest) !== real || !fs.lstatSync(manifest).isFile()) {
          throw new Error(t("资源已改变或不属于当前 Agent，请刷新后重试"))
        }
        guard()
        await this.local.withSkills(bundle, async (staged, rejected) => {
          const skill = staged.find(({ path }) => path === '.')
          if (!skill) throw new Error(rejected.find((entry) => entry.path === 'SKILL.md')?.error || t("资源已改变或不属于当前 Agent，请刷新后重试"))
          await this.installSkill(scope, canonical, skill.folder, skill.name)
        }, { transferred, restoreDisabledManifest: !transferred && path.basename(manifest).toLowerCase() === 'skill.md.awb-disabled' })
      })
    })
  }
  private async distribute<T extends { name: string; id?: string }>(kind: ResourceKind, entries: T[], scopes: ResourceScope[],
    run: (item: T, scope: ResolvedScope, canonical: string) => Promise<void>): Promise<ResourceResult[]> {
    if (this.distributing) throw new Error(t("正在分发资源，请稍候"))
    if (!scopes.length) throw new Error(t("请选择至少一个 Code Agent"))
    const results: ResourceResult[] = [], completed = new Map<string, Pick<ResourceResult, 'ok' | 'error'>>()
    const unique = new Map(scopes.map((scope) => [JSON.stringify([scope.hostId, scope.executorId]), scope]))
    const targets = [...unique.values()].map((scope) => {
      try { return { scope, guard: this.guard(scope) } }
      catch (error) { return { scope, error } }
    })
    const profiles = new Map<string, ReturnType<ScopedResources['native']>>()
    this.distributing = true
    try {
      for (const { scope, guard, error: scopeError } of targets) {
        const result = (item: T, outcome: Pick<ResourceResult, 'ok' | 'error'>): ResourceResult =>
          ({ agent: scope.executorId, hostId: scope.hostId, name: item.name, id: item.id, ...outcome })
        const failed = (error: unknown) => ({ ok: false, error: error instanceof Error ? error.message : String(error) })
        let context: ResolvedScope, canonical: string, key: string
        try {
          if (scopeError) throw scopeError
          context = await this.resolve(scope, profiles, guard)
          const file = kind === 'skills' ? context.target.skillPath : context.target.mcpPath
          if (!file) throw new Error(t("请先设置执行器的资源路径"))
          canonical = context.host.id === 'local' ? localCanonical(file) : await remoteResource<string>(context.host, { op: 'canonical', path: file }, context.guard)
          const identity = context.host.platform === 'windows' ? canonical.toLowerCase() : canonical
          key = JSON.stringify([context.host.id, identity])
          context.guard()
        } catch (error) {
          for (const item of entries) results.push(result(item, failed(error)))
          continue
        }
        for (const item of entries) {
          const itemKey = JSON.stringify([key, item.id || item.name])
          try {
            context.guard()
            if (!completed.has(itemKey)) {
              try { await run(item, context, canonical); completed.set(itemKey, { ok: true }) }
              catch (error) { completed.set(itemKey, failed(error)) }
            }
            results.push(result(item, completed.get(itemKey)!))
          } catch (error) { results.push(result(item, failed(error))) }
        }
      }
      return results
    } finally { this.distributing = false }
  }
  addMcp(name: string, config: Record<string, unknown>, scopes: ResourceScope[]) {
    return this.writeMcp([{ name, config, enabled: true }], scopes)
  }
  private writeMcp(entries: { id?: string; name: string; config?: Record<string, unknown>; enabled: boolean; error?: string }[], scopes: ResourceScope[], replace = true) {
    return this.distribute('mcp', entries, scopes, async (entry, scope) => {
      if (!entry.config || entry.error) throw new Error(entry.error || t("无效配置"))
      const { manager, publish } = await this.manager(scope, 'mcp')
      scope.guard()
      if (!replace && manager.agentMcp(scope.target).some(({ name }) => name === entry.name)) throw new Error(t("目标文件已存在，未覆盖"))
      const result = manager.addMcp([scope.target], entry.name, entry.config, [scope.target.id], entry.enabled)[0]
      if (!result.ok) throw new Error(result.error)
      await publish()
    })
  }
  async importMcp(source: string, scopes: ResourceScope[], ids: string[], hostId = 'local') {
    const entries = await this.sourceMcp(source, hostId)
    if (!ids.length || ids.some((id) => !entries.some((entry) => entry.id === id))) throw new Error(t("请选择扫描结果中的 MCP"))
    return this.writeMcp(entries.filter((entry) => ids.includes(entry.id)), scopes)
  }
  importSkills(source: string, scopes: ResourceScope[], names?: string[]) {
    return this.local.withSkills(source, (discovered, rejected) => {
      const skills = names ? discovered.filter((skill) => names.includes(skill.name)) : discovered
      if (!names && !skills.length && rejected[0]?.error) throw new Error(rejected[0].error)
      if (!skills.length || (names && names.some((name) => !skills.some((skill) => skill.name === name)))) throw new Error(t("请选择扫描结果中的 Skill"))
      return this.distribute('skills', skills, scopes, ({ folder, name }, scope, canonical) => this.installSkill(scope, canonical, folder, name))
    })
  }
  private async installSkill({ host, guard }: ResolvedScope, root: string, folder: string, name: string, replace = true) {
    validateEntryName(name, host.platform)
    if (host.id === 'local') await fs.promises.mkdir(root, { recursive: true })
    else await remoteResource(host, { op: 'mkdir', path: root }, guard)
    const target = targetFor(root, host), stage = '.awb-upload-tree-' + randomUUID()
    const expected = await treeEntryVersion(target, name, AbortSignal.timeout(20000))
    if (expected.startsWith('f:')) throw new Error(t("目标不是目录"))
    if (!replace && expected !== 'absent') throw new Error(t("目标文件已存在，未覆盖"))
    guard()
    await createTreeEntry(target, '', stage, true)
    try {
      if (host.id === 'local') {
        for (const entry of await fs.promises.readdir(folder)) {
          await fs.promises.cp(path.join(folder, entry), path.join(root, stage, entry), { recursive: true, errorOnExist: true, force: false })
        }
      } else await withSkillWorkspace(async (directory) => {
        const archive = `.pello-skill-${randomUUID()}.zip`
        const file = path.join(directory, archive)
        await packStagedSkill(folder, file)
        guard()
        await uploadRemoteFile(target, stage, archive, file, AbortSignal.timeout(180000), () => {}, '', guard)
        guard()
        const paths = host.platform === 'windows' ? path.win32 : path.posix
        await unpackSkillPackage(host, paths.join(root, stage), archive)
      })
      guard()
    } catch (error) {
      await removeRemoteStage(target, stage).catch(() => undefined)
      throw error
    }
    // The publisher owns the stage once called. A failed rollback may leave the
    // original directory there and reports its location.
    const warning = await publishRemoteStage(target, name, stage, expected)
    if (warning) throw new Error(warning)
  }
}
