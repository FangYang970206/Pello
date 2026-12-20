import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { _electron as electron } from 'playwright'

const data = fs.mkdtempSync(path.join(os.tmpdir(), 'pello-input-paste-'))
fs.writeFileSync(path.join(data, 'sample.txt'), 'unchanged')
fs.writeFileSync(path.join(data, 'workbench.json'), JSON.stringify({
  settings: { layout: 'balanced', restore: false, autoCheckUpdates: false },
  projects: [{ id: 'p', path: data, name: 'Paste', host: 'local', agent: 'shell' }]
}))
const env = { ...process.env, AWB_USER_DATA: data }
delete env.ELECTRON_RUN_AS_NODE
const app = await electron.launch({ args: ['.'], env })
const original = await app.evaluate(({ clipboard }) => clipboard.readText())
try {
  const page = await app.firstWindow()
  page.setDefaultTimeout(15000)
  page.on('pageerror', error => console.error(error))
  await page.locator('[data-a=proj]').first().click()
  await app.evaluate(({ Menu, clipboard }) => {
    clipboard.writeText('中文-paste')
    globalThis.popups = []
    Menu.prototype.popup = function (options) {
      globalThis.popups.push(this.items.map(item => item.id || item.role || item.label))
      const paste = this.items.find(item => item.role === 'paste')
      if (globalThis.choosePaste && paste?.enabled) paste.click({}, options.window, options.window.webContents)
      options.callback?.()
    }
  })
  await page.keyboard.press('Control+e')
  const query = page.locator('.file-name-search input')
  await query.fill('old')
  await query.selectText()
  await query.click({ button: 'right' })
  await page.waitForTimeout(150)
  const menus = () => app.evaluate(() => globalThis.popups)
  assert.ok((await menus())[0]?.includes('paste'), 'Editable field must offer native paste')
  assert.equal(await query.inputValue(), 'old', 'Dismissing the menu must not change the field')
  await app.evaluate(() => { globalThis.choosePaste = true })
  await query.selectText()
  await query.click({ button: 'right', position: { x: 9, y: 10 } })
  await page.waitForFunction(() => document.querySelector('.file-name-search input').value === '中文-paste')
  assert.equal((await menus()).length, 2)
  await query.press('Control+z')
  assert.equal(await query.inputValue(), 'old')
  await query.selectText()
  await query.click({ button: 'right', modifiers: ['Control'], position: { x: 9, y: 10 } })
  await page.waitForFunction(() => document.querySelector('.file-name-search input').value === '中文-paste')
  assert.equal((await menus()).length, 2, 'Direct paste must not open a second menu')
  await query.press('Control+z')
  assert.equal(await query.inputValue(), 'old', 'Direct paste is a single undoable action')
  await page.evaluate(() => {
    const original = navigator.clipboard.readText
    navigator.clipboard.readText = () => new Promise(resolve => {
      window.finishPaste = () => {
        navigator.clipboard.readText = original
        resolve('late clipboard')
      }
    })
  })
  await query.click({ button: 'right', modifiers: ['Control'] })
  await query.evaluate(node => { node.blur(); window.finishPaste() })
  assert.equal(await query.inputValue(), 'old', 'A delayed read must not paste after focus has moved')
  await query.fill('')
  const project = page.locator('[data-a=proj][data-id=p]')
  await project.press('F2')
  const rename = page.getByRole('textbox', { name: '新名称', exact: true })
  await rename.selectText()
  await rename.click({ button: 'right', position: { x: 10, y: 10 } })
  await page.waitForFunction(() => document.querySelector('.sidebar-name-editor input')?.value === '中文-paste')
  await rename.press('Escape')
  assert.equal(await rename.count(), 0)
  assert.ok((await project.innerText()).includes('Paste'))
  const row = page.locator('[data-a=preview][data-id="sample.txt"]')
  await row.click({ button: 'right' })
  await page.waitForTimeout(100)
  assert.ok((await menus()).at(-1).includes('reload'))
  await row.click()
  const editor = page.locator('.source-editor textarea')
  await editor.press('Control+f')
  const find = page.locator('.pane.focus .document-search input').first()
  await find.focus()
  await find.click({ button: 'right' })
  await page.waitForFunction(() => document.querySelector('.pane.focus .document-search input').value === '中文-paste')
  assert.equal(await editor.inputValue(), 'unchanged')
  await find.press('Escape')
  await app.evaluate(() => { globalThis.choosePaste = false })
  await editor.click({ button: 'right' })
  await page.waitForTimeout(100)
  assert.ok((await menus()).at(-1).includes('reload'), 'The document retains its own menu')
  const previous = (await menus()).length
  await editor.click({ button: 'right', modifiers: ['Control'] })
  await page.waitForFunction(() => document.activeElement?.tagName === 'TEXTAREA')
  await page.waitForTimeout(100)
  assert.equal((await menus()).length, previous + 1)
  assert.ok((await menus()).at(-1).includes('reload'))
  assert.equal(await editor.inputValue(), 'unchanged')
  console.log('PASS native input paste, Ctrl + right click, focus changes, selection, cancel, undo, nested search, file and editor menus')
} finally {
  await app.evaluate(({ clipboard }, text) => clipboard.writeText(text), original)
  await app.close()
}
