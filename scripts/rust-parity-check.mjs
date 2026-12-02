import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { launchWorkbench } from './fixtures/launch-workbench.mjs'

process.env.AWB_SHELL ??= 'tauri'

const data = fs.mkdtempSync(path.join(os.tmpdir(), 'pello-rust-parity-'))
const shots = path.resolve('output/playwright/rust-parity')
fs.mkdirSync(shots, { recursive: true })
fs.writeFileSync(path.join(data, 'sample.json'), '{"name":"Pello","value":1}\n')
fs.writeFileSync(path.join(data, 'workbench.json'), JSON.stringify({
  settings: { theme: 'light', restore: false, layout: 'balanced', defShell: process.platform === 'win32' ? 'pwsh' : 'bash', autoCheckUpdates: false },
  projects: [{ id: 'p', name: 'Parity', host: 'local', path: data, branch: '', agent: 'shell' }],
  terminalLibrary: [{ id: 'commands', name: 'Commands', kind: 'category', parentId: null }, { id: 'text', name: 'Greeting', text: 'echo hello', kind: 'text', parentId: 'commands' }]
}))
const app = await launchWorkbench({ env: { ...process.env, AWB_USER_DATA: data } })
try {
  const page = await app.firstWindow()
  await page.waitForFunction(() => document.querySelector('[data-a=settings]') && document.documentElement.dataset.palette)
  assert.equal((await page.evaluate(() => window.awb.meta())).version, '0.1.20')
  await page.getByRole('radio', { name: '常用文本', exact: true }).click()
  const category = page.getByRole('button', { name: 'Commands', exact: true })
  if (await category.getAttribute('aria-expanded') === 'false') await category.click()
  await page.getByRole('button', { name: 'Greeting', exact: true }).click()
  const source = page.locator('.pane.focus').getByRole('textbox', { name: '文件内容', exact: true })
  await source.waitFor()
  await source.fill('echo updated\necho 中文')
  await source.press('Control+s')
  await page.waitForFunction(async () => (await window.awb.getState()).db.terminalLibrary.find((e) => e.id === 'text')?.text === 'echo updated\necho 中文')
  console.log('PASS native Tauri: snippet opens as a document and saves through Rust')
  fs.writeFileSync(app.menuFile, 'pin')
  await page.locator('[data-a=proj][data-id=p]').click({ button: 'right' })
  await page.waitForFunction(async () => (await window.awb.getState()).db.projects.find((p) => p.id === 'p')?.pinned)
  const nativeMenu = JSON.parse(fs.readFileSync(`${app.menuFile}.json`, 'utf8'))
  assert.deepEqual(nativeMenu.filter((item) => item.id).map((item) => item.id), ['reveal', 'copy-full', 'pin', 'rename', 'remove'])
  await page.getByRole('radio', { name: '文件', exact: true }).click()
  await page.locator('[data-a=preview][data-id="sample.json"]').click()
  await page.locator('.pane.focus .structured-source .cm-content').waitFor()
  fs.writeFileSync(app.menuFile, 'json-format')
  await page.locator('.pane.focus .file-content').dispatchEvent('contextmenu')
  await page.waitForFunction(() => document.querySelector('.pane.focus .cm-content')?.textContent.includes('  "name"'))
  await page.locator('.pane.focus .cm-content').press('Control+s')
  await page.waitForFunction(async () => (await window.awb.gitRead('p', 'sample.json')).text.includes('\n  "name"'))
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(data, 'sample.json'), 'utf8')), { name: 'Pello', value: 1 })
  console.log('PASS native Tauri: sidebar native menu and structured JSON formatting/save')

  for (const [theme, width, height, size] of [['light', 1440, 900, 12], ['dark', 1024, 680, 16]]) {
    await page.evaluate(async ({ theme, size }) => {
      const { db } = await window.awb.getState()
      await window.awb.saveSettings({ ...db.settings, theme, uiFontSize: size })
    }, { theme, size })
    // Reload applies a backend settings write exactly as a fresh launch does.
    await page.reload()
    await page.waitForFunction((theme) => document.documentElement.dataset.palette === theme, theme)
    await app.resize(width, height)
    await page.getByRole('radio', { name: '常用文本', exact: true }).click()
    const category = page.getByRole('button', { name: 'Commands', exact: true })
    if (await category.getAttribute('aria-expanded') === 'false') await category.click()
    await page.getByRole('button', { name: 'Greeting', exact: true }).click()
    assert.equal(await page.locator('.pane.focus').getByRole('textbox', { name: '文件内容', exact: true }).inputValue(), 'echo updated\necho 中文')
    await page.screenshot({ path: path.join(shots, `${theme}-${width}.png`) })
    const bounds = await page.evaluate(() => ({width: innerWidth, scroll: document.documentElement.scrollWidth}))
    assert.ok(bounds.scroll <= bounds.width, JSON.stringify(bounds))
  }
  console.log('PASS native Tauri: persisted snippets, light/dark, 1440×900 and 1024×680, font sizes 12/16')
} finally {
  await app.close()
  fs.rmSync(data, { recursive: true, force: true })
}
