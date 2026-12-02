import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { launchWorkbench } from './fixtures/launch-workbench.mjs'
import { installDocumentHarness, documentCommand } from './fixtures/document-harness.mjs'
import { loadTypeScript } from './fixtures/load-ts.mjs'

const { textMatches, replaceMatches } = await loadTypeScript(new URL('../src/shared/search.ts', import.meta.url))
assert.equal(textMatches('a.b aXb a.b', 'a.b').length, 2)
assert.equal(textMatches('Alpha alpha ALPHA', 'alpha', true).length, 1)
assert.equal(textMatches('中文😀中文', '中文').length, 2)
assert.equal(replaceMatches('a a', textMatches('a a', 'a'), '$&'), '$& $&')
assert.deepEqual(textMatches('text', ''), [])

const data = fs.mkdtempSync(path.join(os.tmpdir(), 'pello-document-search-'))
const project = path.join(data, 'repo'); fs.mkdirSync(project)
const git = (...args) => execFileSync('git', args, { cwd: project, windowsHide: true })
const original = 'needle NEEDLE needle\n' + 'long line\n'.repeat(90) + 'last needle\n'
fs.writeFileSync(path.join(project, 'note.txt'), original)
fs.writeFileSync(path.join(project, 'guide.md'), '# Search guide\n\nA **needle** and [link](https://example.com).\n\n- needle item\n\n```js\nconst needle = 42\n```\n')
fs.writeFileSync(path.join(project, 'page.html'), '<!doctype html><html><head><title>fixture</title></head><body><h1>needle</h1><p>another needle</p><script>const hiddenNeedle="needle"</script></body></html>')
fs.writeFileSync(path.join(project, 'diff.txt'), 'needle base\nneedle common\n')
const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>',
  '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 400] /Resources << /Font << /F1 5 0 R >> >> /Contents 6 0 R >>',
  '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 400] /Resources << /Font << /F1 5 0 R >> >> /Contents 7 0 R >>',
  '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ...['needle first', 'needle second'].map((text) => { const stream = `BT /F1 16 Tf 30 300 Td (${text}) Tj ET`; return `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream` })]
let pdf = '%PDF-1.4\n', offsets = [0]
objects.forEach((value, index) => { offsets.push(Buffer.byteLength(pdf)); pdf += `${index + 1} 0 obj\n${value}\nendobj\n` })
const xref = Buffer.byteLength(pdf)
pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.slice(1).map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`
fs.writeFileSync(path.join(project, 'sample.pdf'), pdf)
git('init', '-q'); git('add', '.'); git('-c', 'commit.gpgsign=false', '-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'fixture')
fs.writeFileSync(path.join(project, 'diff.txt'), 'needle work\nneedle common\n')
fs.writeFileSync(path.join(data, 'workbench.json'), JSON.stringify({ settings: { layout: 'balanced', restore: false, confirmKill: false }, projects: [{ id: 'p', name: 'Document search', path: project, host: 'local', agent: 'shell' }] }))
const env = { ...process.env, AWB_USER_DATA: data }; delete env.ELECTRON_RUN_AS_NODE
// One scale per run, the desktop's own unless a factor is named: `--scale=1.5`.
// A forced factor below the desktop's leaves the window too few physical
// pixels for the page sizes below, as `app.resize` refuses with the reason.
const dpiArg = process.argv.find((arg) => arg.startsWith('--scale='))?.slice(8)
const app = await launchWorkbench({ args: ['.'], env, scale: dpiArg ? Number(dpiArg) : null })
const dpi = app.scale
// This check goes through a 1024 by 680 page, the smallest the window
// takes. A desktop whose scale is above the page's own cannot show it, and
// then nothing runs here: that is said, with exit code 2, rather than
// taken for a pass or a failure.
const shown = await app.resize(1024, 680).then(() => true, (error) => {
  if (!/needs a desktop at/.test(String(error))) throw error
  console.log(`NOT RUN ${dpi * 100}% DPI: ${error.message}`)
  return false
})
if (!shown) { await app.close(); process.exit(2) }
await app.resize(1440, 900)
try {
  const page = await app.firstWindow(); page.setDefaultTimeout(8000)
  const resize = (width, height) => app.resize(width, height)
  await installDocumentHarness(app, page, false)
  const errors = []; page.on('pageerror', (error) => errors.push(error.message))
  await page.evaluate(() => {
    window.__loadingPreviewShown = false
    new MutationObserver(() => { if (document.querySelector('#center')?.textContent.includes('正在加载预览')) window.__loadingPreviewShown = true }).observe(document.body, { childList: true, subtree: true })
  })
  await page.click('[data-a=rmode][data-id=files]')
  const open = (name) => page.click(`[data-a=preview][data-id="${name}"]`)
  const query = page.getByRole('textbox', { name: '查找内容', exact: true })
  const replacement = page.getByRole('textbox', { name: '替换为', exact: true })
  const source = page.getByRole('textbox', { name: '文件内容', exact: true })
  const count = async (value) => { await page.locator('.search-count').filter({ hasText: value }).waitFor() }
  const close = async () => { await page.keyboard.press('Escape'); await page.locator('.document-search').waitFor({ state: 'detached' }) }
  const floating = async () => {
    const geometry = await page.locator('.document-search').evaluate((node) => {
      const surface = node.closest('.editor-surface'), panel = node.getBoundingClientRect(), bounds = surface.getBoundingClientRect()
      const input = node.querySelector('input'), box = input.getBoundingClientRect()
      const controls = [...node.querySelectorAll('input,button,select')].map((control) => {
        const rect = control.getBoundingClientRect()
        return rect.left >= panel.left && rect.right <= panel.right && rect.top >= panel.top && rect.bottom <= panel.bottom && rect.height >= 22
      })
      const scope = node.querySelector('.document-search-scope select')
      return { position: getComputedStyle(node).position, right: bounds.right - panel.right, top: panel.top - bounds.top,
        inside: panel.left >= bounds.left && panel.bottom <= bounds.bottom, width: panel.width, hostWidth: bounds.width,
        inputWidth: box.width, font: Number.parseFloat(getComputedStyle(input).fontSize), controls: controls.every(Boolean),
        scopeFits: !scope || scope.parentElement.getBoundingClientRect().height <= scope.getBoundingClientRect().height + 1,
        reachable: input.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)) }
    })
    assert.equal(geometry.position, 'absolute', 'Find/replace must overlay the editor')
    assert.ok(Math.abs(geometry.right - (geometry.hostWidth <= 640 ? 8 : 12)) < 1 && Math.abs(geometry.top - 4) < 1, `Search must stay at the editor top-right: ${JSON.stringify(geometry)}`)
    assert.ok(geometry.inside && geometry.width <= 421 && geometry.reachable, 'Floating search must fit and stay clickable above editor content')
    assert.ok(geometry.controls && geometry.scopeFits && geometry.inputWidth >= 64 && geometry.font >= 11, `Compact search must preserve usable fields, controls and readable text: ${JSON.stringify(geometry)}`)
    return geometry
  }

  await open('note.txt'); await source.waitFor()
  const sourceBounds = await source.boundingBox()
  await page.keyboard.press('Control+f')
  await floating()
  assert.deepEqual(await source.boundingBox(), sourceBounds, 'Opening find must float inside the editor without reducing its height')
  await page.keyboard.press('Control+h')
  await floating()
  assert.deepEqual(await source.boundingBox(), sourceBounds, 'Expanding replace must not move or resize the editor')
  await close()
  await page.keyboard.press('Control+f'); await query.fill('needle'); await count('1 / 4')
  assert.equal(await page.evaluate(() => CSS.highlights.get('document-current').size), 1, 'Source search must visibly highlight the active match')
  const floatingBounds = await page.locator('.document-search').boundingBox()
  await source.evaluate((node) => { node.scrollTop = 240 })
  assert.ok(await source.evaluate((node) => node.scrollTop > 0))
  assert.deepEqual(await page.locator('.document-search').boundingBox(), floatingBounds, 'The search widget must stay fixed while the source actually scrolls')
  await query.press('Shift+Enter'); await count('4 / 4')
  assert.ok(await source.evaluate((node) => node.scrollTop > 500), 'Search must reveal an offscreen result')
  await query.press('Enter'); await count('1 / 4')
  await page.getByRole('button', { name: '区分大小写', exact: true }).click(); await count('1 / 3')
  await query.press('F3'); await count('2 / 3')
  await query.press('Shift+F3'); await count('1 / 3')
  await query.dispatchEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true })
  await count('1 / 3')
  await page.keyboard.press('Control+h'); await replacement.fill('$&')
  await page.getByRole('button', { name: '替换', exact: true }).focus()
  await page.keyboard.press('Enter')
  await page.waitForFunction(() => document.querySelector('.source-editor textarea')?.value.startsWith('$& NEEDLE needle'))
  assert.ok((await source.inputValue()).startsWith('$& NEEDLE needle'))
  await page.getByRole('button', { name: '全部替换', exact: true }).click()
  assert.equal((await source.inputValue()).match(/needle/g), null)
  assert.equal(fs.readFileSync(path.join(project, 'note.txt'), 'utf8'), original, 'Replace must update the draft without implicit saving')
  await close(); assert.equal(await source.evaluate((node) => node === document.activeElement), true)
  await source.press('Control+z'); await source.press('Control+Shift+z')
  assert.ok((await source.inputValue()).includes('$&'))
  await page.keyboard.press('Control+f'); await query.fill('no such value'); await count('无匹配')
  assert.ok(await page.getByRole('button', { name: '下一个匹配', exact: true }).isDisabled())
  await query.fill(''); await count('0 / 0'); await close()
  console.log('PASS source find, visible highlight, offscreen reveal, wrap, match case, literal replace/all, empty/no match, drafts, undo and focus')

  await open('guide.md')
  const rich = page.getByRole('textbox', { name: 'Markdown 内容', exact: true }); await rich.waitFor()
  const richBounds = await page.locator('.markdown-editor').boundingBox()
  await page.evaluate(() => { window.__richSearchNode = document.querySelector('.ProseMirror') })
  await page.keyboard.press('Control+h'); await query.fill('needle'); await count('1 / 3')
  await floating()
  assert.deepEqual(await page.locator('.markdown-editor').boundingBox(), richBounds, 'Markdown search must not resize the reading area')
  await replacement.fill('thread')
  await page.getByRole('button', { name: '替换', exact: true }).click()
  await page.waitForFunction(() => document.querySelector('.ProseMirror strong')?.textContent === 'thread')
  await page.getByRole('button', { name: '全部替换', exact: true }).click(); await count('无匹配')
  assert.equal(await source.count(), 0, 'Markdown replacement must stay in rendered mode')
  assert.equal(await page.evaluate(() => window.__richSearchNode === document.querySelector('.ProseMirror')), true)
  assert.equal(await rich.locator('a').getAttribute('href'), 'https://example.com')
  assert.ok((await rich.locator('.cm-content').textContent()).includes('thread'))
  await close(); await page.keyboard.press('Control+s')
  await page.waitForFunction(() => !document.querySelector('.tab.on .unsaved'))
  const markdown = fs.readFileSync(path.join(project, 'guide.md'), 'utf8')
  assert.ok(markdown.includes('**thread**') && markdown.includes('[link](https://example.com)') && markdown.includes('```js'))
  await rich.press('Control+z')
  await page.waitForFunction(() => document.querySelector('.ProseMirror strong')?.textContent === 'needle')
  await rich.press('Control+Shift+z')
  await page.waitForFunction(() => document.querySelector('.ProseMirror strong')?.textContent === 'thread')
  console.log('PASS Markdown model search including code blocks, in-place single/all replace, retained bold/link/code format, editor instance, save and history')

  await open('page.html')
  const heading = page.frameLocator('iframe').locator('h1'); await heading.click()
  await page.keyboard.press('Control+f'); await query.fill('needle'); await count('1 / 2')
  await floating()
  assert.equal(await heading.evaluate(() => CSS.highlights.get('document-current').size), 1)
  await page.keyboard.press('Control+h')
  assert.equal(await replacement.count(), 0, 'HTML preview must not offer replacement')
  assert.equal(await page.getByRole('button', { name: '展开替换', exact: true }).count(), 0)
  await close(); await documentCommand(app, page, 'mode'); await source.waitFor()
  await page.keyboard.press('Control+h'); await query.fill('another'); await replacement.fill('updated')
  await page.getByRole('button', { name: '替换', exact: true }).click()
  assert.ok((await source.inputValue()).includes('updated needle'))
  await close()
  console.log('PASS HTML sandbox find from iframe, rendered text excludes scripts, no preview replacement, editable source replacement')

  await open('sample.pdf'); await page.locator('.pdf-page[data-rendered=true]').waitFor()
  const pdfBounds = await page.locator('.media-viewport').boundingBox(), canvasBounds = await page.locator('.pdf-page').boundingBox()
  await page.locator('.media-viewport').focus(); await page.keyboard.press('Control+f'); await query.fill('needle'); await count('1 / 2')
  await floating()
  assert.deepEqual(await page.locator('.media-viewport').boundingBox(), pdfBounds, 'PDF find must not resize the viewport')
  assert.deepEqual(await page.locator('.pdf-page').boundingBox(), canvasBounds, 'PDF find must not change fit scale')
  await page.locator('.pdf-search-hit.search-active').waitFor()
  await query.press('Enter')
  await page.waitForFunction(() => document.querySelector('.pdf-page')?.dataset.page === '2' && document.querySelector('.pdf-page')?.dataset.rendered === 'true')
  await page.locator('.pdf-search-hit.search-active').waitFor()
  assert.equal(await replacement.count(), 0)
  await close()
  console.log('PASS PDF document-wide text search, canvas highlight, next match turns page, read-only controls')

  await page.click('[data-a=rmode][data-id=changes]'); await page.locator('[data-a=diff][data-id="diff.txt"]').click()
  await page.locator('[data-a=dmode][data-id=split]').click()
  const panes = page.locator('.diff-split .cm-content'); await panes.nth(1).click()
  const splitBounds = await page.locator('.diff-split').boundingBox()
  await page.keyboard.press('Control+h'); await query.fill('needle'); await count('1 / 2'); await replacement.fill('work-edit')
  await floating()
  assert.deepEqual(await page.locator('.diff-split').boundingBox(), splitBounds, 'Diff find/replace must not move or resize either editor')
  await page.getByRole('button', { name: '全部替换', exact: true }).click()
  assert.ok((await panes.nth(1).textContent()).includes('work-edit'))
  assert.ok((await panes.nth(0).textContent()).includes('needle base'))
  await page.getByRole('combobox', { name: '搜索范围', exact: true }).selectOption('before')
  await replacement.fill('base-edit'); await page.getByRole('button', { name: '全部替换', exact: true }).click()
  assert.ok((await panes.nth(0).textContent()).includes('base-edit'))
  assert.equal(git('show', 'HEAD:diff.txt').toString(), 'needle base\nneedle common\n')
  assert.equal(fs.readFileSync(path.join(project, 'diff.txt'), 'utf8'), 'needle work\nneedle common\n')
  await page.locator('[data-a=dmode][data-id=unified]').click()
  await query.fill('base-edit'); await count('1 / 2')
  assert.ok(await page.evaluate(() => CSS.highlights.get('document-current').size > 0))
  await page.getByRole('combobox', { name: '搜索范围', exact: true }).selectOption('after')
  await query.fill('work-edit'); await replacement.fill('unified-edit')
  await page.getByRole('button', { name: '全部替换', exact: true }).click()
  await close(); await page.getByRole('button', { name: '保存文件', exact: true }).click()
  await page.waitForFunction(() => !document.querySelector('.tab.on .unsaved'))
  assert.equal(fs.readFileSync(path.join(project, 'diff.txt'), 'utf8'), 'unified-edit work\nunified-edit common\n')
  console.log('PASS split and unified diff, current-side scope, baseline isolation, worktree drafts and guarded save')

  const { themeVariables } = await loadTypeScript(new URL('../src/shared/themes.ts', import.meta.url))
  const shots = path.resolve('.cache/document-search-shots'); fs.mkdirSync(shots, { recursive: true })
  await page.keyboard.press('Control+h'); await query.fill('unified-edit')
  for (const theme of ['light', 'dark']) for (const [width, height] of [[1024, 680], [1440, 900]]) {
    await resize(width, height)
    await page.evaluate(({ theme, variables }) => { document.documentElement.dataset.theme = theme; for (const [key, value] of Object.entries(variables)) document.documentElement.style.setProperty(key, value) }, { theme, variables: themeVariables(theme) })
    assert.ok(await page.locator('.document-search').evaluate((node) => node.scrollWidth <= node.clientWidth), 'Search must fit both window sizes')
    const ratio = await page.locator('.document-search').evaluate((node) => node.getBoundingClientRect().width / node.closest('.editor-surface').getBoundingClientRect().width)
    if (width === 1024) assert.ok(ratio <= .7, `A narrow editor must retain reading space beside search, got ${(ratio * 100).toFixed(1)}% coverage`)
    await floating()
    const beforeScroll = await page.locator('.document-search').boundingBox()
    await page.locator('.diff-unified').evaluate((node) => { node.scrollTop = node.scrollHeight })
    assert.deepEqual(await page.locator('.document-search').boundingBox(), beforeScroll, 'Scrolling document content must not move the search widget')
    await page.screenshot({ path: path.join(shots, `${theme}-${width}.png`) })
  }
  await close(); await page.click('[data-a=settings]'); await page.click('[data-a=sec][data-id=keys]')
  for (const label of ['文件 / Diff 查找', '文件 / Diff 替换', '文件 / Diff / 媒体缩放', 'PDF 上一页', 'PDF 下一页', '下一个匹配', '上一个匹配']) await page.getByText(label, { exact: true }).waitFor()
  assert.equal(await page.locator('.document-search').count(), 0)
  await page.click('[data-a=sec][data-id=general]')
  await page.getByLabel('应用语言', { exact: true }).selectOption('en')
  await page.click('[data-a=back]')
  await page.keyboard.press('Control+h')
  await page.getByRole('textbox', { name: 'Find', exact: true }).fill('unified-edit')
  await page.getByRole('button', { name: 'Replace all', exact: true }).waitFor()
  assert.ok(await page.locator('.document-search').evaluate((node) => node.scrollWidth <= node.clientWidth))
  await close()
  await resize(1024, 680)
  const divider = page.locator('.right-resize')
  for (let step = 0; step < 20; step++) await divider.press('ArrowLeft')
  const compactSearch = async (kind) => {
    for (const size of [12, 16]) {
      await page.evaluate((size) => document.documentElement.style.setProperty('--ui-size', `${size}px`), size)
      await page.keyboard.press('Control+h')
      await page.locator('.document-search input').first().fill('missing-long-phrase')
      const geometry = await floating()
      assert.ok(geometry.hostWidth <= 321 && geometry.width <= 273, `${kind}: narrow pane must use compact search independently of window width`)
      if (size === 16) await page.screenshot({ path: path.join(shots, `compact-${kind}-${dpi}x.png`) })
      assert.equal(await page.locator('.search-count').getAttribute('title'), 'No matches', 'Hover retains the complete status text')
      // Stress the count column without generating millions of document search ranges.
      await page.locator('.search-count').evaluate((node) => { node.textContent = '1000000 / 1000000' })
      await floating()
      await close()
    }
  }
  for (const mode of ['split', 'unified']) {
    await page.click(`[data-a=dmode][data-id=${mode}]`)
    await compactSearch(mode)
  }
  await page.click('[data-a=rmode][data-id=files]')
  for (const [name, kind] of [['note.txt', 'source'], ['guide.md', 'markdown'], ['page.html', 'html'], ['sample.pdf', 'pdf']]) {
    await open(name)
    if (kind === 'html') await page.getByRole('textbox', { name: 'File content', exact: true }).waitFor()
    if (kind === 'pdf') await page.locator('.pdf-page[data-rendered=true]').waitFor()
    await compactSearch(kind)
  }
  for (let step = 0; step < 20; step++) await divider.press('ArrowRight')
  await page.keyboard.press('Control+f')
  assert.ok((await floating()).width >= 320, 'Widening the editor must restore search width without reopening the file')
  assert.ok(Math.abs(await page.evaluate(() => devicePixelRatio) - dpi) < .01, 'Exercise the requested actual device scale')
  console.log(`PASS responsive search across source/Markdown/HTML/PDF/split/unified, real panel resizing, English no-match labels, UI 12/16 and ${dpi}x DPI`)
  await close(); await page.click('[data-a=settings]')
  await page.keyboard.press('Control+f'); assert.equal(await page.locator('.document-search').count(), 0, 'Search shortcuts must not activate behind settings')
  assert.equal(await page.evaluate(() => window.__loadingPreviewShown), false)
  assert.deepEqual(errors, [])
  console.log('PASS floating top-right search without editor reflow or PDF refit, light/dark and 1024/1440, settings shortcut coverage/isolation, no loading-preview text or renderer errors')
} catch (error) {
  const page = await app.firstWindow()
  console.error('Search failure state:', await page.locator('.document-search').innerText().catch(() => ''), await page.locator('.document-search input').evaluateAll((inputs) => inputs.map((node) => ({ label: node.getAttribute('aria-label'), value: node.value, focused: node === document.activeElement })) ))
  throw error
} finally {
  await app.evaluate(({ dialog }) => { dialog.showMessageBoxSync = () => 1 }).catch(() => {})
  await app.close()
}
