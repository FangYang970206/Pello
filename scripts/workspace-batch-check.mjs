import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { _electron as electron } from 'playwright'
import { installDocumentHarness, openNativeMenu } from './fixtures/document-harness.mjs'

const data = fs.mkdtempSync(path.join(os.tmpdir(), 'pello-workspace-batch-'))
const root = path.join(data, 'project')
const shots = path.resolve('output/playwright/workspace-batch')
fs.mkdirSync(shots, { recursive: true })
for (const name of ['bundle', 'copies', 'moved', 'retry-target']) fs.mkdirSync(path.join(root, name), { recursive: true })
for (const name of ['alpha.txt', 'beta.txt', 'retry-a.txt', 'retry-b.txt']) fs.writeFileSync(path.join(root, name), name)
fs.writeFileSync(path.join(root, 'bundle', 'child.txt'), 'nested')
fs.writeFileSync(path.join(root, 'bundle', '中文 文件.txt'), 'Unicode filename')
const shell = process.platform === 'win32' ? 'pwsh' : 'bash'
fs.writeFileSync(path.join(data, 'workbench.json'), JSON.stringify({
  settings: { layout: 'balanced', restore: true, defShell: shell, autoCheckUpdates: false },
  projects: [{ id: 'p', name: 'Batch', host: 'local', path: root, agent: 'shell' }],
  workSessions: { p: [{ id: 'batch-session', name: 'Batch session' }, { id: 'other-session', name: 'Other session' }] },
  activeSession: { p: 'batch-session' },
  sessions: { p: [
    { id: 'one', kind: 'shell', shell, sessionId: 'batch-session' },
    { id: 'two', kind: 'shell', shell, sessionId: 'batch-session' },
    { id: 'other', kind: 'shell', shell, sessionId: 'other-session' }
  ] }
}))
const env = { ...process.env, AWB_USER_DATA: data }
delete env.ELECTRON_RUN_AS_NODE
const waitFor = async (fn) => {
  for (let attempt = 0; attempt < 120; attempt++) {
    if (await fn()) return
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  assert.fail('Timed out waiting for workspace operation')
}
const app = await electron.launch({ args: ['.'], env })
try {
  const page = await app.firstWindow()
  page.setDefaultTimeout(10000)
  await installDocumentHarness(app, page, false)
  await app.evaluate(({ dialog }) => {
    const showOpen = dialog.showOpenDialog
    globalThis.batchDownloadPicks = 0
    dialog.showOpenDialog = (window, options) => {
      if (options.title !== '选择下载位置') return showOpen.call(dialog, window, options)
      globalThis.batchDownloadPicks++
      return Promise.resolve({ canceled: true, filePaths: [] })
    }
    dialog.showMessageBoxSync = () => 1
  })
  const panel = page.getByRole('complementary', { name: '文件面板' })
  const file = (name) => page.locator(`[data-a=preview][data-id="${name}"]`)
  const dir = (name) => page.locator(`[data-a=tog][data-id="${name}"]`)
  const tab = (id) => page.locator(`[data-a=tab][data-id="${id}"]`)
  const editor = page.locator('.pane.focus').getByRole('textbox', { name: '文件内容', exact: true })
  const selectMore = (item) => item.click({ modifiers: ['Control'] })
  await tab('one').waitFor()
  if (!await panel.isVisible()) await page.getByRole('button', { name: '显示文件面板' }).click()
  await panel.getByRole('radio', { name: '文件', exact: true }).click()
  await file('alpha.txt').click()
  await selectMore(file('beta.txt'))
  assert.deepEqual((await openNativeMenu(app, file('alpha.txt'))).labels, ['复制', '移动到…', '删除'], 'Local multiselection omits Download')
  const pressed = await page.locator('[data-a=preview][aria-pressed=true]').count()
  const menu = await openNativeMenu(app, tab('one'))
  await page.getByRole('radio', { name: '常用文本' }).click()
  const hint = await page.getByText('右键添加分类和常用文本').count()
  assert.deepEqual({ pressed, closeFiles: menu.labels.includes('关闭所有文件'), closeTerms: menu.labels.includes('关闭所有终端'), hint },
    { pressed: 2, closeFiles: true, closeTerms: true, hint: 1 })
  const library = page.getByRole('group', { name: '常用文本', exact: true })
  const empty = page.getByText('右键添加分类和常用文本')
  const bounds = await library.boundingBox(), hintBounds = await empty.boundingBox()
  assert.ok(Math.abs(bounds.y + bounds.height / 2 - hintBounds.y - hintBounds.height / 2) < 3)
  assert.ok(Math.abs(bounds.x + bounds.width / 2 - hintBounds.x - hintBounds.width / 2) < 3)
  assert.ok(await empty.evaluate((node) => parseFloat(getComputedStyle(node).fontSize) >= 12))
  await page.screenshot({ path: path.join(shots, 'empty-light.png') })
  await openNativeMenu(app, library, 'add-text')
  const name = page.getByRole('textbox', { name: '添加常用文本' })
  await name.fill('示例')
  await name.press('Enter')
  await editor.waitFor()
  const highlight = page.locator('.pane.focus .source-highlight')
  for (const [body, token] of [
    ['普通文本内容，明天再检查。', null],
    ['echo "hello"\ngit status\n', 'echo'],
    ['def hello():\n    print("hello")\n', 'def'],
    ['{"status": true}', 'true'],
    ['const answer = 42;', 'const']
  ]) {
    await editor.fill(body)
    if (token) assert.ok((await highlight.locator('[class^=hljs-]').allTextContents()).includes(token), body)
    else assert.equal(await highlight.locator('[class^=hljs-]').count(), 0)
  }
  await editor.press('Control+s')
  await waitFor(() => JSON.parse(fs.readFileSync(path.join(data, 'workbench.json'), 'utf8')).terminalLibrary?.[0]?.text === 'const answer = 42;')
  console.log('PASS centered empty state, inline creation, and live plain text, Shell, Python, JSON and JavaScript highlighting')

  await panel.getByRole('radio', { name: '文件', exact: true }).click()
  await dir('bundle').dblclick()
  const copyLabels = ['复制名称', '复制引用', '复制文件或文件夹']
  const child = file('bundle/child.txt')
  const singleMenu = await openNativeMenu(app, child)
  assert.equal(singleMenu.labels.includes('下载…'), false, 'Local file menu omits Download')
  assert.ok(singleMenu.labels.includes('另存为…'))
  assert.equal((await openNativeMenu(app, dir('bundle'), undefined, 'Shift+F10')).labels.includes('下载…'), false, 'Local folder keyboard menu omits Download')
  assert.deepEqual(singleMenu.submenus['复制'], copyLabels)
  assert.deepEqual(singleMenu.submenus['复制路径'], ['复制完整路径', '复制项目相对路径'])
  const readClipboard = () => app.evaluate(({ clipboard }) => clipboard.readText())
  async function copyText(owner, command, expected, key) {
    await app.evaluate(({ clipboard }) => clipboard.writeText('before tree copy'))
    await openNativeMenu(app, owner, command, key)
    await waitFor(async () => await readClipboard() !== 'before tree copy')
    assert.equal(await readClipboard(), expected)
  }
  await copyText(child, 'copy-name', 'child.txt')
  await copyText(child, 'copy-reference', '@bundle/child.txt', 'Shift+F10')
  await copyText(dir('bundle'), 'copy-reference', '@bundle')
  const filenameSearch = panel.getByRole('textbox', { name: '搜索文件' })
  await filenameSearch.fill('中文 文件')
  const result = panel.locator('[data-a=search-file][data-id="bundle/中文 文件.txt"]')
  assert.equal((await openNativeMenu(app, result)).labels.includes('下载…'), false, 'Local search result menu omits Download')
  await copyText(result, 'copy-name', '中文 文件.txt')
  await copyText(result, 'copy-reference', '@bundle/中文 文件.txt')
  await filenameSearch.clear()

  await file('alpha.txt').click()
  await selectMore(dir('bundle'))
  await selectMore(file('bundle/child.txt'))
  await selectMore(file('beta.txt'))
  assert.equal(await panel.locator('[aria-pressed=true][data-id]').count(), 4)
  assert.equal(await page.getByRole('tab').filter({ hasText: 'beta.txt' }).count(), 0)
  await page.screenshot({ path: path.join(shots, 'selection-light.png') })
  const multipleMenu = await openNativeMenu(app, file('beta.txt'))
  assert.deepEqual(multipleMenu.submenus['复制'], copyLabels)
  await openNativeMenu(app, file('alpha.txt'), 'copy')
  await copyText(file('beta.txt'), 'copy-name', 'alpha.txt bundle child.txt beta.txt')
  await copyText(child, 'copy-reference', '@alpha.txt @bundle @bundle/child.txt @beta.txt')
  assert.equal(await panel.locator('[aria-pressed=true][data-id]').count(), 4)
  await assert.rejects(page.evaluate(() => window.awb.treeCopyText('p', ['alpha.txt', '../outside'], 'reference')), /非法文件路径/)
  assert.equal(await readClipboard(), '@alpha.txt @bundle @bundle/child.txt @beta.txt')
  await copyText(dir('copies'), 'copy-name', 'copies')
  assert.equal(await panel.locator('[aria-pressed=true][data-id]').count(), 1)
  console.log('PASS file and folder names and @references, keyboard and filename search menus, mixed multi-selection and exact clipboard text')
  await waitFor(async () => (await openNativeMenu(app, dir('copies'))).labels.includes('粘贴到此处'))
  await openNativeMenu(app, dir('copies'), 'paste')
  await waitFor(() => fs.existsSync(path.join(root, 'copies', 'beta.txt')))
  assert.ok(fs.existsSync(path.join(root, 'copies/bundle/child.txt')), (await panel.getByRole('alert').allTextContents()).join('\n'))
  assert.equal(fs.readFileSync(path.join(root, 'copies/bundle/child.txt'), 'utf8'), 'nested')
  assert.equal(fs.existsSync(path.join(root, 'copies/child.txt')), false)
  fs.writeFileSync(path.join(root, 'copies/alpha.txt'), 'keep destination')
  await dir('copies').press('Control+v')
  await page.getByRole('alert').filter({ hasText: 'alpha.txt' }).waitFor()
  assert.equal(fs.readFileSync(path.join(root, 'copies/alpha.txt'), 'utf8'), 'keep destination')

  await assert.rejects(page.evaluate(() => window.awb.transferDownloadMany('p', [{ path: 'alpha.txt', dir: false }])), /请选择远程对象/)
  assert.equal(await app.evaluate(() => globalThis.batchDownloadPicks), 0)

  const dialog = page.getByRole('dialog')
  await file('retry-a.txt').click()
  await selectMore(file('retry-b.txt'))
  await openNativeMenu(app, file('retry-a.txt'), 'move')
  await dialog.getByRole('button', { name: 'retry-target', exact: true }).click()
  fs.unlinkSync(path.join(root, 'retry-b.txt'))
  const submitMove = () => dialog.getByRole('button', { name: '移动到此处' }).click()
  await submitMove()
  await dialog.getByRole('alert').filter({ hasText: 'retry-b.txt' }).waitFor()
  assert.ok(fs.existsSync(path.join(root, 'retry-target/retry-a.txt')))
  fs.writeFileSync(path.join(root, 'retry-b.txt'), 'restored')
  await submitMove()
  await dialog.waitFor({ state: 'detached' })
  assert.equal(fs.readFileSync(path.join(root, 'retry-target/retry-b.txt'), 'utf8'), 'restored')

  await file('alpha.txt').click()
  await editor.fill('unsaved move draft')
  await selectMore(file('beta.txt'))
  await file('beta.txt').dragTo(dir('moved'))
  await file('moved/beta.txt').waitFor()
  assert.equal(fs.existsSync(path.join(root, 'alpha.txt')), false)
  assert.equal(await editor.inputValue(), 'unsaved move draft')
  await editor.press('Control+s')
  await waitFor(() => fs.readFileSync(path.join(root, 'moved', 'alpha.txt'), 'utf8') === 'unsaved move draft')
  console.log('PASS remote-only download visibility, mixed selection and ancestor deduplication, copy/paste, collision protection and draft-safe drag move')

  await file('moved/alpha.txt').click()
  await selectMore(file('moved/beta.txt'))
  await openNativeMenu(app, file('moved/beta.txt'), 'trash')
  await dialog.getByText('moved/alpha.txt', { exact: true }).waitFor()
  await dialog.getByText('moved/beta.txt', { exact: true }).waitFor()
  await dialog.getByRole('button', { name: '取消' }).click()
  assert.ok(fs.existsSync(path.join(root, 'moved/alpha.txt')))
  await openNativeMenu(app, file('moved/beta.txt'), 'trash')
  await dialog.getByRole('button', { name: '移入回收站', exact: true }).click()
  await file('moved/beta.txt').waitFor({ state: 'detached' })
  assert.equal(fs.existsSync(path.join(root, 'moved/alpha.txt')), false)
  assert.equal(fs.existsSync(path.join(root, 'moved/beta.txt')), false)
  assert.ok(fs.existsSync(path.join(root, 'copies/beta.txt')))

  await dir('copies').dblclick()
  await file('copies/alpha.txt').click()
  await editor.fill('unsaved close draft')
  await file('copies/beta.txt').click()
  const betaTabs = page.getByRole('tab').filter({ hasText: 'beta.txt' })
  await openNativeMenu(app, betaTabs, 'split-right')
  await betaTabs.last().waitFor()
  await waitFor(async () => await betaTabs.count() === 2)
  await openNativeMenu(app, betaTabs.last(), 'close-files')
  await dialog.getByText('确认后将放弃 1 个文件的未保存更改。').waitFor()
  await dialog.getByRole('button', { name: '取消' }).click()
  await page.getByRole('tab').filter({ hasText: 'alpha.txt' }).click()
  assert.equal(await editor.inputValue(), 'unsaved close draft')
  await openNativeMenu(app, tab('one'), 'close-files')
  await dialog.getByRole('button', { name: '放弃并关闭' }).click()
  await waitFor(async () => await page.getByRole('tab').count() === 2)
  assert.equal(fs.readFileSync(path.join(root, 'copies/alpha.txt'), 'utf8'), 'keep destination')
  await openNativeMenu(app, tab('two'), 'close-terminals')
  await dialog.getByText('将结束当前会话的 2 个终端。').waitFor()
  await dialog.getByRole('button', { name: '取消' }).click()
  assert.equal(await page.getByRole('tab').count(), 2)
  await openNativeMenu(app, tab('two'), 'close-terminals')
  await dialog.getByRole('button', { name: '关闭所有终端' }).click()
  await tab('two').waitFor({ state: 'detached' })
  assert.equal(await page.getByRole('tab').count(), 0)
  await page.locator('[data-a=side-session][data-id=other-session]').click()
  await tab('other').waitFor()
  console.log('PASS confirmed batch trash, dirty-file close and terminal close with cancellation')
} finally {
  await app.close()
  fs.rmSync(data, { recursive: true, force: true, maxRetries: 5 })
}
