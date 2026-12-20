import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { loadTypeScript } from './fixtures/load-ts.mjs'
import { createRequire } from 'node:module'
import { buildSync } from 'esbuild'
import { median } from './fixtures/performance-metrics.mjs'

const code = buildSync({ entryPoints: ['src/main/content-search.ts'], bundle: true, platform: 'node', format: 'cjs', packages: 'external', write: false }).outputFiles[0].text
const mod = { exports: {} }
new Function('require', 'module', 'exports', code)(createRequire(import.meta.url), mod, mod.exports)
const { ContentSearch } = mod.exports
const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'pello-sparse-'))
const target = { cwd, host: null, platform: process.platform === 'win32' ? 'windows' : 'linux' }
const log = 'info ready\r\n'.repeat(75000) + '😀 NeEdLe-42 needle-42\r\n' + 'info done\n'.repeat(75000) + '针 needle-42'
for (let i = 0; i < 16; i++) fs.writeFileSync(path.join(cwd, i + '.log'), log)
const windows = process.argv.includes('--powershell')
const { CONTENT_SEARCH_WINDOWS } = await loadTypeScript('src/main/content-search-scripts.ts')
const samples = []
for (let iteration = 0; iteration < 3; iteration++) {
  const start = performance.now()
  const files = []
  if (windows) {
    const input = JSON.stringify({ root: cwd, query: 'needle-42', sensitive: false, regex: false, whole: true, ignored: [] })
    const result = execFileSync('powershell.exe', ['-NoProfile', '-EncodedCommand', Buffer.from(CONTENT_SEARCH_WINDOWS, 'utf16le').toString('base64')], { input, encoding: 'utf8', windowsHide: true, timeout: 120000 })
    for (const line of result.trim().split(/\r?\n/)) {
      const event = JSON.parse(line)
      assert.ok(!event.limited && !event.errors && !event.skipped && !event.error)
      if (event.file) files.push(event.file)
    }
  } else {
    const search = new ContentSearch(target, 'needle-42', false, new Set(), false, true)
    let batch
    do {
      batch = await search.next()
      files.push(...batch.items)
    } while (!batch.done)
    assert.ok(!batch.limited && !batch.errors && !batch.skipped)
  }
  samples.push(performance.now() - start)
  assert.equal(files.length, 16)
  assert.equal(new Set(files.map(file => file.path)).size, 16)
  for (const file of files) assert.deepEqual(file.matches.map(hit => [hit.line, hit.column, hit.before, hit.match, hit.after]), [
    [75001, 4, '😀 ', 'NeEdLe-42', ' needle-42'],
    [75001, 14, '😀 NeEdLe-42 ', 'needle-42', ''],
    [150002, 3, '针 ', 'needle-42', '']
  ])
}
console.log(JSON.stringify({ samples, medianMs: median(samples), files: 16, bytes: Buffer.byteLength(log) * 16 }))
