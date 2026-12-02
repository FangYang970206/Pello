import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { writeRustRelease } from './rust-release-manifest.mjs'

if (process.platform !== 'win32') throw new Error('Build the Windows NSIS installer on Windows')
execFileSync(process.execPath, ['scripts/tauri-helper.mjs'], { stdio: 'inherit' })
execFileSync(process.execPath, ['node_modules/@tauri-apps/cli/tauri.js', 'build', '--bundles', 'nsis'], { stdio: 'inherit' })
const version = JSON.parse(fs.readFileSync('package.json', 'utf8')).version
const folder = 'src-tauri/target/release/bundle/nsis'
const installers = fs.readdirSync(folder).filter((name) => name.endsWith('.exe') && name.includes(version))
if (installers.length !== 1) throw new Error(`Expected one NSIS installer for ${version}, found ${installers.length}`)
const { file } = await writeRustRelease(path.join(folder, installers[0]), 'dist/rust', version)
console.log(`Rust release ready: ${file}, ${file}.blockmap, dist/rust/latest.yml`)
