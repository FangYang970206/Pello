import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { _electron as electron } from 'playwright'

const data = fs.mkdtempSync(path.join(os.tmpdir(), 'pello-terminal-resume-'))
const isWin = process.platform === 'win32'
const shell = isWin ? 'pwsh' : 'bash'
const quote = (text) => `'${text.replaceAll("'", isWin ? "''" : "'\\''")}'`
const fixture = path.join(data, 'prompt.cjs')
fs.writeFileSync(fixture, String.raw`
process.stdin.setRawMode(true)
for (let i = 1; i <= 160; i++) console.log('LINE_' + i)
process.stdin.on('data', (data) => {
  for (const key of data.toString()) {
    process.stdout.write('\r\nOUTPUT_' + key + '\r\nINPUT_' + key + '> ')
  }
})
process.stdout.write('INPUT_0> ')
`)
fs.writeFileSync(path.join(data, 'workbench.json'), JSON.stringify({
  settings: { restore: true, confirmKill: false, defShell: shell, defAgent: 'shell' },
  projects: [{ id: 'p', name: 'Resume', path: data, host: 'local', agent: 'shell' }],
  custom: [{ id: 'probe', name: 'Probe', cmd: `${isWin ? '& ' : ''}${quote(process.execPath)}`, args: quote(fixture), shell, env: [], letter: 'P', color: '#a9c3df' }],
  workSessions: { p: [{ id: 'first', name: 'First' }, { id: 'other', name: 'Other' }] },
  sessions: { p: [{ id: 'a', kind: 'probe', shell, sessionId: 'first' }, { id: 'b', kind: 'shell', shell, sessionId: 'other' }] },
  activeSession: { p: 'first' }, activeTab: { p: 'a' }
}))
const env = { ...process.env, AWB_USER_DATA: data }
delete env.ELECTRON_RUN_AS_NODE
const scale = Number(env.AWB_TEST_DPI || 1.25)
const app = await electron.launch({ args: ['.', '--force-device-scale-factor=' + scale], env })
try {
  const page = await app.firstWindow()
  page.setDefaultTimeout(15000)
  const screen = page.locator('[data-term=a] .xterm-screen')
  const state = () => page.evaluate(() => window.__awbGeometry('a'))
  const frames = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
  const output = async (key) => {
    await page.evaluate(key => window.awb.ptyWrite('a', key), key)
    await page.waitForFunction(key => window.__awbBuffer('a').includes('INPUT_' + key + '>'), key)
    await frames()
  }
  await page.waitForFunction(() => window.__awbGeometry?.('a')?.visibleText.includes('INPUT_0>'))
  await screen.hover()
  await frames()
  // Leave the viewport on a fractional CSS pixel at 125% DPI.
  const { baseY, rows } = await state()
  const rowHeight = (await screen.boundingBox()).height / rows
  await page.mouse.wheel(0, -Math.round(rowHeight * (baseY % 5 + 4)))
  await page.waitForFunction(() => { const g = window.__awbGeometry('a'); return g.viewportY < g.baseY })
  const anchor = (await state()).visibleText.split('\n')[0]
  assert.match(anchor, /^LINE_\d+$/)
  await page.click('[data-a=side-session][data-id=other]')
  await screen.waitFor({ state: 'hidden' })
  await output('1')
  await page.click('[data-a=side-session][data-id=first]')
  await screen.hover()
  await frames()
  await output('2')
  await output('3')
  assert.equal((await state()).visibleText.split('\n')[0], anchor, 'Keep the previous reading position during output')
  await page.mouse.wheel(0, 1200)
  await page.waitForFunction(() => {
    const viewport = document.querySelector('[data-term=a] .xterm-viewport')
    return viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop <= 1
  })
  await frames()
  const bottom = await state()
  assert.equal(bottom.viewportY, bottom.baseY, 'The scrollbar reached the bottom but the prompt is still off screen')
  assert.match(bottom.visibleText.split('\n').at(-1), /INPUT_3>/)
  await page.keyboard.press('4')
  await page.waitForFunction(() => window.__awbGeometry('a').visibleText.split('\n').at(-1).includes('INPUT_4>'))
  await page.click('[data-a=side-session][data-id=other]')
  await screen.waitFor({ state: 'hidden' })
  await output('5')
  await page.click('[data-a=side-session][data-id=first]')
  await screen.waitFor()
  await frames()
  assert.match((await state()).visibleText.split('\n').at(-1), /INPUT_5>/, 'Live output stays in view after switching back')
  assert.ok(await screen.evaluate(node => {
    const bottom = node.getBoundingClientRect().bottom
    return bottom <= Math.min(innerHeight, node.closest('.termframe').getBoundingClientRect().bottom + 1)
  }), 'The last terminal row fits in the window')
  console.log(`PASS ${scale * 100}% DPI: session switch preserves scrollback and wheel returns to the live input row`)
} finally {
  await app.close()
}
