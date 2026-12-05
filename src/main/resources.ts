import { t } from '../shared/i18n'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { parse as parseToml, stringify as stringifyToml } from 'smol-toml'
import { parse as parseJson, modify, applyEdits, type ParseError } from 'jsonc-parser'
import { parse as parseYaml, parseDocument } from 'yaml'
import { unzipSync } from 'fflate'
import type { Executor, ResourceTarget, ResourceItem, ResourcePage, ResourceResult, ResourceDetail, ResourceSourceItem } from '../shared/types'
import { setTomlValue } from './resource-config'
import { mcpImportEntry, readMcpImport } from './mcp-import'
import { SKILL_PACKAGE_BYTES, SKILL_PACKAGE_FILES, SKILL_TRANSFER_BYTES } from './skill-package'

type ObjectValue = Record<string, unknown>
type SkillImport = { folder: string; name: string; description: string; path: string }
const object = (value: unknown): ObjectValue => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(t("配置必须是对象"))
  return value as ObjectValue
}
const namePattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const CONFIG_BYTES = 32 * 1024 * 1024
const message = (error: unknown) => error instanceof Error ? error.message : String(error)
export class ResourceDuplicate extends Error {}
function mcpDescription(value: ObjectValue): string {
  if (typeof value.url === 'string') {
    try { const url = new URL(value.url); return `${url.protocol}//${url.host}${url.pathname}` } catch { return t("无效 URL") }
  }
  return Array.isArray(value.command) ? String(value.command[0] || '') : typeof value.command === 'string' ? value.command : ''
}
function removeInside(root: string, target: string) {
  const absolute = path.resolve(target), relative = path.relative(path.resolve(root), absolute)
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) throw new Error(t("临时清理路径超出预期目录"))
  fs.rmSync(absolute, { recursive: true, force: true })
}

function readText(file: string): string {
  try {
    if (fs.statSync(file).size > CONFIG_BYTES) throw new Error(t("配置文件超过 32 MB"))
    const data = fs.readFileSync(file)
    if (data.length > CONFIG_BYTES) throw new Error(t("配置文件超过 32 MB"))
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(data)
  } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return ''; throw error }
}
function json(text: string): ObjectValue {
  const errors: ParseError[] = []
  const value: unknown = parseJson(text.replace(/^\ufeff/, '') || '{}', errors, { allowTrailingComma: true })
  if (errors.length) throw new Error(t("JSON 配置存在语法错误，请修复后重试"))
  return object(value)
}
function toml(text: string) {
  try { return parseToml(text.replace(/^\ufeff/, '')) }
  catch (error) { throw new Error(t("TOML 配置存在语法错误，请修复后重试"), { cause: error }) }
}
function parseConfig(target: ResourceTarget, text: string) {
  return target.format === 'codex' ? toml(text) : json(text)
}
function opencodeV2(config: ObjectValue): boolean {
  const servers = object(config.mcp || {}).servers
  return Array.isArray(config.permissions) || !!config.providers || Array.isArray(config.skills) ||
    (!!servers && typeof servers === 'object' && !Array.isArray(servers) && !['type', 'command', 'url'].some(key => Object.hasOwn(servers, key)))
}
function mcpRoot(target: ResourceTarget, config: ObjectValue) {
  const v2 = target.format === 'opencode' && opencodeV2(config)
  const keys = target.format === 'codex' ? ['mcp_servers'] : target.format === 'opencode' ? v2 ? ['mcp', 'servers'] : ['mcp'] : ['mcpServers']
  let value: unknown = config
  for (const key of keys) value = object(value || {})[key]
  return { keys, servers: object(value || {}), v2 }
}
function wildcardMatches(pattern: string, value: string): boolean {
  const regex = pattern.split(/([*?])/).map(part => part === '*' ? '.*' : part === '?' ? '.' : part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('')
  return new RegExp('^' + regex + '$').test(value)
}
function atomicText(file: string, before: string, next: string) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const previous = fs.lstatSync(file, { throwIfNoEntry: false })
  if (previous && !previous.isFile()) throw new Error(t("配置是符号链接，请选择真实配置文件"))
  const backup = file + '.awb-backup'
  const backupStage = backup + '.' + randomUUID() + '.tmp'
  const temp = `${file}.${randomUUID()}.tmp`
  try {
    fs.writeFileSync(temp, next, { mode: 0o600, flag: 'wx' })
    const current = fs.lstatSync(file, { throwIfNoEntry: false })
    if (!!current !== !!previous || (current && (!current.isFile() || current.ino !== previous?.ino)) || readText(file) !== before) throw new Error(t("配置已被其他程序修改，请刷新后重试"))
    if (current) {
      fs.writeFileSync(backupStage, before, { mode: 0o600, flag: 'wx' })
      fs.renameSync(backupStage, backup)
      fs.renameSync(temp, file)
    } else fs.linkSync(temp, file)
  } finally {
    for (const staged of [temp, backupStage]) if (fs.existsSync(staged)) fs.unlinkSync(staged)
  }
}
function skillInfo(file: string, read = readText): { name: string; description: string; enabled: boolean } {
  const text = read(file).replace(/^\ufeff/, '')
  const front = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text)
  if (!front) throw new Error(t("SKILL.md 缺少 YAML 文档属性"))
  const value = object(parseYaml(front[1]))
  if (typeof value.name !== 'string' || value.name.length > 64 || !namePattern.test(value.name)) throw new Error(t("Skill 名称须为小写字母、数字和单连字符，最多 64 字符"))
  // Some published Anthropic Skills exceed the specification's suggested 1024 characters.
  // Preserve upstream content while bounding metadata rendered by the workbench.
  if (typeof value.description !== 'string' || !value.description.trim() || value.description.length > 8192) throw new Error(t("Skill 需要 1 到 8192 字符的 description"))
  return { name: value.name, description: value.description.trim(), enabled: value.enabled !== false }
}

export interface ResourceFiles {
  read(file: string): string
  exists(file: string): boolean
  write(file: string, before: string, next: string): void
  skills(roots: string[], errors: string[], withinRoots?: boolean): Iterable<string | undefined>
  renameSkill(root: string, source: string, dest: string): void
}

const localFiles: ResourceFiles = {
  read: readText,
  exists: fs.existsSync,
  write: atomicText,
  *skills(roots, errors, withinRoots) {
    const seen = new Set<string>()
    function* scan(folder: string, root?: string): Generator<string | undefined> {
      yield
      try {
        const real = fs.realpathSync.native(folder)
        if (root && !insideDirectory(root, real)) throw new Error(t("Skill 路径不属于当前 Agent"))
        if (seen.has(real)) return
        seen.add(real)
        const file = path.join(folder, 'SKILL.md')
        if (fs.existsSync(file) || fs.existsSync(file + '.awb-disabled')) { yield file; return }
        for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
          if (entry.isDirectory() || entry.isSymbolicLink()) yield* scan(path.join(folder, entry.name), withinRoots ? root || real : undefined)
        }
      } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') errors.push(`${folder}: ${message(error)}`) }
    }
    for (const root of roots) yield* scan(root)
  },
  renameSkill(root, source, dest) {
    const real = fs.realpathSync(source), relative = path.relative(fs.realpathSync(root), real)
    if (relative.startsWith('..') || path.isAbsolute(relative) || fs.lstatSync(source).isSymbolicLink()) throw new Error(t("不能切换指向其他目录的 Skill 链接"))
    fs.linkSync(source, dest)
    try { fs.unlinkSync(source) }
    catch (error) { fs.unlinkSync(dest); throw error }
  }
}

function insideDirectory(root: string, file: string) {
  const relative = path.relative(root, file)
  return relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)
}

async function finishDiscovery<T>(scan: Generator<void, T>, signal?: AbortSignal): Promise<T> {
  let deadline = performance.now() + 8
  for (;;) {
    if (signal?.aborted) throw new Error(t("已取消"))
    const result = scan.next()
    if (result.done) return result.value
    if (performance.now() >= deadline) { await new Promise<void>((resolve) => setImmediate(resolve)); deadline = performance.now() + 8 }
  }
}

export function nativeResourceTargets(home: string, env: Record<string, string | undefined>, paths: typeof path, exists: (file: string) => boolean): ResourceTarget[] {
  const join = (...parts: string[]) => paths.join(home, ...parts)
  const codex = env.CODEX_HOME || join('.codex'), config = env.XDG_CONFIG_HOME || join('.config')
  const claude = env.CLAUDE_CONFIG_DIR || join('.claude'), pi = env.PI_CODING_AGENT_DIR || join('.pi', 'agent')
  const openCode = paths.join(config, 'opencode')
  const jsonc = paths.join(openCode, 'opencode.jsonc')
  const builtins: ResourceTarget[] = [
    { id: 'claude', name: 'Claude Code', mcpPath: join('.claude.json'), skillPath: paths.join(claude, 'skills'), format: 'standard' },
    { id: 'codex', name: 'Codex CLI', mcpPath: paths.join(codex, 'config.toml'), skillPath: join('.agents', 'skills'), format: 'codex' },
    { id: 'opencode', name: 'OpenCode', mcpPath: env.OPENCODE_CONFIG || (exists(jsonc) ? jsonc : paths.join(openCode, 'opencode.json')), skillPath: paths.join(openCode, 'skills'), format: 'opencode' },
    { id: 'pi', name: 'Pi', mcpPath: paths.join(pi, 'mcp.json'), skillPath: paths.join(pi, 'skills'), format: 'standard' },
    { id: 'omp', name: 'Oh My Pi', mcpPath: join('.omp', 'agent', 'mcp.json'), skillPath: join('.omp', 'agent', 'skills'), skillConfigPath: join('.omp', 'agent', 'config.yml'), format: 'standard' }
  ]
  return builtins.map((item) => ({ ...item, skillAdapter: item.id as ResourceTarget['skillAdapter'] }))
}
function safeRelative(value: string) {
  const normalized = value.replace(/\\/g, '/')
  if (!normalized || /^[/]|^[a-z]:/i.test(normalized) || normalized.includes('\0') || normalized.split('/').some((p) => p === '..' || p.includes(':') || /[. ]$/.test(p) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(p))) throw new Error(t("导入包包含不安全路径"))
  return normalized
}

/** Reads native agent configuration; never launches imported commands or scripts. */
export class ResourceManager {
  private busy = false
  constructor(private data: string, private home = process.env.AWB_RESOURCE_HOME || os.homedir(),
    private files = localFiles, private paths = path) {}
  nativeTargets() {
    return nativeResourceTargets(this.home, process.env.AWB_RESOURCE_HOME ? {} : process.env, path, fs.existsSync)
  }
  targets(custom: Executor[] = []): ResourceTarget[] {
    const saved = json(readText(path.join(this.data, 'resource-targets.json')))
    return [...this.nativeTargets(), ...custom.map((item): ResourceTarget => ({ mcpPath: '', skillPath: '', format: 'standard', ...(saved[item.id] as Partial<ResourceTarget> || {}), ...item.resources, id: item.id, name: item.name }))]
  }
  saveTarget(target: ResourceTarget, custom: Executor[]) {
    if (!custom.some((item) => item.id === target.id)) throw new Error(t("仅自定义 Agent 可设置资源路径"))
    if (![target.mcpPath, target.skillPath].every((p) => !p || path.isAbsolute(p))) throw new Error(t("请选择绝对路径"))
    if (!['standard', 'codex', 'opencode'].includes(target.format)) throw new Error(t("不支持的配置格式"))
    const file = path.join(this.data, 'resource-targets.json'), before = readText(file)
    const saved = json(before)
    saved[target.id] = { mcpPath: target.mcpPath, skillPath: target.skillPath, format: target.format }
    atomicText(file, before, JSON.stringify(saved, null, 2))
  }
  private target(targets: ResourceTarget[], agent: string) {
    const target = targets.find((item) => item.id === agent)
    if (!target) throw new Error(t("Agent 不存在"))
    return target
  }
  skillRoots(target: ResourceTarget): string[] {
    const roots = [target.skillPath]
    if (!target.templateName) {
      if (['codex', 'opencode', 'pi'].includes(target.id)) roots.push(this.paths.join(this.home, '.agents', 'skills'))
      if (target.id === 'codex' && target.mcpPath) roots.push(this.paths.join(this.paths.dirname(target.mcpPath), 'skills'))
      if (target.id === 'opencode') roots.push(this.paths.join(this.home, '.claude', 'skills'))
    }
    return [...new Set(roots.filter(Boolean))]
  }
  list(targets: ResourceTarget[], kind: 'mcp' | 'skills', agent: string, page = 1, query = '', all = false): ResourcePage {
    const scan = this.scanList(targets, kind, agent, page, query, all)
    let result = scan.next()
    while (!result.done) result = scan.next()
    return result.value
  }
  /** Yield between directories so a large native Skill collection cannot block PTY input. */
  async listAsync(targets: ResourceTarget[], kind: 'mcp' | 'skills', agent: string, page = 1, query = '', all = false, signal?: AbortSignal): Promise<ResourcePage> {
    return finishDiscovery(this.scanList(targets, kind, agent, page, query, all), signal)
  }
  private *scanList(targets: ResourceTarget[], kind: 'mcp' | 'skills', agent: string, page: number, query: string, all: boolean): Generator<void, ResourcePage> {
    const target = this.target(targets, agent), items: ResourceItem[] = [], errors: string[] = []
    if (kind === 'mcp' && target.mcpPath) {
      try {
        const config = parseConfig(target, this.files.read(target.mcpPath))
        const { servers, v2 } = mcpRoot(target, config)
        for (const [name, raw] of Object.entries(object(servers))) {
          const value = object(raw)
          const description = mcpDescription(value)
          items.push({ name, description, path: target.mcpPath, transport: value.url ? String(value.type || 'http') : 'stdio', enabled: v2 ? value.disabled !== true : value.enabled !== false })
        }
        for (const [name, raw] of Object.entries(object(config.awbDisabledMcp || {}))) {
          if (Object.hasOwn(object(servers), name)) continue
          const value = object(raw)
          items.push({ name, description: mcpDescription(value), path: target.mcpPath, transport: value.url ? 'http' : 'stdio', enabled: false })
        }
      } catch (error) { errors.push(`${target.mcpPath}: ${message(error)}`) }
    } else if (kind === 'skills') {
      // Scope this snapshot to one discovery. A later refresh or
      // mutation must always read native settings again, including errors.
      let settings: ObjectValue | undefined, settingsError: unknown
      const config = () => {
        if (settingsError) throw settingsError
        if (!settings) {
          try {
            const raw = this.files.read(this.settingsFile(target))
            settings = target.skillAdapter === 'codex' ? toml(raw) : target.skillAdapter === 'omp' ? object(parseYaml(raw) || {}) : json(raw)
          } catch (error) { settingsError = error; throw error }
        }
        return settings
      }
      const enabled = (file: string, info: ReturnType<typeof skillInfo>) => this.skillEnabled(target, file, info, config)
      for (const file of this.files.skills(this.skillRoots(target), errors)) {
        yield
        if (!file) continue
        try {
          const info = skillInfo(this.files.exists(file) ? file : file + '.awb-disabled', this.files.read)
          items.push({ ...info, path: file, enabled: enabled(file, info) })
        } catch (error) { errors.push(`${file}: ${message(error)}`) }
      }
    }
    const filtered = items.filter((item) => `${item.name} ${item.description}`.toLowerCase().includes(String(query).toLowerCase())).sort((a, b) => a.name.localeCompare(b.name))
    const pages = Math.max(1, Math.ceil(filtered.length / 12)), current = Math.max(1, Math.min(Number(page) || 1, pages))
    return { items: all ? filtered : filtered.slice((current - 1) * 12, current * 12), total: filtered.length, page: current, pages, errors }
  }
  settingsFile(target: ResourceTarget) {
    if (target.skillConfigPath) return target.skillConfigPath
    if (target.skillAdapter === 'codex' || target.skillAdapter === 'opencode') return target.mcpPath
    if (target.skillAdapter === 'omp') return target.skillPath ? this.paths.join(this.paths.dirname(target.skillPath), 'config.yml') : ''
    return target.skillPath ? this.paths.join(this.paths.dirname(target.skillPath), 'settings.json') : ''
  }
  private skillEnabled(target: ResourceTarget, file: string, info: ReturnType<typeof skillInfo>, readConfig: () => ObjectValue): boolean {
    if (this.files.exists(file + '.awb-disabled') && !this.files.exists(file)) return false
    if (!target.skillAdapter || target.skillAdapter === 'portable') return true
    const settings = this.settingsFile(target)
    if (!settings) return true
    const config = readConfig(), { name } = info
    if (target.skillAdapter === 'codex') {
      const entries = (config.skills as { config?: { path?: string; name?: string; enabled?: boolean }[] } | undefined)?.config || []
      return entries.filter((item) => item.path === file || item.name === name).at(-1)?.enabled !== false
    }
    if (target.skillAdapter === 'omp') {
      const skills = object(config.skills || {}), include = (skills.includeSkills || []) as string[]
      return info.enabled && skills.enabled !== false && !((config.disabledExtensions || []) as string[]).includes(`skill:${name}`) &&
        !((skills.ignoredSkills || []) as string[]).some((pattern) => wildcardMatches(pattern, name)) && (!include.length || include.some((pattern) => wildcardMatches(pattern, name)))
    }
    if (target.skillAdapter === 'claude') return object(config.skillOverrides || {})[name] !== 'off'
    if (target.skillAdapter === 'opencode') {
      const permission = object(config.permission || {}).skill
      let enabled = typeof permission === 'string' ? permission !== 'deny' : true
      for (const [pattern, policy] of Object.entries(typeof permission === 'string' ? {} : object(permission || {}))) {
        if (wildcardMatches(pattern, name)) enabled = policy !== 'deny'
      }
      if (config.permissions !== undefined && !Array.isArray(config.permissions)) throw new Error(t("OpenCode V2 permissions 必须是数组"))
      for (const raw of config.permissions as unknown[] || []) {
        const rule = object(raw)
        if (typeof rule.action === 'string' && typeof rule.resource === 'string' && wildcardMatches(rule.action, 'skill') && wildcardMatches(rule.resource, name)) enabled = rule.effect !== 'deny'
      }
      return enabled
    }
    if (target.skillAdapter === 'pi') return !(config.skills as unknown[] || []).includes('-' + file)
    return true
  }
  private listed(targets: ResourceTarget[], kind: 'mcp' | 'skills', agent: string, item: ResourceItem) {
    const found = this.list(targets, kind, agent, 1, '', true).items.find((entry) => entry.name === item.name && entry.path === item.path)
    if (!found) throw new Error(t("资源已改变或不属于当前 Agent，请刷新后重试"))
    return found
  }
  skillDirectory(targets: ResourceTarget[], agent: string, raw: ResourceItem, removing = false): string {
    const item = this.listed(targets, 'skills', agent, raw), target = this.target(targets, agent)
    const folder = path.dirname(item.path), real = fs.realpathSync(folder)
    const roots = this.skillRoots(target).filter((root) => fs.existsSync(root))
    if (!roots.some((root) => { const rel = path.relative(path.resolve(root), folder); return !rel.startsWith('..') && !path.isAbsolute(rel) })) throw new Error(t("Skill 路径不属于当前 Agent"))
    if (!removing) return folder
    const inside = roots.some((root) => {
      const relative = path.relative(fs.realpathSync(root), real)
      return !!relative && !relative.startsWith('..') && !path.isAbsolute(relative)
    })
    if (!inside) throw new Error(t("Skill 目录超出 Agent 资源范围，不能执行此操作"))
    const root = roots.find((root) => { const rel = path.relative(path.resolve(root), folder); return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel) })
    if (!root) throw new Error(t("不能删除整个 Skill 发现目录"))
    for (let current = folder; path.relative(path.resolve(root), current); current = path.dirname(current)) {
      if (fs.lstatSync(current).isSymbolicLink()) throw new Error(t("不能删除通过符号链接发现的 Skill，请在资源管理器中管理该链接"))
    }
    return folder
  }
  private patchJson(file: string, keys: (string | number)[], value: unknown) {
    const before = this.files.read(file), bom = before.startsWith('\ufeff') ? '\ufeff' : ''
    json(before)
    const source = before.replace(/^\ufeff/, '') || '{}'
    const next = bom + applyEdits(source, modify(source, keys, value, { formattingOptions: { insertSpaces: true, tabSize: 2, eol: before.includes('\r\n') ? '\r\n' : '\n' } }))
    json(next); this.files.write(file, before, next)
  }
  toggle(targets: ResourceTarget[], kind: 'mcp' | 'skills', agent: string, raw: ResourceItem, enabled: boolean) {
    const item = this.listed(targets, kind, agent, raw), target = this.target(targets, agent)
    if (typeof enabled !== 'boolean') throw new Error(t("无效的开关状态"))
    if (kind === 'mcp') {
      const before = this.files.read(target.mcpPath), config = parseConfig(target, before)
      if (target.format === 'codex') { this.files.write(target.mcpPath, before, setTomlValue(before, ['mcp_servers', item.name, 'enabled'], enabled)); return }
      const { keys, v2 } = mcpRoot(target, config), key = keys[0]
      if (target.id === 'claude' || (target.format === 'standard' && target.id !== 'pi' && target.id !== 'omp')) {
        // Claude has project-scoped toggles. For a user-level switch, park the
        // entry outside mcpServers so every new project stops discovering it.
        const active = object(config[key] || {}), parked = object(config.awbDisabledMcp || {})
        if (enabled && Object.hasOwn(active, item.name)) throw new Error(t("已有同名 MCP，未覆盖当前配置"))
        if (!enabled && Object.hasOwn(parked, item.name)) throw new Error(t("已有同名停用配置，未覆盖原配置"))
        const source = enabled ? parked[item.name] : active[item.name]
        if (!source) throw new Error(t("MCP 配置已改变"))
        const bom = before.startsWith('\ufeff') ? '\ufeff' : ''
        let next = before.replace(/^\ufeff/, '') || '{}'
        for (const [keys, value] of [[[enabled ? key : 'awbDisabledMcp', item.name], source], [[enabled ? 'awbDisabledMcp' : key, item.name], undefined]] as [(string | number)[], unknown][]) next = applyEdits(next, modify(next, keys, value, { formattingOptions: { insertSpaces: true, tabSize: 2 } }))
        this.files.write(target.mcpPath, before, bom + next)
      } else this.patchJson(target.mcpPath, [...keys, item.name, v2 ? 'disabled' : 'enabled'], v2 ? !enabled : enabled)
    } else {
      const settings = this.settingsFile(target)
      if (target.skillAdapter && target.skillAdapter !== 'portable' && !settings) throw new Error(t("请先在执行器高级属性中设置 Skill 配置文件或 MCP 配置文件"))
      if (target.skillAdapter === 'codex') {
        const before = this.files.read(settings), config = toml(before)
        const entries = (config.skills as { config?: { path?: string; enabled?: boolean }[] } | undefined)?.config || []
        const index = entries.reduce((last, entry, index) => entry.path === item.path ? index : last, -1)
        const next = index < 0 ? before + '\n' + stringifyToml({ skills: { config: [{ path: item.path, enabled }] } }) : setTomlValue(before, ['skills', 'config', index, 'enabled'], enabled)
        toml(next); this.files.write(settings, before, next)
      } else if (target.skillAdapter === 'claude') this.patchJson(settings, ['skillOverrides', item.name], enabled ? 'on' : 'off')
      else if (target.skillAdapter === 'opencode') {
        const config = json(this.files.read(settings))
        if (opencodeV2(config)) {
          if (config.permissions !== undefined && !Array.isArray(config.permissions)) throw new Error(t("OpenCode V2 permissions 必须是数组"))
          const rules = (config.permissions || []) as ObjectValue[], last = rules.at(-1)
          if (last?.action === 'skill' && last.resource === item.name) this.patchJson(settings, ['permissions', rules.length - 1, 'effect'], enabled ? 'allow' : 'deny')
          else this.patchJson(settings, ['permissions', rules.length], { action: 'skill', resource: item.name, effect: enabled ? 'allow' : 'deny' })
        } else {
          const skill = object(config.permission || {}).skill
          if (typeof skill === 'string') this.patchJson(settings, ['permission', 'skill'], { '*': skill, [item.name]: enabled ? 'allow' : 'deny' })
          else this.patchJson(settings, ['permission', 'skill', item.name], enabled ? 'allow' : 'deny')
        }
      }
      else if (target.skillAdapter === 'omp') {
        const before = this.files.read(settings), document = parseDocument(before || '{}')
        if (document.errors.length) throw new Error(t("Oh My Pi YAML 配置存在语法错误"))
        if (enabled) {
          const config = object(document.toJS() || {}), skills = object(config.skills || {}), include = (skills.includeSkills || []) as string[]
          if (!skillInfo(item.path, this.files.read).enabled || skills.enabled === false || ((skills.ignoredSkills || []) as string[]).some((pattern) => wildcardMatches(pattern, item.name)) || (include.length && !include.some((pattern) => wildcardMatches(pattern, item.name)))) throw new Error(t("此 Skill 受 Oh My Pi 全局筛选或 SKILL.md 停用限制，请先修改对应设置"))
        }
        const entries = ((document.toJS()?.disabledExtensions || []) as string[]).filter((entry) => entry !== `skill:${item.name}`)
        if (!enabled) entries.push(`skill:${item.name}`)
        document.set('disabledExtensions', entries)
        this.files.write(settings, before, document.toString())
      }
      else if (target.skillAdapter === 'pi') {
        const config = json(this.files.read(settings)), entries = (config.skills as unknown[] || []).filter((entry) => entry !== '-' + item.path)
        if (!enabled) entries.push('-' + item.path)
        this.patchJson(settings, ['skills'], entries)
      } else {
        const source = item.path + (enabled ? '.awb-disabled' : ''), dest = item.path + (enabled ? '' : '.awb-disabled')
        if (this.files.exists(dest)) throw new Error(t("目标文件已存在，未覆盖"))
        this.files.renameSkill(target.skillPath, source, dest)
      }
    }
  }
  detail(targets: ResourceTarget[], kind: 'mcp' | 'skills', agent: string, raw: ResourceItem): ResourceDetail {
    const item = this.listed(targets, kind, agent, raw), target = this.target(targets, agent)
    if (kind === 'skills') return { ...item, content: this.files.read(this.files.exists(item.path) ? item.path : item.path + '.awb-disabled') }
    const config = parseConfig(target, this.files.read(target.mcpPath)), { servers } = mcpRoot(target, config)
    const value = object(servers[item.name] || object(config.awbDisabledMcp || {})[item.name])
    const clean = { ...value }
    for (const field of ['env', 'environment', 'headers', 'http_headers']) if (clean[field]) clean[field] = Object.fromEntries(Object.keys(object(clean[field])).map((key) => [key, '********']))
    for (const field of Object.keys(clean)) if (/token|password|secret/i.test(field)) clean[field] = '********'
    if (typeof clean.url === 'string') { const url = new URL(clean.url); url.username = ''; url.password = ''; url.search = ''; url.hash = ''; clean.url = url.href }
    for (const field of ['args', 'command']) if (Array.isArray(clean[field])) { let secret = false; clean[field] = clean[field].map((arg) => { const hidden = secret; secret = /token|password|secret|api[-_]?key/i.test(String(arg)); return hidden || secret ? '********' : arg }) }
    return { ...item, content: JSON.stringify(clean, null, 2), notice: t("环境变量、请求头和认证信息已隐藏。") }
  }
  private distribute(targets: ResourceTarget[], agents: string[], run: (target: ResourceTarget) => void): ResourceResult[] {
    if (this.busy) throw new Error(t("正在分发资源，请稍候"))
    if (!Array.isArray(agents) || !agents.length) throw new Error(t("请选择至少一个 Code Agent"))
    this.busy = true
    try { return [...new Set(agents)].map((agent) => {
      try { run(this.target(targets, agent)); return { agent, ok: true } }
      catch (error) { return { agent, ok: false, error: message(error), ...(error instanceof ResourceDuplicate ? { skipped: true } : {}) } }
    }) } finally { this.busy = false }
  }
  scanMcp(source: string) {
    return readMcpImport(source).map(({ config: _config, ...item }) => item)
  }
  agentMcp(target: ResourceTarget) {
    const file = target.mcpPath
    const config = parseConfig(target, this.files.read(file)), { servers } = mcpRoot(target, config)
    const entries = Object.entries(servers).map(([name, raw]) => mcpImportEntry(name, raw, file))
    for (const [name, raw] of Object.entries(object(config.awbDisabledMcp || {}))) {
      if (!Object.hasOwn(servers, name)) entries.push(mcpImportEntry(name, raw, file, true))
    }
    return entries
  }
  private *scanAgentSkills(target: ResourceTarget): Generator<void, ResourceSourceItem[]> {
    const items: ResourceSourceItem[] = [], errors: string[] = []
    for (const file of localFiles.skills(this.skillRoots(target), errors, true)) {
      yield
      if (!file) continue
      try {
        const manifest = fs.lstatSync(file, { throwIfNoEntry: false }) ? file : file + '.awb-disabled'
        if (!fs.lstatSync(manifest).isFile()) throw new Error(t("导入文件夹包含符号链接，请先移除链接"))
        const name = path.basename(path.dirname(manifest))
        items.push({ id: JSON.stringify([manifest, fs.realpathSync.native(manifest)]), name, path: manifest })
      } catch (error) { items.push({ id: file, name: path.basename(path.dirname(file)), path: file, error: message(error) }) }
    }
    for (const error of errors) items.push({ id: error, name: target.name, path: '', error })
    return items.sort((a, b) => a.name.localeCompare(b.name))
  }
  agentSkills(target: ResourceTarget) {
    return finishDiscovery(this.scanAgentSkills(target))
  }
  importMcpConfig(targets: ResourceTarget[], source: string, agents: string[], ids: string[]): ResourceResult[] {
    const entries = readMcpImport(source)
    if (!Array.isArray(ids) || !ids.length || ids.some((id) => !entries.some((entry) => entry.id === id))) throw new Error(t("请选择扫描结果中的 MCP"))
    return entries.filter((entry) => ids.includes(entry.id)).flatMap<ResourceResult>((entry) => {
      if (!entry.config || entry.error) return agents.map((agent) => ({ agent, name: entry.name, id: entry.id, ok: false, error: entry.error || t("无效配置") }))
      return this.addMcp(targets, entry.name, entry.config, agents, entry.enabled).map((result) => ({ ...result, name: entry.name, id: entry.id }))
    })
  }
  addMcp(targets: ResourceTarget[], name: string, raw: ObjectValue, agents: string[], enabled = true): ResourceResult[] {
    if (!/^[a-zA-Z0-9_-]{1,64}$/.test(name)) throw new Error(t("MCP 名称只能包含字母、数字、下划线、连字符，最多 64 字符"))
    const config = object(raw)
    const remote = typeof config.url === 'string'
    if (remote) {
      const url = new URL(config.url as string)
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error(t("请使用不含账号密码的 HTTP / HTTPS URL"))
      if (config.command !== undefined || (config.type && config.type !== 'http')) throw new Error(t("HTTP MCP 请仅配置 url，type 使用 http"))
      if (config.args !== undefined || config.env !== undefined) throw new Error(t("HTTP MCP 使用 headers；args、env 仅用于 stdio"))
    } else if (typeof config.command !== 'string' || !config.command.trim() || config.command.includes('\0')) throw new Error(t("stdio MCP 需要 command"))
    if (!remote && (config.headers !== undefined || (config.type && config.type !== 'stdio'))) throw new Error(t("stdio MCP 使用 command、args、env；不支持 headers 或其他 type"))
    if (config.args !== undefined && (!Array.isArray(config.args) || !config.args.every((item) => typeof item === 'string'))) throw new Error(t("args 必须是字符串数组"))
    for (const key of ['env', 'headers']) if (config[key] !== undefined && Object.values(object(config[key])).some((v) => typeof v !== 'string')) throw new Error(t("{{0}} 必须是字符串键值对象", key))
    const allowed = new Set(['type', 'command', 'args', 'env', 'url', 'headers'])
    if (Object.keys(config).some((key) => !allowed.has(key))) throw new Error(t("支持的字段为 type、command、args、env、url、headers"))
    return this.distribute(targets, agents, (target) => {
      if (!target.mcpPath) throw new Error(t("请先设置这个 Agent 的 MCP 配置路径"))
      const before = this.files.read(target.mcpPath), parsed = parseConfig(target, before)
      const { keys: activeKeys, servers, v2 } = mcpRoot(target, parsed)
      const parked = !enabled && target.format === 'standard' && target.id !== 'pi' && target.id !== 'omp'
      const keys = parked ? ['awbDisabledMcp'] : activeKeys
      if (Object.hasOwn(servers, name) || Object.hasOwn(object(parsed.awbDisabledMcp || {}), name)) throw new ResourceDuplicate(t("已存在同名 MCP，保留原配置"))
      let value: ObjectValue
      if (target.format === 'codex') value = { ...(remote ? { url: config.url, ...(config.headers ? { http_headers: config.headers } : {}) } : { command: config.command, args: config.args || [], ...(config.env ? { env: config.env } : {}) }), ...(!enabled ? { enabled: false } : {}) }
      else if (target.format === 'opencode') value = { ...(remote ? { type: 'remote', url: config.url, ...(config.headers ? { headers: config.headers } : {}) } : { type: 'local', command: [config.command, ...(config.args as string[] || [])], ...(config.env ? { environment: config.env } : {}) }), ...(v2 ? { disabled: !enabled } : { enabled }) }
      else value = remote ? { type: 'http', url: config.url, ...(config.headers ? { headers: config.headers } : {}) } : { command: config.command, args: config.args || [], ...(config.env ? { env: config.env } : {}) }
      if (!enabled && !parked && target.format === 'standard') value.enabled = false
      let next: string
      if (target.format === 'codex') {
        // Append a new table to preserve comments, ordering and unrelated settings.
        next = before + '\n' + stringifyToml({ mcp_servers: { [name]: value } })
        toml(next)
      } else {
        const bom = before.startsWith('\ufeff') ? '\ufeff' : ''
        const source = before.replace(/^\ufeff/, '') || '{}'
        next = bom + applyEdits(source, modify(source, [...keys, name], value, { formattingOptions: { insertSpaces: true, tabSize: 2, eol: before.includes('\r\n') ? '\r\n' : '\n' } }))
        json(next)
      }
      this.files.write(target.mcpPath, before, next)
    })
  }
  scanSkills(source: string): ResourceSourceItem[] {
    return this.withSkills(source, (skills, rejected) => [...skills.map(({ name, description, path }) => ({ id: name, name, description, path })), ...rejected])
  }
  importSkills(targets: ResourceTarget[], source: string, agents: string[], names?: string[]): ResourceResult[] {
    return this.withSkills(source, (discovered, rejected) => {
      const skills = names ? discovered.filter((skill) => names.includes(skill.name)) : discovered
      if (!names && !skills.length && rejected[0]?.error) throw new Error(rejected[0].error)
      if (!skills.length || (names && names.some((name) => !discovered.some((skill) => skill.name === name)))) throw new Error(t("请选择扫描结果中的 Skill"))
      const results = this.distribute(targets, agents, (target) => {
        if (!target.skillPath) throw new Error(t("请先设置这个 Agent 的 Skill 目录"))
        fs.mkdirSync(target.skillPath, { recursive: true })
        const root = fs.realpathSync(target.skillPath)
        for (const skill of skills) if (fs.existsSync(path.join(root, skill.name))) throw new Error(t("已存在 {{0}}，保留原文件", skill.name))
        const prepared: { temp: string; dest: string }[] = [], installed: string[] = []
        try {
          for (const skill of skills) {
            const temp = path.join(root, `.awb-${randomUUID()}`), dest = path.join(root, skill.name)
            prepared.push({ temp, dest }); fs.cpSync(skill.folder, temp, { recursive: true, errorOnExist: true, force: false })
          }
          for (const item of prepared) {
            if (fs.existsSync(item.dest)) throw new Error(t("目标目录已变化，请刷新后重试"))
            fs.renameSync(item.temp, item.dest); installed.push(item.dest)
          }
        } catch (error) { for (const dest of installed) removeInside(root, dest); throw error }
        finally { for (const { temp } of prepared) removeInside(root, temp) }
      })
      return skills.length === 1 ? results : results.flatMap((result) => skills.map((skill) => ({ ...result, name: skill.name })))
    })
  }
  async installSkill(rootPath: string, folder: string, name: string, publish: (root: string, stage: string, name: string) => Promise<unknown>) {
    fs.mkdirSync(rootPath, { recursive: true })
    const root = fs.realpathSync(rootPath), dest = path.join(root, name)
    if (fs.lstatSync(dest, { throwIfNoEntry: false })) throw new ResourceDuplicate(t("已存在 {{0}}，保留原文件", name))
    const temp = fs.mkdtempSync(path.join(root, '.awb-'))
    try {
      fs.cpSync(folder, temp, { recursive: true, errorOnExist: true, force: false })
      await publish(root, path.basename(temp), name)
    } finally { removeInside(root, temp) }
  }
  withSkills<T>(source: string, operation: (skills: SkillImport[], rejected: ResourceSourceItem[]) => T,
    options?: { restoreDisabledManifest?: boolean; transferred?: boolean }): T {
    if (!path.isAbsolute(source)) throw new Error(t("请选择 Skill 文件夹或 ZIP 压缩包"))
    if (fs.lstatSync(source).isSymbolicLink()) throw new Error(t("导入文件夹包含符号链接，请选择真实目录"))
    const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'awb-skills-'))
    let bytes = 0, count = 0
    let pending = false
    try {
      const put = (rel: string, content: Uint8Array) => {
        const safe = safeRelative(rel)
        if (++count > SKILL_PACKAGE_FILES || (bytes += content.length) > SKILL_PACKAGE_BYTES) throw new Error(t("Skill 包超过 10000 个文件或 100 MB"))
        const dest = path.join(staging, safe)
        fs.mkdirSync(path.dirname(dest), { recursive: true }); fs.writeFileSync(dest, content, { flag: 'wx' })
      }
      if (fs.statSync(source).isDirectory()) {
        const copy = (folder: string, prefix = '') => {
          for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
            const file = path.join(folder, entry.name)
            const name = options?.restoreDisabledManifest && !prefix && entry.name.toLowerCase() === 'skill.md.awb-disabled' ? 'SKILL.md' : entry.name
            const rel = prefix + name
            if (entry.isSymbolicLink()) throw new Error(t("导入文件夹包含符号链接，请先移除链接"))
            if (entry.isDirectory()) copy(file, rel + '/')
            else if (entry.isFile()) { if (fs.statSync(file).size > SKILL_PACKAGE_BYTES - bytes) throw new Error(t("Skill 包超过 100 MB")); put(rel, fs.readFileSync(file)) }
            else throw new Error(t("Skill 包包含不支持的文件类型"))
          }
        }
        copy(source)
      } else {
        if (!/\.zip$/i.test(source) || fs.statSync(source).size > (options?.transferred ? SKILL_TRANSFER_BYTES : SKILL_PACKAGE_BYTES)) throw new Error(t("请选择 100 MB 以内的 ZIP 文件"))
        let expanded = 0, entries = 0
        const files = unzipSync(fs.readFileSync(source), { filter: (entry) => {
          safeRelative(entry.name.replace(/\/$/, ''))
          if (++entries > SKILL_PACKAGE_FILES || (expanded += entry.originalSize) > SKILL_PACKAGE_BYTES) throw new Error(t("ZIP 解压后超过 10000 个文件或 100 MB"))
          return !entry.name.endsWith('/')
        } })
        for (const [rel, content] of Object.entries(files)) put(rel, content)
      }
      const entries: SkillImport[] = [], rejected: ResourceSourceItem[] = []
      const reject = (file: string, name: string, reason: string) => {
        const rel = path.relative(staging, file).split(path.sep).join('/')
        rejected.push({ id: `invalid:${rel}`, name, path: rel, error: reason })
        // A valid parent Skill may be copied recursively. Exclude rejected manifests from that copy.
        fs.unlinkSync(file)
      }
      const discover = (folder: string) => {
        const file = path.join(folder, 'SKILL.md')
        if (fs.lstatSync(file, { throwIfNoEntry: false })?.isFile()) {
          const rel = path.relative(staging, folder).split(path.sep).join('/') || '.'
          try { entries.push({ ...skillInfo(file, (manifest) => new TextDecoder('utf-8', { fatal: true }).decode(fs.readFileSync(manifest))), folder, path: rel }) }
          catch (error) { reject(file, rel === '.' ? path.basename(source) : path.basename(folder), message(error)) }
        }
        for (const entry of fs.readdirSync(folder, { withFileTypes: true })) if (entry.isDirectory()) discover(path.join(folder, entry.name))
      }
      discover(staging)
      if (!entries.length && !rejected.length) throw new Error(t("未找到包含有效 SKILL.md 的目录"))
      const counts = new Map<string, number>()
      for (const { name } of entries) counts.set(name, (counts.get(name) || 0) + 1)
      const skills = entries.filter(({ name, folder }) => {
        if (counts.get(name) === 1) return true
        reject(path.join(folder, 'SKILL.md'), name, t("导入包包含同名 Skill"))
        return false
      })
      const result = operation(skills, rejected)
      if (result instanceof Promise) {
        pending = true
        return result.finally(() => removeInside(os.tmpdir(), staging)) as T
      }
      return result
    } finally { if (!pending) removeInside(os.tmpdir(), staging) }
  }
}
