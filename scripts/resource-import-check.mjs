import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { execFileSync } from 'node:child_process'
import { buildSync } from 'esbuild'
import { unzipSync, zipSync, strToU8 } from 'fflate'

const data = fs.mkdtempSync(path.join(os.tmpdir(), 'awb-resource-import-'))
const compiled = path.resolve('.cache/goal-upgrade/resource-import-check.cjs')
buildSync({ stdin: { contents: "export { ResourceManager } from './src/main/resources'; export { ScopedResources } from './src/main/resource-scopes'", resolveDir: process.cwd() },
  bundle: true, platform: 'node', format: 'cjs', outfile: compiled, packages: 'external' })
const { ResourceManager, ScopedResources } = createRequire(import.meta.url)(compiled)
process.env.AWB_RESOURCE_HOME = path.join(data, 'home')
const manager = new ResourceManager(path.join(data, 'store'), path.join(data, 'home'))
const db = { hosts: [{ id: 'local', on: true, platform: process.platform === 'win32' ? 'windows' : 'linux' }], custom: [], templates: [], templateBindings: [] }
const scoped = new ScopedResources(path.join(data, 'store'), () => db)
const importSkills = (file, executorId, names) => scoped.importSkills(file, [{ hostId: 'local', executorId }], names)
const targets = manager.targets()
const source = path.join(data, 'skills')
const skill = (name) => `---\nname: ${name}\ndescription: ${name} fixture\n---\nBody\n`
fs.mkdirSync(path.join(source, 'group/deep/child/references'), { recursive: true })
fs.writeFileSync(path.join(source, 'SKILL.md'), skill('outer-skill'))
fs.writeFileSync(path.join(source, 'group/deep/child/SKILL.md'), skill('child-skill'))
fs.writeFileSync(path.join(source, 'group/deep/child/references/test.md'), 'reference')
fs.mkdirSync(path.join(source, 'group/broken'))
fs.writeFileSync(path.join(source, 'group/broken/SKILL.md'), '# Missing frontmatter')
const preview = manager.scanSkills(source)
assert.deepEqual(preview.filter((item) => !item.error).map((item) => item.name).sort(), ['child-skill', 'outer-skill'])
assert.match(preview.find((item) => item.path.includes('broken')).error, /SKILL.md 缺少 YAML 文档属性/)
assert.ok((await importSkills(source, 'pi')).every((result) => result.ok))
const staged = path.join(targets.find(({ id }) => id === 'pi').skillPath, '.awb-upload-tree-00000000-0000-0000-0000-000000000000')
fs.mkdirSync(staged)
fs.writeFileSync(path.join(staged, 'SKILL.md'), skill('staged-skill'))
assert.deepEqual(manager.list(targets, 'skills', 'pi').items.map((item) => item.name).sort(), ['child-skill', 'outer-skill'], 'Every nested SKILL.md must be discovered, even below another skill')
assert.ok((await manager.agentSkills(targets.find(({ id }) => id === 'pi'))).every((item) => !item.path.includes(staged)))
const archive = path.join(data, 'skills.zip')
fs.writeFileSync(archive, zipSync({
  'bundle/SKILL.md': strToU8(skill('zip-outer')), 'bundle/children/deep/SKILL.md': strToU8(skill('zip-inner')),
  'dupe-1/SKILL.md': strToU8(skill('duplicate')), 'dupe-2/SKILL.md': strToU8(skill('duplicate'))
}))
const duplicates = manager.scanSkills(archive).filter((item) => item.error)
assert.equal(new Set(duplicates.map((item) => item.id)).size, 2)
assert.ok(duplicates.every((item) => /同名 Skill/.test(item.error)))
assert.throws(() => importSkills(archive, 'codex', ['duplicate']), /请选择扫描结果中的 Skill/)
assert.ok((await importSkills(archive, 'codex')).every((result) => result.ok))
assert.deepEqual(manager.list(targets, 'skills', 'codex').items.map((item) => item.name).sort(), ['zip-inner', 'zip-outer'])
fs.writeFileSync(archive, zipSync({ 'invalid/SKILL.md': strToU8('# Invalid') }))
assert.match(manager.scanSkills(archive)[0].error, /缺少 YAML/)
console.log('PASS folder and ZIP import discover all nested Skill roots')

const large = path.join(data, 'large'), payload = path.join(large, 'asset.bin'), mb = 1024 * 1024
const manifest = skill('large-skill'), maximumPayload = 100 * mb - Buffer.byteLength(manifest)
fs.mkdirSync(large)
fs.writeFileSync(path.join(large, 'SKILL.md'), manifest)
fs.writeFileSync(payload, '')
fs.truncateSync(payload, maximumPayload)
assert.equal(manager.scanSkills(large)[0].name, 'large-skill')
fs.truncateSync(payload, maximumPayload + 1)
assert.throws(() => manager.scanSkills(large), /超过 100 MB/)
fs.writeFileSync(archive, zipSync({ 'SKILL.md': strToU8(manifest), 'asset.bin': new Uint8Array(48 * mb) }))
assert.ok((await importSkills(archive, 'pi', ['large-skill']))[0].ok)
assert.equal(fs.statSync(path.join(targets.find((target) => target.id === 'pi').skillPath, 'large-skill', 'asset.bin')).size, 48 * mb)
fs.writeFileSync(archive, zipSync({ 'SKILL.md': strToU8(manifest), 'asset.bin': new Uint8Array(maximumPayload + 1) }))
assert.throws(() => manager.scanSkills(archive), /ZIP 解压后超过.*100 MB/)
console.log('PASS 100 MB Skill folder boundary, compressed ZIP import above 32 MB and rejection above 100 MB')

if (process.platform === 'win32') {
  const programs = path.resolve('.cache/goal-upgrade/resource-import-programs')
  buildSync({ entryPoints: ['src/main/remote-resource-program.ts', 'src/main/remote-skill-package.ts'], bundle: true,
    platform: 'node', format: 'cjs', outdir: programs, outExtension: { '.js': '.cjs' }, packages: 'external' })
  const require = createRequire(import.meta.url)
  const { remoteResourceProgram } = require(path.join(programs, 'remote-resource-program.cjs'))
  const { remoteSkillPackageProgram } = require(path.join(programs, 'remote-skill-package.cjs'))
  const run = (args, request) => {
    const encoded = Buffer.from(args.at(-1), 'utf16le').toString('base64')
    assert.ok(encoded.length < 8100, 'Windows OpenSSH commands must fit the default shell')
    return execFileSync(args[0], [...args.slice(1, -2), '-EncodedCommand', encoded], {
      input: JSON.stringify(request) + '\n', windowsHide: true, timeout: 12000
    })
  }
  const winRoot = path.join(data, 'Windows Skills'), winSource = path.join(winRoot, 'Sample 名称'), winTarget = path.join(data, 'Remote staging')
  fs.mkdirSync(path.join(winSource, 'references'), { recursive: true }); fs.mkdirSync(winTarget)
  const backup = path.join(winRoot, '.awb-upload-backup-00000000-0000-0000-0000-000000000000')
  fs.mkdirSync(backup)
  fs.writeFileSync(path.join(backup, 'SKILL.md'), skill('windows-backup'))
  const parked = path.join(winSource, 'SKILL.md.awb-disabled')
  fs.writeFileSync(parked, skill('windows-skill')); fs.writeFileSync(path.join(winSource, 'references', '说明.txt'), 'Windows archive fixture')
  const folders = JSON.parse(run(remoteResourceProgram('windows', 'skillfolders'), { op: 'skillfolders', roots: [winRoot] }).toString('utf8'))
  assert.deepEqual(folders, [[parked, parked]])
  const snapshot = JSON.parse(run(remoteResourceProgram('windows', 'snapshot'), { op: 'snapshot', roots: [winRoot], files: [] }).toString('utf8'))
  assert.deepEqual(snapshot.skills, [path.join(winSource, 'SKILL.md')])
  const zipped = run(remoteSkillPackageProgram('windows', true), { manifest: parked, real: parked })
  assert.deepEqual(Object.keys(unzipSync(zipped)).sort(), ['SKILL.md', 'references/说明.txt'])
  const zipName = '.pello-skill-test.zip'
  fs.writeFileSync(path.join(winTarget, zipName), zipped)
  run(remoteSkillPackageProgram('windows', false), { stage: winTarget, archive: zipName })
  assert.deepEqual(fs.readdirSync(winTarget).sort(), ['SKILL.md', 'references'])
  assert.equal(fs.readFileSync(path.join(winTarget, 'references', '说明.txt'), 'utf8'), 'Windows archive fixture')
  console.log('PASS Windows remote PowerShell folder discovery, binary ZIP streams, parked manifest and Unicode extraction')
}
const fixtures = [
  ['claude.jsonc', '{// keep\n"mcpServers":{"standard":{"command":"node","args":["server.js"],"env":{"TOKEN":"private-fixture"}}}}'],
  ['vscode.json', '{"servers":{"vscode":{"type":"http","url":"https://example.invalid/mcp","headers":{"Authorization":"private-fixture"}}}}'],
  ['opencode.json', '{"mcp":{"servers":{"native":{"type":"local","command":["node","server.js"],"environment":{"TOKEN":"private-fixture"},"disabled":true}}}}'],
  ['codex.toml', '[mcp_servers.codex]\ncommand="node"\nargs=["server.js"]\nenabled=false\n'],
  ['servers.yml', 'mcpServers:\n  yaml-server:\n    command: node\n    args: [server.js]\n']
]
for (const [name, body] of fixtures) {
  const file = path.join(data, name)
  fs.writeFileSync(file, body)
  const preview = manager.scanMcp(file)
  assert.equal(preview.length, 1)
  assert.ok(!JSON.stringify(preview).includes('private-fixture'), 'Import preview must not expose credentials')
  const results = manager.importMcpConfig(targets, file, ['pi'], preview.map((item) => item.id))
  assert.ok(results.every((item) => item.ok), JSON.stringify(results))
}
assert.equal(manager.list(targets, 'mcp', 'pi', 1, 'native').items[0].enabled, false)
assert.equal(manager.list(targets, 'mcp', 'pi', 1, 'codex').items[0].enabled, false)
console.log('PASS native MCP configuration extraction across JSON, JSONC, TOML and YAML with redacted preview and disabled-state preservation')
const disabledSource = path.join(data, 'opencode.json'), disabledPreview = manager.scanMcp(disabledSource)
assert.ok(manager.importMcpConfig(targets, disabledSource, ['claude', 'codex', 'opencode'], disabledPreview.map((item) => item.id)).every((item) => item.ok))
for (const agent of ['claude', 'codex', 'opencode']) assert.equal(manager.list(targets, 'mcp', agent, 1, 'native').items[0].enabled, false)
const claudeConfig = targets.find((target) => target.id === 'claude').mcpPath
const before = fs.readFileSync(claudeConfig, 'utf8')
assert.ok(manager.addMcp(targets, 'native', { url: 'https://example.invalid/new' }, ['claude'])[0].ok)
let replaced = JSON.parse(fs.readFileSync(claudeConfig, 'utf8'))
assert.deepEqual(replaced.mcpServers.native, { type: 'http', url: 'https://example.invalid/new' })
assert.equal(replaced.awbDisabledMcp.native, undefined)
assert.equal(fs.readFileSync(claudeConfig + '.awb-backup', 'utf8'), before)
assert.ok(manager.importMcpConfig(targets, disabledSource, ['claude'], disabledPreview.map((item) => item.id))[0].ok)
replaced = JSON.parse(fs.readFileSync(claudeConfig, 'utf8'))
assert.equal(replaced.mcpServers.native, undefined)
assert.deepEqual(replaced.awbDisabledMcp.native, { command: 'node', args: ['server.js'], env: { TOKEN: 'private-fixture' } })
const invalidMcp = path.join(data, 'invalid-mcp.json')
fs.writeFileSync(invalidMcp, '{"mcp":{"servers":{"bad-args":{"type":"local","command":["node"],"args":"not-an-array"},"bad-enabled":{"command":"node","enabled":"false"}}}}')
assert.ok(manager.scanMcp(invalidMcp).every((item) => item.error))
