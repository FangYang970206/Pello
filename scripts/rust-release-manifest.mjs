import fs from 'node:fs/promises'
import path from 'node:path'
import { createRequire } from 'node:module'
import { stringify } from 'yaml'
const require = createRequire(import.meta.url)
const { buildBlockMap } = require('app-builder-lib/out/targets/blockmap/blockmap.js')

export async function writeRustRelease(installer, output, version) {
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error('A stable semantic version is required')
  await fs.mkdir(output, { recursive: true })
  const name = `Pello-${version}-Setup.exe`
  const file = path.join(output, name)
  await fs.copyFile(installer, file)
  const info = await buildBlockMap(file, 'gzip', `${file}.blockmap`)
  const manifest = { version, pelloRuntime: 'tauri', files: [{ url: name, sha512: info.sha512, size: info.size }], path: name, sha512: info.sha512, releaseDate: new Date().toISOString() }
  await fs.writeFile(path.join(output, 'latest.yml'), stringify(manifest))
  return { file, manifest }
}
