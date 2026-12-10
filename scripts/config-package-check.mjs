import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { _electron as electron } from 'playwright'
import { strFromU8, unzipSync, zipSync, strToU8 } from 'fflate'
import { parse as parseToml } from 'smol-toml'

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pello-config-package-'))
const archive = path.join(root, 'selected.pello.zip')
const noPasswordArchive = path.join(root, 'machine-only.pello.zip')
const invalidArchive = path.join(root, 'invalid.pello.zip')
const undoArchive = path.join(root, 'undo.pello.zip')
const source = path.join(root, 'source')
const target = path.join(root, 'target')
const sshPassword = 'fixture-only-ssh-password-!é'
const secret = 'fixture-only-api-credential'
const host = { id: 'remote-lab', name: '迁移机器', user: 'deploy', addr: 'fixture.invalid', port: 2222, auth: 'password',
  os: 'Linux', platform: 'linux', on: true }
const write = (file, data) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, data) }
const configuration = (directory) => path.join(directory, 'workbench.json')
const codex = (directory) => path.join(directory, 'home', '.codex')
const prepare = (directory, db) => write(configuration(directory), JSON.stringify({
  settings: { restore: false, autoCheckUpdates: false }, ...db
}))
const texts = [{ id: 'group', name: '回归示例', kind: 'category', parentId: null },
  ...Array.from({ length: 64 }, (_, index) => ({ id: 'text-' + index, name: '文本 ' + index,
    kind: 'text', parentId: 'group', text: '回滚与迁移 ' + index }))]

prepare(source, {
  hosts: [host], terminalLibrary: texts, custom: [{
    id: 'package-runner', name: '示例执行器', cmd: 'test-package-runner', args: '', shell: 'pwsh', letter: 'T', color: '#9365d0',
    env: [{ k: 'API_KEY', v: secret, secret: true }, { k: 'MODE', v: 'test', secret: false }]
  }],
  templates: [{ id: 'template-package', hostId: 'local', name: '示例模板', format: 'standard', skillAdapter: 'portable', mcpPath: '', skillPath: '',
    env: [{ k: 'TOKEN', v: secret, secret: true }] }],
  templateBindings: [{ hostId: 'local', executorId: 'package-runner', templateId: 'template-package' }]
})
prepare(target, { settings: { theme: 'dark', restore: false, autoCheckUpdates: false },
  terminalLibrary: [{ id: 'unchanged', name: '目标文本', kind: 'text', parentId: null, text: 'keep' }] })
const skillPath = path.join(codex(source), 'skills', 'portable-skill')
write(path.join(skillPath, 'SKILL.md'), '---\nname: portable-skill\ndescription: A package fixture\n---\n# Portable\n')
write(path.join(skillPath, 'references', 'note.txt'), 'supporting file')
write(path.join(skillPath, 'private.pem'), '-----BEGIN PRIVATE KEY-----\n' + secret)
write(path.join(codex(source), 'skills/skip-skill/SKILL.md'), '---\nname: skip-skill\ndescription: Unselected fixture\n---\n')
const httpUrl = 'https://example.invalid/mcp?workspace=qa&label=two%20words&label=two%2Bwords'
write(path.join(codex(source), 'config.toml'), `
[mcp_servers.portable-mcp]
command = "node"
args = ["check.mjs", "--api-token", "${secret}", "--mode", "test"]
[mcp_servers.portable-mcp.env]
API_KEY = "${secret}"
WORKSPACE_MODE = "staging"

[mcp_servers.portable-http]
url = "https://test:${secret}@example.invalid/mcp?workspace=qa&%61ccess_token=${secret}&label=two%20words&label=two%2Bwords#${secret}"
[mcp_servers.portable-http.http_headers]
Authorization = "Bearer ${secret}"

[mcp_servers.skip-mcp]
command = "node"
`)
const portableStdio = { command: 'node', args: ['check.mjs', '--mode', 'test'], env: { WORKSPACE_MODE: 'staging' } }
write(path.join(codex(target), 'config.toml'), '# Keep this comment\n[mcp_servers.portable-mcp]\ncommand = "example-old-command"\n')
write(invalidArchive, zipSync({ 'pello.json': strToU8('{}'), '../unsafe.txt': strToU8('invalid') }))

async function launch(data) {
  const env = { ...process.env, AWB_USER_DATA: data, AWB_RESOURCE_HOME: path.join(data, 'home') }
  delete env.ELECTRON_RUN_AS_NODE
  const app = await electron.launch({ args: ['.'], env })
  try {
    const page = await app.firstWindow()
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1024, 680))
    page.setDefaultTimeout(20000)
    await page.locator('[data-a=settings]').click()
    await page.locator('[data-a=sec][data-id=general]').click()
    return { app, page, dialog: page.locator('.config-package-dialog') }
  } catch (error) {
    await app.close()
    throw error
  }
}

async function scrollWithin(page, dialog) {
  const body = dialog.locator('.bdy')
  await body.waitFor()
  await body.evaluate((node) => { node.scrollTop = 0 })
  const before = await dialog.locator('footer').boundingBox()
  const window = page.viewportSize() || await page.evaluate(() => ({ width: innerWidth, height: innerHeight }))
  const bounds = await dialog.boundingBox()
  assert.ok(bounds.y >= 0 && bounds.y + bounds.height <= window.height + 1, 'Dialog stays within the window')
  assert.ok(before && before.y + before.height <= window.height, 'Footer starts visible')
  await body.hover()
  await page.mouse.wheel(0, 700)
  await page.waitForFunction(() => document.querySelector('.config-package-dialog .bdy')?.scrollTop > 100)
  assert.equal((await dialog.locator('footer').boundingBox()).y, before.y, 'Wheel leaves the footer fixed')
  assert.equal(await body.evaluate((node) => node.scrollWidth <= node.clientWidth + 1), true, 'Dialog body has no horizontal overflow')
}

let app
try {
  let current = await launch(source)
  app = current.app
  const ciphertext = await app.evaluate(({ safeStorage }, password) => {
    if (!safeStorage.isEncryptionAvailable() || safeStorage.getSelectedStorageBackend?.() === 'basic_text') return null
    return safeStorage.encryptString(password).toString('base64')
  }, sshPassword)
  if (process.platform === 'win32') assert.ok(ciphertext, 'The Windows fixture can use system credential encryption')
  if (ciphertext) write(path.join(source, 'credentials.json'), JSON.stringify({ [JSON.stringify([host.addr, host.port, host.user])]: ciphertext }))
  await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }) }, archive)
  let { page, dialog } = current
  const findGroup = (name) => dialog.locator('.config-package-group').filter({ has: page.getByRole('button', { name: '展开或收起 ' + name, exact: true }) })
  await page.getByRole('button', { name: '导出配置', exact: true }).click()
  await dialog.getByRole('checkbox', { name: '选择 常用文本', exact: true }).check()
  await scrollWithin(page, dialog)
  await dialog.getByRole('checkbox', { name: '文本 63', exact: true }).uncheck()
  await dialog.getByRole('checkbox', { name: '迁移机器', exact: true }).check()
  await dialog.getByRole('button', { name: '展开或收起 执行器与模板', exact: true }).click()
  await dialog.getByRole('checkbox', { name: '选择 执行器与模板', exact: true }).check()
  for (const [kind, keep, skip] of [['Skill', 'portable-skill', 'skip-skill'], ['MCP', 'portable-mcp', 'skip-mcp']]) {
    const group = findGroup(kind)
    await group.getByRole('button', { name: '展开或收起 ' + kind, exact: true }).click()
    assert.equal(await group.getByRole('combobox').count(), 0, kind + ' export uses the machine and executor tree')
    assert.equal(await group.getByRole('button', { name: '读取资源' }).count(), 0)
    await group.getByRole('button', { name: '展开或收起 本机', exact: true }).press('Enter')
    await group.getByRole('button', { name: '展开或收起 Codex CLI', exact: true }).press('Enter')
    const executor = group.getByRole('checkbox', { name: '选择 Codex CLI', exact: true })
    await executor.check()
    assert.equal(await group.getByRole('checkbox', { name: keep, exact: true }).isChecked(), true)
    await group.getByRole('checkbox', { name: skip, exact: true }).uncheck()
    assert.equal(await executor.evaluate((input) => input.indeterminate), true)
  }
  if (ciphertext) {
    const passwordChoice = dialog.getByRole('checkbox', { name: '同时导出 SSH 登录密码' })
    assert.equal(await passwordChoice.isChecked(), false)
    await passwordChoice.check()
    await dialog.getByText('勾选的 SSH 登录密码将以明文写入 ZIP。', { exact: true }).waitFor()
  }
  assert.equal(await dialog.locator('input[type=password]').count(), 0)
  await dialog.getByRole('button', { name: '选择保存位置', exact: true }).click()
  await dialog.getByText('已导出 selected.pello.zip', { exact: true }).waitFor()
  const zipped = unzipSync(fs.readFileSync(archive))
  const raw = strFromU8(zipped['pello.json']), manifest = JSON.parse(raw)
  assert.equal(raw.includes(secret) || (!!ciphertext && raw.includes(ciphertext)), false)
  assert.equal(manifest.hosts[0].user, host.user)
  assert.ok(!('settings' in manifest) && !('projects' in manifest))
  assert.equal(manifest.texts.some(({ id }) => id === 'text-63'), false)
  assert.equal(manifest.hostPasswords?.[host.id], ciphertext ? sshPassword : undefined)
  assert.ok(!('passwordHosts' in manifest) && !('passwords' in manifest))
  assert.deepEqual(manifest.resources.map(({ name }) => name).sort(), ['portable-http', 'portable-mcp', 'portable-skill'])
  assert.deepEqual(manifest.resources.find(({ name }) => name === 'portable-mcp').config, portableStdio)
  assert.deepEqual(manifest.resources.find(({ name }) => name === 'portable-http').config, { url: httpUrl })
  const nested = unzipSync(zipped[manifest.resources.find(({ kind }) => kind === 'skills').file])
  assert.ok(nested['references/note.txt'])
  assert.ok(!nested['private.pem'])
  write(undoArchive, zipSync({ 'pello.json': strToU8(JSON.stringify({ format: 'pello-config', version: 1, sources: [], agents: [],
    hosts: [], executors: [], templates: [], bindings: [], resources: [], texts: [{ id: 'undo-entry', name: '可撤销文本', kind: 'text', parentId: null, text: 'undo' }]
  })) }))
  await dialog.getByRole('button', { name: '完成', exact: true }).click()
  await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }) }, noPasswordArchive)
  await page.getByRole('button', { name: '导出配置', exact: true }).click()
  await dialog.getByRole('checkbox', { name: '迁移机器', exact: true }).check()
  await dialog.getByRole('button', { name: '选择保存位置', exact: true }).click()
  await dialog.getByText('已导出 machine-only.pello.zip', { exact: true }).waitFor()
  const machineOnly = JSON.parse(strFromU8(unzipSync(fs.readFileSync(noPasswordArchive))['pello.json']))
  assert.equal(machineOnly.hosts[0].user, host.user)
  assert.ok(!('hostPasswords' in machineOnly), 'Selecting the machine alone does not export its password')
  await dialog.getByRole('button', { name: '完成', exact: true }).click()
  await app.close()
  app = undefined

  current = await launch(target)
  app = current.app
  ;({ page, dialog } = current)
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900))
  const choose = (file) => app.evaluate(({ dialog }, name) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [name] }) }, file)
  const before = fs.readFileSync(configuration(target), 'utf8')
  await choose(invalidArchive)
  await page.getByRole('button', { name: '导入配置', exact: true }).click()
  await dialog.getByRole('alert').filter({ hasText: '配置包损坏或格式不受支持' }).waitFor()
  assert.equal(fs.readFileSync(configuration(target), 'utf8'), before)
  await choose(archive)
  await dialog.getByRole('button', { name: '选择配置包', exact: true }).click()
  await dialog.getByRole('heading', { name: '导入预览', exact: true }).waitFor()
  assert.equal(await dialog.locator('input[type=password]').count(), 0)
  await scrollWithin(page, dialog)
  await dialog.getByRole('button', { name: '展开或收起 MCP', exact: true }).click()
  const conflict = dialog.getByRole('combobox', { name: 'portable-mcp 的冲突处理' })
  await conflict.waitFor()
  assert.equal(await conflict.inputValue(), 'keep')
  await conflict.selectOption('replace')
  if (ciphertext) {
    const password = dialog.getByRole('checkbox', { name: '同时导入 SSH 登录密码' })
    assert.equal(await password.isChecked(), false)
    await password.check()
  }
  assert.equal(fs.readFileSync(configuration(target), 'utf8'), before, 'Preview does not modify configuration')
  assert.equal(await dialog.getByText(sshPassword, { exact: false }).count(), 0, 'The preview does not expose the exported password')
  assert.match(fs.readFileSync(path.join(codex(target), 'config.toml'), 'utf8'), /example-old-command/)
  await dialog.getByRole('button', { name: '确认导入', exact: true }).click()
  await dialog.getByRole('heading', { name: '导入结果', exact: true }).waitFor()
  assert.equal(await dialog.getByRole('alert').count(), 0, await dialog.locator('.bdy').textContent())
  const result = JSON.parse(fs.readFileSync(configuration(target), 'utf8'))
  assert.equal(result.hosts.find(({ id }) => id === host.id).user, host.user)
  assert.equal(result.terminalLibrary.find(({ id }) => id === 'text-0').text, texts[1].text)
  assert.equal(result.terminalLibrary.find(({ id }) => id === 'unchanged').text, 'keep')
  assert.equal(result.terminalLibrary.some(({ id }) => id === 'text-63'), false)
  assert.equal(result.custom.find(({ id }) => id === 'package-runner').env.length, 1)
  const template = result.templates.find(({ name }) => name === '示例模板')
  assert.deepEqual(template.env, [])
  assert.deepEqual(result.templateBindings.find(({ executorId }) => executorId === 'package-runner'), {
    hostId: 'local', executorId: 'package-runner', templateId: template.id
  })
  assert.equal(JSON.stringify(result).includes(sshPassword), false)
  if (ciphertext) {
    const stored = JSON.parse(fs.readFileSync(path.join(target, 'credentials.json'), 'utf8'))
    const restored = await app.evaluate(({ safeStorage }, data) => safeStorage.decryptString(Buffer.from(data, 'base64')) === 'fixture-only-ssh-password-!é',
      stored[JSON.stringify([host.addr, host.port, host.user])])
    assert.equal(restored, true)
  }
  assert.equal(fs.readFileSync(path.join(target, 'home/.agents/skills/portable-skill/references/note.txt'), 'utf8'), 'supporting file')
  const mcp = fs.readFileSync(path.join(codex(target), 'config.toml'), 'utf8')
  assert.match(mcp, /# Keep this comment/)
  assert.deepEqual(structuredClone(parseToml(mcp).mcp_servers), { 'portable-mcp': portableStdio, 'portable-http': { url: httpUrl } })
  assert.ok(!mcp.includes(secret))
  await dialog.getByRole('button', { name: '完成', exact: true }).click()
  await page.locator('[data-a=sec][data-id=mcp]').click()
  await page.getByRole('tab', { name: 'Codex CLI' }).click()
  await page.getByRole('button', { name: '导出', exact: true }).click()
  const scopedTree = dialog.getByRole('list', { name: 'MCP 来源', exact: true })
  await scopedTree.getByRole('button', { name: '展开或收起 本机', exact: true }).click()
  await scopedTree.getByRole('button', { name: '展开或收起 Codex CLI', exact: true }).click()
  await scopedTree.getByRole('checkbox', { name: 'portable-mcp', exact: true }).check()
  assert.equal(await dialog.locator('.config-package-group').count(), 1)
  assert.equal(await dialog.getByRole('button', { name: '选择保存位置' }).isEnabled(), true)
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'detached' })
  assert.equal(await page.getByRole('button', { name: '导出', exact: true }).evaluate((node) => document.activeElement === node), true)
  await page.getByRole('button', { name: '添加 MCP', exact: true }).click()
  await page.getByRole('button', { name: '从配置包导入', exact: true }).click()
  await dialog.getByRole('heading', { name: '导入预览', exact: true }).waitFor()
  assert.equal(await dialog.locator('.config-package-group').count(), 1)
  assert.equal(await dialog.locator('input[type=password]').count(), 0)
  assert.equal(await dialog.getByRole('combobox', { name: 'portable-mcp 的冲突处理' }).inputValue(), 'keep')
  assert.equal(await dialog.getByRole('button', { name: '确认导入', exact: true }).isDisabled(), true)
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'detached' })
  assert.equal(await page.getByRole('button', { name: '添加 MCP', exact: true }).evaluate((node) => document.activeElement === node), true)
  await page.locator('[data-a=sec][data-id=general]').click()
  await choose(undoArchive)
  await page.getByRole('button', { name: '导入配置', exact: true }).click()
  await dialog.getByRole('button', { name: '确认导入', exact: true }).click()
  assert.ok(JSON.parse(fs.readFileSync(configuration(target), 'utf8')).terminalLibrary.some(({ id }) => id === 'undo-entry'))
  await dialog.getByRole('button', { name: '撤销本次导入', exact: true }).click()
  await dialog.getByText('已撤销导入', { exact: true }).waitFor()
  assert.ok(!JSON.parse(fs.readFileSync(configuration(target), 'utf8')).terminalLibrary.some(({ id }) => id === 'undo-entry'))
  console.log('PASS configuration ZIP, shared Skill/MCP export trees, scoped MCP export, preview, scrolling, conflicts and opt-in SSH password migration')
} finally {
  await app?.close()
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 200 })
}
