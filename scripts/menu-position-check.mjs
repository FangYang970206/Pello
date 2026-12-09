import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { _electron as electron } from 'playwright'

const data = fs.mkdtempSync(path.join(os.tmpdir(), 'pello-menu-position-'))
const home = path.join(data, 'home'), shots = path.resolve('output/playwright/menu-position')
fs.mkdirSync(shots, { recursive: true })
const files = Array.from({ length: 8 }, (_, i) => `long-filename-for-tabs-fixture-${i}.txt`)
const machineNames = ['公司数据平台上海生产环境批处理任务执行机器', 'ProductionBuildWorkerEuropeCentral20261209'.repeat(2)]
for (const name of files) fs.writeFileSync(path.join(data, name), 'Menu fixture\n')
fs.writeFileSync(path.join(data, 'preview.html'), '<p>Preview context menu fixture</p>')
for (let i = 0; i < 15; i++) {
  const folder = path.join(home, '.claude/skills', `fixture-${String(i).padStart(2, '0')}`)
  fs.mkdirSync(folder, { recursive: true })
  fs.writeFileSync(path.join(folder, 'SKILL.md'), `---\nname: fixture-${String(i).padStart(2, '0')}\ndescription: Menu placement fixture\n---\nFixture\n`)
}
fs.writeFileSync(path.join(data, 'workbench.json'), JSON.stringify({
  settings: { theme: 'light', language: 'zh-CN', restore: false, confirmKill: false, autoCheckUpdates: false },
  hosts: machineNames.map((name, index) => ({ id: `machine-${index}`, name, platform: 'linux', os: 'Linux', on: false, port: 22, auth: 'key', addr: 'example.invalid', user: 'test' })),
  projects: [{ id: 'p', name: 'Menu fixture', path: data, host: 'local', agent: 'shell' }],
  workSessions: { p: [{ id: 's', name: 'Session fixture' }] }
}))
const env = { ...process.env, AWB_USER_DATA: data, AWB_RESOURCE_HOME: home }
delete env.ELECTRON_RUN_AS_NODE
const app = await electron.launch({ args: ['.'], env })
const failures = [], baselines = new Map(), measurements = []
try {
  await app.evaluate(({ Menu }) => {
    const popup = Menu.prototype.popup
    Menu.prototype.popup = function (options) {
      if (globalThis.__nativePlacement !== null) return popup.call(this, options)
      globalThis.__nativePlacement = { x: options.x, y: options.y, commands: this.items.filter((item) => !!item.id).map((item) => item.id) }
      options.callback?.()
    }
  })
  const page = await app.firstWindow()
  page.setDefaultTimeout(15000)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.locator('[data-a=proj]').click()
  if (!await page.locator('[data-a=preview]').count()) await page.locator('[data-a=right]').click()
  await page.locator('[data-a=rmode][data-id=files]').click()
  for (const name of files) await page.locator(`[data-a=preview][data-id="${name}"]`).click()
  async function compareSurface(name, selector, theme, width) {
    const surface = page.locator(selector)
    await surface.waitFor()
    await page.evaluate(() => document.fonts.ready)
    const m = await surface.boundingBox(), viewport = page.viewportSize() || await page.evaluate(() => ({ width: innerWidth, height: innerHeight }))
    const key = `${name}/${width}`, previous = baselines.get(key)
    if (m.x < 0 || m.y < 0 || m.x + m.width > viewport.width + 1 || m.y + m.height > viewport.height + 1) failures.push(`${key}: surface exceeds viewport: ${JSON.stringify(m)}`)
    if (previous && Object.keys(m).some((key) => Math.abs(m[key] - previous[key]) > 1)) failures.push(`${name}/${theme}/${width}: theme changes surface geometry: ${JSON.stringify(m)} vs ${JSON.stringify(previous)}`)
    if (!previous) baselines.set(key, m)
    measurements.push({ name, theme, width, menu: m })
    await page.screenshot({ path: path.join(shots, `${name}-${theme}-${width}.png`) })
  }
  async function geometry(anchor, selector) {
    return anchor.evaluate((node, selector) => {
      const a = node.getBoundingClientRect(), menu = document.querySelector(selector), m = menu.getBoundingClientRect()
      return { anchor: { x: a.x, y: a.y, width: a.width, height: a.height }, menu: { x: m.x, y: m.y, width: m.width, height: m.height },
        overflow: menu.scrollHeight > menu.clientHeight + 1, viewport: { width: innerWidth, height: innerHeight } }
    }, selector)
  }
  async function rightClick(owner, fraction) {
    await owner.scrollIntoViewIfNeeded()
    const box = await owner.boundingBox()
    const point = { x: Math.floor(box.x + box.width * fraction), y: Math.floor(box.y + box.height / 2) }
    await page.mouse.click(point.x, point.y, { button: 'right' })
    return point
  }
  async function measure(name, anchor, theme, width, point) {
    const selector = name.startsWith('skill') ? '.resource-menu[data-state=open]' : '.menu-surface:popover-open'
    const menu = page.locator(selector)
    await menu.waitFor()
    const surface = await menu.evaluate((element) => {
      const container = getComputedStyle(element), item = getComputedStyle(element.querySelector('button'))
      return [container.backgroundColor, container.borderTopColor, container.borderTopWidth, container.padding, container.borderRadius, item.minHeight, item.fontSize, container.fontSize]
    })
    assert.ok(Number.parseFloat(surface[2]) > 0 && Number.parseFloat(surface[2]) <= 1, 'The 1 CSS pixel border may snap to device pixels')
    assert.equal(surface[3], '4px')
    assert.equal(surface[5], '28px')
    assert.equal(surface[6], surface[7])
    // Wait for layout/focus scroll events, rather than accepting initial inline coordinates.
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    const g = await geometry(anchor, selector), { anchor: a, menu: m, viewport: v } = g
    const expectedX = point?.x ?? a.x
    const x = Math.max(12, Math.min(expectedX, v.width - m.width - 12))
    const below = v.height - a.y - a.height - 12
    const y = point ? Math.max(12, Math.min(point.y, v.height - m.height - 12)) : below >= m.height ? a.y + a.height + 4 : Math.max(12, a.y - m.height - 4)
    const label = `${name}/${theme}/${width}`
    if (Math.abs(m.x - x) > 1 || Math.abs(m.y - y) > 1 || g.overflow) failures.push(`${label}: misplaced or overflowing: ${JSON.stringify(g)}, expected ${x},${y}`)
    const key = `${name}/${width}`, baseline = baselines.get(key)
    if (baseline && Object.keys(m).some((key) => Math.abs(m[key] - baseline[key]) > 1)) failures.push(`${label}: theme changes geometry: ${JSON.stringify(m)} vs ${JSON.stringify(baseline)}`)
    if (!baseline) baselines.set(key, m)
    measurements.push({ name, theme, width, ...g })
    await page.screenshot({ path: path.join(shots, `${name}-${theme}-${width}.png`) })
    await page.keyboard.press('Escape')
    await page.waitForFunction((node) => document.activeElement === node, await anchor.elementHandle())
    assert.equal(await menu.count(), 0, `${label}: Escape dismisses the open menu`)
  }
  async function checkNative(name, owner, command, theme, width, fraction, key = 'Shift+F10') {
    await app.evaluate(() => { globalThis.__nativePlacement = null })
    let point
    if (fraction === undefined) await owner.press(key)
    else point = await rightClick(owner, fraction)
    const actual = await app.evaluate(async () => {
      for (let attempt = 0; attempt < 60 && !globalThis.__nativePlacement; attempt++) await new Promise((resolve) => setTimeout(resolve, 25))
      return globalThis.__nativePlacement
    })
    assert.ok(actual?.commands.includes(command), `${name} opens the native menu with ${command}`)
    const expected = point ?? await owner.evaluate((node) => ({ x: Math.round(node.getBoundingClientRect().left + 8), y: Math.min(innerHeight - 1, Math.round(node.getBoundingClientRect().bottom)) }))
    // Allow one CSS pixel for rounding through physical screen coordinates at fractional DPI.
    if (Math.abs(actual.x - expected.x) > 1 || Math.abs(actual.y - expected.y) > 1) failures.push(`${name}: native menu at ${actual.x},${actual.y}, expected ${expected.x},${expected.y}`)
    if (fraction === undefined) assert.equal(await owner.evaluate((node) => node === document.activeElement), true)
    measurements.push({ name, theme, width, native: actual, expected })
  }
  async function checkMachineNames(filter, label, width) {
    await filter.press('Enter')
    const menu = page.locator('.sidebar-filter-menu:popover-open')
    await menu.waitFor()
    for (const name of machineNames) {
      const option = menu.getByRole('menuitemcheckbox', { name, exact: true })
      const layout = await option.evaluate((node) => {
        const label = node.lastElementChild
        return { width: label.clientWidth, textWidth: label.scrollWidth, height: label.clientHeight, textHeight: label.scrollHeight }
      })
      if (layout.textWidth > layout.width || layout.textHeight > layout.height) failures.push(`${label}/${width}: ${name} is clipped (${JSON.stringify(layout)})`)
    }
    await page.screenshot({ path: path.join(shots, `machine-names-${label}-${width}.png`) })
    await page.keyboard.press('Escape')
    assert.equal(await filter.evaluate((node) => node === document.activeElement), true)
  }
  const project = page.locator('[data-a=proj]'), session = page.locator('[data-a=side-session]')
  const recent = page.locator('[data-a=agents-toggle]')
  const projectsFilter = page.locator('.plist > .sidebar-section-heading .sidebar-machine-filter')
  const temporaryFilter = page.locator('.temporary-group .sidebar-machine-filter')
  await page.evaluate(() => window.awb.winResize(1024, 680))
  await page.waitForFunction(() => innerWidth === 1024)
  await checkNative('project-left', project, 'pin', 'light', 1024, .2)
  await checkNative('project-right', project, 'pin', 'light', 1024, .8)
  await checkNative('session-right', session, 'rename', 'light', 1024, .8)
  await checkNative('session-menu-key', session, 'rename', 'light', 1024, undefined, 'ContextMenu')
  await checkNative('file-tree-right', page.locator('[data-a=preview]').first(), 'rename', 'light', 1024, .75)
  await checkNative('file-tab-right', page.locator('.tab.on [data-a=tab]'), 'reload', 'light', 1024, .6)
  await checkNative('editor-right', page.locator('.file-content:visible textarea'), 'save', 'light', 1024, .6)
  await page.locator('[data-a=rmode][data-id=snippets]').click()
  await checkNative('snippets-right', page.locator('.snippet-list'), 'add-category', 'light', 1024, .6)
  await page.locator('[data-a=rmode][data-id=files]').click()
  await page.locator('[data-a=preview][data-id="preview.html"]').click()
  await page.frameLocator('iframe.html-preview').getByText('Preview context menu fixture').waitFor()
  await checkNative('html-preview-right', page.locator('iframe.html-preview'), 'source', 'light', 1024, .6)
  await page.locator('.tab.on [data-a=close]').click()
  await measure('recent-left', recent, 'light', 1024, await rightClick(recent, .2))
  await measure('recent-right', recent, 'light', 1024, await rightClick(recent, .8))
  await recent.press('Shift+F10'); await measure('recent-keyboard', recent, 'light', 1024)
  await checkMachineNames(projectsFilter, 'zh-CN-projects', 1024)
  await checkMachineNames(temporaryFilter, 'zh-CN-temporary', 1024)
  assert.deepEqual(failures, [])

  await page.click('[data-a=settings]'); await page.click('[data-a=sec][data-id=general]')
  await page.locator('[data-set=language]').selectOption('en')
  await page.click('[data-a=back]')
  const resize = page.locator('.sidebar-resize')
  for (let i = 0; i < 3; i++) await resize.press('ArrowLeft')
  await checkMachineNames(projectsFilter, 'en-narrow-projects', 1024)
  await checkMachineNames(temporaryFilter, 'en-narrow-temporary', 1024)
  for (let i = 0; i < 3; i++) await resize.press('ArrowRight')
  await page.click('[data-a=settings]'); await page.click('[data-a=sec][data-id=general]')
  await page.locator('[data-set=language]').selectOption('zh-CN')
  await page.click('[data-a=back]')
  for (const [width, height] of [[1024, 680], [1440, 900]]) {
    await page.evaluate(([w, h]) => window.awb.winResize(w, h), [width, height])
    await page.waitForFunction((w) => innerWidth === w, width)
    for (const theme of ['light', 'dark', 'nord', 'dracula', 'catppuccin', 'solarized-light']) {
      await page.click('[data-a=settings]'); await page.click('[data-a=sec][data-id=look]')
      await page.click(`[data-a=theme][data-id=${theme}]`)
      await page.click('[data-a=sec][data-id=skills]')
      const trigger = page.getByRole('button', { name: 'Skill 菜单 fixture-00', exact: true })
      await trigger.click(); await measure('skill', trigger, theme, width)
      if (theme === 'light') {
        await trigger.press('ArrowDown')
        const actions = page.locator('.resource-menu').getByRole('menuitem')
        await actions.first().waitFor()
        await page.keyboard.press('End')
        await page.waitForFunction((node) => document.activeElement === node, await actions.last().elementHandle())
        await page.keyboard.press('Enter')
        const confirm = page.getByRole('dialog', { name: '删除 Skill' })
        await confirm.waitFor()
        await page.keyboard.press('Escape')
        await confirm.waitFor({ state: 'hidden' })
        await page.waitForFunction((node) => document.activeElement === node, await trigger.elementHandle())
      }
      await trigger.click()
      await page.locator('.scontent').evaluate((node) => { node.scrollTop += 40 })
      await measure('skill-after-scroll', trigger, theme, width)
      const last = page.getByRole('button', { name: 'Skill 菜单 fixture-09', exact: true })
      await last.click(); await measure('skill-scrolled', last, theme, width)
      await last.click()
      const resizedWidth = width === 1024 ? 1440 : 1024, resizedHeight = width === 1024 ? 900 : 680
      await page.evaluate(([w, h]) => window.awb.winResize(w, h), [resizedWidth, resizedHeight])
      await page.waitForFunction((w) => innerWidth === w, resizedWidth)
      await measure(`skill-resized-from-${width}`, last, theme, resizedWidth)
      await page.evaluate(([w, h]) => window.awb.winResize(w, h), [width, height])
      await page.waitForFunction((w) => innerWidth === w, width)
      await page.click('[data-a=sec][data-id=general]')
      const agent = page.locator('[data-set=defAgent]')
      await agent.click(); await measure('default-agent', agent, theme, width)
      await page.click('[data-a=sec][data-id=hosts]')
      await page.click('[data-a=host]:not([data-id])')
      await compareSurface('host-dialog', '.dlg', theme, width)
      await page.locator('.dlg header [data-a=mclose]').click()
      await page.click('[data-a=sec][data-id=agents]')
      await page.click('[data-a=custom]:not([data-id])')
      await compareSurface('executor-dialog', '.dlg', theme, width)
      await page.locator('.dlg header [data-a=mclose]').click()
      await page.click('[data-a=back]')
      await page.locator('[data-a=tabs-menu]').click()
      await compareSurface('all-tabs', '.tabs-popover', theme, width)
      await page.keyboard.press('Escape')
      await checkNative('project', project, 'pin', theme, width)
      await checkNative('session', session, 'rename', theme, width)
      await checkNative('file-tree', page.locator('[data-a=preview]').first(), 'rename', theme, width)
      await temporaryFilter.press('Enter'); await measure('machine', temporaryFilter, theme, width)
      await measure('recent', recent, theme, width, await rightClick(recent, .75))
      await page.locator('[data-a=projects-toggle]').hover()
      await page.click('[data-a=newproj]')
      await compareSurface('new-project-dialog', '.dlg', theme, width)
      const picker = page.locator('[data-np=agent]')
      await picker.click(); await measure('project-agent', picker, theme, width)
      await page.keyboard.press('Escape')
      console.log(`Checked ${theme} ${width}`)
    }
  }
  fs.writeFileSync(path.join(shots, 'geometry.json'), JSON.stringify(measurements, null, 2))
  assert.deepEqual(failures, [])
  console.log('PASS native and workbench menu placement across six themes and two sizes, focus return, and complete machine names in narrow sidebars')
} finally { await app.close() }
