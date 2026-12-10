import { randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { unzip, unzipSync, zip, type Unzipped } from 'fflate'
import { t } from '../shared/i18n'
import type { Executor, ExecutorTemplate, Host, ResourceScope, TemplateBinding, TerminalLibraryEntry } from '../shared/types'
import { validateCustomSession } from './agent-resume'
import { validateTemplateEnv } from './executor-templates'
import { mcpImportEntry } from './mcp-import'
import { validateEntryName } from './project-paths'
import { loadTerminalLibrary } from './terminal-library'
import { SKILL_PACKAGE_BYTES, SKILL_PACKAGE_FILES, SKILL_TRANSFER_BYTES } from './skill-package'

export type PackageMachine = Pick<Host, 'id' | 'name' | 'addr' | 'port' | 'user' | 'auth' | 'platform' | 'os' | 'color'>
export type ArchiveResource =
  | { id: string; name: string; kind: 'mcp'; scope: ResourceScope; enabled: boolean; config: Record<string, unknown> }
  | { id: string; name: string; kind: 'skills'; scope: ResourceScope; enabled: boolean; file: string }
export type ArchiveManifest = {
  format: 'pello-config'
  version: 1
  sources: { id: string; name: string }[]
  agents: { id: string; name: string }[]
  hosts: PackageMachine[]
  executors: Executor[]
  templates: ExecutorTemplate[]
  bindings: TemplateBinding[]
  texts: TerminalLibraryEntry[]
  resources: ArchiveResource[]
  hostPasswords?: Record<string, string>
}

const archiveLimit = 220 * 1024 * 1024
const manifestLimit = 12 * 1024 * 1024
const invalid = () => new Error(t("配置包损坏或格式不受支持"))
const tooLarge = () => new Error(t("配置包超过大小或条目数量限制"))
const decoder = new TextDecoder('utf-8', { fatal: true })

function checkSkillBundles(files: Record<string, Uint8Array>) {
  let total = 0
  for (const [name, bytes] of Object.entries(files)) {
    if (!name.startsWith('skills/')) continue
    if (bytes.length > SKILL_TRANSFER_BYTES) throw tooLarge()
    let expanded = 0, count = 0
    unzipSync(bytes, { filter: (entry) => {
      if (++count > SKILL_PACKAGE_FILES || (expanded += entry.originalSize) > SKILL_PACKAGE_BYTES ||
        (total += entry.originalSize) > archiveLimit) throw tooLarge()
      return false
    } })
  }
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid()
  return value as Record<string, unknown>
}

function text(value: unknown, max = 4096): string {
  if (typeof value !== 'string' || value.length > max || value.includes('\0')) throw invalid()
  return value
}

function label(value: unknown, max = 160): string {
  const result = text(value, max)
  if (!result.trim() || /[\p{Cc}]/u.test(result)) throw invalid()
  return result
}

function id(value: unknown): string {
  const result = label(value, 160)
  if (!/^[\w.-]+$/.test(result) || ['__proto__', 'constructor', 'prototype'].includes(result)) throw invalid()
  return result
}

function oneOf<T extends string>(value: unknown, choices: readonly T[]): T {
  if (!choices.includes(value as T)) throw invalid()
  return value as T
}

function rows<T>(value: unknown, parse: (row: unknown) => T): T[] {
  if (!Array.isArray(value) || value.length > 10000) throw invalid()
  return value.map(parse)
}

function distinct<T>(values: T[], key: (entry: T) => string): T[] {
  if (new Set(values.map(key)).size !== values.length) throw invalid()
  return values
}

const secretField = /token|secret|password|passwd|api[-_]?key|authorization|credential|private[-_]?key|cookie/i
const scrubArgs = (args: string[]) => {
  let skip = false
  return args.filter((arg) => {
    const hidden = skip
    skip = !hidden && /^--?[^= ]+$/.test(arg) && secretField.test(arg)
    return !hidden && !secretField.test(arg) && !/^(?:Bearer |-----BEGIN )/i.test(arg)
  })
}
// Arguments are stored as user-authored command text; reject a suspected credential
// as a unit so quoting and argument positions are never silently changed.
const commandText = (value: unknown) => {
  const source = text(value)
  return /(?:token|secret|password|passwd|api[-_]?key|credential|authorization|private[-_]?key)(?:\s*[=:]|\s+["'\w$])|-----BEGIN |Bearer\s/i.test(source) ? '' : source
}
const portableEnv = (value: Parameters<typeof validateTemplateEnv>[0]) =>
  validateTemplateEnv(value).filter(({ secret, k }) => !secret && !secretField.test(k))

function parseHost(value: unknown): PackageMachine {
  const raw = record(value), port = raw.port
  if (!Number.isInteger(port) || Number(port) < 1 || Number(port) > 65535) throw invalid()
  const host = { id: id(raw.id), name: label(raw.name), addr: label(raw.addr, 255), user: label(raw.user, 128),
    port: Number(port), os: text(raw.os, 160), platform: oneOf(raw.platform, ['windows', 'linux']),
    auth: oneOf(raw.auth, ['key', 'agent', 'password']), color: raw.color === undefined ? undefined : text(raw.color, 40) }
  if (host.id === 'local' || !/^[a-zA-Z0-9_.:[\]%-]+$/.test(host.addr) || host.addr.startsWith('-') ||
    /[@\s\p{Cc}]/u.test(host.user) || host.user.startsWith('-')) throw invalid()
  return host
}

function launch(raw: Record<string, unknown>) {
  return { cmd: commandText(raw.cmd), args: commandText(raw.args), shell: oneOf(raw.shell, ['pwsh', 'cmd', 'bash', 'zsh']) }
}

function session(value: unknown) {
  if (value === undefined) return
  const raw = record(value)
  const next = { startArgs: commandText(raw.startArgs), resumeArgs: commandText(raw.resumeArgs) }
  if ((raw.startArgs && !next.startArgs) || (raw.resumeArgs && !next.resumeArgs)) return
  validateCustomSession(next)
  return next
}

export function portableExecutor(input: unknown): Executor {
  const raw = record(input), start = launch(raw)
  if (!start.cmd.trim()) throw new Error(t("执行器命令包含凭证或无效"))
  return { id: id(raw.id), name: label(raw.name), ...start, letter: text(raw.letter, 20), color: text(raw.color, 40),
    env: portableEnv(raw.env as Executor['env']), session: session(raw.session),
    hosts: raw.hosts === undefined ? undefined : Object.fromEntries(Object.entries(record(raw.hosts)).map(([host, value]) => {
      const settings = launch(record(value))
      if (!settings.cmd.trim()) throw new Error(t("执行器命令包含凭证或无效"))
      return [id(host), settings]
    })) }
}

export function portableTemplate(input: unknown): ExecutorTemplate {
  const raw = record(input)
  return { id: id(raw.id), name: label(raw.name, 80), hostId: id(raw.hostId), mcpPath: text(raw.mcpPath), skillPath: text(raw.skillPath),
    format: oneOf(raw.format, ['standard', 'codex', 'opencode']), skillAdapter: raw.skillAdapter === undefined ? undefined :
      oneOf(raw.skillAdapter, ['claude', 'codex', 'opencode', 'pi', 'omp', 'portable'] as const),
    skillConfigPath: raw.skillConfigPath === undefined ? undefined : text(raw.skillConfigPath),
    env: portableEnv(raw.env as Executor['env']), session: session(raw.session) }
}

export function portableMachine(host: Host): PackageMachine {
  return parseHost(host)
}

function mcpCredential(name: string, value: string) {
  return secretField.test(name) || /access[-_]?key|client[-_]?key|signature/i.test(name) ||
    /(?:^|[-_])(?:auth|sig|session(?:[-_]?id)?|key)$/i.test(name) || /^(?:Bearer\s|Basic\s|-----BEGIN )/i.test(value.trimStart())
}

export function portableMcp(name: string, input: unknown) {
  const raw = record(input)
  const entry = mcpImportEntry(name, raw, '')
  if (!entry.config) throw new Error(entry.error || t("无效配置"))
  const { config } = entry
  if (typeof config.url === 'string') {
    const url = new URL(config.url)
    url.username = ''
    url.password = ''
    url.hash = ''
    // Retain the original encoding and ordering of ordinary query parameters.
    url.search = url.search.slice(1).split('&').filter((part) => {
      const [key, value] = new URLSearchParams(part).entries().next().value ?? ['', '']
      return !mcpCredential(key, value)
    }).join('&')
    return { url: url.href }
  }
  const command = commandText(config.command)
  if (!command.trim()) throw new Error(t("执行器命令包含凭证或无效"))
  const env = Object.entries((config.env ?? {}) as Record<string, string>).filter(([key, value]) => !mcpCredential(key, value))
  return { command, args: scrubArgs(config.args as string[]), ...(env.length ? { env: Object.fromEntries(env) } : {}) }
}

function parseManifest(value: unknown): ArchiveManifest {
  const raw = record(value)
  if (raw.format !== 'pello-config' || raw.version !== 1) throw invalid()
  const identities = (value: unknown) => distinct(rows(value, (row) => {
    const item = record(row)
    return { id: id(item.id), name: label(item.name) }
  }), (entry) => entry.id)
  const texts = loadTerminalLibrary(raw.texts, undefined)
  if (!Array.isArray(raw.texts) || raw.texts.length > 10000 || texts.length !== raw.texts.length) throw invalid()
  const textParents = new Map(texts.map(({ id, parentId }) => [id, parentId]))
  for (const id of textParents.keys()) {
    let parent = textParents.get(id)
    let depth = 0
    while (parent) {
      if (++depth > 128) throw invalid()
      parent = textParents.get(parent)
    }
  }
  const hosts = distinct(rows(raw.hosts, parseHost), (entry) => entry.id)
  const sources = identities(raw.sources), agents = identities(raw.agents)
  const bindings = distinct(rows(raw.bindings, (row) => {
    const item = record(row)
    return { hostId: id(item.hostId), executorId: id(item.executorId), templateId: id(item.templateId) }
  }), (entry) => JSON.stringify([entry.hostId, entry.executorId]))
  const resources = distinct(rows<ArchiveResource>(raw.resources, (row) => {
    const item = record(row), scope = record(item.scope)
    const base = { id: id(item.id), name: label(item.name), scope: { hostId: id(scope.hostId), executorId: id(scope.executorId) }, enabled: item.enabled }
    if (typeof base.enabled !== 'boolean') throw invalid()
    if (item.kind === 'mcp') return { ...base, enabled: base.enabled, kind: 'mcp', config: portableMcp(base.name, item.config) }
    if (item.kind !== 'skills' || item.file !== 'skills/' + base.id + '.zip') throw invalid()
    validateEntryName(base.name, 'windows')
    return { ...base, enabled: base.enabled, kind: 'skills', file: item.file }
  }), (entry) => entry.id)
  if (raw.passwords !== undefined || raw.passwordHosts !== undefined) throw invalid()
  const passwordHosts = new Set(hosts.filter((host) => host.auth === 'password').map(({ id }) => id))
  const hostPasswords = raw.hostPasswords === undefined ? undefined : Object.fromEntries(Object.entries(record(raw.hostPasswords))
    .map(([host, value]) => {
      const password = text(value, 4096)
      if (!password || !passwordHosts.has(host)) throw invalid()
      return [host, password]
    }))
  return { format: 'pello-config', version: 1, texts, sources, agents, hosts, executors: distinct(rows(raw.executors, portableExecutor), (entry) => entry.id),
    templates: distinct(rows(raw.templates, portableTemplate), (entry) => entry.id), bindings, resources, hostPasswords }
}

export async function writeConfigArchive(file: string, manifest: ArchiveManifest, files: Record<string, Uint8Array>) {
  const content = Buffer.from(JSON.stringify(manifest))
  if (content.length > manifestLimit || Object.keys(files).length >= 2048 ||
    Object.values(files).reduce((bytes, entry) => bytes + entry.length, content.length) > archiveLimit) throw tooLarge()
  checkSkillBundles(files)
  const data = await new Promise<Uint8Array>((resolve, reject) => {
    zip({ 'pello.json': [content, { level: 6 }], ...files }, { level: 0 }, (error, result) => error ? reject(error) : resolve(result))
  })
  const temporary = path.join(path.dirname(file), '.pello-' + randomUUID() + '.tmp')
  try { await fs.writeFile(temporary, data, { flag: 'wx', mode: 0o600 }); await fs.rename(temporary, file) }
  finally { await fs.unlink(temporary).catch(() => {}) }
}

export async function readConfigArchive(file: string) {
  const size = (await fs.stat(file)).size
  if (!size || size > archiveLimit + manifestLimit) throw tooLarge()
  const data = await fs.readFile(file)
  if (data.length > archiveLimit + manifestLimit) throw tooLarge()
  let entries: Unzipped
  try {
    let expanded = 0
    const seen = new Set<string>()
    entries = await new Promise<Unzipped>((resolve, reject) => {
      unzip(data, { filter: (entry) => {
        if (seen.has(entry.name) || !/^(?:pello\.json|skills\/[\w.-]+\.zip)$/.test(entry.name)) throw invalid()
        seen.add(entry.name)
        if (seen.size > 2048 || (expanded += entry.originalSize) > archiveLimit ||
          (entry.name === 'pello.json' && entry.originalSize > manifestLimit)) throw tooLarge()
        return true
      } }, (error, result) => error ? reject(error) : resolve(result))
    })
    const manifest = parseManifest(JSON.parse(decoder.decode(entries['pello.json'])))
    if (manifest.resources.filter((entry) => entry.kind === 'skills').some(({ file }) => !entries[file]) ||
      Object.keys(entries).length !== manifest.resources.filter((entry) => entry.kind === 'skills').length + 1) throw invalid()
    checkSkillBundles(entries)
    delete entries['pello.json']
    return { manifest, files: entries }
  } catch { throw invalid() }
}
