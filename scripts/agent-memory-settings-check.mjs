import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { _electron as electron, expect } from '@playwright/test'

const data = fs.mkdtempSync(path.join(os.tmpdir(), 'pello-memory-settings-'))
const folder = path.resolve('output/playwright/agent-memory-settings')
const dpi = process.argv.find(arg => arg.startsWith('--dpi='))?.slice(6) ?? '1'
fs.mkdirSync(folder, { recursive: true })
fs.writeFileSync(path.join(data, 'workbench.json'), JSON.stringify({
  settings: { theme: 'dark', uiFontSize: 12, autoCheckUpdates: false, agentMemory: { enabled: true, minutes: 30, limit: 3 } }
}))
const env = { ...process.env, AWB_USER_DATA: data }
delete env.ELECTRON_RUN_AS_NODE
const app = await electron.launch({ args: ['.', `--force-device-scale-factor=${dpi}`], env })
try {
  const page = await app.firstWindow()
  page.setDefaultTimeout(10000)
  async function resize(width, height) {
    await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setContentSize(...size), [width, height])
    await expect.poll(() => page.evaluate(() => [innerWidth, innerHeight])).toEqual([width, height])
  }
  await resize(1024, 680)
  assert.equal(await page.evaluate(() => devicePixelRatio), Number(dpi))
  await page.locator('[data-a=settings]').click()
  const group = page.locator('.group').filter({ has: page.getByRole('heading', { name: /^(Agent 内存管理|Agent memory management)$/ }) })
  const minutes = group.locator('input[data-k=minutes]')
  const limit = group.locator('input[data-k=limit]')
  const tooltip = group.locator('[role=tooltip]')
  const help = group.getByRole('button', { name: /^(内存管理说明|Agent memory settings help)$/ })
  const current = () => page.evaluate(async () => (await window.awb.getState()).db.settings.agentMemory)
  for (const field of [minutes, limit]) {
    await expect(field).toHaveAttribute('type', 'text')
    await expect(field).toHaveAttribute('inputmode', 'numeric')
    const value = await field.inputValue()
    await field.press('ArrowUp')
    await expect(field).toHaveValue(value)
    await field.press('ArrowDown')
    await expect(field).toHaveValue(value)
  }

  async function checkHelp(expected, shot) {
    await group.evaluate(node => node.scrollIntoView({ block: 'center', behavior: 'instant' }))
    await page.evaluate(() => document.fonts.ready)
    await expect(tooltip).toBeHidden()
    await help.hover()
    await expect(tooltip).toBeVisible()
    await expect(tooltip).toHaveText(expected)
    await expect(help).toHaveAccessibleDescription(expected)
    await tooltip.hover()
    await expect(tooltip).toBeVisible()
    const inside = await tooltip.evaluate(node => {
      const box = node.getBoundingClientRect()
      const card = node.closest('.card').getBoundingClientRect()
      const viewport = node.closest('.scontent').getBoundingClientRect()
      return box.left >= card.left && box.right <= card.right && box.top >= viewport.top && box.bottom <= Math.min(card.bottom, viewport.bottom)
    })
    assert.ok(inside, 'Help is readable within the settings card and scroll area')
    await group.screenshot({ path: path.join(folder, `${dpi}-${shot}.png`) })
    await page.mouse.move(0, 0)
    await expect(tooltip).toBeHidden()
  }
  await checkHelp('留空表示不限。达到时长或数量超限时，优先休眠最久未使用的 Agent。', 'dark-zh')
  await page.getByRole('switch', { name: '启动时恢复终端' }).press('Tab')
  await expect(help).toBeFocused()
  await expect(tooltip).toBeVisible()
  await help.press('Escape')
  await expect(tooltip).toBeHidden()
  await expect(help).toBeFocused()

  await minutes.fill('15')
  await minutes.press('Enter')
  await expect.poll(current).toEqual({ enabled: true, minutes: 15, limit: 3 })
  await limit.fill('0')
  await minutes.click()
  await expect.poll(current).toEqual({ enabled: true, minutes: 15, limit: 0 })
  for (const invalid of ['0', '1.5', '-', 'bad', '9007199254740992']) {
    await minutes.fill(invalid)
    await minutes.press('Enter')
    await expect(group.getByRole('alert')).toContainText('请输入不小于 1 的整数')
    await expect(minutes).toHaveValue('15')
  }
  await minutes.fill('18')
  await minutes.press('Escape')
  await expect(minutes).toHaveValue('15')
  await expect(group.getByRole('alert')).toHaveCount(0)
  for (const field of [minutes, limit]) {
    await field.fill('')
    await field.press('Enter')
    await expect(field).toHaveValue('')
    const key = await field.getAttribute('data-k')
    await expect.poll(async () => (await current())[key]).toBeNull()
  }
  await help.hover()
  await expect(tooltip).toHaveText('两项均不限，当前不会自动休眠')
  await expect(tooltip).toBeVisible()

  await resize(1440, 900)
  await page.locator('select[data-set=language]').selectOption('en')
  await page.getByRole('heading', { name: 'Agent memory management' }).waitFor()
  await page.locator('[data-a=sec][data-id=look]').click()
  await page.locator('[data-a=theme][data-id=light]').click()
  await page.getByRole('combobox', { name: 'Interface font size' }).selectOption('16')
  await page.locator('[data-a=sec][data-id=general]').click()
  await checkHelp('Both limits are off. Agents will stay awake.', 'light-en')
  await group.evaluate(node => { node.style.maxWidth = '320px' })
  await limit.fill('4')
  await limit.press('Enter')
  await expect.poll(current).toEqual({ enabled: true, minutes: null, limit: 4 })
  await checkHelp('Leave blank for no limit. When the time is up or the count is exceeded, least recently used agents sleep first.', 'light-en-narrow')
  await page.getByRole('switch', { name: 'Automatically put idle agents to sleep' }).click()
  await expect(minutes).toHaveCount(0)
  await expect(help).toHaveCount(0)
  await expect.poll(current).toEqual({ enabled: false, minutes: null, limit: 4 })
  console.log(`PASS memory settings direct input, validation, persistence and hover/focus help (${dpi}x DPI)`)
} finally {
  await app.close()
}
