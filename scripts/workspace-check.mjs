import { installDocumentHarness, documentCommand } from './fixtures/document-harness.mjs'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron as electron } from 'playwright'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'awb-workspace-'))
const projectDir = path.join(data, 'project')
fs.mkdirSync(projectDir)
const shell = process.platform === 'win32' ? 'pwsh' : 'bash'
const quote = (value) => `'${value.replaceAll("'", process.platform === 'win32' ? "''" : "'\\''")}'`
const deep = 'src/main/java/com/example/cloud/project/service/internal'
fs.mkdirSync(path.join(projectDir, deep), { recursive: true })
fs.writeFileSync(path.join(projectDir, deep, 'Main.java'), 'class Main {}\n')
fs.writeFileSync(path.join(projectDir, 'note.txt'), 'original\r\n中文\r\n')
fs.writeFileSync(path.join(projectDir, 'overwrite.txt'), 'original overwrite\n')
fs.writeFileSync(path.join(projectDir, 'trash-me.txt'), 'before delete\n')
fs.writeFileSync(path.join(projectDir, 'rename-ui.txt'), 'before rename\n')
fs.mkdirSync(path.join(projectDir, 'rename-folder'))
fs.writeFileSync(path.join(projectDir, 'rename-folder', 'child.txt'), 'folder original\n')
fs.mkdirSync(path.join(projectDir, 'move-ui-dest'))
fs.writeFileSync(path.join(projectDir, 'move-ui.txt'), 'move original\n')
for (let i = 0; i < 80; i++) fs.writeFileSync(path.join(projectDir, `scroll-fixture-${String(i).padStart(2, '0')}.txt`), '')
const binary = Buffer.alloc(3_100_000)
for (let i = 0; i < binary.length; i++) binary[i] = (i * 37) % 256
fs.writeFileSync(path.join(projectDir, '二进制 文件.bin'), binary)
fs.mkdirSync(path.join(projectDir, 'node_modules', 'search-fixture'), { recursive: true })
fs.writeFileSync(path.join(projectDir, 'node_modules', 'search-fixture', 'hidden.txt'), 'fixture')
fs.writeFileSync(path.join(data, 'workbench.json'), JSON.stringify({
  settings: { layout: 'balanced', theme: 'dark', fontSize: 13, defShell: shell, defAgent: 'shell', restore: true, confirmKill: false },
  custom: [{ id: 'ui', name: 'UI fixture', cmd: `${process.platform === 'win32' ? '& ' : ''}${quote(process.execPath)}`,
    args: `${quote(path.join(root, 'scripts/fixtures/terminal-ui.cjs'))} ${quote(path.join(data, 'input.log'))}`, shell, letter: 'U', color: '#7fb2ff', env: [] }],
  projects: [{ id: 'p', name: 'Workspace regression', host: 'local', path: projectDir, agent: 'shell' }, { id: 'p2', name: 'Second project', host: 'local', path: projectDir, agent: 'shell' }],
  sessions: { p: [{ id: 'ui', kind: 'ui', shell }] }
}))
const failures = []
const check = async (name, run) => {
  try { await run(); console.log(`PASS ${name}`) }
  catch (error) { failures.push(name); console.error(`FAIL ${name}: ${error.message}`) }
}
const env = { ...process.env, AWB_USER_DATA: data }
delete env.ELECTRON_RUN_AS_NODE
const app = await electron.launch({ args: [root], cwd: root, env })
try {
  const page = await app.firstWindow()
  await installDocumentHarness(app, page)
  await page.evaluate(() => { window.__transferSnapshots = []; window.awb.onTransfer((value) => window.__transferSnapshots.push(value)) })
  const completed = async (task) => {
    const id = await task.getAttribute('data-transfer-id')
    await page.waitForFunction((id) => window.__transferSnapshots.some((value) => value.id === id && ['completed', 'cancelled'].includes(value.state)), id)
  }
  page.setDefaultTimeout(5000)
  await page.waitForFunction(() => window.__awbBuffer?.('ui')?.includes('FOOTER_VISIBLE'))
  await check('terminal footer fits inside the visible pane', async () => {
    const box = await page.evaluate(() => {
      const host = document.querySelector('.termhost').getBoundingClientRect()
      const screen = document.querySelector('.xterm-screen').getBoundingClientRect()
      return { bottom: screen.bottom, limit: host.bottom - 16, right: screen.right, rightLimit: host.right - 16 }
    })
    assert.ok(box.bottom <= box.limit + 1 && box.right <= box.rightLimit + 1, JSON.stringify(box))
  })
  await check('Alt-clicks reach the legacy terminal mouse protocol', async () => {
    const screen = await page.locator('.xterm-screen').boundingBox()
    await page.keyboard.down('Alt')
    try { await page.mouse.click(screen.x + 50, screen.y + 10) }
    finally { await page.keyboard.up('Alt') }
    await page.waitForFunction(() => window.__awbBuffer?.('ui')?.includes('CLICK_COUNT=1'), {}, { timeout: 1200 })
  })
  await page.evaluate(() => window.awb.ptyWrite('ui', 's'))
  await check('Alt-clicks reach the SGR terminal mouse protocol', async () => {
    const screen = await page.locator('.xterm-screen').boundingBox()
    await page.waitForFunction(() => window.__awbGeometry('ui').mouse === 'vt200')
    await page.keyboard.down('Alt')
    try { await page.mouse.click(screen.x + 100, screen.y + 10) }
    finally { await page.keyboard.up('Alt') }
    await page.waitForFunction(() => window.__awbBuffer?.('ui')?.includes('CLICK_COUNT=2'), {}, { timeout: 1200 })
  })
  await page.evaluate(() => { window.__terminalNode = document.querySelector('.termhost .xterm') })
  await check('changing terminal fonts retains the terminal instance and screen', async () => {
    await page.click('[data-a=settings]')
    await page.click('[data-a=sec][data-id=look]')
    await page.getByLabel('终端字体', { exact: true }).selectOption('JetBrains Mono')
    await page.getByLabel('字号', { exact: true }).selectOption('18')
    await page.click('[data-a=back]')
    assert.equal(await page.evaluate(() => window.__terminalNode === document.querySelector('.termhost .xterm')), true)
    // The PTY fixture redraws after receiving the font-triggered resize asynchronously.
    const restoredBuffer = await page.waitForFunction(() => {
      const text = window.__awbBuffer('ui')
      return text.includes('TERM_HEADER') && text.includes('FOOTER_VISIBLE') ? text : false
    })
    assert.ok((await restoredBuffer.jsonValue()).includes('TERM_HEADER'))
    await page.click('[data-a=settings]')
    await page.click('[data-a=sec][data-id=look]')
    await page.getByLabel('终端字体', { exact: true }).selectOption('Cascadia Mono')
    await page.getByLabel('字号', { exact: true }).selectOption('13')
    await page.click('[data-a=back]')
  })
  await check('project-search shortcuts work from the terminal without sending control bytes or rebuilding it', async () => {
    const input = page.locator('[data-term=ui] .xterm-helper-textarea')
    const log = path.join(data, 'input.log')
    const before = fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : ''
    await input.focus(); await page.keyboard.press('Control+e')
    const names = page.getByRole('textbox', { name: '搜索文件', exact: true })
    assert.equal(await names.evaluate((node) => document.activeElement === node), true)
    assert.equal(await names.getAttribute('placeholder'), null)
    await input.focus(); await page.keyboard.press('Control+Shift+f')
    const contents = page.getByRole('textbox', { name: '搜索内容', exact: true })
    assert.equal(await contents.evaluate((node) => document.activeElement === node), true)
    await contents.evaluate((node) => node.dispatchEvent(new KeyboardEvent('keydown', { key: 'e', ctrlKey: true, isComposing: true, bubbles: true })))
    assert.equal(await contents.evaluate((node) => document.activeElement === node), true)
    assert.equal(await page.evaluate(() => window.__terminalNode === document.querySelector('.termhost .xterm')), true)
    assert.equal(fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '', before)
  })
  await page.click('[data-a=rmode][data-id=files]')
  assert.equal(await page.getByRole('button', { name: '项目根目录', exact: true }).count(), 0)
  assert.equal(await page.locator('.right').getByText('忽略的目录', { exact: true }).count(), 0)
  await page.click('[data-a=preview][data-id="note.txt"]')
  await page.click('[data-a=tab][data-id=ui]')
  await check('opening files preserves terminal screen and input modes', async () => {
    assert.equal(await page.evaluate(() => window.__terminalNode === document.querySelector('.termhost .xterm')), true)
    assert.ok(await page.evaluate(() => window.__awbBuffer('ui').includes('TERM_HEADER')))
  })
  await check('directories expand beyond the former depth limit', async () => {
    let rel = ''
    for (const part of deep.split('/')) {
      rel += `${rel ? '/' : ''}${part}`
      const directory = page.locator(`[data-a=tog][data-id="${rel}"]`)
      await directory.click({ timeout: 1200 })
      assert.equal(await directory.getAttribute('aria-pressed'), 'true')
      assert.equal(await directory.getAttribute('aria-expanded'), 'false')
      await directory.press('ArrowRight')
    }
    assert.equal(await page.locator(`[data-a=preview][data-id="${deep}/Main.java"]`).count(), 1)
  })
  await check('drag target follows directory rows, file parents and selection on empty space', async () => {
    const transfer = await page.evaluateHandle(() => { const data = new DataTransfer(); data.items.add(new File(['x'], 'example.txt')); return data })
    const topDirectory = page.locator('[data-a=tog][data-id="src"]')
    await topDirectory.dispatchEvent('dragover', { dataTransfer: transfer })
    assert.equal(await topDirectory.evaluate((element) => element.classList.contains('drop-target')), true)
    await page.locator(`[data-a=preview][data-id="${deep}/Main.java"]`).dispatchEvent('dragover', { dataTransfer: transfer })
    assert.equal(await page.locator(`[data-a=tog][data-id="${deep}"]`).evaluate((element) => element.classList.contains('drop-target')), true)
    await topDirectory.click()
    await page.locator('.right .rlist').last().dispatchEvent('dragover', { dataTransfer: transfer })
    assert.equal(await topDirectory.evaluate((element) => element.classList.contains('drop-target')), true)
    await page.locator('.right .rlist').last().dispatchEvent('dragleave', { dataTransfer: transfer })
    await transfer.dispose()
  })
  await check('project and settings switches preserve search, selection and browsing scroll', async () => {
    const expectScroll = async (stage) => {
      try { await page.waitForFunction(() => document.querySelector('.right .rlist')?.scrollTop >= 390) }
      catch (error) {
        console.error('Scroll diagnostic', stage, await page.evaluate(() => ({ lists: [...document.querySelectorAll('.right .rlist')].map((node) => ({ top: node.scrollTop, height: node.scrollHeight, visible: node.clientHeight, label: node.getAttribute('aria-label') })), active: document.activeElement?.outerHTML.slice(0, 200) })))
        throw error
      }
    }
    const list = page.locator('.right .rlist').last()
    await list.evaluate((element) => { element.scrollTop = 400 })
    await expectScroll('initial')
    await page.locator('[data-a=proj][data-id=p2]').click()
    await page.waitForFunction(() => !!document.querySelector('[aria-label="文件树"][data-project=p2][aria-busy=false]'))
    await page.locator('[data-a=proj][data-id=p]').click()
    await expectScroll('project-return')
    assert.equal(await page.locator('[data-a=tog][data-id="src"]').getAttribute('aria-pressed'), 'true')
    await page.locator('[data-a=rmode][data-id=files]').click()
    await page.getByLabel('搜索文件').fill('scroll-fixture-42')
    await page.getByRole('button', { name: 'scroll-fixture-42.txt' }).waitFor()
    await page.click('[data-a=settings]')
    await page.click('[data-a=back]')
    assert.equal(await page.getByLabel('搜索文件').inputValue(), 'scroll-fixture-42')
    await page.getByLabel('搜索文件').fill('')
    await expectScroll('search-clear')
  })
  await check('search finds deep paths and clearing restores the expanded tree', async () => {
    await page.locator('[data-a=rmode][data-id=files]').click()
    const field = page.getByLabel('搜索文件')
    await field.fill('internal/Main.java')
    await page.getByRole('button', { name: `${deep}/Main.java` }).waitFor()
    await field.fill('no-such-file-xyz')
    await page.getByText('没有匹配的文件').waitFor()
    await field.fill('')
    assert.equal(await page.locator(`[data-a=preview][data-id="${deep}/Main.java"]`).count(), 1)
    await page.locator('[data-a=tog][data-id="src"]').press('ArrowLeft')
    await field.fill('internal/Main.java')
    await page.getByRole('button', { name: `${deep}/Main.java` }).click()
    assert.equal(await field.inputValue(), 'internal/Main.java')
    await page.locator(`[data-a=search-file][data-id="${deep}/Main.java"]`).waitFor()
    assert.equal(await page.getByRole('textbox', { name: '文件内容', exact: true }).inputValue(), 'class Main {}\n')
    assert.equal(await page.locator('[data-a=tog][data-id="src"]').getAttribute('aria-expanded'), 'false', 'Search selection must not expand the tree')
    await field.fill('')
    await page.locator('[data-a=tog][data-id="src"]').press('ArrowRight')
    await page.locator(`[data-a=preview][data-id="${deep}/Main.java"]`).waitFor()
    assert.equal(await page.locator(`[data-a=preview][data-id="${deep}/Main.java"]`).getAttribute('aria-pressed'), 'true')
  })
  await check('directory ignore rules can include previously ignored search results', async () => {
    const field = page.getByLabel('搜索文件')
    await field.fill('search-fixture/hidden.txt')
    await page.getByText('没有匹配的文件').waitFor()
    await page.click('[data-a=settings]')
    await page.click('[data-a=sec][data-id=general]')
    await page.getByText('文件搜索设置', { exact: true }).click()
    await page.getByLabel('搜索规则所属项目').selectOption('p')
    const rules = page.getByLabel('忽略的目录名称')
    const previous = await rules.inputValue()
    await rules.fill(previous.split(',').map((item) => item.trim()).filter((item) => item !== 'node_modules').join(', '))
    await page.getByRole('button', { name: '应用规则' }).click()
    await page.getByText('规则已保存', { exact: true }).waitFor()
    await page.click('[data-a=back]')
    await page.getByRole('button', { name: 'node_modules/search-fixture/hidden.txt' }).click()
    await page.locator('[data-a=search-file][data-id="node_modules/search-fixture/hidden.txt"]').waitFor()
    assert.equal(await page.getByRole('textbox', { name: '文件内容', exact: true }).inputValue(), 'fixture')
    assert.equal(await field.inputValue(), 'search-fixture/hidden.txt')
    await page.click('[data-a=settings]')
    await page.click('[data-a=sec][data-id=general]')
    await page.getByText('文件搜索设置', { exact: true }).click()
    await rules.fill(previous)
    await page.getByRole('button', { name: '应用规则' }).click()
    await page.getByText('规则已保存', { exact: true }).waitFor()
    await page.click('[data-a=back]')
    await field.fill('')
  })
  await check('single clicking files keeps separate tabs with their actual contents', async () => {
    await page.locator('[data-a=preview][data-id="note.txt"]').click()
    const note = await page.locator('.tab.on [data-a=tab]').getAttribute('data-id')
    await page.click(`[data-a=preview][data-id="${deep}/Main.java"]`)
    const java = await page.locator('.tab.on [data-a=tab]').getAttribute('data-id')
    assert.notEqual(note, java)
    await page.locator(`[data-a=tab][data-id="${note}"]`).click()
    assert.equal(await page.getByRole('textbox', { name: '文件内容', exact: true }).inputValue(), fs.readFileSync(path.join(projectDir, 'note.txt'), 'utf8').replaceAll('\r\n', '\n'))
    await page.locator(`[data-a=tab][data-id="${java}"]`).click()
    assert.equal(await page.getByRole('textbox', { name: '文件内容', exact: true }).inputValue(), fs.readFileSync(path.join(projectDir, deep, 'Main.java'), 'utf8'))
  })
  await check('tree path actions copy validated paths and reject traversal', async () => {
    await page.evaluate(() => window.awb.treeAction('p', 'note.txt', false, 'copy-full'))
    assert.equal(await app.evaluate(({ clipboard }) => clipboard.readText()), fs.realpathSync(path.join(projectDir, 'note.txt')))
    await page.evaluate(() => window.awb.treeAction('p', 'note.txt', false, 'copy-relative'))
    assert.equal(await app.evaluate(({ clipboard }) => clipboard.readText()), 'note.txt')
    await page.evaluate(() => window.awb.treeAction('p', '', true, 'copy-relative'))
    assert.equal(await app.evaluate(({ clipboard }) => clipboard.readText()), '.')
    await assert.rejects(page.evaluate(() => window.awb.treeAction('p', '../outside', false, 'copy-full')))
    await assert.rejects(page.evaluate(() => window.awb.treeAction('p', 'note.txt', true, 'reveal')))
  })
  await check('tree creation is exclusive and confined to the project', async () => {
    assert.equal(await page.evaluate(() => window.awb.treeCreate('p', '', '新目录', true)), '新目录')
    assert.equal(await page.evaluate(() => window.awb.treeCreate('p', '新目录', 'hello 世界.txt', false)), '新目录/hello 世界.txt')
    assert.equal(fs.readFileSync(path.join(projectDir, '新目录', 'hello 世界.txt'), 'utf8'), '')
    await assert.rejects(page.evaluate(() => window.awb.treeCreate('p', '新目录', 'hello 世界.txt', false)))
    await assert.rejects(page.evaluate(() => window.awb.treeCreate('p', '../outside', 'bad', false)))
    await assert.rejects(page.evaluate(() => window.awb.treeCreate('p', '', '../bad', false)))
  })
  if (process.platform === 'win32') await check('Windows rename rejects replacement and supports case-only changes', async () => {
    const name = path.join(projectDir, '重命名 Test.txt')
    const existing = path.join(projectDir, 'occupied.txt')
    fs.writeFileSync(name, 'original')
    fs.writeFileSync(existing, 'preserve')
    await assert.rejects(page.evaluate(() => window.awb.treeRename('p', '重命名 Test.txt', 'occupied.txt', false)))
    assert.equal(fs.readFileSync(name, 'utf8'), 'original')
    assert.equal(fs.readFileSync(existing, 'utf8'), 'preserve')
    assert.equal(await page.evaluate(() => window.awb.treeRename('p', '重命名 Test.txt', '重命名 test.txt', false)), '重命名 test.txt')
    assert.ok(fs.readdirSync(projectDir).includes('重命名 test.txt'))
    await assert.rejects(page.evaluate(() => window.awb.treeRename('p', '', 'new-root', true)))
    await assert.rejects(page.evaluate(() => window.awb.treeRename('p', 'occupied.txt', '../bad', false)))
  })
  if (process.platform === 'win32') await check('Windows project moves preserve a cancelled collision and reject moving into descendants', async () => {
    fs.mkdirSync(path.join(projectDir, 'move-src', 'nested'), { recursive: true })
    fs.mkdirSync(path.join(projectDir, 'move-dst'))
    fs.writeFileSync(path.join(projectDir, 'move-src', 'item.txt'), 'source')
    fs.writeFileSync(path.join(projectDir, 'move-dst', 'item.txt'), 'destination')
    await app.evaluate(({ dialog }) => {
      const original = dialog.showMessageBox
      dialog.showMessageBox = (window, options) => options?.title === '覆盖同名对象？'
        ? Promise.resolve({ response: 0, checkboxChecked: false }) : original.call(dialog, window, options)
    })
    assert.equal(await page.evaluate(() => window.awb.treeMove('p', 'move-src/item.txt', 'move-dst', false)), null)
    assert.equal(fs.readFileSync(path.join(projectDir, 'move-dst', 'item.txt'), 'utf8'), 'destination')
    await assert.rejects(page.evaluate(() => window.awb.treeMove('p', 'move-src', 'move-src/nested', true)))
    assert.equal(await page.evaluate(() => window.awb.treeMove('p', 'move-src/nested', 'move-dst', true)), 'move-dst/nested')
    assert.equal(fs.existsSync(path.join(projectDir, 'move-dst', 'nested')), true)
    await assert.rejects(page.evaluate(() => window.awb.treeMove('p', '', 'move-dst', true)))
  })
  if (process.platform === 'win32') await check('F2 rename preserves unsaved drafts and undo history', async () => {
    await page.evaluate(() => { window.__autosaveDelay = 2500 })
    try {
      const row = page.locator('[data-a=preview][data-id="rename-ui.txt"]')
      await row.click()
      const editor = page.getByRole('textbox', { name: '文件内容' })
      await editor.fill('unsaved rename draft')
      await row.press('F2')
      const rename = page.getByLabel('文件新名称')
      await rename.press('Escape')
      await row.waitFor()
      assert.equal(await row.evaluate((element) => document.activeElement === element), true)
      await row.press('F2')
      await rename.fill('renamed-ui.txt')
      await rename.press('Enter')
      await page.locator('[data-a=preview][data-id="renamed-ui.txt"]').waitFor()
      assert.equal(await page.locator('[data-a=preview][data-id="renamed-ui.txt"]').evaluate((element) => document.activeElement === element), true)
      assert.equal(await editor.inputValue(), 'unsaved rename draft')
      await editor.press('Control+z')
      assert.equal(await editor.inputValue(), 'before rename\n')
      await editor.press('Control+Shift+z')
      assert.equal(await editor.inputValue(), 'unsaved rename draft')
      await editor.press('Control+s')
      await page.waitForFunction(() => !document.querySelector('.tab.on .unsaved'))
      assert.equal(fs.readFileSync(path.join(projectDir, 'renamed-ui.txt'), 'utf8'), 'unsaved rename draft')
      await page.waitForTimeout(2800)
      assert.equal(fs.existsSync(path.join(projectDir, 'rename-ui.txt')), false)
    } finally { await page.evaluate(() => { window.__autosaveDelay = 800 }) }
  })
  if (process.platform === 'win32') await check('renaming an expanded directory migrates its child drafts', async () => {
    await page.evaluate(() => { window.__autosaveDelay = 2500 })
    try {
      const folder = page.locator('[data-a=tog][data-id="rename-folder"]')
      await folder.press('ArrowRight')
      await page.locator('[data-a=preview][data-id="rename-folder/child.txt"]').click()
      const editor = page.getByRole('textbox', { name: '文件内容' })
      await editor.fill('folder draft')
      await folder.press('F2')
      const rename = page.getByLabel('文件新名称')
      await rename.fill('renamed-folder')
      await rename.press('Enter')
      await page.locator('[data-a=preview][data-id="renamed-folder/child.txt"]').waitFor()
      assert.equal(await page.locator('[data-a=tog][data-id="renamed-folder"]').getAttribute('aria-expanded'), 'true')
      assert.equal(await editor.inputValue(), 'folder draft')
      await editor.press('Control+z')
      assert.equal(await editor.inputValue(), 'folder original\n')
      await editor.press('Control+Shift+z')
      await editor.press('Control+s')
      await page.waitForFunction(() => !document.querySelector('.tab.on .unsaved'))
      assert.equal(fs.readFileSync(path.join(projectDir, 'renamed-folder', 'child.txt'), 'utf8'), 'folder draft')
      await page.waitForTimeout(2800)
      assert.equal(fs.existsSync(path.join(projectDir, 'rename-folder')), false)
    } finally { await page.evaluate(() => { window.__autosaveDelay = 800 }) }
  })
  await check('moving a file retains its draft and follows its new directory', async () => {
    await page.evaluate(() => { window.__autosaveDelay = 2500 })
    try {
      const row = page.locator('[data-a=preview][data-id="move-ui.txt"]')
      await row.click()
      const editor = page.getByRole('textbox', { name: '文件内容' })
      await editor.fill('move draft')
      await app.evaluate(() => { globalThis.__documentMenuCommand = 'move' })
      await row.dispatchEvent('contextmenu')
      const dialog = page.getByRole('dialog', { name: '移动到' })
      await dialog.getByRole('button', { name: 'move-ui-dest', exact: true }).click()
      await dialog.getByRole('button', { name: '移动到此处' }).click()
      await dialog.waitFor({ state: 'detached' })
      await page.locator('[data-a=preview][data-id="move-ui-dest/move-ui.txt"]').waitFor()
      assert.equal(await editor.inputValue(), 'move draft')
      await editor.press('Control+z')
      assert.equal(await editor.inputValue(), 'move original\n')
      await editor.press('Control+Shift+z')
      await editor.press('Control+s')
      await page.waitForFunction(() => !document.querySelector('.tab.on .unsaved'))
      assert.equal(fs.readFileSync(path.join(projectDir, 'move-ui-dest', 'move-ui.txt'), 'utf8'), 'move draft')
      await page.waitForTimeout(2800)
      assert.equal(fs.existsSync(path.join(projectDir, 'move-ui.txt')), false)
    } finally { await page.evaluate(() => { window.__autosaveDelay = 800 }) }
  })
  await check('save as copies large binary files without replacing existing targets', async () => {
    const destination = path.join(data, '另存 二进制.bin')
    await app.evaluate(({ dialog }, destination) => {
      globalThis.__originalSaveDialog = dialog.showSaveDialog
      dialog.showSaveDialog = async () => ({ canceled: false, filePath: destination })
    }, destination)
    try {
      await page.evaluate(() => window.awb.treeAction('p', '二进制 文件.bin', false, 'save-as'))
      assert.deepEqual(fs.readFileSync(destination), binary)
      fs.writeFileSync(destination, 'existing destination')
      await assert.rejects(page.evaluate(() => window.awb.treeAction('p', '二进制 文件.bin', false, 'save-as')))
      assert.equal(fs.readFileSync(destination, 'utf8'), 'existing destination')
      assert.deepEqual(fs.readFileSync(path.join(projectDir, '二进制 文件.bin')), binary)
      assert.equal(fs.readdirSync(data).some((name) => name.startsWith('.awb-copy-')), false)
    } finally { await app.evaluate(({ dialog }) => { dialog.showSaveDialog = globalThis.__originalSaveDialog }) }
  })
  await check('native open-with menu detects editors for text files and rejects forged targets', async () => {
    const editorHome = path.join(data, 'editor-fixture')
    const editorFolder = process.platform === 'win32' ? path.join(editorHome, 'Programs', 'Microsoft VS Code') : editorHome
    fs.mkdirSync(editorFolder, { recursive: true })
    fs.copyFileSync(process.execPath, path.join(editorFolder, process.platform === 'win32' ? 'Code.exe' : 'code'))
    if (process.platform !== 'win32') fs.chmodSync(path.join(editorFolder, 'code'), 0o755)
    await app.evaluate(({ Menu }, { editorHome, editorFolder }) => {
      globalThis.__editorMenuPopup = Menu.prototype.popup
      globalThis.__editorEnvironmentKey = process.platform === 'win32' ? 'LOCALAPPDATA' : 'PATH'
      globalThis.__editorOldEnvironment = process.env[globalThis.__editorEnvironmentKey]
      process.env[globalThis.__editorEnvironmentKey] = process.platform === 'win32' ? editorHome : editorFolder
      Menu.prototype.popup = function (options) {
        const scan = (items) => items.map((item) => ({ id: item.id, label: item.label, submenu: item.submenu ? scan(item.submenu.items) : [] }))
        globalThis.__editorMenu = scan(this.items)
        options?.callback?.()
      }
    }, { editorHome, editorFolder })
    try {
      await page.evaluate(() => window.awb.treeMenu('p', 'note.txt', false))
      const menu = await app.evaluate(() => globalThis.__editorMenu)
      const openWith = menu.find((item) => item.label === '打开方式')
      assert.ok(openWith?.submenu.some((item) => item.id === 'open-default'))
      assert.ok(openWith?.submenu.some((item) => item.id === 'editor:vscode'))
      await page.evaluate(() => window.awb.treeMenu('p', '二进制 文件.bin', false))
      const binaryMenu = await app.evaluate(() => globalThis.__editorMenu)
      assert.equal(binaryMenu.find((item) => item.label === '打开方式')?.submenu.some((item) => item.id.startsWith('editor:')), false)
      await assert.rejects(page.evaluate(() => window.awb.treeAction('p', 'note.txt', false, 'editor:forged')))
      await page.evaluate(() => window.awb.treeMenu('p', '', true))
      const rootMenu = await app.evaluate(() => globalThis.__editorMenu)
      assert.equal(rootMenu.some((item) => ['rename', 'move', 'trash'].includes(item.id)), false)
    } finally {
      await app.evaluate(({ Menu }) => {
        Menu.prototype.popup = globalThis.__editorMenuPopup
        if (globalThis.__editorOldEnvironment === undefined) delete process.env[globalThis.__editorEnvironmentKey]
        else process.env[globalThis.__editorEnvironmentKey] = globalThis.__editorOldEnvironment
      })
    }
  })
  await check('overwrite protects dirty drafts, blocks saves and preserves undo history', async () => {
    const sourceFolder = path.join(data, 'overwrite-source')
    fs.mkdirSync(sourceFolder)
    const source = path.join(sourceFolder, 'overwrite.txt')
    fs.writeFileSync(source, 'replacement text\n')
    await page.evaluate(() => { window.__autosaveDelay = 600 })
    await page.locator('[data-a=preview][data-id="overwrite.txt"]').click()
    const editor = page.getByRole('textbox', { name: '文件内容', exact: true })
    await editor.fill('unsaved overwrite draft')
    const version = (await page.evaluate(() => window.awb.gitRead('p', 'overwrite.txt'))).version
    for (const allow of [false, true]) {
      await page.evaluate((source) => window.awb.transferDrop('p', '', [source]), source)
      const task = page.locator('.upload-status').last()
      await task.getByRole('button', { name: '覆盖冲突文件', exact: true }).click()
      const dialog = page.getByRole('dialog', { name: '覆盖未保存的文件？', exact: true })
      await dialog.waitFor()
      await page.waitForTimeout(900)
      assert.equal(fs.readFileSync(path.join(projectDir, 'overwrite.txt'), 'utf8'), 'original overwrite\n')
      await assert.rejects(page.evaluate((version) => window.awb.gitWrite('p', 'overwrite.txt', 'must be blocked', version), version))
      await assert.rejects(page.evaluate((version) => window.awb.gitWrite('p2', 'overwrite.txt', 'cross-project write must be blocked', version), version))
      await dialog.getByRole('button', { name: allow ? '放弃草稿并覆盖' : '取消', exact: true }).click()
      await completed(task)
      await editor.waitFor()
      await page.waitForFunction((expected) => document.querySelector('textarea[aria-label="文件内容"]')?.value === expected, allow ? 'replacement text\n' : 'unsaved overwrite draft')
      assert.equal(fs.readFileSync(path.join(projectDir, 'overwrite.txt'), 'utf8'), allow ? 'replacement text\n' : 'original overwrite\n')
      await task.getByRole('button', { name: '关闭传输提示', exact: true }).click()
    }
    await page.evaluate(() => { window.__autosaveDelay = 5000 })
    await editor.press('Control+z')
    assert.equal(await editor.inputValue(), 'unsaved overwrite draft')
    await editor.press('Control+Shift+z')
    assert.equal(await editor.inputValue(), 'replacement text\n')
    await editor.fill('cancelled task draft')
    const cancelledId = await page.evaluate((source) => window.awb.transferDrop('p', '', [source]), source)
    const cancelledTask = page.locator('.upload-status').last()
    await cancelledTask.getByRole('button', { name: '覆盖冲突文件', exact: true }).click()
    const cancelledDialog = page.getByRole('dialog', { name: '覆盖未保存的文件？', exact: true })
    await cancelledDialog.waitFor()
    await page.evaluate((id) => window.awb.transferCancel(id), cancelledId)
    await cancelledDialog.waitFor({ state: 'detached' })
    await cancelledTask.waitFor({ state: 'detached' })
    assert.equal(await editor.inputValue(), 'cancelled task draft')
    assert.equal(fs.readFileSync(path.join(projectDir, 'overwrite.txt'), 'utf8'), 'replacement text\n')
    await editor.fill('replacement text\n')

    await page.evaluate(() => { window.__autosaveDelay = 800 })
    assert.equal(fs.readFileSync(source, 'utf8'), 'replacement text\n')
  })
  await check('directory menu imports a file and reports the result', async () => {
    const source = path.join(data, '导入 来源.bin')
    fs.writeFileSync(source, binary)
    await app.evaluate(({ dialog }, source) => { globalThis.__originalOpenDialog = dialog.showOpenDialog; dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [source] }) }, source)
    try {
      await app.evaluate(() => { globalThis.__documentMenuCommand = 'import-files' })
      await page.getByRole('group', { name: '文件树', exact: true }).dispatchEvent('contextmenu')
      const transfer = page.getByRole('region', { name: '传输任务' })
      await transfer.getByText('导入成功', { exact: true }).waitFor()
      assert.deepEqual(fs.readFileSync(path.join(projectDir, '导入 来源.bin')), binary)
      assert.deepEqual(fs.readFileSync(source), binary)
      await transfer.getByRole('button', { name: '关闭传输提示' }).click()
    } finally { await app.evaluate(({ dialog }) => { dialog.showOpenDialog = globalThis.__originalOpenDialog }) }
  })
  await check('failed import can be retried after the source becomes available', async () => {
    const source = path.join(data, '恢复后重试.bin')
    await app.evaluate(({ dialog }, source) => { globalThis.__originalOpenDialog = dialog.showOpenDialog; dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [source] }) }, source)
    try {
      await app.evaluate(() => { globalThis.__documentMenuCommand = 'import-files' })
      await page.getByRole('group', { name: '文件树', exact: true }).dispatchEvent('contextmenu')
      const task = page.locator('.upload-status').filter({ hasText: '传输失败' })
      await task.getByRole('button', { name: '详情', exact: true }).click()
      const details = page.getByRole('dialog', { name: '传输详情', exact: true })
      await details.locator('.transfer-detail-task p > span').filter({ hasText: '恢复后重试.bin' }).waitFor()
      await details.getByRole('button', { name: '重试失败项' }).waitFor()
      fs.writeFileSync(source, binary)
      await details.getByRole('button', { name: '重试失败项' }).click()
      const end = Date.now() + 5000
      const destination = path.join(projectDir, '恢复后重试.bin')
      while (Date.now() < end && !fs.existsSync(destination)) await new Promise((resolve) => setTimeout(resolve, 25))
      assert.deepEqual(fs.readFileSync(destination), binary)
    } finally { await app.evaluate(({ dialog }) => { dialog.showOpenDialog = globalThis.__originalOpenDialog }) }
  })
  await check('conflicting imports can keep both files', async () => {
    const source = path.join(data, '导入 来源.bin')
    await app.evaluate(({ dialog }, source) => { globalThis.__originalOpenDialog = dialog.showOpenDialog; dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [source] }) }, source)
    try {
      await app.evaluate(() => { globalThis.__documentMenuCommand = 'import-files' })
      await page.getByRole('group', { name: '文件树', exact: true }).dispatchEvent('contextmenu')
      const task = page.locator('.upload-status').filter({ hasText: '同名冲突' })
      await task.getByRole('button', { name: '冲突项保留两者' }).click()
      const destination = path.join(projectDir, '导入 来源 (1).bin')
      const end = Date.now() + 5000
      while (Date.now() < end && !fs.existsSync(destination)) await new Promise((resolve) => setTimeout(resolve, 25))
      assert.deepEqual(fs.readFileSync(destination), binary)
      assert.deepEqual(fs.readFileSync(path.join(projectDir, '导入 来源.bin')), binary)
    } finally { await app.evaluate(({ dialog }) => { dialog.showOpenDialog = globalThis.__originalOpenDialog }) }
  })
  await check('directory merge requests a decision for nested conflicts', async () => {
    const source = path.join(data, '合并来源')
    const destination = path.join(projectDir, '合并来源')
    fs.mkdirSync(source); fs.mkdirSync(destination)
    fs.writeFileSync(path.join(source, '同名.txt'), 'source')
    fs.writeFileSync(path.join(source, '新增.txt'), 'new')
    fs.writeFileSync(path.join(destination, '同名.txt'), 'original')
    await app.evaluate(({ dialog }, source) => { globalThis.__originalOpenDialog = dialog.showOpenDialog; dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [source] }) }, source)
    try {
      await app.evaluate(() => { globalThis.__documentMenuCommand = 'import-directory' })
      await page.getByRole('group', { name: '文件树', exact: true }).dispatchEvent('contextmenu')
      const pending = page.locator('.upload-status').filter({ hasText: '合并来源' }).last()
      const taskId = await pending.getAttribute('data-transfer-id')
      const task = page.locator(`.upload-status[data-transfer-id="${taskId}"]`)
      await task.getByRole('button', { name: '合并同名目录' }).click()
      await task.getByText(/同名\.txt/).waitFor()
      assert.equal(fs.existsSync(path.join(destination, '新增.txt')), false)
      await task.getByRole('button', { name: '跳过冲突项' }).click()
      await completed(task)
      assert.equal(fs.readFileSync(path.join(destination, '同名.txt'), 'utf8'), 'original')
      assert.equal(fs.readFileSync(path.join(destination, '新增.txt'), 'utf8'), 'new')
      await task.getByRole('button', { name: '关闭传输提示', exact: true }).click()
    } finally { await app.evaluate(({ dialog }) => { dialog.showOpenDialog = globalThis.__originalOpenDialog }) }
  })
  await check('conflict controls distinguish individual and task-scoped batch choices', async () => {
    const folder = path.join(data, 'choice-source')
    fs.mkdirSync(folder)
    for (const name of ['choice-a.txt', 'choice-b.txt']) {
      fs.writeFileSync(path.join(folder, name), `new ${name}`)
      fs.writeFileSync(path.join(projectDir, name), `old ${name}`)
    }
    const sources = ['choice-a.txt', 'choice-b.txt'].map((name) => path.join(folder, name))
    await page.evaluate((sources) => window.awb.transferDrop('p', '', sources), sources)
    let task = page.locator('.upload-status').last()
    await task.getByText(/choice-a\.txt/).waitFor()
    assert.equal(await task.getByLabel('应用到本批次同类冲突').isChecked(), false)
    await task.getByRole('button', { name: '跳过冲突项', exact: true }).click()
    await task.getByText(/choice-b\.txt/).waitFor()
    assert.equal(fs.readFileSync(path.join(projectDir, 'choice-a.txt'), 'utf8'), 'old choice-a.txt')
    await task.getByRole('button', { name: '冲突项保留两者', exact: true }).click()
    await completed(task)
    assert.equal(fs.readFileSync(path.join(projectDir, 'choice-b.txt'), 'utf8'), 'old choice-b.txt')
    assert.equal(fs.readFileSync(path.join(projectDir, 'choice-b (1).txt'), 'utf8'), 'new choice-b.txt')
    await task.getByRole('button', { name: '关闭传输提示', exact: true }).click()
    fs.mkdirSync(path.join(folder, 'choice-directory'))
    fs.mkdirSync(path.join(projectDir, 'choice-directory'))
    fs.writeFileSync(path.join(folder, 'choice-directory', 'fresh.txt'), 'new child')
    await page.evaluate((sources) => window.awb.transferDrop('p', '', sources), [...sources, path.join(folder, 'choice-directory')])
    task = page.locator('.upload-status').last()
    await task.getByText(/choice-a\.txt/).waitFor()
    const checkbox = task.getByLabel('应用到本批次同类冲突')
    await checkbox.focus(); await checkbox.press('Space')
    assert.equal(await checkbox.isChecked(), true)
    await task.getByRole('button', { name: '覆盖冲突文件', exact: true }).click()
    await task.getByRole('button', { name: '合并同名目录', exact: true }).waitFor()
    assert.equal(fs.readFileSync(path.join(projectDir, 'choice-a.txt'), 'utf8'), 'old choice-a.txt')
    assert.equal(fs.readFileSync(path.join(projectDir, 'choice-b.txt'), 'utf8'), 'old choice-b.txt')
    assert.equal(fs.existsSync(path.join(projectDir, 'choice-directory', 'fresh.txt')), false)
    await checkbox.uncheck()
    await task.getByRole('button', { name: '合并同名目录', exact: true }).click()
    await completed(task)
    for (const name of ['choice-a.txt', 'choice-b.txt']) assert.equal(fs.readFileSync(path.join(projectDir, name), 'utf8'), `new ${name}`)
    assert.equal(fs.readFileSync(path.join(projectDir, 'choice-directory', 'fresh.txt'), 'utf8'), 'new child')
    await task.getByRole('button', { name: '关闭传输提示', exact: true }).click()
    await page.evaluate((sources) => window.awb.transferDrop('p', '', sources), sources)
    task = page.locator('.upload-status').last()
    await task.getByRole('button', { name: '覆盖冲突文件', exact: true }).waitFor()
    assert.equal(await task.getByLabel('应用到本批次同类冲突').isChecked(), false)
    await task.getByRole('button', { name: '取消传输', exact: true }).click()
    await task.waitFor({ state: 'detached' })
  })
  await check('file reference requires confirmation and sends no Enter', async () => {
    const log = path.join(data, 'input.log')
    const previous = fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : ''
    await app.evaluate(() => { globalThis.__documentMenuCommand = 'reference' })
    await page.locator('[data-a=preview][data-id="note.txt"]').dispatchEvent('contextmenu')
    const dialog = page.getByRole('dialog', { name: '引用到当前终端' })
    await dialog.getByText('将粘贴以下路径，不会自动回车：').waitFor()
    await dialog.locator('pre').getByText(fs.realpathSync(path.join(projectDir, 'note.txt')), { exact: true }).waitFor()
    assert.equal(fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '', previous)
    await dialog.getByRole('button', { name: '粘贴引用' }).click()
    const end = Date.now() + 3000
    while (Date.now() < end && (fs.readFileSync(log, 'utf8').length === previous.length)) await new Promise((resolve) => setTimeout(resolve, 25))
    const bytes = Buffer.concat(fs.readFileSync(log, 'utf8').slice(previous.length).trim().split('\n').filter(Boolean).map((line) => Buffer.from(line, 'hex')))
    assert.equal(bytes.toString('utf8'), fs.realpathSync(path.join(projectDir, 'note.txt')))
  })
  await check('reference defaults to the most recently selected terminal across file switches', async () => {
    await page.locator('.addtab[data-a=newterm]').locator('..').hover()
    await page.click('.addtab[data-a=newterm]')
    await page.click('[data-a=ntk][data-id=ui]')
    await page.click('[data-a=nt-ok]')
    await page.locator('[data-a=nt-ok]').waitFor({ state: 'detached' })
    const secondId = await page.locator('.tab.on [data-a=tab]').getAttribute('data-id')
    assert.ok(secondId && secondId !== 'ui')
    await page.waitForFunction((id) => window.__awbBuffer?.(id)?.includes('FOOTER_VISIBLE'), secondId)
    try {
      for (const expected of [secondId, 'ui']) {
        await page.locator(`[data-a=tab][data-id="${expected}"]`).click()
        await page.locator('[data-a=preview][data-id="note.txt"]').click()
        await app.evaluate(() => { globalThis.__documentMenuCommand = 'reference' })
        await page.locator('[data-a=preview][data-id="note.txt"]').dispatchEvent('contextmenu')
        const dialog = page.getByRole('dialog', { name: '引用到当前终端', exact: true })
        assert.equal(await dialog.getByLabel('目标终端').inputValue(), expected)
        await dialog.getByRole('button', { name: '取消', exact: true }).click()
      }
    } finally {
      await page.locator(`[data-a=tab][data-id="${secondId}"]`).click()
      await page.locator(`[data-a=close][data-id="${secondId}"]`).click()
      await page.locator('[data-a=confirm]').waitFor()
      assert.equal(await page.locator(`[data-a=tab][data-id="${secondId}"]`).count(), 1, 'Agent stays open until close is confirmed')
      await page.locator('[data-a=confirm]').click()
      await page.locator(`[data-a=tab][data-id="${secondId}"]`).waitFor({ state: 'detached' })
    }
    assert.equal(await page.evaluate(() => window.__terminalNode === document.querySelector('.termhost .xterm')), true)
  })
  await check('directory menu creates and opens a file', async () => {
    await app.evaluate(() => { globalThis.__documentMenuCommand = 'create-file' })
    await page.getByRole('group', { name: '文件树', exact: true }).dispatchEvent('contextmenu')
    const draft = page.locator('[data-inline-name=create]')
    const name = draft.getByRole('textbox', { name: '新建文件', exact: true })
    await name.fill('note.txt')
    await draft.getByText('已存在同名文件或文件夹').waitFor()
    await name.press('Enter')
    assert.equal(await name.inputValue(), 'note.txt')
    await name.fill('bad/name')
    await draft.getByText('名称无效').waitFor()
    await name.fill('ui-create.txt')
    await name.press('Enter')
    await draft.waitFor({ state: 'detached' })
    await page.getByRole('textbox', { name: '文件内容' }).waitFor()
    assert.equal(fs.readFileSync(path.join(projectDir, 'ui-create.txt'), 'utf8'), '')
    const tree = page.getByRole('group', { name: '文件树', exact: true })
    await app.evaluate(() => { globalThis.__documentMenuCommand = 'create-directory' })
    await tree.press('Shift+F10')
    const folderName = draft.getByRole('textbox', { name: '新建文件夹', exact: true })
    await folderName.fill('ui-created-folder')
    await folderName.press('Enter')
    const folder = tree.locator('[data-a=tog][data-id="ui-created-folder"]')
    await folder.waitFor()
    assert.equal(fs.statSync(path.join(projectDir, 'ui-created-folder')).isDirectory(), true)
    if (await folder.getAttribute('aria-expanded') === 'true') await folder.press('ArrowLeft')
    await app.evaluate(() => { globalThis.__documentMenuCommand = 'create-file' })
    await folder.press('Shift+F10')
    await name.waitFor()
    assert.equal(await folder.getAttribute('aria-expanded'), 'true')
    assert.equal(await folder.evaluate((element) => element.parentElement.querySelector('input') === document.activeElement), true)
    await name.fill('nested.txt')
    await name.press('Enter')
    await tree.locator('[data-a=preview][data-id="ui-created-folder/nested.txt"]').waitFor()
    assert.equal(fs.readFileSync(path.join(projectDir, 'ui-created-folder', 'nested.txt'), 'utf8'), '')
  })
  await check('trash confirms unsaved drafts and prevents old-path autosave', async () => {
    await page.evaluate(() => { window.__autosaveDelay = 2500 })
    await app.evaluate(({ shell }) => {
      globalThis.__originalTrashItem = shell.trashItem
      shell.trashItem = async (source) => { globalThis.__trashSource = source; await new Promise((resolve) => { globalThis.__finishTrash = resolve }) }
    })
    try {
      await page.locator('[data-a=preview][data-id="trash-me.txt"]').click()
      await page.getByRole('textbox', { name: '文件内容' }).fill('unsaved draft')
      await app.evaluate(() => { globalThis.__documentMenuCommand = 'trash' })
      await page.locator('[data-a=preview][data-id="trash-me.txt"]').dispatchEvent('contextmenu')
      let confirm = page.getByRole('dialog', { name: '移入回收站？' })
      await confirm.getByText(/1 个未保存/).waitFor()
      await confirm.getByRole('button', { name: '取消', exact: true }).click()
      assert.equal(await page.getByRole('textbox', { name: '文件内容' }).inputValue(), 'unsaved draft')
      await app.evaluate(() => { globalThis.__documentMenuCommand = 'trash' })
      await page.locator('[data-a=preview][data-id="trash-me.txt"]').dispatchEvent('contextmenu')
      confirm = page.getByRole('dialog', { name: '移入回收站？' })
      await confirm.getByRole('button', { name: '移入回收站', exact: true }).click()
      const deadline = Date.now() + 5000
      while (Date.now() < deadline && !(await app.evaluate(() => !!globalThis.__finishTrash))) await new Promise((resolve) => setTimeout(resolve, 25))
      assert.equal(await app.evaluate(() => globalThis.__trashSource), path.join(projectDir, 'trash-me.txt'))
      fs.renameSync(path.join(projectDir, 'trash-me.txt'), path.join(data, 'trash-recovery.txt'))
      await app.evaluate(() => globalThis.__finishTrash())
      await confirm.waitFor({ state: 'detached' })
      await page.waitForTimeout(2800)
      assert.equal(fs.existsSync(path.join(projectDir, 'trash-me.txt')), false)
      assert.equal(fs.readFileSync(path.join(data, 'trash-recovery.txt'), 'utf8'), 'before delete\n')
      assert.equal(await page.locator('.tab').filter({ hasText: 'trash-me.txt' }).count(), 0)
      await assert.rejects(page.evaluate(() => window.awb.treeTrash('p', '', true)))
    } finally {
      await app.evaluate(({ shell }) => { shell.trashItem = globalThis.__originalTrashItem })
      await page.evaluate(() => { window.__autosaveDelay = 800 })
    }
  })
  await check('project menu copies that project path without creating entries or altering its record', async () => {
    await app.evaluate(() => { globalThis.__documentMenuCommand = 'copy-full'; globalThis.__documentMenuIds = null })
    await page.locator('[data-a=proj][data-id=p2]').click({ button: 'right' })
    const { commands, copied } = await app.evaluate(async ({ clipboard }, projectDir) => {
      for (let attempt = 0; attempt < 60 && (!globalThis.__documentMenuIds || clipboard.readText() !== projectDir); attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 25))
      }
      return { commands: globalThis.__documentMenuIds, copied: clipboard.readText() }
    }, projectDir)
    assert.ok(commands?.includes('copy-full'))
    assert.ok(!commands.includes('create-directory') && !commands.includes('create-file'))
    assert.equal(copied, projectDir)
    assert.equal(JSON.parse(fs.readFileSync(path.join(data, 'workbench.json'), 'utf8')).projects.find((item) => item.id === 'p2').path, projectDir)
    await page.locator('[data-a=proj][data-id=p]').click()
  })
  await check('file sidebar can be dragged to the left', async () => {
    const handle = page.getByRole('separator', { name: '调整文件面板宽度' })
    const before = await page.locator('.right').boundingBox()
    const box = await handle.boundingBox()
    assert.ok(box)
    await page.mouse.move(box.x + box.width / 2, box.y + 40)
    await page.mouse.down()
    await page.mouse.move(box.x - 120, box.y + 40, { steps: 8 })
    await page.mouse.up()
    await page.waitForFunction((width) => document.querySelector('.right').getBoundingClientRect().width >= width + 100, before.width)
    const after = await page.locator('.right').boundingBox()
    assert.ok(after.width >= before.width + 100, JSON.stringify({ before, after }))
  })
  await check('file contents can be edited and saved with Ctrl+S', async () => {
    await page.click('[data-a=preview][data-id="note.txt"]')
    const editor = page.getByRole('textbox', { name: '文件内容' })
    await editor.fill('changed\n中文编辑\n')
    await editor.press('Control+s')
    await page.waitForFunction(() => !document.querySelector('.tab.on .unsaved'))
    assert.equal(fs.readFileSync(path.join(projectDir, 'note.txt'), 'utf8'), 'changed\r\n中文编辑\r\n')
  })
  await check('unsaved edits survive tab switches and can be saved on close', async () => {
    const editor = page.getByRole('textbox', { name: '文件内容' })
    await editor.fill('pending draft\n')
    await page.click(`[data-a=preview][data-id="${deep}/Main.java"]`)
    await page.click('[data-a=preview][data-id="note.txt"]')
    assert.equal(await editor.inputValue(), 'pending draft\n')
    await page.locator('.tab.on [data-a=close]').click()
    await page.getByRole('dialog', { name: '文件尚未保存' }).waitFor()
    await page.getByRole('button', { name: '取消', exact: true }).click()
    assert.equal(await editor.inputValue(), 'pending draft\n')
    await page.locator('.tab.on [data-a=close]').click()
    await page.click('[data-a=save-close]')
    await page.getByRole('dialog', { name: '文件尚未保存' }).waitFor({ state: 'detached' })
    assert.equal(fs.readFileSync(path.join(projectDir, 'note.txt'), 'utf8'), 'pending draft\r\n')
  })
  await check('external edits are not overwritten by a stale editor', async () => {
    await page.click('[data-a=preview][data-id="note.txt"]')
    const editor = page.getByRole('textbox', { name: '文件内容' })
    await editor.fill('my unsaved edit')
    fs.writeFileSync(path.join(projectDir, 'note.txt'), 'external change\n')
    await documentCommand(app, page, 'save')
    await page.getByRole('alert').filter({ hasText: '文件已被其他程序修改' }).waitFor()
    assert.equal(fs.readFileSync(path.join(projectDir, 'note.txt'), 'utf8'), 'external change\n')
    assert.equal(await editor.inputValue(), 'my unsaved edit')
    await documentCommand(app, page, 'reload')
    await page.click('[data-a=confirm]')
    await page.waitForFunction(() => document.querySelector('textarea[aria-label="文件内容"]')?.value === 'external change\n')
  })
  await check('application close can be cancelled without ending the terminal', async () => {
    await app.evaluate(({ dialog }) => {
      globalThis.__unsavedPrompts = 0
      dialog.showMessageBoxSync = () => { globalThis.__unsavedPrompts++; return 0 }
    })
    await page.getByRole('textbox', { name: '文件内容' }).fill('keep editing')
    await page.getByRole('button', { name: '关闭窗口', exact: true }).click()
    await page.waitForFunction(() => document.querySelector('textarea[aria-label="文件内容"]')?.value === 'keep editing')
    assert.equal(await app.evaluate(() => globalThis.__unsavedPrompts), 1)
    await app.evaluate(({ app }) => app.quit())
    assert.equal(await app.evaluate(() => globalThis.__unsavedPrompts), 2)
    await page.keyboard.press('Control+s')
    await page.waitForFunction(() => !document.querySelector('.tab.on .unsaved'))
    await page.click('[data-a=tab][data-id=ui]')
    assert.ok(await page.evaluate(() => window.__awbBuffer('ui').includes('TERM_HEADER')))
  })
  await check('project switches and resizing retain one terminal screen', async () => {
    await page.click('[data-a=tab][data-id=ui]')
    await page.click('[data-a=proj][data-id=p2]')
    await page.click('[data-a=proj][data-id=p]')
    assert.equal(await page.evaluate(() => window.__terminalNode === document.querySelector('.termhost .xterm')), true)
    for (const [width, height] of [[1024, 680], [1440, 900]]) {
      await page.evaluate(([width, height]) => window.awb.winResize(width, height), [width, height])
      await page.waitForFunction((width) => window.innerWidth === width, width)
      // Require the screen to fill its new frame as well as fit inside it.
      // An old smaller screen can otherwise pass immediately while fit/ConPTY
      // redraw is still pending. Sample geometry and complete content together.
      const frame = await page.waitForFunction(() => {
        const text = window.__awbBuffer('ui'), geometry = window.__awbGeometry('ui')
        const pane = document.querySelector('.pane:not([hidden]) .termhost').getBoundingClientRect()
        const host = document.querySelector('.pane:not([hidden]) .termframe').getBoundingClientRect()
        const screen = document.querySelector('.pane:not([hidden]) .xterm-screen').getBoundingClientRect()
        const cellWidth = screen.width / geometry.cols, cellHeight = screen.height / geometry.rows
        const fits = screen.bottom <= pane.bottom - 15 && screen.right <= pane.right - 15
        const fills = host.right - screen.right < cellWidth + 20 && host.bottom - screen.bottom < cellHeight + 2
        return fits && fills && (text.match(/TERM_HEADER/g) || []).length === 1 && text.includes(`FOOTER_VISIBLE rows=${geometry.rows}`) ? text : false
      })
      assert.equal(((await frame.jsonValue()).match(/TERM_HEADER/g) || []).length, 1)
    }
  })
  await check('file writes reject traversal and symbolic links outside the project', async () => {
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'awb-outside-'))
    fs.writeFileSync(path.join(outside, 'outside.txt'), 'untouched')
    fs.symlinkSync(outside, path.join(projectDir, 'escape'), process.platform === 'win32' ? 'junction' : 'dir')
    await assert.rejects(page.evaluate(() => window.awb.treeAction('p', 'escape', true, 'copy-full')))
    await assert.rejects(page.evaluate(() => window.awb.treeTrash('p', 'escape', true)))
    if (process.platform === 'win32') await assert.rejects(page.evaluate(() => window.awb.treeRename('p', 'escape/outside.txt', 'bad.txt', false)))
    await assert.rejects(page.evaluate(() => window.awb.treeCreate('p', 'escape', 'bad', false)))
    const rejected = await page.evaluate(async () => {
      const read = await window.awb.gitRead('p', 'note.txt')
      const paths = ['../outside.txt', 'escape/outside.txt']
      return await Promise.all(paths.map((rel) => window.awb.gitWrite('p', rel, 'wrong', read.version).then(() => false, () => true)))
    })
    assert.deepEqual(rejected, [true, true])
    assert.equal(fs.readFileSync(path.join(outside, 'outside.txt'), 'utf8'), 'untouched')
  })
  await page.click(`[data-a=preview][data-id="${deep}/Main.java"]`)
  const shots = path.join(root, 'output/playwright')
  fs.mkdirSync(shots, { recursive: true })
  await page.screenshot({ path: path.join(shots, 'workspace-editor.png') })
} finally {
  await app.evaluate(({ dialog }) => { dialog.showMessageBoxSync = () => 1 }).catch(() => {})
  const page = app.windows()[0]
  const closed = app.waitForEvent('close')
  await page.getByRole('button', { name: '关闭窗口', exact: true }).click()
  await closed
}
assert.equal(failures.length, 0, failures.join(', '))
