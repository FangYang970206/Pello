import assert from 'node:assert/strict'
import fs from 'node:fs'
import ts from 'typescript'
import { loadTypeScript } from './fixtures/load-ts.mjs'

const { ProgramStatus, AgentTurn } = await loadTypeScript(new URL('../src/main/program-status.ts', import.meta.url))
const sequences = ['\x1b]7501;state=working:app=codex\x1b\\', '\x1b]7501;state=blocked:app=claude-code\x07', '\x1b]7501;state=done:app=pi\x1b\\', '\x1b]9;4;3\x07', '\x1b]9;4;0\x07']
for (const [index, sequence] of sequences.entries()) {
  for (let at = 0; at <= sequence.length; at++) {
    const parser = new ProgramStatus(), first = parser.push(`before${sequence.slice(0, at)}`), second = parser.push(`${sequence.slice(at)}after`)
    assert.equal(first.text + second.text, 'beforeafter')
    assert.deepEqual([...first.states, ...second.states], [index === 0 || index === 3 ? 'working' : 'waiting'])
  }
}
const parser = new ProgramStatus()
const turn = new AgentTurn()
const observe = (sequence, agent = 'probe') => parser.push(sequence).reports.filter(report => turn.update(agent, report)).length
const status = state => '\x1b]7501;state=' + state + '\x07'
assert.equal(observe(status('idle') + status('done')), 0)
for (const state of ['blocked', 'error', 'clear']) assert.equal(observe(status('working') + status(state) + status('idle')), 0)
assert.equal(observe(status('working') + status('done') + status('idle')), 1)
assert.equal(observe(status('working') + status('idle')), 1)
assert.equal(observe(status('working') + status('done'), null), 0)
assert.equal(observe('\x1b]9;4;3\x07\x1b]9;4;0\x07'), 1)
assert.equal(observe('\x1b]9;4;3\x07\x1b]9;4;2\x07\x1b]9;4;0\x07'), 0)
assert.equal(observe(status('working')), 0)
turn.reset()
assert.equal(observe(status('done')), 0)
assert.equal(parser.push('\x1b]7501;?\x1b\\').queries, 1)
assert.equal(parser.push('\x1b]7501;state=working:id=child:app=claude-code\x07').states.length, 0)
assert.deepEqual(parser.push('\x1b]7501;state=clear\x07').states, ['clear'])
assert.equal(parser.push('\x1b]777;awb;prompt;0\x07\x1b[?2004h').text, '\x1b]777;awb;prompt;0\x07\x1b[?2004h')
const oversized = '\x1b]7501;' + 'x'.repeat(17000)
assert.equal(parser.push(oversized).text, oversized)
assert.deepEqual(parser.push('no output means nothing about state').states, [])
console.log('PASS native CLI status protocols, all packet splits, capability query, child-report isolation, unrelated escapes and bounded buffering')

const { cmdTerminalEnvironment, OscStrip } = await loadTypeScript(new URL('../src/main/osc.ts', import.meta.url))
const cmd = cmdTerminalEnvironment()
const cmdPrompt = cmd.PROMPT.slice(0, cmd.PROMPT.indexOf('$P')).replaceAll('$E', '\x1b')
const cmdExit = `${cmd.PELLO_CMD_EXIT_PREFIX}7${cmd.PELLO_CMD_EXIT_SUFFIX}`
const stream = `AWB_EC:44\r\n${cmdExit}\r\n${cmdPrompt}C:\\Project>${cmdPrompt}C:\\Project>`
for (let at = 0; at <= stream.length; at++) {
  const parser = new OscStrip()
  const records = [parser.push(stream.slice(0, at)), parser.push(stream.slice(at))]
  assert.deepEqual(records.flatMap(({ codes }) => codes), [7, null], `CMD prompt and exit metadata at split ${at}`)
  assert.equal(records.map(({ text, tail }) => text + tail).join(''), 'AWB_EC:44\r\n\r\nC:\\Project>C:\\Project>')
}
const beforeCmdPrompt = new OscStrip()
assert.deepEqual(beforeCmdPrompt.push(cmdExit).codes, [], 'Exit metadata waits for a real CMD prompt')
assert.deepEqual(beforeCmdPrompt.push(cmdPrompt).codes, [7])
console.log('PASS CMD prompt codes, ordinary marker-like output, and preserved newlines across packet splits')

const lifecycleSource = fs.readFileSync(new URL('../src/main/agent-lifecycle.ts', import.meta.url), 'utf8')
const { claudeLifecycle, submittedAgent, nativeAgent } = await import(`data:text/javascript;base64,${Buffer.from(ts.transpile(lifecycleSource, { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext })).toString('base64')}`)
assert.equal(submittedAgent('& "D:\\工具\\claude.exe" --continue'), 'claude')
assert.equal(submittedAgent('opencode'), 'opencode')
assert.equal(submittedAgent('echo claude'), undefined)
assert.equal(submittedAgent('node agent.js | claude'), undefined)
assert.equal(nativeAgent('pi'), 'pi')
const reports = []
const lifecycle = await claudeLifecycle((report) => reports.push(report))
try {
  for (const event of ['SessionStart', 'UserPromptSubmit', 'PermissionRequest', 'PreToolUse', 'Stop', 'SessionEnd']) {
    const response = await fetch(lifecycle.settings.hooks[event][0].hooks[0].url, { method: 'POST', body: event === 'SessionStart' ? '{"session_id":"session-42"}' : '{}' })
    assert.equal(response.status, 200)
    assert.deepEqual(await response.json(), {})
  }
  assert.deepEqual(reports, [
    { state: 'waiting', reason: 'started', sessionId: 'session-42' }, { state: 'working' }, { state: 'waiting', reason: 'blocked' }, { state: 'working' }, { state: 'waiting', completed: true }, { state: 'clear' }
  ])
  const url = lifecycle.settings.hooks.Stop[0].hooks[0].url
  assert.equal((await fetch(url)).status, 404)
  lifecycle.dispose()
  assert.equal((await fetch(url, { method: 'POST' })).status, 404)
} finally { lifecycle.dispose() }
console.log('PASS native Claude lifecycle hooks, scoped loopback tokens, disposal, and manually launched Agent identities')
