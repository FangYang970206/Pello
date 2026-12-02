import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'
import ts from 'typescript'

function bridge(file, tauri) {
  const records = []
  let api
  const invoke = (channel, ...args) => { records.push([channel, ...args]); return Promise.resolve(null) }
  const module = { exports: {} }
  const source = fs.readFileSync(file, 'utf8').replace('const api: WorkbenchApi', 'export const api: WorkbenchApi')
  const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  vm.runInNewContext(compiled, { module, exports: module.exports, require: (id) => {
    if (id === 'electron') return { contextBridge: { exposeInMainWorld: (_name, value) => { api = value } }, ipcRenderer: { invoke, send: invoke, on: () => {}, removeListener: () => {} }, webUtils: { getPathForFile: () => '' } }
    if (id === '@tauri-apps/api/core') return { invoke: (_command, { channel, args }) => invoke(channel, ...args) }
    if (id === '@tauri-apps/api/event') return { listen: () => Promise.resolve(() => {}) }
    throw new Error(`Unexpected import ${id}`)
  } })
  return { api: tauri ? module.exports.api : api, records }
}
const electron = bridge('src/preload/index.ts', false)
const tauri = bridge('src/renderer/tauri-awb.ts', true)
assert.deepEqual(Object.keys(tauri.api).sort(), Object.keys(electron.api).sort(), 'The two runtimes expose exactly the same workbench API')
const kernel = fs.readFileSync('src-tauri/core/src/workbench.rs', 'utf8') + fs.readFileSync('src-tauri/src/lib.rs', 'utf8')
let checked = 0
for (const [name, fn] of Object.entries(electron.api)) {
  if (name.startsWith('on') || name === 'droppedFilePath') continue
  const args = ['fixture', 'relative/path', true, 'stamp', 'scope', 'last'].slice(0, fn.length)
  electron.records.length = tauri.records.length = 0
  await fn(...args)
  await tauri.api[name](...args)
  // Fire-and-forget IPC and dirty-state serialization settle before inspecting transport.
  await new Promise((resolve) => setImmediate(resolve))
  const plain = (value) => JSON.parse(JSON.stringify(value))
  assert.deepEqual(plain(tauri.records), plain(electron.records), `${name} forwards the same channel and arguments`)
  for (const [channel] of tauri.records) assert.ok(kernel.includes(`"${channel}"`), `${name}: Rust has no dispatcher for ${channel}`)
  checked++
}
console.log(`PASS ${checked} workbench operations match Electron IPC and have a Rust handler`)
