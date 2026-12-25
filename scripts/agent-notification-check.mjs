import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { _electron as electron } from 'playwright'
import { expect } from '@playwright/test'

const data = fs.mkdtempSync(path.join(os.tmpdir(), 'pello-notice-'))
const quote = text => "'" + text.replaceAll("'", "''") + "'"
fs.writeFileSync(path.join(data, 'workbench.json'), JSON.stringify({
  settings: { restore: true, confirmKill: false, layout: 'focus' },
  projects: [{ id: 'p', name: 'Probe project', path: data, host: 'local', agent: 'probe' }],
  custom: [{ id: 'probe', name: 'Probe', cmd: '& ' + quote(process.execPath), args: quote(path.resolve('scripts/fixtures/program-status.cjs')), shell: 'pwsh', env: [], letter: 'P', color: '#a9c3df' }],
  sessions: { p: [{ id: 's', kind: 'probe', name: 'Review', shell: 'pwsh', sessionId: 'group' }, { id: 'other', kind: 'shell', shell: 'pwsh', sessionId: 'other-group' }] },
  workSessions: { p: [{ id: 'group', name: 'Code session' }, { id: 'other-group', name: 'Other session' }] },
  activeTab: { p: 's' }
}))
const env = { ...process.env, AWB_USER_DATA: data }
delete env.ELECTRON_RUN_AS_NODE
const app = await electron.launch({ args: ['.'], env })
try {
  const page = await app.firstWindow()
  page.setDefaultTimeout(15000)
  await page.waitForFunction(() => window.__awbBuffer?.('s')?.includes('STATUS_PROBE_OK'))
  await app.evaluate(({ Notification, BrowserWindow }, native) => {
    globalThis.notices = []
    const show = Notification.prototype.show
    Notification.prototype.show = function () {
      globalThis.notices.push(this)
      if (!native) return
      this.once('show', () => { globalThis.delivery = 'shown' })
      this.once('failed', (_event, error) => { globalThis.delivery = error || 'failed' })
      show.call(this)
    }
    BrowserWindow.getAllWindows()[0].focus()
  }, process.argv.includes('--native'))
  const send = text => page.evaluate(text => window.awb.ptyWrite('s', text + '\r'), text)
  const card = page.locator('.agent-notices .notice-open')
  await send('work\rblocked\ridle\rprogresswork\rprogressidle')
  await page.waitForFunction(() => window.__awbBuffer('s').includes('STATUS_COMMAND_progressidle'))
  assert.equal(await card.count(), 0)
  await page.getByText('Other session', { exact: true }).click()
  await page.locator('[data-term=other]').waitFor()
  await send('work\rdone\ridle')
  await card.waitFor()
  assert.match(await card.innerText(), /Probe project · Code session · Review/)
  await page.screenshot({ path: 'output/playwright/agent-notice.png' })
  await card.click()
  await page.locator('[data-term=s]').waitFor()
  await card.waitFor({ state: 'detached' })
  await page.getByText('Other session', { exact: true }).click()
  await page.locator('[data-term=other]').waitFor()
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].minimize())
  await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isMinimized())).toBe(true)
  await send('work\ridle\rdone')
  await expect.poll(() => app.evaluate(() => globalThis.notices.length)).toBe(1)
  const notice = await app.evaluate(() => ({ title: globalThis.notices[0].title, body: globalThis.notices[0].body }))
  assert.equal(notice.title, 'Agent 本轮已完成')
  assert.equal(notice.body, 'Probe project · Code session · Review\n查看会话')
  assert.ok(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isMinimized()))
  if (process.argv.includes('--native')) {
    await expect.poll(() => app.evaluate(() => globalThis.delivery)).toBe('shown')
    console.log('PASS Electron native notification show event')
  }
  await app.evaluate(() => { globalThis.notices[0].emit('click'); globalThis.notices[0].close() })
  await page.locator('[data-term=s]').waitFor()
  await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isFocused())).toBe(true)
  assert.equal(await app.evaluate(() => globalThis.notices.length), 1)
  console.log('PASS custom Agent OSC, blocked and duplicate suppression, foreground card, background notification and session activation')
} finally { await app.close() }
