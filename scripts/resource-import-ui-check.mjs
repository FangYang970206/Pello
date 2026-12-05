import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { zipSync, strToU8 } from 'fflate'
import { _electron as electron } from 'playwright'

const data = fs.mkdtempSync(path.join(os.tmpdir(), 'awb-import-ui-')), home = path.join(data, 'home')
const agentConfig = path.join(home, 'team-opencode.jsonc')
// The first visual pass explicitly starts dark; fresh profiles now default light.
fs.writeFileSync(path.join(data, 'workbench.json'), JSON.stringify({ settings: { theme: 'dark' },
  templates: [{ id: 'team', name: 'Team OpenCode', hostId: 'local', mcpPath: agentConfig, skillPath: '', format: 'opencode', skillAdapter: 'opencode', env: [] }],
  templateBindings: [{ hostId: 'local', executorId: 'opencode', templateId: 'team' }] }))
const source = path.join(data, 'bundle'), archive = path.join(data, 'skills.zip'), invalidArchive = path.join(data, 'invalid-skills.zip'), config = path.join(data, 'mcp.jsonc')
const skill = (name) => `---\nname: ${name}\ndescription: ${name} fixture\n---\nBody\n`
fs.mkdirSync(path.join(source, 'group/deep/inner/references'), { recursive: true })
fs.writeFileSync(path.join(source, 'SKILL.md'), skill('folder-outer'))
fs.writeFileSync(path.join(source, 'group/deep/inner/SKILL.md'), skill('folder-inner'))
fs.writeFileSync(path.join(source, 'group/deep/inner/references/guide.md'), 'Support file')
fs.mkdirSync(path.join(source, 'group/invalid'))
fs.writeFileSync(path.join(source, 'group/invalid/SKILL.md'), '# Missing metadata')
fs.writeFileSync(archive, zipSync({ 'root/SKILL.md': strToU8(skill('zip-outer')), 'root/deep/child/SKILL.md': strToU8(skill('zip-inner')), 'bad-zip/SKILL.md': strToU8('---\nname: bad-zip\n---\nNo description') }))
fs.writeFileSync(invalidArchive, zipSync({ 'broken/SKILL.md': strToU8('# Missing metadata') }))
fs.writeFileSync(config, '{// imported configuration\n"mcpServers":{"file-server":{"command":"node","args":["not-executed.js"],"env":{"TOKEN":"never-display-secret"}},"disabled-http":{"url":"https://example.invalid/mcp?token=never-display-secret","disabled":true},"needs-review":{"command":"node","cwd":"advanced-field-needs-review"}},"projects":{"fixture":{"mcpServers":{"project-server":{"command":"node"}}}}}')
const agentSkills = path.join(home, '.codex/skills'), chosenSkill = path.join(agentSkills, 'group/cli-directory')
for (const [folder, manifest, content] of [
  [chosenSkill, 'SKILL.md', skill('cli-chosen')],
  [path.join(agentSkills, 'cli-ignored'), 'SKILL.md', skill('cli-ignored')],
  [path.join(agentSkills, 'cli-broken'), 'SKILL.md', '# Missing metadata'],
  [path.join(agentSkills, 'cli-parked'), 'SKILL.md.awb-disabled', skill('cli-parked')],
  [path.join(home, '.claude/skills/cli-parked'), 'SKILL.md', skill('cli-parked') + '\nExisting destination'],
]) {
  fs.mkdirSync(folder, { recursive: true })
  fs.writeFileSync(path.join(folder, manifest), content)
}
fs.mkdirSync(path.join(chosenSkill, 'references'))
fs.writeFileSync(path.join(chosenSkill, 'references', 'guide.md'), 'Agent reference file')
const agentMcpText = '{\n  // Team config\n  "mcp":{"servers":{"agent-chosen":{"type":"local","command":["node","fixture.js"],"environment":{"TOKEN":"agent-private-token"},"disabled":true},"agent-ignored":{"type":"remote","url":"https://example.invalid/mcp"},"agent-unsupported":{"type":"remote","url":"https://example.invalid/mcp","oauth":{}}}}\n}'
fs.writeFileSync(agentConfig, agentMcpText)
const env = { ...process.env, AWB_USER_DATA: data, AWB_RESOURCE_HOME: home }
delete env.ELECTRON_RUN_AS_NODE
const dpi = process.argv.find((arg) => arg.startsWith('--dpi='))?.slice(6) || '1'
const shots = path.resolve('.cache/goal-upgrade/resource-imports', dpi)
fs.mkdirSync(shots, { recursive: true })
const app = await electron.launch({ args: ['.', `--force-device-scale-factor=${dpi}`], env })
try {
  const page = await app.firstWindow()
  assert.equal(await page.evaluate(() => devicePixelRatio), Number(dpi))
  const choose = (file) => app.evaluate(({ dialog }, file) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] }) }, file)
  await page.click('[data-a=settings]'); await page.click('[data-a=sec][data-id=skills]')
  await page.getByRole('button', { name: '添加', exact: true }).click()
  await choose(source); await page.getByRole('button', { name: '选择文件夹', exact: true }).click()
  await page.getByText('发现 3 项 · 已选择 2 项', { exact: true }).waitFor()
  const invalid = page.locator('.resource-import-item').filter({ hasText: 'group/invalid/SKILL.md' })
  assert.equal(await invalid.getByRole('checkbox').isDisabled(), true)
  const details = invalid.locator('summary')
  const reason = invalid.getByText('SKILL.md 缺少 YAML 文档属性', { exact: true })
  assert.equal(await reason.isVisible(), false)
  await details.press('Enter')
  await reason.waitFor()
  await page.waitForFunction(() => {
    const list = document.querySelector('.resource-import-list')
    const viewport = list.getBoundingClientRect()
    const detail = list.querySelector('details[open] small')?.getBoundingClientRect()
    return detail && detail.top >= viewport.top && detail.bottom <= viewport.bottom
  })
  await page.getByRole('dialog').screenshot({ path: path.join(shots, 'skill-import-errors.png') })
  await details.click()
  assert.equal(await reason.isVisible(), false)
  await page.getByLabel('搜索待导入资源', { exact: true }).fill('inner')
  assert.equal(await page.locator('.resource-import-item').count(), 1)
  await page.getByLabel('搜索待导入资源', { exact: true }).fill('')
  await page.getByRole('button', { name: '下一步', exact: true }).click()
  await page.getByRole('checkbox', { name: 'Codex CLI', exact: true }).check()
  await page.getByRole('checkbox', { name: 'Oh My Pi', exact: true }).check()
  await page.getByRole('button', { name: '添加到所选 Agent', exact: true }).click()
  await page.getByRole('button', { name: '完成', exact: true }).click()
  for (const root of ['.claude/skills', '.agents/skills', '.omp/agent/skills']) for (const name of ['folder-outer', 'folder-inner']) assert.ok(fs.existsSync(path.join(home, root, name, 'SKILL.md')))
  assert.equal(fs.existsSync(path.join(home, '.claude/skills/folder-outer/group/invalid/SKILL.md')), false)
  assert.equal(fs.existsSync(path.join(source, 'group/invalid/SKILL.md')), true)
  assert.equal(fs.readFileSync(path.join(home, '.omp/agent/skills/folder-inner/references/guide.md'), 'utf8'), 'Support file')
  await page.getByRole('button', { name: '添加', exact: true }).click()
  await choose(archive); await page.getByRole('button', { name: '选择 ZIP 压缩包', exact: true }).click()
  await page.getByText('发现 3 项 · 已选择 2 项', { exact: true }).waitFor()
  await choose(invalidArchive); await page.getByRole('button', { name: '选择 ZIP 压缩包', exact: true }).click()
  await page.getByText('发现 1 项 · 已选择 0 项', { exact: true }).waitFor()
  assert.equal(await page.getByRole('button', { name: '全选', exact: true }).isDisabled(), true, 'An all-invalid source cannot inherit selections from a previous source')
  assert.equal(await page.getByRole('button', { name: '下一步', exact: true }).isDisabled(), true)
  await page.locator('.resource-import-item').filter({ hasText: 'broken/SKILL.md' }).locator('summary').click()
  await page.getByText('SKILL.md 缺少 YAML 文档属性', { exact: true }).waitFor()
  await choose(archive); await page.getByRole('button', { name: '选择 ZIP 压缩包', exact: true }).click()
  await page.getByText('发现 3 项 · 已选择 2 项', { exact: true }).waitFor()
  await page.locator('.resource-import-item').filter({ hasText: 'bad-zip/SKILL.md' }).locator('summary').click()
  await page.getByText('Skill 需要 1 到 8192 字符的 description', { exact: true }).waitFor()
  await page.getByRole('button', { name: '取消全选', exact: true }).click()
  assert.equal(await page.getByRole('button', { name: '下一步', exact: true }).isDisabled(), true)
  await page.getByRole('button', { name: '全选', exact: true }).click()
  await page.getByRole('button', { name: '下一步', exact: true }).click()
  await page.getByRole('checkbox', { name: 'Pi', exact: true }).check()
  await page.getByRole('button', { name: '添加到所选 Agent', exact: true }).click()
  await page.getByRole('button', { name: '完成', exact: true }).click()
  assert.ok(fs.existsSync(path.join(home, '.pi/agent/skills/zip-inner/SKILL.md')))
  await page.click('[data-a=sec][data-id=mcp]')
  await page.getByRole('button', { name: '添加 MCP', exact: true }).click()
  await choose(config); await page.getByRole('button', { name: '本机导入', exact: true }).click()
  await page.getByRole('button', { name: '浏览', exact: true }).click()
  await page.getByText('发现 4 项 · 已选择 3 项', { exact: true }).waitFor()
  assert.ok(!(await page.getByRole('dialog').textContent()).includes('never-display-secret'))
  assert.equal(await page.locator('.resource-import-item').filter({ hasText: 'needs-review' }).getByRole('checkbox').isDisabled(), true)
  for (const [theme, width, height] of [['dark', 1440, 900], ['light', 1024, 680]]) {
    if (theme === 'light') {
      await page.getByRole('button', { name: '取消', exact: true }).click()
      await page.click('[data-a=sec][data-id=look]'); await page.click('[data-a=theme][data-id=light]')
      await page.click('[data-a=sec][data-id=mcp]'); await page.getByRole('button', { name: '添加 MCP', exact: true }).click()
      await choose(config); await page.getByRole('button', { name: '本机导入', exact: true }).click()
      await page.getByRole('button', { name: '浏览', exact: true }).click()
      await page.getByText('发现 4 项 · 已选择 3 项', { exact: true }).waitFor()
    }
    await page.waitForFunction((theme) => document.documentElement.dataset.palette === theme, theme)
    await page.setViewportSize({ width, height })
    await page.screenshot({ path: path.join(shots, `${theme}-${width}.png`) })
    assert.equal(await page.getByRole('dialog').evaluate((el) => el.scrollWidth <= el.clientWidth), true)
  }
  await page.getByRole('button', { name: '下一步', exact: true }).click()
  await page.getByRole('checkbox', { name: 'Pi', exact: true }).check()
  await page.getByRole('checkbox', { name: 'Oh My Pi', exact: true }).check()
  await page.getByRole('button', { name: '添加到所选 Agent', exact: true }).click()
  await page.getByRole('button', { name: '完成', exact: true }).click()
  for (const root of ['.pi/agent', '.omp/agent']) {
    const imported = JSON.parse(fs.readFileSync(path.join(home, root, 'mcp.json'), 'utf8')).mcpServers
    assert.ok(imported['file-server']); assert.ok(imported['project-server']); assert.equal(imported['disabled-http'].enabled, false)
    assert.equal(imported['needs-review'], undefined)
  }
  console.log('PASS recursive folder/ZIP preview, source search, selected multi-agent Skill distribution and redacted MCP file extraction with disabled/unsupported states')

  // The existing folder/ZIP and MCP file flows above make no use of these Agent choices.
  await page.click('[data-a=sec][data-id=skills]')
  const addSkill = page.getByRole('button', { name: '添加', exact: true })
  const nextStep = page.getByRole('button', { name: '下一步', exact: true })
  const agentMode = page.getByRole('button', { name: '从其他 Agent 导入', exact: true })
  const sourceAgent = page.getByRole('combobox', { name: '来源执行器', exact: true })
  const confirm = page.getByRole('button', { name: '添加到所选 Agent', exact: true })
  const row = (name) => page.locator('.resource-import-item').filter({ has: page.getByText(name, { exact: true }) })
  await page.getByRole('tab', { name: 'Codex CLI', exact: true }).click()
  await addSkill.click(); await agentMode.click()
  assert.equal(await page.getByLabel('来源机器', { exact: true }).inputValue(), 'local')
  await sourceAgent.selectOption('codex')
  await page.getByText('发现 6 项 · 已选择 0 项', { exact: true }).waitFor()
  assert.equal(await nextStep.isDisabled(), true)
  assert.equal(await row('cli-broken').getByRole('checkbox').isEnabled(), true, 'Preview does not parse malformed SKILL.md')
  assert.equal(await row('cli-directory').innerText(), 'cli-directory')
  assert.equal(await row('cli-chosen').count(), 0, 'Preview uses the folder name without reading the manifest title')
  await row('cli-directory').getByRole('checkbox').check()
  await sourceAgent.selectOption('pi')
  await page.getByText('发现 4 项 · 已选择 0 项', { exact: true }).waitFor()
  assert.equal(await nextStep.isDisabled(), true, 'Changing the source must clear the old selection')
  await sourceAgent.selectOption('codex')
  await row('cli-directory').getByRole('checkbox').press('Space')
  await row('cli-broken').getByRole('checkbox').check()
  await row('cli-parked').getByRole('checkbox').check()
  assert.equal(await row('cli-ignored').getByRole('checkbox').isChecked(), false)
  await page.evaluate(() => { document.querySelector('.scol').style.maxWidth = '430px'; document.documentElement.style.setProperty('--ui-size', '16px') })
  const importDialog = page.getByRole('dialog')
  assert.ok(await importDialog.evaluate((dialog) => {
    const box = dialog.getBoundingClientRect(), select = dialog.querySelector('select').getBoundingClientRect()
    const list = dialog.querySelector('.resource-import-list').getBoundingClientRect()
    const footer = dialog.querySelector('footer').getBoundingClientRect()
    const executor = dialog.querySelector('.resource-agent-fields label:last-child select').getBoundingClientRect()
    return box.width <= 431 && select.width >= 165 && executor.width >= 165 && executor.left > select.right &&
      list.height >= 100 && footer.bottom <= box.bottom + 1 && dialog.scrollWidth <= dialog.clientWidth + 1
  }))
  await importDialog.screenshot({ path: path.join(shots, 'agent-skills-light-narrow.png') })
  await nextStep.click()
  assert.equal(await page.getByRole('checkbox', { name: 'Codex CLI', exact: true }).isDisabled(), true)
  assert.equal(await confirm.isDisabled(), true)
  await page.getByRole('checkbox', { name: 'Claude Code', exact: true }).check()
  await page.getByRole('checkbox', { name: 'Pi', exact: true }).check()
  await confirm.click()
  await page.getByText(/已存在 cli-parked，保留原文件/).waitFor()
  await page.getByText(/cli-broken · SKILL.md 缺少 YAML 文档属性/).first().waitFor()
  await page.getByRole('button', { name: '完成', exact: true }).click()
  assert.ok(await addSkill.evaluate((button) => button === document.activeElement))
  for (const root of ['.claude/skills', '.pi/agent/skills']) {
    assert.equal(fs.readFileSync(path.join(home, root, 'cli-chosen/references/guide.md'), 'utf8'), 'Agent reference file')
    assert.equal(fs.existsSync(path.join(home, root, 'cli-ignored')), false)
  }
  assert.equal(fs.readFileSync(path.join(home, '.claude/skills/cli-parked/SKILL.md'), 'utf8'), skill('cli-parked') + '\nExisting destination')
  assert.equal(fs.readFileSync(path.join(home, '.pi/agent/skills/cli-parked/SKILL.md'), 'utf8'), skill('cli-parked'))
  assert.equal(fs.readFileSync(path.join(agentSkills, 'cli-parked/SKILL.md.awb-disabled'), 'utf8'), skill('cli-parked'))
  assert.equal(fs.existsSync(path.join(agentSkills, 'cli-parked/SKILL.md')), false)
  const scanned = await page.evaluate(() => window.awb.scanAgentResources('skills', 'codex'))
  const stale = scanned.find((item) => item.name === 'cli-directory').id
  fs.renameSync(chosenSkill, path.join(agentSkills, 'moved'))
  await assert.rejects(page.evaluate((id) => window.awb.importAgentResources('skills', 'codex', [{ hostId: 'local', executorId: 'omp' }], [id]), stale), /请选择扫描结果中的 Skill/)
  assert.equal(fs.existsSync(path.join(home, '.omp/agent/skills/cli-chosen')), false)

  await page.evaluate(async () => {
    const { db } = await window.awb.getState()
    await window.awb.saveSettings({ ...db.settings, theme: 'dark', language: 'en', uiFontSize: 12 })
  })
  await page.reload()
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.click('[data-a=settings]'); await page.click('[data-a=sec][data-id=mcp]')
  await page.getByRole('button', { name: 'Add MCP', exact: true }).click()
  await page.getByRole('button', { name: 'Import from another Agent', exact: true }).click()
  const mcpSource = page.getByRole('combobox', { name: 'Source executor', exact: true })
  await mcpSource.selectOption('codex')
  await page.getByText('This executor has no resources to import', { exact: true }).waitFor()
  await mcpSource.selectOption('opencode')
  await row('agent-chosen').getByRole('checkbox').check()
  assert.equal(await row('agent-unsupported').getByRole('checkbox').isDisabled(), true)
  assert.ok(!(await importDialog.textContent()).includes('agent-private-token'))
  await importDialog.screenshot({ path: path.join(shots, 'agent-mcp-dark-en.png') })
  await page.getByRole('button', { name: 'Next', exact: true }).click()
  assert.equal(await page.getByRole('checkbox', { name: 'OpenCode', exact: true }).isDisabled(), true)
  await page.getByRole('checkbox', { name: 'Pi', exact: true }).check()
  await page.getByRole('button', { name: 'Add to selected Agents', exact: true }).click()
  await page.getByRole('button', { name: 'Done', exact: true }).click()
  const importedMcp = JSON.parse(fs.readFileSync(path.join(home, '.pi/agent/mcp.json'), 'utf8')).mcpServers
  assert.deepEqual(importedMcp['agent-chosen'], { command: 'node', args: ['fixture.js'], env: { TOKEN: 'agent-private-token' }, enabled: false })
  assert.equal(importedMcp['agent-ignored'], undefined)
  assert.equal(fs.readFileSync(agentConfig, 'utf8'), agentMcpText)
  console.log(`PASS selective Agent import at ${Number(dpi) * 100}% DPI, including native Skill folders, bound MCP settings, source switching, duplicate destinations and stale selections`)
} finally { await app.close() }
