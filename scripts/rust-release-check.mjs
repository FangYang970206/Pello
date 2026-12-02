import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { gunzipSync } from 'node:zlib'
import { parse } from 'yaml'
import { writeRustRelease } from './rust-release-manifest.mjs'
const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pello-rust-release-'))
try {
  const bytes = Buffer.from('installer fixture\n'.repeat(10000))
  const input = path.join(root, 'source.exe')
  await fs.writeFile(input, bytes)
  const { file, manifest } = await writeRustRelease(input, path.join(root, 'output'), '0.1.20')
  assert.deepEqual(await fs.readFile(file), bytes)
  assert.equal(manifest.sha512, createHash('sha512').update(bytes).digest('base64'))
  assert.equal(manifest.files[0].size, bytes.length)
  assert.equal(parse(await fs.readFile(path.join(root, 'output/latest.yml'), 'utf8')).pelloRuntime, 'tauri')
  const blockmap = JSON.parse(gunzipSync(await fs.readFile(`${file}.blockmap`)))
  assert.equal(blockmap.version, '2')
  assert.ok(blockmap.files.length)
  await assert.rejects(() => writeRustRelease(input, root, '../invalid'))
  console.log('PASS Rust release metadata, SHA-512, installer bytes and valid compressed blockmap')
} finally { await fs.rm(root, { recursive: true, force: true }) }
