import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { _electron as electron } from 'playwright'
import { installDocumentHarness, openNativeMenu } from './fixtures/document-harness.mjs'

const data = fs.mkdtempSync(path.join(os.tmpdir(), 'pello-shell-input-'))
const shots = path.resolve('output/playwright/shell-input-tools')
fs.mkdirSync(shots, { recursive: true })

async function dragToRoot(page, source, screenshot) {
  const sourceBox = await source.boundingBox()
  const startX = sourceBox.x + sourceBox.width / 2, startY = sourceBox.y + sourceBox.height / 2
  await page.mouse.move(startX, startY)
  await page.mouse.down()
  try {
    // The destination appears only after a real drag has started.
    await page.mouse.move(startX, startY + 10, { steps: 3 })
    const rootDrop = page.locator('.snippet-root-drop')
    await rootDrop.waitFor()
    const rootBox = await rootDrop.boundingBox()
    const x = rootBox.x + rootBox.width / 2, y = rootBox.y + rootBox.height / 2
    await page.mouse.move(x, y)
    await page.mouse.move(x + 1, y)
    await page.locator('.snippet-root-drop[data-drop-target=true]').waitFor()
    if (screenshot) await page.screenshot({ path: path.join(shots, screenshot) })
  } finally { await page.mouse.up() }
  await page.locator('.snippet-root-drop').waitFor({ state: 'detached' })
  assert.equal(await page.getByRole('dialog').count(), 0)
}

fs.writeFileSync(path.join(data, 'fixture.txt'), 'SEARCH_FIXTURE\n')
const probe = path.join(data, 'agent.cjs')
fs.writeFileSync(probe, String.raw`
process.stdin.setRawMode?.(true)
process.stdin.setEncoding('utf8')
process.stdout.write('\x1b[?2004hAGENT_PASTE_READY\r\n')
let pending = ''
process.stdin.on('data', (data) => {
  pending += data
  const match = /\x1b\[200~([\s\S]*?)\x1b\[201~/.exec(pending)
  if (!match) return
  pending = pending.slice(match.index + match[0].length)
  process.stdout.write('AGENT_PASTED:' + JSON.stringify(match[1]) + '\r\n')
})
`)
const windows = process.platform === 'win32'
const quote = (value) => `'${value.replaceAll("'", windows ? "''" : "'\\''")}'`
const shell = windows ? 'pwsh' : 'bash'
const shellTabs = [{ id: 'bash', kind: 'shell', shell: 'bash' }]
if (windows) shellTabs.push({ id: 'cmd', kind: 'shell', shell: 'cmd' }, { id: 'pwsh', kind: 'shell', shell: 'pwsh' })
fs.writeFileSync(path.join(data, 'workbench.json'), JSON.stringify({
  settings: { theme: 'dark', layout: 'balanced', restore: true, defShell: shell },
  projects: [{ id: 'p', name: 'Shell input', host: 'local', path: data, agent: 'shell' }],
  sessions: { p: [...shellTabs, { id: 'agent', kind: 'fixture', shell }] },
  custom: [{ id: 'fixture', name: 'Agent fixture', cmd: `${windows ? '& ' : ''}${quote(process.execPath)}`, args: quote(probe), letter: 'A', color: '#a9c3df', shell, env: [] }],
  activeTab: { p: 'bash' }
}))
const env = { ...process.env, AWB_USER_DATA: data }
delete env.ELECTRON_RUN_AS_NODE
const app = await electron.launch({ args: ['.'], env })
try {
  const page = await app.firstWindow()
  page.setDefaultTimeout(12000)
  await installDocumentHarness(app, page, false)
  await app.evaluate(({ Menu }) => {
    const popup = Menu.prototype.popup
    Menu.prototype.popup = function (options) {
      if (!globalThis.__captureSnippetMenu) return popup.call(this, options)
      globalThis.__captureSnippetMenu = false
      globalThis.__snippetMenu = this.items.filter((item) => item.type !== 'separator').map((item) => item.id)
      options?.callback?.()
    }
  })
  const tab = (id) => page.locator(`[data-a=tab][data-id=${id}]`)
  const terminal = () => page.locator('.pane.focus .xterm-helper-textarea')
  const waitForText = (id, text) => page.waitForFunction(([id, text]) => window.__awbBuffer?.(id)?.includes(text), [id, text])
  const run = async (id, command, expect) => {
    await tab(id).click()
    await waitForText(id, id === 'bash' ? '$' : '>')
    await terminal().pressSequentially(command)
    await waitForText(id, command)
    await page.waitForFunction(() => document.querySelectorAll('.pane.focus [data-terminal-syntax]').length > 1)
    const kinds = await page.locator('.pane.focus [data-terminal-syntax]').evaluateAll((nodes) => nodes.map((node) => node.dataset.terminalSyntax))
    for (const kind of expect) assert.ok(kinds.includes(kind), `${id}: ${kinds.join(', ')}`)
    await page.screenshot({ path: path.join(shots, `${id}-dark.png`) })
    await terminal().press('Enter')
  }
  await run('bash', 'git --version', ['command', 'option'])
  await waitForText('bash', 'git version')
  if (windows) {
    await run('cmd', 'dir /b', ['command', 'option'])
    await waitForText('cmd', 'fixture.txt')
    await tab('pwsh').click()
    await waitForText('pwsh', 'PS ')
    // PSReadLine's own colors are preserved. Disable it in this test shell to
    // exercise the fallback for Windows PowerShell installations without it.
    await terminal().pressSequentially('Remove-Module PSReadLine -ErrorAction SilentlyContinue')
    await terminal().press('Enter')
    await page.waitForFunction(() => window.__awbBuffer('pwsh').split('PS ').length >= 3)
    await run('pwsh', 'Write-Output "中文"', ['command', 'string'])
    await waitForText('pwsh', '中文')
  }
  console.log('PASS real shell syntax colors and command execution')

  await tab('bash').click()
  const modes = page.getByRole('radiogroup', { name: '文件面板模式' })
  const snippetsMode = modes.getByRole('radio', { name: '常用文本', exact: true })
  const searchMode = modes.getByRole('radio', { name: '搜索内容', exact: true })
  const search = page.getByRole('search').getByRole('textbox', { name: '搜索内容' })
  assert.deepEqual(await modes.getByRole('radio').evaluateAll((nodes) => nodes.map((node) => node.getAttribute('aria-label'))), ['文件', '变更', '搜索内容', '常用文本'])
  const changesMode = modes.getByRole('radio', { name: '变更', exact: true })
  await changesMode.focus()
  for (const mode of [searchMode, snippetsMode]) {
    // Radix defers focus and selects the radio while the arrow key is down.
    await page.keyboard.down('ArrowRight')
    try {
      await page.waitForFunction((node) => node === document.activeElement && node.getAttribute('aria-checked') === 'true', await mode.elementHandle())
    } finally {
      await page.keyboard.up('ArrowRight')
    }
  }
  await changesMode.click()
  await snippetsMode.press('Enter')
  assert.equal(await snippetsMode.getAttribute('aria-checked'), 'true')
  assert.equal(await search.count(), 0, 'Direct entry from Changes displays only the snippet library')
  const library = page.getByRole('group', { name: '常用文本', exact: true })
  const row = (name) => library.getByRole('button', { name, exact: true })
  const send = (name) => library.getByRole('button', { name: `发送常用文本 ${name}`, exact: true })
  const editor = () => page.locator('.pane.focus').getByRole('textbox', { name: '文件内容', exact: true })
  const snippetTab = (name) => page.getByRole('tab').filter({ has: page.getByText(name, { exact: true }) })
  async function saveText(name, text) {
    await editor().fill(text)
    await editor().press('Control+s')
    await page.waitForFunction(async ([name, text]) => (await window.awb.getState()).db.terminalLibrary.some((entry) => entry.name === name && entry.text === text), [name, text])
  }
  const contextAction = async (owner, action, input = 'mouse') => {
    await app.evaluate((_electron, action) => { globalThis.__documentMenuCommand = action }, action)
    if (input === 'keyboard') await owner.press('Shift+F10')
    else await owner.click({ button: 'right', ...(owner === library ? { position: { x: 12, y: 300 } } : {}) })
  }
  const expectMenu = async (owner, commands, input = 'mouse') => {
    await app.evaluate(() => { globalThis.__captureSnippetMenu = true; globalThis.__snippetMenu = null })
    if (input === 'keyboard') await owner.press('Shift+F10')
    else await owner.click({ button: 'right' })
    const items = await app.evaluate(async () => {
      for (let attempt = 0; attempt < 60 && !globalThis.__snippetMenu; attempt++) await new Promise((resolve) => setTimeout(resolve, 25))
      return globalThis.__snippetMenu
    })
    assert.deepEqual(items, commands)
  }
  assert.equal((await library.textContent()).trim(), '右键添加分类和常用文本')
  assert.equal(await page.getByRole('button', { name: '添加常用文本', exact: true }).count(), 0)
  await searchMode.click()
  await search.fill('SEARCH_FIXTURE')
  await snippetsMode.click()
  assert.equal(await modes.locator('[aria-checked=true]').count(), 1)
  const add = async (owner, name, text, input) => {
    await contextAction(owner, text === undefined ? 'add-category' : 'add-text', input)
    const field = library.getByRole('textbox', { name: text === undefined ? '添加分类' : '添加常用文本', exact: true })
    await field.waitFor()
    assert.equal(await field.evaluate((node) => node === document.activeElement), true)
    assert.equal(await page.getByRole('dialog').count(), 0)
    await field.fill(name)
    await field.press('Enter')
    await row(name).waitFor()
    if (text !== undefined) {
      await editor().waitFor()
      assert.equal(await editor().inputValue(), '')
      assert.equal(await send(name).isDisabled(), true)
      assert.equal(await snippetTab(name).getAttribute('aria-selected'), 'true')
      await saveText(name, text)
    }
  }
  await add(library, '命令')
  await row('命令').press('ArrowLeft')
  await contextAction(row('命令'), 'add-category', 'keyboard')
  const cancelled = library.getByRole('textbox', { name: '添加分类', exact: true })
  await cancelled.fill('未创建')
  await cancelled.press('Escape')
  await cancelled.waitFor({ state: 'detached' })
  assert.equal(await row('未创建').count(), 0)
  assert.equal(await row('命令').getAttribute('aria-expanded'), 'true')
  await add(row('命令'), '版本管理', undefined, 'keyboard')
  await add(row('版本管理'), '版本', 'printf "SNIPPET_SHELL_%s\\n" OK')
  await add(library, '检查', '检查中文 🐧\n第二行')
  await expectMenu(row('命令'), ['add-category', 'add-text', 'rename', 'delete'])
  await expectMenu(row('检查'), ['rename', 'edit', 'delete'], 'keyboard')
  assert.deepEqual(await library.locator('.snippet-row').allTextContents(), ['命令', '版本管理', '版本', '检查'])
  await row('命令').press('ArrowLeft')
  assert.equal(await row('版本').count(), 0)
  await row('命令').press('ArrowRight')
  await row('版本').waitFor()
  const snippet = row
  await snippet('版本').click()
  await editor().waitFor()
  assert.match(await editor().inputValue(), /SNIPPET_SHELL_%s/)
  assert.ok(!(await page.evaluate(() => window.__awbBuffer('bash'))).includes('SNIPPET_SHELL_'))
  await snippet('版本').dblclick()
  assert.equal(await snippetTab('版本').count(), 1)
  assert.ok(!(await page.evaluate(() => window.__awbBuffer('bash'))).includes('SNIPPET_SHELL_'), 'Opening a snippet writes nothing to the terminal')
  await tab('bash').click()
  await send('版本').click()
  await waitForText('bash', 'SNIPPET_SHELL_%s')
  assert.ok(!(await page.evaluate(() => window.__awbBuffer('bash'))).includes('SNIPPET_SHELL_OK'), 'Pasting does not submit the command')
  await terminal().press('Enter')
  await waitForText('bash', 'SNIPPET_SHELL_OK')

  await tab('agent').click()
  await waitForText('agent', 'AGENT_PASTE_READY')
  await send('检查').press('Enter')
  await waitForText('agent', 'AGENT_PASTED:"检查中文 🐧\\r第二行"')
  assert.ok(!(await page.evaluate(() => window.__awbBuffer('bash'))).includes('第二行'), 'The hidden shell does not receive the Agent paste')
  assert.equal((await page.evaluate(() => window.__awbBuffer('agent'))).split('AGENT_PASTED:').length, 2)
  if (windows) {
    await tab('cmd').click()
    await send('检查').click()
    await page.getByText('当前终端不支持安全粘贴多行文本或制表符', { exact: true }).waitFor()
    assert.ok(!(await page.evaluate(() => window.__awbBuffer('cmd'))).includes('第二行'))
  }
  await page.screenshot({ path: path.join(shots, 'snippets-dark.png') })
  await searchMode.click()
  assert.equal(await search.inputValue(), 'SEARCH_FIXTURE')
  assert.equal(await search.evaluate((node) => node === document.activeElement), true)
  await snippetsMode.click()
  const rename = async (from, to, title) => {
    await contextAction(row(from), 'rename')
    const field = library.getByRole('textbox', { name: title, exact: true })
    await field.fill(to)
    await field.press('Enter')
    await row(to).waitFor()
  }
  await rename('命令', '工具', '重命名分类')
  await rename('检查', '检查代码', '重命名常用文本')
  await contextAction(row('检查代码'), 'edit')
  await editor().waitFor()
  assert.equal(await page.getByRole('dialog', { name: '编辑常用文本' }).count(), 0)
  assert.equal(await snippetTab('检查代码').count(), 1)
  assert.equal(await editor().inputValue(), '检查中文 🐧\n第二行')
  await editor().fill('未保存的正文')
  const closeSnippet = snippetTab('检查代码').getByRole('button', { name: '关闭', exact: true })
  await closeSnippet.click()
  const unsaved = page.getByRole('dialog', { name: '文件尚未保存', exact: true })
  await unsaved.getByText('检查代码 有未保存的更改。', { exact: true }).waitFor()
  await unsaved.getByRole('button', { name: '取消', exact: true }).click()
  assert.equal(await editor().inputValue(), '未保存的正文')
  await saveText('检查代码', '更新后的文本')
  await page.screenshot({ path: path.join(shots, 'snippet-document-dark.png') })
  const dataEntries = () => JSON.parse(fs.readFileSync(path.join(data, 'workbench.json'), 'utf8')).terminalLibrary
  const assertParent = async (entry, parent) => {
    const id = await row(entry).getAttribute('data-entry-id')
    const parentId = parent ? await row(parent).getAttribute('data-entry-id') : null
    await page.waitForFunction(async ([id, parentId]) => (await window.awb.getState()).db.terminalLibrary.find((node) => node.id === id)?.parentId === parentId, [id, parentId])
    assert.equal(dataEntries().find((node) => node.id === id).parentId, parentId)
  }
  await row('版本管理').click()
  await row('检查代码').dragTo(row('版本管理'))
  await assertParent('检查代码', '版本管理')
  assert.equal(await row('版本管理').getAttribute('aria-expanded'), 'true', 'Dropping into a collapsed folder reveals the moved item')
  assert.equal(dataEntries().find((entry) => entry.name === '检查代码').text, '更新后的文本')
  await page.reload()
  await snippetsMode.click()
  await assertParent('检查代码', '版本管理')
  await dragToRoot(page, row('检查代码'), 'snippet-drag-root.png')
  await assertParent('检查代码', null)
  await add(library, '归档')
  await row('工具').dragTo(row('归档'))
  await assertParent('工具', '归档')
  await assertParent('版本', '版本管理')
  const archiveId = await row('归档').getAttribute('data-entry-id')
  const nestedId = await row('版本管理').getAttribute('data-entry-id')
  await row('归档').dragTo(row('版本管理'))
  await assertParent('归档', null)
  await assert.rejects(page.evaluate(([id, parentId]) => window.awb.updateTerminalLibrary({ action: 'move', id, parentId }), [archiveId, nestedId]), /不能将分类移到自身或其子分类/)
  await row('工具').dragTo(page.locator('#center'))
  await assertParent('工具', '归档')
  await dragToRoot(page, row('工具'))
  await assertParent('工具', null)
  const deleteCategory = page.getByRole('dialog', { name: '删除分类？', exact: true })
  await contextAction(row('归档'), 'delete')
  await deleteCategory.getByRole('button', { name: '删除', exact: true }).click()
  await row('归档').waitFor({ state: 'detached' })
  await contextAction(row('工具'), 'delete')
  await deleteCategory.getByText('同时删除该分类下的 2 个条目。').waitFor()
  await deleteCategory.getByRole('button', { name: '取消', exact: true }).click()
  await row('版本').waitFor()
  await contextAction(row('工具'), 'delete')
  await deleteCategory.getByRole('button', { name: '删除', exact: true }).click()
  await row('版本').waitFor({ state: 'detached' })
  assert.deepEqual(await library.locator('.snippet-row').allTextContents(), ['检查代码'])
  await contextAction(row('检查代码'), 'delete')
  await page.getByRole('dialog', { name: '删除常用文本？' }).getByRole('button', { name: '删除', exact: true }).click()
  await snippet('检查代码').waitFor({ state: 'detached' })
  assert.equal(await library.locator('.snippet-row').count(), 0)
  console.log('PASS inline creation and rename, shared document editing, send-only paste into Shell and Agent, and drag/drop persistence')
} finally { await app.close().catch(() => {}) }

for (const [dpi, width, height, theme, language, uiFontSize] of [
  [1, 1440, 900, 'dark', 'zh-CN', 12], [1.25, 1024, 680, 'light', 'en', 16],
  [1.5, 1440, 900, 'light', 'zh-CN', 12], [2, 1024, 680, 'dark', 'en', 16]
]) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'pello-shell-layout-'))
  fs.writeFileSync(path.join(profile, 'workbench.json'), JSON.stringify({
    settings: { layout: 'balanced', language, theme, uiFontSize, restore: false },
    projects: [{ id: 'p', name: 'Project', host: 'local', path: data, agent: 'shell' }],
    terminalSnippets: [{ id: 's', category: 'Category', name: 'A saved snippet with a long name', text: 'example' }]
  }))
  const instance = await electron.launch({ args: ['.', `--force-device-scale-factor=${dpi}`], env: { ...env, AWB_USER_DATA: profile } })
  try {
    const page = await instance.firstWindow()
    page.setDefaultTimeout(10000)
    await installDocumentHarness(instance, page, false)
    await instance.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setContentSize(...size), [width, height])
    await page.waitForFunction(([w, h, d]) => innerWidth === w && innerHeight === h && devicePixelRatio === d, [width, height, dpi])
    const rightResize = page.locator('.right-resize')
    const sideResize = page.locator('.sidebar-resize')
    for (let i = 0; i < 6; i++) await rightResize.press('ArrowRight')
    for (let i = 0; i < 6; i++) await sideResize.press('ArrowLeft')
    await page.locator('[data-a=file-search]').click()
    const filter = page.locator('.temporary-group .sidebar-machine-filter')
    const plus = page.locator('[data-a=temporary-session]')
    const snippets = page.locator('[data-a=rmode][data-id=snippets]')
    const input = page.locator('.project-search-input input')
    await input.fill('example')
    assert.ok((await input.boundingBox()).width >= 64)
    await snippets.click()
    const entry = page.locator('.snippet-row:not([aria-expanded])')
    await entry.waitFor()
    assert.equal(await page.locator('.snippet-row[aria-expanded]').textContent(), 'Category')
    const migrated = JSON.parse(fs.readFileSync(path.join(profile, 'workbench.json'), 'utf8'))
    assert.equal(migrated.terminalLibrary.find((entry) => entry.id === 's').parentId, migrated.terminalLibrary.find((entry) => entry.kind === 'category').id)
    assert.equal(migrated.terminalLibrary.find((entry) => entry.id === 's').text, 'example')
    assert.equal(await input.count(), 0)
    const snippetBox = await snippets.boundingBox(), collapseBox = await page.locator('.right [data-a=right]').boundingBox()
    assert.ok(snippetBox.x + snippetBox.width <= collapseBox.x || collapseBox.x + collapseBox.width <= snippetBox.x)
    const filterBox = await filter.boundingBox(), plusBox = await plus.boundingBox()
    assert.ok(filterBox.x + filterBox.width <= plusBox.x)
    assert.equal(await page.locator('.temporary-group .sidebar-heading-label').evaluate((node) => node.scrollWidth <= node.clientWidth), true, 'The temporary-session label fits beside both controls')
    assert.equal(await filter.evaluate((node) => getComputedStyle(node).opacity), '0')
    await page.screenshot({ path: path.join(shots, `layout-${dpi}-${theme}-rest.png`) })
    await filter.press('Enter')
    await page.locator('.sidebar-filter-menu').getByRole('menuitemcheckbox').last().waitFor()
    await page.screenshot({ path: path.join(shots, `layout-${dpi}-${theme}.png`) })
    await page.keyboard.press('Escape')
    assert.equal(await filter.evaluate((node) => node === document.activeElement), true)
    await dragToRoot(page, entry, `snippet-drag-${dpi}-${theme}.png`)
    await page.waitForFunction(() => document.querySelector('.snippet-row:not([aria-expanded])')?.style.getPropertyValue('--snippet-depth') === '0')
    assert.equal(JSON.parse(fs.readFileSync(path.join(profile, 'workbench.json'), 'utf8')).terminalLibrary.find((entry) => entry.id === 's').parentId, null)
    const remove = async (row) => {
      await openNativeMenu(instance, row, 'delete')
      await page.getByRole('dialog').getByRole('button', { name: language === 'en' ? 'Delete' : '删除', exact: true }).click()
      await row.waitFor({ state: 'detached' })
    }
    await remove(entry)
    await remove(page.locator('.snippet-row[aria-expanded]'))
    const hint = page.getByText(language === 'en' ? 'Right-click to add categories and snippets' : '右键添加分类和常用文本')
    await hint.waitFor()
    const position = await hint.evaluate((node) => {
      const hint = node.getBoundingClientRect(), panel = node.parentElement.getBoundingClientRect()
      return { font: parseFloat(getComputedStyle(node).fontSize), x: hint.x + hint.width / 2 - panel.x - panel.width / 2, y: hint.y + hint.height / 2 - panel.y - panel.height / 2 }
    })
    assert.deepEqual({ font: position.font, centered: Math.abs(position.x) < 2 && Math.abs(position.y) < 2 }, { font: uiFontSize, centered: true })
    await page.screenshot({ path: path.join(shots, `snippet-empty-${dpi}-${theme}.png`) })
  } finally { await instance.close().catch(() => {}) }
}
console.log('PASS machine filter and snippets at 100%, 125%, 150% and 200% DPI, with narrow panels, light/dark themes and 12/16 px interface text')
