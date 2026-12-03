import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { _electron as electron } from 'playwright'

const data = fs.mkdtempSync(path.join(os.tmpdir(), 'awb-autosave-'))
const project = path.join(data, 'project'), file = path.join(project, 'note.txt')
fs.mkdirSync(project); fs.writeFileSync(file, 'original')
fs.writeFileSync(path.join(data, 'workbench.json'), JSON.stringify({ settings: { layout: 'balanced', restore: false }, projects: [{ id: 'p', name: 'Autosave timing', host: 'local', path: project, agent: 'shell' }] }))
const env = { ...process.env, AWB_USER_DATA: data }; delete env.ELECTRON_RUN_AS_NODE
const app = await electron.launch({ args: ['.'], env })
try {
  const page = await app.firstWindow()
  page.setDefaultTimeout(10000)
  await page.click('[data-a=rmode][data-id=files]')
  await page.click('[data-a=preview][data-id="note.txt"]')
  const editor = page.getByRole('textbox', { name: '文件内容', exact: true })
  await editor.waitFor()
  const epoch = new Date('2026-11-03T00:00:00Z')
  await page.clock.install({ time: epoch })
  await page.clock.pauseAt(new Date(epoch.getTime() + 1000))
  await editor.fill('first edit')
  await page.waitForFunction(() => !!document.querySelector('.unsaved'))
  await page.clock.fastForward(119999)
  assert.equal(fs.readFileSync(file, 'utf8'), 'original')
  await editor.fill('latest edit')
  await page.evaluate(() => Promise.resolve())
  await page.clock.fastForward(119999)
  assert.equal(fs.readFileSync(file, 'utf8'), 'original', 'A new edit resets the two-minute debounce')
  await page.clock.fastForward(1)
  await page.getByText('已自动保存', { exact: true }).waitFor()
  assert.equal(fs.readFileSync(file, 'utf8'), 'latest edit')
  await page.clock.fastForward(1999)
  assert.equal(await page.getByText('已自动保存', { exact: true }).count(), 1)
  await page.clock.fastForward(1)
  assert.equal(await page.getByText('已自动保存', { exact: true }).count(), 0)
  console.log('PASS exact 120000ms per-file debounce and exact 2000ms autosave toast using browser clock')

  await app.evaluate(({ ipcMain }) => {
    const channel = 'git:write'
    const handler = ipcMain._invokeHandlers.get(channel)
    if (typeof handler !== 'function') throw new Error('Missing real file write handler')
    globalThis.__documentWrites = 0
    ipcMain.removeHandler(channel)
    ipcMain.handle(channel, async (...args) => {
      const first = ++globalThis.__documentWrites === 1
      const result = await handler(...args)
      if (first) await new Promise((resolve) => { globalThis.__finishDocumentWrite = resolve })
      return result
    })
  })
  await editor.fill('snapshot being saved')
  await editor.press('Control+s')
  const deadline = Date.now() + 5000
  while (!await app.evaluate(() => !!globalThis.__finishDocumentWrite)) {
    assert.ok(Date.now() < deadline, 'File was not written before the response was held')
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  assert.equal(fs.readFileSync(file, 'utf8'), 'snapshot being saved')

  await page.clock.fastForward(601)
  await editor.fill('edited while saving')
  await editor.press('Control+s')
  assert.equal(await app.evaluate(() => globalThis.__documentWrites), 1)
  await app.evaluate(() => globalThis.__finishDocumentWrite())
  await page.getByText('文件已保存', { exact: true }).waitFor()
  assert.equal(await editor.inputValue(), 'edited while saving')
  assert.equal(await page.locator('.unsaved').count(), 1)
  assert.equal(fs.readFileSync(file, 'utf8'), 'snapshot being saved')
  await editor.press('Control+z')
  assert.equal(await editor.inputValue(), 'snapshot being saved')
  await editor.press('Control+Shift+z')
  await editor.press('Control+s')
  await page.locator('.unsaved').waitFor({ state: 'detached' })
  assert.equal(fs.readFileSync(file, 'utf8'), 'edited while saving')
  assert.equal(await app.evaluate(() => globalThis.__documentWrites), 2)
  console.log('PASS a held save response preserves newer edits and undo, with one write in flight per document')
} finally {
  await app.evaluate(() => globalThis.__finishDocumentWrite?.()).catch(() => {})
  await app.evaluate(({ dialog }) => { dialog.showMessageBoxSync = () => 1 }).catch(() => {})
  await app.close()
}
