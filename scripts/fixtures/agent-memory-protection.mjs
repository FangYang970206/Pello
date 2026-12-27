import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { _electron as electron } from 'playwright'

const data = fs.mkdtempSync(path.join(os.tmpdir(), 'pello-guard-'))
const bin = path.join(data, 'bin')
fs.mkdirSync(bin)
const cli = path.join(bin, 'probe.cjs')
fs.writeFileSync(cli, [
  "const fs = require('node:fs')",
  "const dir = process.argv[process.argv.indexOf('--session-dir') + 1]",
  "const id = fs.readFileSync(dir + '/role', 'utf8')",
  "const signal = state => process.stdout.write('\\x1b]7501;app=pi:state=' + state + '\\x07')",
  "signal('idle')",
  "if (['working','blocked','unknown','error'].includes(id)) signal(id)",
  "process.stdout.write('PROBE_READY_' + id + '\\r\\n')",
  "process.stdin.setRawMode(true)",
  "process.stdin.on('data', input => { if (input.includes('check')) process.stdout.write('STILL_LIVE_' + id + '\\r\\n') })"
].join('\n'))
const quote = text => "'" + text.replaceAll("'", "''") + "'"
fs.writeFileSync(path.join(bin, 'pi.ps1'), '& ' + quote(process.execPath) + ' ' + quote(cli) + ' @args')
const ids = ['visible', 'working', 'blocked', 'unknown', 'error', 'draft', 'idle']
const key = id => createHash('sha256').update(id).digest('hex')
for (const id of ids) {
  const dir = path.join(data, 'agent-sessions', key(id))
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'role'), id)
  fs.writeFileSync(path.join(dir, 'native.jsonl'), JSON.stringify({ type: 'session', id, cwd: data }))
}
fs.writeFileSync(path.join(data, 'workbench.json'), JSON.stringify({
  settings: { restore: true, autoCheckUpdates: false },
  projects: [{ id: 'p', name: 'Protection', host: 'local', path: data, agent: 'pi' }],
  workSessions: { p: [{ id: 's', name: 'Protection', activeTab: 'visible' }] },
  activeSession: { p: 's' }, activeTab: { p: 'visible' },
  sessions: { p: ids.map(id => ({ id, kind: 'pi', shell: 'pwsh', sessionId: 's', agentSessionId: 'pello:directory' })) }
}))
const env = { ...process.env, AWB_USER_DATA: data, PI_CODING_AGENT_DIR: path.join(data, 'home') }
for (const k of Object.keys(env)) if (k.toLowerCase() === 'path') env[k] = bin + path.delimiter + env[k]
delete env.ELECTRON_RUN_AS_NODE
const app = await electron.launch({ args: ['.'], env })
try {
  const page = await app.firstWindow()
  page.setDefaultTimeout(25000)
  await page.waitForFunction(ids => ids.every(id => window.__awbBuffer?.(id)?.includes('PROBE_READY_' + id)), ids)
  const current = () => page.evaluate(async () => (await window.awb.getState()).db)
  const db = await current()
  assert.deepEqual(db.settings.agentMemory, { enabled: false, minutes: 30, limit: 3 })
  await page.evaluate(() => window.awb.ptyWrite('draft', 'unfinished'))
  await page.evaluate(settings => window.awb.saveSettings({ ...settings, agentMemory: { enabled: true, minutes: null, limit: 0 } }), db.settings)
  await page.waitForFunction(() => window.__awbBuffer('idle').includes('Agent 已休眠'))
  const protectedIds = ids.filter(id => id !== 'idle')
  await page.evaluate(ids => { for (const id of ids) window.awb.ptyWrite(id, 'check') }, protectedIds)
  await page.waitForFunction(ids => ids.every(id => window.__awbBuffer(id).includes('STILL_LIVE_' + id)), protectedIds)
  assert.deepEqual((await current()).sessions.p.filter(term => term.sleepKey).map(term => term.id), ['idle'])
  console.log('PASS seven real PTYs with synthetic CLI reports, limit zero protects visible, working, authorization, unknown, error and unsent draft while releasing idle')
} finally { await app.close() }
