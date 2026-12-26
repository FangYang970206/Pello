import { execFile } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'
import { t } from '../shared/i18n'
import type { FileContent, FileDiff, GitFile, GitPanel, PathCheck } from '../shared/types'
import { MAX_DOCUMENT_BYTES } from '../shared/types'
import { bashQuote, isAbsPath, joinPath, psQuote } from './platform'
import { readDiffFile, readFile, writeFile } from './file-content'
import { cleanRelative, inside, run, type Target } from './project-paths'
import { removeRemoteEntry } from './project-tree'
import { remoteGitProgram, repositoryBatchProgram } from './remote-git'
import { gitIgnoredDirectories, gitUntrackedArguments, isGitIgnoredDirectory } from './git-status-rules'

const exec = promisify(execFile)

function gitBin(target: Target, args: string[]): string {
  if (target.platform === 'linux') return ['python3', '-c', remoteGitProgram(), target.cwd, ...args].map(bashQuote).join(' ')
  const quoted = args.map((a) => (target.platform === 'windows' ? psQuote(a) : bashQuote(a))).join(' ')
  const cwd = target.platform === 'windows' ? psQuote(target.cwd) : bashQuote(target.cwd)
  return `${target.platform === 'windows' ? '[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); ' : ''}git --no-optional-locks -C ${cwd} -c core.quotepath=false -c diff.autoRefreshIndex=false ${quoted}`
}

async function git(target: Target, args: string[]): Promise<string> {
  if (!target.host || target.host.id === 'local') {
    const { stdout } = await exec('git', ['--no-optional-locks', '-C', target.cwd, '-c', 'core.quotepath=false', '-c', 'diff.autoRefreshIndex=false', ...args], { timeout: 20000, maxBuffer: 12_000_000, windowsHide: true })
    return stdout
  }
  return run(target, gitBin(target, args))
}

function parseBranch(status: string): string {
  const line = status.split(/\r?\n|\0/).find((l) => l.startsWith('## '))
  if (!line) return ''
  const body = line.slice(3)
  if (body.startsWith('No commits yet on ')) return body.slice('No commits yet on '.length).split('...')[0]
  if (body.startsWith('HEAD (no branch)')) return 'HEAD'
  return body.split('...')[0].trim()
}

type StatusEntry = { path: string; st: GitFile['st']; untracked: boolean; previousPath?: string; stagedAddition?: boolean }

function parseStatus(text: string): { branch: string; files: StatusEntry[] } {
  const files: StatusEntry[] = []
  const nul = text.includes('\0'), entries = nul ? text.split('\0') : text.split(/\r?\n/)
  for (let index = 0; index < entries.length; index++) {
    const line = entries[index]
    if (!line || line.startsWith('## ')) continue
    if (line.length < 4) continue
    const xy = line.slice(0, 2)
    let file = line.slice(3)
    let previousPath: string | undefined
    if (nul && /[RC]/.test(xy)) {
      const oldPath = entries[++index] // In -z format the new name comes first.
      if (xy.includes('R')) previousPath = oldPath
    }
    if (!nul) { const arrow = file.indexOf(' -> '); if (arrow !== -1) file = file.slice(arrow + 4) }
    if (xy === '??') files.push({ path: file, st: 'A', untracked: true })
    else if (xy.includes('D')) files.push({ path: file, st: 'D', untracked: false, stagedAddition: xy[0] === 'A' })
    else if (xy.includes('A')) files.push({ path: file, st: 'A', untracked: false })
    else files.push({ path: file, st: 'M', untracked: false, previousPath })
  }
  return { branch: parseBranch(text), files }
}

function parseNumstat(text: string): Map<string, [number, number]> {
  const map = new Map<string, [number, number]>()
  const nul = text.includes('\0'), entries = nul ? text.split('\0') : text.split(/\r?\n/)
  for (let index = 0; index < entries.length; index++) {
    const m = /^(\d+|-)\t(\d+|-)\t([\s\S]*)$/.exec(entries[index])
    if (!m) continue
    const add = m[1] === '-' ? 0 : Number(m[1])
    const del = m[2] === '-' ? 0 : Number(m[2])
    let name = m[3]
    if (nul && !name) { index++; name = entries[++index] }
    if (name) map.set(name, [add, del])
  }
  return map
}

const lineCounts = new Map<string, { stamp: string; lines: number }>()
async function countLines(target: Target, rel: string, resolvedRoot?: string): Promise<number> {
  try {
    if (!target.host || target.host.id === 'local') {
      const root = resolvedRoot ?? await fs.promises.realpath(target.cwd)
      const candidate = path.resolve(root, cleanRelative(rel))
      const abs = await fs.promises.realpath(candidate)
      if (!inside(root, abs)) return 0
      const stat = await fs.promises.lstat(candidate)
      if (!stat.isFile()) return 0
      const stamp = `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`
      const cached = lineCounts.get(abs)
      if (cached?.stamp === stamp) return cached.lines
      let n = 0, last = -1
      const chunks = stat.size <= 2_000_000 ? [await fs.promises.readFile(abs)] : fs.createReadStream(abs)
      for await (const chunk of chunks) {
        const bytes = chunk as Buffer
        if (bytes.includes(0)) return 0
        for (let index = bytes.indexOf(10); index !== -1; index = bytes.indexOf(10, index + 1)) n++
        last = bytes[bytes.length - 1]
      }
      const lines = n + Number(last !== -1 && last !== 10)
      if (lineCounts.size >= 10000) lineCounts.delete(lineCounts.keys().next().value!)
      lineCounts.set(abs, { stamp, lines })
      return lines
    }
    const abs = joinPath(target.platform, target.cwd, rel)
    const q = target.platform === 'windows' ? psQuote(abs) : bashQuote(abs)
    const cmd = target.platform === 'windows' ? `(Get-Content -LiteralPath ${q} | Measure-Object -Line).Lines` : `wc -l < ${q}`
    const out = await run(target, cmd)
    return Number(String(out).trim()) || 0
  } catch {
    return 0
  }
}

async function singleGitStatus(target: Target): Promise<GitPanel & { flags: Record<string, boolean> }> {
  let snapshot: [string, string, string]
  try {
    snapshot = await Promise.all([
      git(target, ['status', '--porcelain=v1', '-z', '-uno', '-b', '--', '.']),
      git(target, gitUntrackedArguments),
      git(target, ['rev-parse', '--show-prefix'])
    ])
  } catch (error) {
    if (!String((error as { stderr?: string }).stderr).includes('not a git repository')) throw error
    return { isRepo: false, branch: '', files: [], flags: {} }
  }
  const [status, untrackedNames, repositoryPrefix] = snapshot
  if (!status.trim() && !(await isRepo(target))) return { isRepo: false, branch: '', files: [], flags: {} }
  const parsed = parseStatus(status)
  const prefix = repositoryPrefix.replace(/\r?\n$/, '')
  if (prefix) parsed.files = parsed.files.filter((file) => file.path.startsWith(prefix)).map((file) => ({ ...file, path: file.path.slice(prefix.length) }))
  let nums = new Map<string, [number, number]>()
  if (parsed.files.length) {
    try {
      nums = parseNumstat(await git(target, ['diff', '--relative', '--numstat', '-z', 'HEAD', '--', '.']))
    } catch {
      try { nums = parseNumstat(await git(target, ['diff', '--relative', '--numstat', '-z', '--', '.'])) }
      catch { /* Keep reporting status when there is no readable comparison. */ }
    }
  }
  const counts = new Map<string, number>()
  const untracked = untrackedNames.split('\0').slice(0, -1)
  for (const name of untracked) counts.set(name, 0)
  // Keep one physical root for this scan. Each candidate still resolves its
  // current ancestors and checks the boundary before consulting line counts.
  const resolvedRoot = untracked.length && (!target.host || target.host.id === 'local') ? await fs.promises.realpath(target.cwd).catch(() => undefined) : undefined
  let next = 0
  await Promise.all(Array.from({ length: Math.min(8, untracked.length) }, async () => {
    while (next < untracked.length) {
      const name = untracked[next++]
      counts.set(name, await countLines(target, name, resolvedRoot))
    }
  }))
  return statusPanel(parsed, nums, counts)
}

function statusPanel(parsed: ReturnType<typeof parseStatus>, nums: ReturnType<typeof parseNumstat>, counts: Map<string, number>) {
  const flags: Record<string, boolean> = {}
  const files: GitFile[] = []
  for (const f of parsed.files) {
    flags[f.path] = false
    const [add, del] = nums.get(f.path) ?? [0, 0]
    files.push({ path: f.path, st: f.st, add, del })
  }
  for (const [name, add] of counts) {
    // A staged deletion followed by a new file at the same path remains a tracked change.
    if (flags[name] === false) continue
    flags[name] = true
    files.push({ path: name, st: 'A', add, del: 0 })
  }
  return { isRepo: true, branch: parsed.branch, files, flags }
}

type Discovery = { roots: string[]; errors: string[] }
const discoveries = new Map<string, { at: number; value: Promise<Discovery> }>()
const statusRequests = new Map<string, Promise<GitPanel & { flags: Record<string, boolean> }>>()
const targetKey = (target: Target) => `${target.host?.id || 'local'}:${JSON.stringify(target.host?.terminalRoute || [])}:${target.platform}:${target.cwd}`

type Snapshot = [string, string, Record<string, number>]
type Batch = [string, string[], string[], (Snapshot | null)[]]
const remoteRoots = new Map<string, { at: number; roots: string[]; errors: string[] }>()

async function remoteRepositories(target: Target, rescan: boolean) {
  const key = targetKey(target)
  const cached = remoteRoots.get(key)
  const reuse = !rescan && cached && Date.now() - cached.at < 30000
  const input = JSON.stringify([target.cwd, gitIgnoredDirectories, gitUntrackedArguments, reuse ? [cached.roots, cached.errors] : null])
  const batch: Batch | null = JSON.parse(await run(target, 'python3 -c ' + bashQuote(repositoryBatchProgram()), input))
  if (!batch) { remoteRoots.delete(key); return null }
  const [base, roots, failures, snapshots] = batch
  if (!reuse) {
    if (remoteRoots.size >= 64) remoteRoots.delete(remoteRoots.keys().next().value!)
    remoteRoots.set(key, { at: Date.now(), roots, errors: failures })
  }
  return { base, roots, snapshots, errors: failures.map(folder => t("{{0}}：无法读取目录", folder)) }
}

async function discoverRepositories(target: Target): Promise<Discovery> {
  const key = targetKey(target), cached = discoveries.get(key)
  if (cached && Date.now() - cached.at < 30000) return cached.value
  const value = (async (): Promise<Discovery> => {
    const roots: string[] = [], errors: string[] = []
    if (!target.host || target.host.id === 'local') {
      const queue = [fs.realpathSync(target.cwd)]
      for (let index = 0; index < queue.length; index++) {
        const folder = queue[index]
        try {
          const entries = await fs.promises.readdir(folder, { withFileTypes: true })
          if (entries.some((entry) => entry.name === '.git')) { roots.push(folder); continue }
          for (const entry of entries) if (entry.isDirectory() && !entry.isSymbolicLink() && !isGitIgnoredDirectory(entry.name)) queue.push(path.join(folder, entry.name))
        } catch (error) { errors.push(t("{{0}}：{{1}}", path.relative(target.cwd, folder) || '.', (error as NodeJS.ErrnoException).code || t("无法读取"))) }
      }
    } else {
      const patterns = gitIgnoredDirectories.map(psQuote).join(',')
      const command = `$q=[Collections.Generic.Queue[string]]::new();$q.Enqueue(${psQuote(target.cwd)});$r=@();$e=@();while($q.Count){$p=$q.Dequeue();try{$d=@(Get-ChildItem -LiteralPath $p -Force -ErrorAction Stop);if($d.Name -contains '.git'){$r+=$p;continue};foreach($x in $d){if($x.PSIsContainer -and -not ($x.Attributes -band [IO.FileAttributes]::ReparsePoint) -and -not (@(${patterns}) | Where-Object { $x.Name -clike $_ })){$q.Enqueue($x.FullName)}}}catch{$e+=$p}};@{roots=@($r);errors=@($e)}|ConvertTo-Json -Compress`
      const result = JSON.parse(await run(target, command)) as Discovery
      roots.push(...result.roots); errors.push(...result.errors.map((folder) => t("{{0}}：无法读取目录", folder)))
    }
    const api = target.platform === 'windows' ? path.win32 : path.posix
    const unique = [...new Set(roots)].sort()
    return { roots: unique.filter((root) => !unique.some((parent) => parent !== root && !api.relative(parent, root).startsWith('..') && !api.isAbsolute(api.relative(parent, root)))), errors }
  })()
  discoveries.set(key, { at: Date.now(), value })
  try { return await value } catch (error) { discoveries.delete(key); throw error }
}

/** A workspace may be a repository or a directory containing independent repositories. */
export async function gitStatus(target: Target, rescan = false): Promise<GitPanel & { flags: Record<string, boolean> }> {
  const key = targetKey(target)
  const pending = statusRequests.get(key)
  if (pending) return pending
  if (rescan) discoveries.delete(key)
  const request = (async () => {
    const remoteLinux = target.platform === 'linux' && target.host && target.host.id !== 'local'
    const batch = remoteLinux ? await remoteRepositories(target, rescan) : null
    if (!batch) {
      const root = await singleGitStatus(target)
      if (root.isRepo || remoteLinux) return root
    }
    const { roots, errors } = batch ?? await discoverRepositories(target)
    const panel: GitPanel & { flags: Record<string, boolean> } = { isRepo: false, branch: '', repositories: [], errors: [...errors], files: [], flags: {} }
    const api = target.platform === 'windows' ? path.win32 : path.posix
    const snapshots = batch?.snapshots
    // Bound native Git processes while allowing large workspaces to remain responsive.
    let next = 0
    await Promise.all(Array.from({ length: Math.min(4, roots.length) }, async () => {
      while (next < roots.length) {
        const index = next++, cwd = roots[index], prefix = api.relative(batch?.base ?? target.cwd, cwd).replace(/\\/g, '/')
        let repo: Awaited<ReturnType<typeof singleGitStatus>>
        try {
          const snapshot = snapshots?.[index]
          if (snapshots && !snapshot) { panel.errors!.push(t("{{0}}：无法读取 Git 状态", prefix)); continue }
          repo = snapshot ? statusPanel(parseStatus(snapshot[0]), parseNumstat(snapshot[1]), new Map(Object.entries(snapshot[2])))
            : await singleGitStatus({ ...target, cwd })
        }
        catch { panel.errors!.push(t("{{0}}：无法读取 Git 状态", prefix)); continue }
        if (!repo.isRepo) { panel.errors!.push(t("{{0}}：无法读取 Git 状态", prefix)); continue }
        panel.repositories!.push({ path: prefix, branch: repo.branch, count: repo.files.length })
        for (const file of repo.files) {
          const rel = `${prefix}/${file.path}`
          panel.files.push({ ...file, path: rel, repository: prefix }); panel.flags[rel] = !!repo.flags[file.path]
        }
      }
    }))
    panel.repositories!.sort((a, b) => a.path.localeCompare(b.path))
    panel.files.sort((a, b) => a.path.localeCompare(b.path))
    return panel
  })()
  statusRequests.set(key, request)
  try { return await request } finally { statusRequests.delete(key) }
}

async function owningRepository(target: Target, rel: string): Promise<{ target: Target; relative: string }> {
  rel = cleanRelative(rel)
  const api = target.platform === 'windows' ? path.win32 : path.posix
  const absolute = api.resolve(target.cwd, rel)
  let parent = api.dirname(absolute)
  while (true) {
    if (!target.host || target.host.id === 'local') {
      if (fs.existsSync(parent) && !inside(fs.realpathSync(target.cwd), fs.realpathSync(parent))) throw new Error(t("路径超出项目目录"))
    }
    try {
      const root = (await git({ ...target, cwd: parent }, ['rev-parse', '--show-toplevel'])).trim()
      const relative = api.relative(root, absolute).replace(/\\/g, '/')
      if (!relative || relative === '..' || relative.startsWith('../') || api.isAbsolute(relative)) throw new Error(t("路径超出 Git 仓库"))
      return { target: { ...target, cwd: root }, relative }
    } catch (error) {
      if (parent === target.cwd || api.relative(target.cwd, parent).startsWith('..')) throw error
      parent = api.dirname(parent)
    }
  }
}

async function isRepo(target: Target): Promise<boolean> {
  try {
    const out = (await git(target, ['rev-parse', '--is-inside-work-tree'])).trim()
    return out === 'true'
  } catch {
    return false
  }
}

async function showHead(target: Target, rel: string): Promise<string | null> {
  const object = `HEAD:${rel}`
  let size: string
  try {
    size = await git(target, ['cat-file', '-s', object])
  } catch {
    // A staged addition (including an unborn branch) has no HEAD blob.
    return ''
  }
  // Check before transfer: a large deleted file can exceed the Git output
  // buffer even when there is no worktree file left to check.
  if (Number(size) > MAX_DOCUMENT_BYTES) return null
  const text = await git(target, ['show', object])
  return Buffer.byteLength(text) > MAX_DOCUMENT_BYTES ? null : text
}

export async function gitDiff(target: Target, rel: string, untracked: boolean): Promise<FileDiff> {
  rel = cleanRelative(rel)
  const owner = await owningRepository(target, rel)
  const st: GitFile['st'] = untracked ? 'A' : 'M'
  const work = await readDiffFile(target, rel)
  const fileSt = work.missing && !untracked ? 'D' : st
  const before = untracked || work.binary || work.tooBig ? '' : await showHead(owner.target, owner.relative)
  if (work.tooBig || before === null) {
    return { path: rel, st: fileSt, before: '', after: '', binary: false, tooBig: true }
  }
  if (work.binary || before.slice(0, 8000).includes('\0')) {
    return { path: rel, st: fileSt, before: '', after: '', binary: true, tooBig: false }
  }
  return { path: rel, st: fileSt, before, after: work.missing ? '' : work.text, binary: false, tooBig: false }
}

export async function gitDiscard(target: Target, rel: string, untracked: boolean): Promise<void> {
  const owner = await owningRepository(target, rel)
  const literal = ['--literal-pathspecs']
  const paths = [owner.relative]
  const status = await git(owner.target, [...literal, 'status', '--porcelain=v1', '-z', '-uall', '-b', '--no-renames', '--', ...paths])
  const entry = parseStatus(status).files.find((file) => file.path === owner.relative)
  if (!entry || entry.untracked !== untracked) throw new Error(t("Git 状态已更改，请刷新后重试"))
  if (untracked) {
    if (!target.host || target.host.id === 'local') {
      const root = fs.realpathSync.native(target.cwd)
      const absolute = path.resolve(root, cleanRelative(rel))
      if (!inside(root, fs.realpathSync.native(path.dirname(absolute)))) throw new Error(t("路径超出项目目录"))
      await fs.promises.unlink(absolute)
    } else await removeRemoteEntry(target, rel, false)
    return
  }
  if (entry.st === 'A' || entry.stagedAddition) {
    if (/^## (No commits yet on |Initial commit on )/.test(status)) {
      await git(owner.target, [...literal, 'rm', '-f', '--', ...paths])
      return
    }
    const renamed = parseStatus(await git(owner.target, ['status', '--porcelain=v1', '-z', '-uno', '--renames'])).files.find((file) => file.path === owner.relative)
    if (renamed?.previousPath) {
      const api = target.platform === 'windows' ? path.win32 : path.posix
      const original = api.relative(target.cwd, api.resolve(owner.target.cwd, renamed.previousPath))
      if (original === '..' || original.startsWith(`..${api.sep}`) || api.isAbsolute(original)) throw new Error(t("路径超出项目目录"))
      paths.push(renamed.previousPath)
    }
  }
  await git(owner.target, [...literal, 'restore', '--source=HEAD', '--worktree', '--staged', '--', ...paths])
}

export async function prepareGitIgnore(target: Target, entry: string, directory: boolean, repository: string) {
  const relativePath = cleanRelative(entry), repo = cleanRelative(repository)
  if (!relativePath || /[\r\n]/.test(relativePath) || (repo && !relativePath.startsWith(`${repo}/`))) throw new Error(t("无法将此路径加入 .gitignore"))
  const owner = await owningRepository(target, relativePath)
  const api = target.platform === 'windows' ? path.win32 : path.posix
  const scope = api.relative(owner.target.cwd, api.resolve(target.cwd, repo))
  // When the workspace starts below the repository root, keep the rule inside the workspace.
  if ((repo && scope) || scope === '..' || scope.startsWith(`..${api.sep}`) || api.isAbsolute(scope)) throw new Error(t("路径超出 Git 仓库"))
  const relative = repo ? relativePath.slice(repo.length + 1) : relativePath
  if (relative.toLowerCase() === '.gitignore') throw new Error(t("不能忽略用于写入规则的 .gitignore"))
  const pattern = '/' + relative.replace(/[\\*?[\]]/g, '\\$&') + (directory ? '/' : '')
  return { path: repo ? `${repo}/.gitignore` : '.gitignore', pattern, owner, directory }
}

export async function applyGitIgnore(target: Target, rule: Awaited<ReturnType<typeof prepareGitIgnore>>): Promise<void> {
  const { owner, directory } = rule
  const args = ['--cached', '--ignore-unmatch', ...(directory ? ['-r'] : []), '--', owner.relative]
  // Check for staged content that exists neither on disk nor in HEAD before changing the ignore file.
  await git(owner.target, ['--literal-pathspecs', 'rm', '--dry-run', ...args])
  await appendGitIgnore(target, rule.path, rule.pattern)
  try {
    await git(owner.target, ['check-ignore', '--no-index', '--quiet', '--', './' + owner.relative + (directory ? '/' : '')])
  } catch (error) {
    throw new Error(t("已写入 .gitignore，但 Git 未应用此规则。请检查更靠近该路径的忽略规则。"), { cause: error })
  }
  try {
    await git(owner.target, ['--literal-pathspecs', 'rm', ...args])
  } catch (error) {
    const detail = (error as { stderr?: string }).stderr?.trim()
    throw new Error(t("已写入 .gitignore，但未能从索引移除，请重试。") + (detail ? ' ' + detail : ''), { cause: error })
  }
}

export async function appendGitIgnore(target: Target, rel: string, pattern: string): Promise<FileContent> {
  if (!target.host || target.host.id === 'local') {
    const abs = path.resolve(fs.realpathSync.native(target.cwd), rel)
    if (fs.lstatSync(abs, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error(t("不支持链接目录"))
  }
  const current = await readFile(target, rel)
  if (current.binary || current.tooBig) throw new Error(t("无法编辑 .gitignore，请确认它是可编辑的 UTF-8 文本"))
  const text = current.text
  const existing = text.replace(/^\uFEFF/, '')
  const lines = existing.split(/\r?\n/)
  const lastRule = lines.lastIndexOf(pattern)
  if (lastRule >= 0 && !lines.slice(lastRule + 1).some((line) => line.startsWith('!'))) return current
  const eol = text.includes('\r\n') ? '\r\n' : '\n'
  return writeFile(target, rel, text + (existing && !existing.endsWith('\n') ? eol : '') + pattern + eol, current.version)
}

export async function checkPath(target: Target, input: string): Promise<PathCheck> {
  const value = input.trim()
  if (!value) return { kind: 'empty' }
  if (!isAbsPath(value, target.platform)) return { kind: 'invalid' }
  target = { ...target, cwd: value }
  let exists: boolean
  try {
    if (!target.host || target.host.id === 'local') {
      exists = fs.existsSync(value) && fs.statSync(value).isDirectory()
    } else {
      const q = target.platform === 'windows' ? psQuote(value) : bashQuote(value)
      const cmd = target.platform === 'windows' ? `if (Test-Path -LiteralPath ${q} -PathType Container) { 'yes' }` : `if [ -d ${q} ]; then echo yes; fi`
      exists = (await run(target, cmd)).trim() === 'yes'
    }
  } catch (err) {
    return { kind: 'error', detail: err instanceof Error ? err.message : String(err) }
  }
  if (!exists) return { kind: 'missing' }
  const repo = await isRepo(target)
  if (!repo) return { kind: 'plain' }
  let branch: string
  try {
    branch = (await git(target, ['rev-parse', '--abbrev-ref', 'HEAD'])).trim()
  } catch {
    branch = ''
  }
  return { kind: 'git', branch }
}

/** Git's index avoids re-reading every directory for each filename keystroke.
 * No gitignore rules are applied: Pello's editable ignore list owns this search.
 * Results are candidates only; callers still verify current file type/boundary.
 */
export async function localFileNameCandidates(target: Target, query: string, ignored: Set<string>, signal: AbortSignal): Promise<string[] | null> {
  if (target.host && target.host.id !== 'local') return null
  try {
    const exclusions = ['**/.*/**', ...[...ignored].map((name) => `**/${name.replace(/[\\*?[\]]/g, '\\$&')}/**`)]
    const options = { timeout: 20000, maxBuffer: 12_000_000, windowsHide: true, signal }
    // Read only modes for the gitlink check. Avoid transferring and splitting
    // a second copy of every path, blob ID and stage on the main thread.
    const [names, modes] = await Promise.all([
      exec('git', ['-C', target.cwd, 'ls-files', '--cached', '--others', '-z', ...exclusions.map((rule) => '--exclude=' + rule), '--', '.'], options),
      exec('git', ['-C', target.cwd, 'ls-files', '--format=%(objectmode)', '-z', '--', '.'], options)
    ])
    if (names.stdout.includes('/\0') || modes.stdout.includes('160000\0')) return null
    const matches = new Set<string>()
    for (const rel of names.stdout.split('\0')) {
      if (!rel || !rel.toLocaleLowerCase().includes(query)) continue
      if (!rel.split('/').slice(0, -1).some((part) => part.startsWith('.') || ignored.has(part))) matches.add(rel)
    }
    return [...matches]
  } catch { return signal.aborted ? [] : null }
}
