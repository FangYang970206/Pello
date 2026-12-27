import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { createInterface } from 'node:readline'

const exec = promisify(execFile)

// Only a single launch chain is safe. A second branch or a process under the
// agent can be a server, background tool or MCP owned by a live task.
export async function isolatedAgent(pid: number, kind: string) {
  const windows = process.platform === 'win32'
  const { stdout } = windows
    ? await exec('powershell.exe', ['-NoProfile', '-Command', 'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId) $($_.Name)" }'], { windowsHide: true, timeout: 8000 })
    : await exec('ps', ['-axo', 'pid=,ppid=,comm='], { timeout: 4000 })
  const rows = stdout.trim().split(/\r?\n/).map(line => {
    const [id, parent, ...rest] = line.trim().split(/\s+/)
    return { id: Number(id), parent: Number(parent), name: path.basename(rest.join(' ')).toLowerCase().replace(/\.exe$/, '') }
  })
  for (let depth = 0; depth < 5; depth++) {
    const children = rows.filter(row => row.parent === pid && !['conhost', 'openconsole'].includes(row.name))
    if (children.length !== 1) return false
    const child = children[0]
    if (child.name === kind || (kind === 'pi' && child.name === 'node')) return !rows.some(row => row.parent === child.id)
    if (!['cmd', 'bash', 'sh', 'pwsh', 'powershell', 'node'].includes(child.name)) return false
    pid = child.id
  }
  return false
}

async function findTranscript(root: string, suffix: string): Promise<string | undefined> {
  const matches: string[] = []
  async function visit(dir: string) {
    for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
      if (matches.length > 1) return
      const file = path.join(dir, entry.name)
      if (entry.isDirectory()) await visit(file)
      else if (entry.isFile() && entry.name.endsWith(suffix)) matches.push(file)
    }
  }
  await visit(root)
  return matches.length === 1 ? matches[0] : undefined
}

export async function nativeSleepKey(kind: string, id: string, cwd: string, env: NodeJS.ProcessEnv, directory: string, profile: string) {
  const home = env.USERPROFILE || env.HOME || os.homedir()
  let file: string | undefined
  if (kind === 'pi' || kind === 'omp') {
    if (id !== 'pello:directory') return
    file = await findTranscript(directory, '.jsonl')
    if (!file || path.dirname(file) !== directory) return
  } else if (kind === 'claude') {
    file = await findTranscript(path.join(env.CLAUDE_CONFIG_DIR || path.join(home, '.claude'), 'projects'), id + '.jsonl')
  } else if (kind === 'codex') {
    file = await findTranscript(path.join(env.CODEX_HOME || path.join(home, '.codex'), 'sessions'), '-' + id + '.jsonl')
  }
  if (!file) return
  const stream = createReadStream(file, 'utf8')
  const lines = createInterface({ input: stream, crlfDelay: Infinity })
  try {
    for await (const line of lines) {
      const row = JSON.parse(line)
      const header = row.type === 'session_meta' ? row.payload : row
      if (!header?.cwd) continue
      const native = header.sessionId || header.id
      if (typeof native !== 'string' || !native || (id !== 'pello:directory' && native !== id) || path.relative(cwd, header.cwd)) return
      if (!/^[\w-]+$/.test(native)) return
      const key = createHash('sha256').update(JSON.stringify([kind, id, cwd, profile, file, native])).digest('hex')
      return { key, native }
    }
  } finally { lines.close(); stream.destroy() }
}
