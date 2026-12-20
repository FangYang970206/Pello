import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { _electron as electron } from 'playwright'
import { assertPerformanceBuild, median } from './fixtures/performance-metrics.mjs'

assertPerformanceBuild()
const baseline = process.argv.includes('--baseline')
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'pello-search-ui-'))
const project = path.join(data, 'project')
const output = path.resolve('output/performance')
fs.mkdirSync(project)
fs.mkdirSync(output, { recursive: true })
const source = Array.from({ length: 4200 }, (_, i) => 'export const entry' + i + ' = { value: "中文", index: ' + i + ' }\n').join('')
fs.writeFileSync(path.join(project, 'sample.ts'), source)
fs.writeFileSync(path.join(project, 'other.txt'), 'other')
fs.writeFileSync(path.join(data, 'workbench.json'), JSON.stringify({
  settings: { layout: 'balanced', restore: false, autoCheckUpdates: false },
  projects: [{ id: 'p', path: project, name: 'Search', host: 'local', agent: 'shell' }]
}))
const env = { ...process.env, AWB_USER_DATA: data }
delete env.ELECTRON_RUN_AS_NODE
const app = await electron.launch({ args: ['.', '--force-device-scale-factor=1'], env })
try {
  const page = await app.firstWindow()
  page.setDefaultTimeout(15000)
  await page.waitForSelector('[data-a=newproj]')
  await page.evaluate(() => window.awb.winResize(1440, 900))
  await page.locator('[data-a=rmode][data-id=files]').click()
  const report = { open: [], switch: [], results: [] }
  const measure = async (field, type) => {
    await field.focus()
    await app.evaluate(() => {
      const gap = globalThis.measureGap = { last: performance.now(), max: 0 }
      gap.timer = setInterval(() => {
        const now = performance.now()
        gap.max = Math.max(gap.max, now - gap.last)
        gap.last = now
      }, 5)
    })
    await field.evaluate((field, type) => {
      window.paint = null
      field.addEventListener('keydown', () => {
        const start = performance.now()
        const check = () => {
          const ready = type === 'results'
            ? document.querySelector('.content-search-results[aria-busy=false]')?.textContent.includes('2000')
            : document.querySelector('.pane.focus .source-highlight .hljs-keyword')?.getClientRects().length
          if (!ready) return requestAnimationFrame(check)
          requestAnimationFrame(() => { window.paint = performance.now() - start })
        }
        requestAnimationFrame(check)
      }, { once: true })
    }, type)
    await field.press(type === 'results' ? 'y' : 'Enter')
    await page.waitForFunction(() => window.paint > 0)
    const gap = await app.evaluate(() => { clearInterval(globalThis.measureGap.timer); return globalThis.measureGap.max })
    const sample = await page.evaluate((type) => ({
      keyToPaintMs: window.paint,
      mounted: document.querySelectorAll(type === 'results' ? '[data-a=content-hit]' : '.pane.focus .source-highlight span').length
    }), type)
    assert.ok(gap > 0 && sample.mounted > 0)
    report[type].push({ ...sample, mainThreadGapMs: gap })
  }
  await measure(page.locator('[data-a=preview][data-id="sample.ts"]'), 'open')
  const editor = page.locator('.pane.focus .source-editor textarea')
  assert.equal(await editor.inputValue(), source)
  if (!baseline) {
    assert.ok(report.open[0].mounted < 1000)
    await editor.evaluate(field => { field.scrollTop = field.scrollHeight })
    await page.waitForFunction(() => {
      const pre = document.querySelector('.pane.focus .source-highlight')
      const last = [...pre.querySelectorAll('.hljs-number')].at(-1)
      return last?.textContent === '4199' && last.getBoundingClientRect().bottom <= pre.getBoundingClientRect().bottom
    })
    assert.equal(await page.locator('.pane.focus .source-highlight').textContent(), source + '\n')
    await editor.evaluate(field => { field.scrollTop = 0 })
  }
  const other = page.locator('[data-a=preview][data-id="other.txt"]')
  for (let i = 0; i < 3; i++) {
    await other.click()
    await page.waitForFunction(() => document.querySelector('.pane.focus textarea')?.value === 'other')
    await measure(page.locator('[data-a=tab]').filter({ hasText: 'sample.ts' }), 'switch')
    assert.equal(await editor.inputValue(), source)
  }
  await page.keyboard.press('Control+Shift+f')
  const input = page.locator('.project-search-input input')
  for (let i = 0; i < 3; i++) {
    await input.fill('entr')
    await measure(input, 'results')
    assert.ok(await page.locator('.content-search-summary').textContent().then(text => text.includes('2000')))
  }
  for (const [name, samples] of Object.entries(report)) report[name + 'MedianMs'] = median(samples.map(item => item.keyToPaintMs))
  const prefix = path.join(output, 'search-interaction-' + (baseline ? 'before' : 'after'))
  fs.writeFileSync(prefix + '.json', JSON.stringify(report, null, 2))
  await page.screenshot({ path: prefix + '.png' })
  console.log(JSON.stringify(report))
  if (!baseline) {
    assert.ok(report.results.every(sample => sample.mounted < 100))
    const group = page.locator('.content-search-heading')
    await group.click()
    assert.equal(await page.locator('[data-a=content-hit]').count(), 0)
    await group.click()
    await page.locator('[data-a=content-hit]').first().waitFor()
    await input.press('Enter')
    await page.keyboard.press('End')
    await page.waitForFunction(() => document.activeElement?.dataset.line === '2000')
    await page.keyboard.press('Enter')
    await page.waitForFunction(() => document.querySelector('.pane.focus textarea')?.selectionStart > 90000)
    await page.keyboard.press('Control+Shift+f')
    await input.fill('entry4199')
    await page.locator('[data-a=content-hit][data-line="4200"]').click()
    assert.equal(await editor.evaluate(field => field.value.slice(field.selectionStart, field.selectionEnd)), 'entry4199')
    assert.equal(fs.readFileSync(path.join(project, 'sample.ts'), 'utf8'), source)
  }
} finally { await app.close() }
