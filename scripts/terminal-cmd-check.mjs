import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { generateKeyPairSync } from 'node:crypto'
import { spawn } from 'node:child_process'
import { _electron as electron } from 'playwright'
import ssh2 from 'ssh2'

if (process.platform !== 'win32') {
  console.log('SKIP native CMD is only available on Windows')
  process.exit(0)
}

const data = fs.mkdtempSync(path.join(os.tmpdir(), 'pello-cmd-exit-'))
const project = path.join(data, 'project')
fs.mkdirSync(project)
fs.writeFileSync(path.join(project, 'executor.cjs'), "console.log('AWB_EC:44')\nprocess.exitCode = Number(process.argv[2])\n")
const custom = [0, 7].map((code) => ({
  id: `cmd-${code}`, name: `CMD ${code}`, cmd: `"${process.execPath}"`, args: `executor.cjs ${code}`, shell: 'cmd', env: [], letter: 'C', color: '#a9c3df'
}))
fs.writeFileSync(path.join(data, 'workbench.json'), JSON.stringify({
  settings: { restore: true, autoCheckUpdates: false, layout: 'focus' },
  custom,
  projects: [{ id: 'p', name: 'CMD exit check', path: project, host: 'local', agent: 'shell' }],
  sessions: { p: [...custom.map(({ id }) => ({ id, kind: id, shell: 'cmd' })), { id: 'plain-cmd', kind: 'shell', shell: 'cmd' }] },
  activeTab: { p: 'cmd-7' }
}))
const env = { ...process.env, AWB_USER_DATA: data, PROMPT: '$P$G' }
delete env.ELECTRON_RUN_AS_NODE
const hostKey = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs1', format: 'pem' })
const clients = new Set()
const server = new ssh2.Server({ hostKeys: [hostKey] }, (client) => {
  clients.add(client)
  client.on('error', () => {})
  client.once('close', () => clients.delete(client))
  client.on('authentication', (context) => context.method === 'password' && context.password === 'fixture' ? context.accept() : context.reject())
  client.on('ready', () => client.on('session', (accept) => {
    const session = accept()
    let terminalRequested = false
    session.on('pty', (accept) => { terminalRequested = true; accept() })
    session.on('window-change', (accept) => accept?.())
    session.on('exec', (accept, reject, { command }) => {
      if (!terminalRequested && command === 'uname -s 2>/dev/null || ver') {
        const stream = accept()
        stream.write('Microsoft Windows\r\n')
        stream.exit(0)
        stream.end()
        return
      }
      if (!terminalRequested || !/^powershell\.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -EncodedCommand [\w+/=]+$/.test(command)) return reject()
      const stream = accept()
      const [file, ...args] = command.split(' ')
      const child = spawn(file, args, { cwd: data, windowsHide: true, env })
      child.stdout.pipe(stream, { end: false })
      child.stderr.pipe(stream.stderr, { end: false })
      child.on('close', (exitCode) => {
        if (stream.destroyed) return
        stream.exit(exitCode ?? 1)
        stream.end()
      })
      stream.on('data', (bytes) => child.stdin.write(bytes.toString('utf8').replaceAll('\r', '\r\n')))
      stream.on('close', () => { if (child.exitCode === null) child.stdin.end() })
    })
  }))
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
let app
try {
  app = await electron.launch({ args: ['.'], env })
  const page = await app.firstWindow()
  page.setDefaultTimeout(10000)
  const prompt = `${project}>`
  const terminal = (id) => page.locator(`[data-term="${id}"] textarea`)
  const tab = (id) => page.locator(`[data-a=tab][data-id="${id}"]`)
  const buffer = (id) => page.evaluate((id) => window.__awbBuffer(id), id)
  const waitForPrompt = (id) => page.waitForFunction(({ id, prompt }) => window.__awbBuffer(id).trimEnd().endsWith(prompt), { id, prompt })
  const waitForLine = (id, line) => page.waitForFunction(({ id, line }) => window.__awbBuffer(id).split('\n').some((row) => row.trimEnd() === line), { id, line })

  const checkExecutor = async (id, code) => {
    await page.waitForFunction(({ id, prompt }) => {
      const text = window.__awbBuffer(id).trimEnd()
      return text.endsWith(prompt) && text.split('\n').filter((row) => row.trimEnd().endsWith(prompt)).length === 1 && text.includes('executor.cjs')
    }, { id, prompt })
    const command = 'echo PELLO_CMD_!ERRORLEVEL!'
    await terminal(id).focus()
    await page.keyboard.type(command)
    await page.waitForFunction(({ id, command }) => window.__awbBuffer(id).includes(command), { id, command })
    const beforeSubmit = await buffer(id)
    assert.ok(beforeSubmit.split('\n').some((row) => row.trimEnd() === prompt + command), 'CMD must draw input next to its prompt after the executor exits')
    assert.ok(beforeSubmit.split('\n').includes('AWB_EC:44'), 'Application output that resembles the old marker must survive')
    assert.ok(!beforeSubmit.includes('[进程已退出'), 'A live CMD must keep its own screen coordinates')
    assert.match(await tab(id).getAttribute('title'), new RegExp(`退出码 ${code}$`))
    await terminal(id).press('Enter')
    await waitForLine(id, `PELLO_CMD_${code}`)
    await waitForPrompt(id)
    await tab(id).and(page.locator('[data-state=idle]')).waitFor()
    await page.keyboard.type('exit 9')
    await terminal(id).press('Enter')
    await waitForLine(id, '[进程已退出，退出码 9]')
  }
  for (const code of [7, 0]) {
    const id = `cmd-${code}`
    await tab(id).click()
    await checkExecutor(id, code)
  }
  await tab('plain-cmd').click()
  await waitForPrompt('plain-cmd')
  await terminal('plain-cmd').focus()
  await page.keyboard.type('echo PLAIN_CMD_OK')
  await terminal('plain-cmd').press('Enter')
  await waitForLine('plain-cmd', 'PLAIN_CMD_OK')
  await waitForPrompt('plain-cmd')
  await tab('plain-cmd').and(page.locator('[data-state=idle]')).waitFor()
  console.log('PASS native CMD prompt row, exit codes, ordinary output, continued input, and shell exit')

  const host = { id: 'cmd-host', name: 'CMD SSH fixture', addr: '127.0.0.1', user: 'tester', port: server.address().port,
    auth: 'password', password: 'fixture', platform: 'windows', os: 'Windows', on: true }
  await page.evaluate(async ({ host, project }) => {
    const { db } = await window.awb.getState()
    await window.awb.saveHosts([...db.hosts, host])
    await window.awb.saveProjects([...db.projects, { id: 'remote', name: 'CMD SSH project', path: project, host: host.id, agent: 'cmd-7', branch: '' }])
  }, { host, project })
  await page.reload()
  await page.locator('[data-a=proj][data-id=remote]').click()
  await page.click('[data-a=quick]')
  const remoteId = await page.locator('.tab.on [data-a=tab]').getAttribute('data-id')
  await tab(remoteId).and(page.locator('[data-state=failed]')).waitFor()
  await waitForPrompt(remoteId)
  assert.match(await tab(remoteId).getAttribute('title'), /退出码 7$/)
  assert.ok((await buffer(remoteId)).includes('AWB_EC:44'))
  await page.evaluate((id) => window.awb.ptyWrite(id, 'echo SSH_CMD_!ERRORLEVEL!\r'), remoteId)
  await page.waitForFunction((id) => window.__awbBuffer(id).includes('SSH_CMD_7'), remoteId)
  await waitForPrompt(remoteId)
  await tab(remoteId).and(page.locator('[data-state=idle]')).waitFor()
  await page.evaluate((id) => window.awb.ptyWrite(id, 'exit 9\r'), remoteId)
  await waitForLine(remoteId, '[进程已退出，退出码 9]')
  await waitForLine(remoteId, '按 Enter 重新连接')
  console.log('PASS Windows SSH starts native CMD, preserves its prompt and exit codes, and reports disconnection')
} finally {
  try { await app?.close() }
  finally {
    for (const client of clients) client.destroy()
    await new Promise((resolve) => server.close(resolve))
  }
}
