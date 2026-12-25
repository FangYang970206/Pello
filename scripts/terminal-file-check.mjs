import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { _electron as electron } from 'playwright'
import { expect } from '@playwright/test'
import { installDocumentHarness } from './fixtures/document-harness.mjs'

const data = fs.mkdtempSync(path.join(os.tmpdir(), 'pello-link-'))
const root = path.join(data, 'project')
const log = path.join(data, 'input.log')
const file = path.join(root, 'src', 'demo.ts')
const spaced = path.join(root, 'src', '中文 file.txt')
fs.mkdirSync(path.dirname(file), { recursive: true })
fs.writeFileSync(file, 'one\ntwo\nthree\n')
fs.writeFileSync(spaced, 'spaced\nline2')
fs.writeFileSync(path.join(data, 'outside.txt'), 'outside')
const quote = (value) => "'" + value.replaceAll("'", "''") + "'"
fs.writeFileSync(path.join(data, 'workbench.json'), JSON.stringify({
  settings: { restore: true, confirmKill: false, layout: 'focus' },
  projects: [{ id: 'p', name: 'Links', path: root, host: 'local', agent: 'probe' }],
  custom: [{ id: 'probe', name: 'Link probe', cmd: '& ' + quote(process.execPath), args: quote(path.resolve('scripts/fixtures/terminal-search.cjs')) + ' ' + quote(log), shell: 'pwsh', env: [], letter: 'L', color: '#a9c3df' }],
  sessions: { p: [{ id: 's', kind: 'probe', shell: 'pwsh' }] }, activeTab: { p: 's' }
}))
const env = { ...process.env, AWB_USER_DATA: data }
delete env.ELECTRON_RUN_AS_NODE
const app = await electron.launch({ args: ['.', '--force-device-scale-factor=' + (env.AWB_TEST_DPI || 1)], env })
const clipboardText = await app.evaluate(({ clipboard }) => clipboard.readText())
try {
  const page = await app.firstWindow()
  page.setDefaultTimeout(10000)
  const screen = page.locator('[data-term=s] .xterm-screen')
  const source = page.locator('.source-editor:visible textarea')
  const back = async () => { await page.locator('[data-a=tab][data-id=s]').click(); await screen.waitFor() }
  const write = (data) => app.evaluate(({ BrowserWindow }, data) => BrowserWindow.getAllWindows()[0].webContents.send('pty:event', { type: 'data', id: 's', data }), data)
  const point = async (needle) => {
    await page.waitForFunction((needle) => window.__awbGeometry('s').visibleText.includes(needle), needle)
    const { rows, cols, visibleText } = await page.evaluate(() => window.__awbGeometry('s'))
    const lines = visibleText.split('\n'), row = lines.findIndex((line) => line.includes(needle))
    const prefix = lines[row].slice(0, lines[row].indexOf(needle))
    const col = prefix.replace(/[\u4e00-\u9fff]/g, 'xx').length
    const box = await screen.boundingBox()
    return { x: box.x + (col + .5) * box.width / cols, y: box.y + (row + .5) * box.height / rows }
  }
  const click = async (needle, ctrl = true) => {
    const { x, y } = await point(needle)
    if (ctrl) await page.keyboard.down('Control')
    await page.mouse.click(x, y)
    if (ctrl) await page.keyboard.up('Control')
  }
  await page.waitForFunction(() => window.__awbBuffer?.('s')?.includes('READY_SEARCH'))
  await page.evaluate(() => window.awb.ptyWrite('s', 'SHOW_FILES'))
  const hover = await point('demo.ts')
  await page.mouse.move(hover.x, hover.y)
  await page.keyboard.down('Control')
  await expect(screen).toHaveCSS('cursor', 'pointer')
  await page.keyboard.up('Control')
  await click('demo.ts', false)
  await expect(screen).toBeVisible()
  await click('demo.ts')
  await expect(source).toHaveValue('one\ntwo\nthree\n')
  await expect.poll(() => source.evaluate((el) => el.selectionStart)).toBe(9)
  await source.fill('one\ntwo\nunsaved')
  await back()
  console.log('PASS custom Agent ANSI output, Chinese prefix, @path and line/column')

  // Inject at the xterm boundary to avoid ConPTY rewriting mouse modes and soft wraps.
  await write('\x1b[?1049h\x1b[2J\x1b[H\x1b[?1000h\x1b[?1006h' + file + '(2,2)\r\n"src/中文 file.txt":2\r\n../outside.txt missing.ts https://example.org/demo.ts\r\n')
  await page.waitForFunction(() => window.__awbGeometry('s').buffer === 'alternate')
  const before = fs.statSync(log).size
  await click('demo.ts(')
  await expect(source).toHaveValue('one\ntwo\nunsaved')
  await expect.poll(() => source.evaluate((el) => el.selectionStart)).toBe(5)
  assert.equal(fs.statSync(log).size, before, 'No mouse reports for Ctrl+click')
  assert.equal(await page.locator('[data-a=tab]').count(), 2)
  await back()
  await click('file.txt')
  await expect(source).toHaveValue('spaced\nline2')
  await expect.poll(() => source.evaluate((el) => el.selectionStart)).toBe(7)
  await back()
  await click('outside.txt')
  await click('missing.ts')
  await click('example.org')
  await page.waitForTimeout(180)
  await expect(screen).toBeVisible()
  assert.equal(await page.locator('[data-a=tab]').count(), 3)
  console.log('PASS alternate screen, mouse tracking, absolute paths, quoted spaces, draft reuse and invalid targets')

  const cols = await page.evaluate(() => window.__awbGeometry('s').cols)
  await write('\r\n' + ' '.repeat(cols - 5) + 'src/demo.ts#L3\r\n')
  await click('emo.ts#')
  await expect(source).toHaveValue('one\ntwo\nunsaved')
  await expect.poll(() => source.evaluate((el) => el.selectionStart)).toBe(8)
  await back()
  await write('\r\n\x1b]8;;' + pathToFileURL(spaced).href + '\x07view source\x1b]8;;\x07\r\n')
  await click('view source')
  await expect(source).toHaveValue('spaced\nline2')
  await back()
  await write('\r\n[review](src/demo.ts#L2)  src/demo.ts:3:2\r\n')
  const press = await point('demo.ts:3')
  await page.keyboard.down('Control')
  await page.mouse.move(press.x, press.y)
  await page.mouse.down()
  await page.mouse.move(press.x + 32, press.y, { steps: 5 })
  await page.mouse.up()
  await page.keyboard.up('Control')
  await expect.poll(() => page.evaluate(() => window.__awbGeometry('s').selection)).toContain('em')
  await click('review')
  await expect(source).toHaveValue('one\ntwo\nunsaved')
  await expect.poll(() => source.evaluate((el) => el.selectionStart)).toBe(4)
  assert.equal(fs.readFileSync(file, 'utf8'), 'one\ntwo\nthree\n')
  console.log('PASS wrapped path, #L location, OSC 8 file URL, Ctrl+drag and Markdown label')

  await installDocumentHarness(app, page, false)
  await app.evaluate(() => { globalThis.__documentMenuCommand = 'split-right' })
  await page.locator('.tab.on [data-a=tab]').dispatchEvent('contextmenu')
  await expect(source).toHaveCount(2)
  await back()
  await page.locator('[data-a=editor-group][data-focused=false] .tab.on [data-a=tab]').click()
  await write('\x1b[2J\x1b[H"src/中文 file.txt"\r\n')
  await click('中文 file')
  const group = await page.locator('[data-a=pane][data-id=s]').getAttribute('data-group')
  await expect(page.locator('.pane.focus .source-editor textarea')).toHaveValue('spaced\nline2')
  await expect(page.locator('.pane.focus')).toHaveAttribute('data-group', group)
  await expect(page.locator('.pane:not(.focus):visible .source-editor textarea')).toHaveValue('one\ntwo\nunsaved')
  console.log('PASS clicking an unfocused split opens in that terminal group, preserving the other view')
} finally {
  // The intentionally dirty fixture must not block shutdown on the native discard dialog.
  await app.evaluate(({ dialog, clipboard }, text) => {
    dialog.showMessageBoxSync = () => 1
    clipboard.writeText(text)
  }, clipboardText)
  await app.close()
}
