import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { loadTypeScript } from './fixtures/load-ts.mjs'

const { AgentActivity, AgentMemory, memoryPlan } = await loadTypeScript('src/main/agent-memory.ts')
const { ProgramStatus } = await loadTypeScript('src/main/program-status.ts')
const parser = new ProgramStatus()
const signal = reason => parser.push('\x1b]7501;app=pi:state=' + reason + '\x07').reports[0]
const config = { enabled: true, minutes: 1, limit: 2 }
const items = ['b', 'a', 'c', 'd', 'other'].map((id, index) => {
  const activity = new AgentActivity()
  activity.update(signal('idle'), 1)
  return { agent: { id, activity, hostId: id === 'other' ? 'remote' : 'local', eligible: () => true }, hidden: 5, used: [2, 1, 3, 4, 0][index], retry: 0 }
})
const targets = (changes = {}, now = 60004) => memoryPlan(items, { ...config, ...changes }, now, 0).targets.map(item => item.agent.id)
assert.deepEqual(targets({ enabled: false, limit: 0 }), [])
assert.deepEqual(targets(), ['a', 'b'])
assert.deepEqual(targets({ limit: null }), [])
assert.deepEqual(targets({ limit: null }, 60005), ['a', 'b', 'c', 'd', 'other'])
assert.deepEqual(targets({ limit: 0, minutes: null }), ['a', 'b', 'c', 'd', 'other'])
items[1].hidden = undefined
items[0].used = 9
assert.deepEqual(targets(), ['c'])
for (const reason of ['working', 'blocked', 'error', 'clear', 'unknown']) {
  const { activity } = items[2].agent
  activity.update(signal(reason))
  assert.ok(!targets({ limit: 0 }).includes('c'))
  if (reason === 'blocked') {
    activity.update(signal('idle'))
    assert.equal(activity.idleSince, undefined)
  }
}
const activity = new AgentActivity()
activity.update(parser.push('\x1b]9;4;0\x07').reports[0])
assert.equal(activity.idleSince, undefined)
activity.input(false)
activity.update(signal('done'))
assert.equal(activity.idleSince, undefined)
activity.input(true)
activity.update(signal('working'))
activity.update(signal('done'), 10)
activity.update(signal('idle'), 11)
assert.equal(activity.idleSince, 10)
for (const abort of ['input', 'working', 'blocked', 'focus', 'disable', 'replace', 'close']) {
  const manager = new AgentMemory()
  const { promise: started, resolve: enter } = Promise.withResolvers()
  const { promise: fence, resolve: release } = Promise.withResolvers()
  const { promise: ended, resolve: finish } = Promise.withResolvers()
  const agent = {
    id: 'a', hostId: 'local', activity: new AgentActivity(), eligible: () => true,
    async sleep(valid) {
      enter()
      await fence
      finish(valid())
      return false
    }
  }
  agent.activity.update(signal('idle'))
  manager.add(agent)
  manager.visibility(['a'])
  manager.configure({ ...config, limit: 0 })
  await started
  if (abort === 'input') agent.activity.input(false)
  if (abort === 'working' || abort === 'blocked') agent.activity.update(signal(abort))
  if (abort === 'focus') manager.visibility([], 'a')
  if (abort === 'disable') manager.configure({ ...config, enabled: false })
  if (abort === 'replace') manager.add({ ...agent, activity: new AgentActivity() })
  if (abort === 'close') manager.remove(agent)
  release()
  assert.equal(await ended, false, 'in-flight sleep must abort on ' + abort)
  manager.configure({ ...config, enabled: false })
}
console.log('PASS suspended sleep transaction rechecks input, status, visibility, config, replacement and close')
console.log('PASS agent sleep limits, per-host LRU, exact deadline, protected statuses and input')
const { nativeSleepKey } = await loadTypeScript('src/main/agent-memory-native.ts')
const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-memory-mapping-'))
for (const [kind, root, name, header] of [
  ['pi', 'pi', 'one.jsonl', { type: 'session', id: 'pi-first', cwd: fixture }],
  ['omp', 'omp', 'one.jsonl', { type: 'session', id: 'omp-first', cwd: fixture }],
  ['claude', 'projects', 'claude-first.jsonl', { sessionId: 'claude-first', cwd: fixture }],
  ['codex', 'sessions', 'rollout-codex-first.jsonl', { type: 'session_meta', payload: { id: 'codex-first', cwd: fixture } }]
]) {
  const directory = path.join(fixture, root)
  fs.mkdirSync(directory)
  const file = path.join(directory, name)
  fs.writeFileSync(file, JSON.stringify(header))
  const verify = (profile = 'default', cwd = fixture) => nativeSleepKey(kind, ['pi', 'omp'].includes(kind) ? 'pello:directory' : kind + '-first', cwd,
    { CLAUDE_CONFIG_DIR: fixture, CODEX_HOME: fixture }, directory, profile)
  const { key, native } = await verify()
  assert.equal(native, kind + '-first')
  assert.notEqual((await verify('different')).key, key)
  assert.equal(await verify('default', directory), undefined)
  if (kind === 'pi' || kind === 'omp') {
    fs.writeFileSync(path.join(directory, 'other.jsonl'), JSON.stringify({ ...header, id: 'different' }))
    assert.equal(await verify(), undefined, 'ambiguous native directories cannot sleep')
    fs.unlinkSync(path.join(directory, 'other.jsonl'))
  }
  fs.unlinkSync(file)
  assert.equal(await verify(), undefined, 'missing native transcript cannot wake')
}
console.log('PASS native identity guard for project, profile, duplicate and missing transcripts')
if (process.argv.includes('--protect')) await import('./fixtures/agent-memory-protection.mjs')
if (process.argv.includes('--native')) await import('./fixtures/agent-memory-native.mjs')
