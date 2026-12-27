import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { createHash } from 'node:crypto'
import { _electron as electron } from 'playwright'
import { execFileSync, execSync } from 'node:child_process'

const root = path.resolve('.')
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'pello-agent-memory-'))
const project = path.join(data, 'project'), agentHome = path.join(data, 'pi-home')
fs.mkdirSync(project); fs.mkdirSync(agentHome)
const npmRoot = execSync('npm root -g', { encoding: 'utf8', windowsHide: true }).trim()
const installed = ['@earendil-works', '@mariozechner'].map(scope => path.join(npmRoot, scope, 'pi-coding-agent/dist/core/session-manager.js')).find(file => fs.existsSync(file))
assert.ok(installed, 'Install Pi for native memory checks')
const { SessionManager } = await import(pathToFileURL(installed).href)
const ids = ['pi-a', 'pi-b']
const native = ids.map(id => {
  const directory = path.join(data, 'agent-sessions', createHash('sha256').update(id).digest('hex'))
  const manager = SessionManager.create(project, directory)
  manager.appendMessage({ role: 'user', content: [{ type: 'text', text: 'QUESTION_' + id }], timestamp: Date.now() })
  manager.appendMessage({ role: 'assistant', content: [{ type: 'text', text: 'UNIQUE_REPLY_' + id }], api: 'openai-responses', provider: 'openai', model: 'fixture', usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, total: 0 } }, stopReason: 'stop', timestamp: Date.now() })
  return { file: manager.getSessionFile(), id: manager.getSessionId() }
})
assert.notEqual(native[0].id, native[1].id)
const shell = process.platform === 'win32' ? 'pwsh' : 'bash'
fs.writeFileSync(path.join(data, 'workbench.json'), JSON.stringify({
  settings: { restore: true, theme: 'dark', autoCheckUpdates: false },
  projects: [{ id: 'p', name: 'Memory test', path: project, host: 'local', agent: 'pi' }],
  workSessions: { p: [{ id: 's', name: 'session', activeTab: 'shell' }] },
  activeSession: { p: 's' }, activeTab: { p: 'shell' },
  sessions: { p: [{ id: 'shell', kind: 'shell', shell, sessionId: 's' }, ...ids.map(id => ({ id, kind: 'pi', shell, sessionId: 's', agentSessionId: 'pello:directory' }))] }
}))
const env = { ...process.env, AWB_USER_DATA: data, PI_CODING_AGENT_DIR: agentHome, PI_SKIP_VERSION_CHECK: '1' }
delete env.ELECTRON_RUN_AS_NODE
const samples = []
function measure(app, stage) {
  if (process.platform !== 'win32') return
  const pid = app.process().pid
  const list = JSON.parse(execFileSync('powershell.exe', ['-NoProfile', '-Command', 'Get-CimInstance Win32_Process | Select-Object Name,ProcessId,ParentProcessId,PrivatePageCount,WorkingSetSize | ConvertTo-Json -Compress'], { encoding: 'utf8', windowsHide: true }))
  const tree = [list.find(row => row.ProcessId === pid)]
  for (const row of tree) tree.push(...list.filter(child => child.ParentProcessId === row.ProcessId && !tree.includes(child)))
  const total = (rows, key) => Math.round(rows.reduce((sum, row) => sum + Number(row[key]), 0) / 1048576)
  const agents = tree.filter(row => row.Name === 'node.exe')
  const result = { stage, privateMiB: total(tree, 'PrivatePageCount'), workingMiB: total(tree, 'WorkingSetSize'), agentMiB: total(agents, 'PrivatePageCount'), processes: tree.length, agents: agents.length }
  samples.push({ ...result, tree })
  fs.writeFileSync(path.join(data, 'measurements.json'), JSON.stringify(samples, null, 2))
  console.log(result)
  return result
}
console.log('Fixture', data)
const rounds = process.argv.includes('--bench') ? 3 : 1
for (let round = 0; round < rounds; round++) {
  if (round > 0) {
    const file = path.join(data, 'workbench.json')
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'))
    delete saved.settings.agentMemory
    fs.writeFileSync(file, JSON.stringify(saved))
    // Keep the same two native conversations, with no past sleep notices in xterm.
    for (const id of ids) fs.rmSync(path.join(data, 'terminal-history', createHash('sha256').update(id).digest('hex') + '.log'), { force: true })
  }
  let app = await electron.launch({ args: [root], cwd: root, env })
  let page = await app.firstWindow()
  page.setDefaultTimeout(30000)
  const settings = async () => (await page.evaluate(() => window.awb.getState())).db.settings.agentMemory
  const sleeping = async id => {
    await page.waitForFunction(id => window.__awbBuffer?.(id)?.includes('Agent 已休眠'), id, { timeout: 90000 })
    const terms = (await page.evaluate(() => window.awb.getState())).db.sessions.p
    assert.ok(terms.find(term => term.id === id)?.sleepKey, 'must persist the sleep mapping before notifying the renderer')
  }
  const select = id => page.click('[data-a=tab][data-id=' + id + ']')
  const toggle = async () => {
    await page.click('[data-a=settings]')
    await page.click('[data-k=agentMemory]')
    await page.click('[data-a=back]')
  }
  try {
    await page.waitForFunction(ids => ids.every(id => window.__awbGeometry?.(id)?.visibleText.includes('UNIQUE_REPLY_' + id)), ids)
    assert.equal((await settings()).enabled, false)
    await page.waitForTimeout(1200)
    const before = measure(app, 'before')
    const timerTest = process.argv.includes('--timer')
    if (timerTest) {
      await select('pi-a')
      await select('pi-b')
      await select('shell')
    }
    await page.click('[data-a=settings]')
    await page.click('[data-k=agentMemory]')
    const enabledAt = Date.now()
    for (const [field, value] of [['minutes', '1'], ['limit', timerTest ? '1' : '0']]) {
      await page.fill('[data-k=' + field + ']', value)
      await page.press('[data-k=' + field + ']', 'Enter')
      for (let attempt = 0; attempt < 50 && (await settings())[field] !== Number(value); attempt++) await page.waitForTimeout(50)
      assert.equal((await settings())[field], Number(value))
    }
    if (round === 0) await page.locator('.group').filter({ has: page.locator('[data-k=agentMemory]') }).screenshot({ path: path.join(data, 'memory-settings.png') })
    await page.click('[data-a=back]')
    if (timerTest) {
      await sleeping('pi-a')
      const terms = (await page.evaluate(() => window.awb.getState())).db.sessions.p
      assert.ok(!terms.find(term => term.id === 'pi-b').sleepKey, 'recently used Pi must remain active')
      console.log('PASS native LRU evicted older terminal')
    }
    for (const id of ids) await sleeping(id)
    if (timerTest) {
      assert.ok(Date.now() - enabledAt >= 60000)
      console.log('PASS actual idle deadline', Date.now() - enabledAt, 'ms')
    }
    await page.waitForTimeout(1200)
    const after = measure(app, 'sleep')
    if (before) {
      assert.equal(before.agents - after.agents, 2)
      assert.ok(before.privateMiB > after.privateMiB)
    }
    await toggle()
    assert.equal((await settings()).enabled, false)
    if (process.argv.includes('--restart')) {
      await app.close()
      app = await electron.launch({ args: [root], cwd: root, env })
      page = await app.firstWindow()
      page.setDefaultTimeout(30000)
      for (const id of ids) await sleeping(id)
      await page.waitForTimeout(1200)
      const restarted = measure(app, 'restart')
      if (restarted) assert.equal(restarted.agents, 0)
    }
    for (const id of [...ids].reverse()) {
      await select(id)
      const index = ids.indexOf(id), { file } = native[index]
      await page.waitForSelector('[data-a=tab][data-id=' + id + '] .sleeping')
      await page.evaluate(id => {
        window.fresh = ''
        window.awb.onPty(event => { if (event.id === id && event.type === 'data') window.fresh += event.data })
      }, id)
      await page.waitForFunction(id => window.__awbBuffer(id).includes('UNIQUE_REPLY_' + id), id)
      if (round === 0 && index === 1) await page.screenshot({ path: path.join(data, 'sleeping.png') })
      await page.keyboard.press('Shift+Enter')
      await page.waitForTimeout(150)
      assert.equal(await page.evaluate(() => window.fresh), '')
      if (round === 0 && index === 1) {
        fs.renameSync(file, file + '.missing')
        await page.keyboard.press('Enter')
        await page.waitForFunction(id => window.__awbBuffer(id).includes('按 Enter 重试'), id)
        assert.equal(await page.evaluate(() => window.fresh), '')
        fs.renameSync(file + '.missing', file)
      }
      const start = Date.now()
      await page.keyboard.press('Enter')
      await page.keyboard.press('Enter')
      await page.waitForFunction(id => window.fresh.includes('UNIQUE_REPLY_' + id), id)
      await page.waitForSelector('[data-a=tab][data-id=' + id + '] .ready')
      assert.ok(!await page.evaluate(other => window.fresh.includes('UNIQUE_REPLY_' + other), ids[1 - index]))
      assert.equal(JSON.parse(fs.readFileSync(file, 'utf8').split('\n')[0]).id, native[index].id)
      assert.equal(fs.readdirSync(path.dirname(file)).filter(name => name.endsWith('.jsonl')).length, 1)
      const elapsed = Date.now() - start
      const marker = 'RESUMED_' + id + '_' + round
      await page.keyboard.type('/name ' + marker)
      await page.keyboard.press('Enter')
      for (let n = 0; n < 50 && !fs.readFileSync(file, 'utf8').includes(marker); n++) await page.waitForTimeout(100)
      assert.ok(fs.readFileSync(file, 'utf8').includes(marker), 'resumed terminal must modify its original transcript')
      assert.ok(!fs.readFileSync(native[1 - index].file, 'utf8').includes(marker))
      console.log('PASS fresh PTY read and wrote original native conversation', id, elapsed, 'ms')
    }
    await select('shell')
    await page.waitForTimeout(1200)
    const resumed = measure(app, 'resumed')
    if (before) assert.equal(resumed.agents, before.agents)
  } catch (error) {
    console.error(await page.evaluate(ids => ids.map(id => [id, window.__awbBuffer?.(id)?.slice(-260)]), ids))
    measure(app, 'failure')
    throw error
  } finally { await app.close() }
}
if (samples.length && rounds === 3) {
  const median = values => [...values].sort((a, b) => a - b)[1]
  const savings = ['privateMiB', 'workingMiB', 'agentMiB'].map(metric => {
    const before = samples.filter(item => item.stage === 'before')
    const sleep = samples.filter(item => item.stage === 'sleep')
    const delta = before.map((item, index) => item[metric] - sleep[index][metric])
    return { metric, delta, median: median(delta) }
  })
  console.log('Savings', savings)
}
console.log('PASS native memory checks', data)
