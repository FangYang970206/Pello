import { execFile } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'
import { t } from '../shared/i18n'
import { topLevelTreeEntries } from '../shared/tree-selection'
import type { Host, OsKind, TreeEntry } from '../shared/types'
import { hostPlatform, sshBatchArgs } from './platform'
import { needsSshClient, remoteCommand, runPasswordCommand } from './ssh'

const exec = promisify(execFile)

export interface Target {
  platform: OsKind
  cwd: string
  host: Host | null
}

function localTarget(cwd: string): Target {
  return { platform: hostPlatform(), cwd, host: null }
}

export async function run(target: Target, command: string, input?: string, maxBuffer = 12_000_000): Promise<string> {
  if (!target.host || target.host.id === 'local') {
    const file = target.platform === 'windows' ? 'powershell.exe' : 'bash'
    const args = target.platform === 'windows' ? ['-NoProfile', '-Command', command] : ['-lc', command]
    const { stdout } = await exec(file, args, {
      timeout: 20000,
      maxBuffer,
      windowsHide: true,
      cwd: target.platform === 'windows' ? undefined : target.cwd
    })
    return stdout
  }
  const remote =
    target.platform === 'windows'
      ? ['powershell.exe', '-NoProfile', '-Command', command]
      : ['bash', '-lc', command]
  if (needsSshClient(target.host)) return runPasswordCommand(target.host, remoteCommand(target.host, remote), input, maxBuffer)
  const args = sshBatchArgs(target.host, [remoteCommand(target.host, remote)])
  const operation = exec('ssh', args, { timeout: 20000, maxBuffer, windowsHide: true })
  if (input !== undefined) operation.child.stdin?.end(input)
  const { stdout } = await operation
  return stdout
}

export function targetFor(cwd: string, host: Host | null): Target {
  if (!host || host.id === 'local') return localTarget(cwd)
  return { platform: host.platform, cwd, host }
}

export function inside(root: string, abs: string): boolean {
  const rel = path.relative(root, abs)
  return rel === '' || (!!rel && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel))
}

export function cleanRelative(rel: string): string {
  if (rel.includes('\0') || /^[a-z]:|^[\\/]/i.test(rel) || rel.split(/[\\/]/).includes('..')) throw new Error(t("非法文件路径"))
  return rel.replace(/\\/g, '/').split('/').filter((part) => part && part !== '.').join('/')
}

export function localPath(cwd: string, rel: string): string {
  const root = fs.realpathSync.native(cwd)
  const abs = fs.realpathSync.native(path.resolve(root, cleanRelative(rel)))
  if (!inside(root, abs)) throw new Error(t("路径超出项目目录"))
  return abs
}

export function validateEntryName(name: string, platform: OsKind): void {
  if (typeof name !== 'string' || !name || name === '.' || name === '..' || /[\0/\\]/.test(name)) throw new Error(t("名称无效"))
  if (platform === 'windows' && (/[<>:"|?*]/.test(name) || [...name].some((char) => char.charCodeAt(0) < 32) || /[. ]$/.test(name) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name))) throw new Error(t("Windows 名称无效"))
}

export function checkedTreeEntries(target: Target, entries: TreeEntry[]): TreeEntry[] {
  if (!Array.isArray(entries) || !entries.length) throw new Error(t("文件选择无效"))
  return topLevelTreeEntries(entries.map((entry) => {
    if (!entry || typeof entry.path !== 'string' || typeof entry.dir !== 'boolean') throw new Error(t("文件选择无效"))
    const relative = cleanRelative(entry.path)
    if (!relative || relative !== entry.path) throw new Error(t("文件选择无效"))
    for (const name of relative.split('/')) validateEntryName(name, target.platform)
    return { path: relative, dir: entry.dir }
  }), target.platform === 'windows')
}

/** Resolve a tree path in the main process before exposing it to native actions. */
export function treePath(target: Target, rel: string): { full: string; relative: string } {
  const relative = cleanRelative(rel)
  if (target.platform === 'windows' && relative.split('/').some((part) => part.includes(':'))) throw new Error(t("非法文件路径"))
  if (!target.host || target.host.id === 'local') return { full: localPath(target.cwd, relative), relative: relative || '.' }
  const paths = target.platform === 'windows' ? path.win32 : path.posix
  const root = paths.resolve(target.cwd)
  const full = paths.resolve(root, relative)
  const within = paths.relative(root, full)
  if (within === '..' || within.startsWith(`..${paths.sep}`) || paths.isAbsolute(within)) throw new Error(t("路径超出项目目录"))
  return { full, relative: relative || '.' }
}
