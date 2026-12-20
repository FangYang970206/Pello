import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync, spawn } from 'node:child_process'
import { generateKeyPairSync } from 'node:crypto'
import ssh2 from 'ssh2'
import { _electron as electron } from 'playwright'
import { assertPerformanceBuild, median } from './fixtures/performance-metrics.mjs'

assertPerformanceBuild()
const baseline = process.argv.includes('--baseline')
const linux = process.argv.includes('--linux')
const platform = linux ? 'linux' : 'windows'
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'pello-remote-filename-'))
const project = path.join(data, "project 中文's $fixture")
const outside = path.join(data, 'outside')
fs.mkdirSync(outside)
fs.writeFileSync(path.join(outside, 'Needle-outside.txt'), '')
const expected = []
function add(relative) {
  const file = path.join(project, relative)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, '')
}
const deep = Array.from({ length: 10 }, (_, index) => `level${index}`).join('/')
for (const relative of [`${deep}/Needle [中文] $file.txt`, 'Needle-parent/child.txt', '.Needle.txt']) {
  add(relative)
  expected.push(relative)
}
for (let index = 0; index < 520; index++) {
  const relative = `wide/Needle-${index}.txt`
  add(relative)
  expected.push(relative)
}
for (const excluded of ['.hidden', 'node_modules']) add(`${excluded}/Needle-excluded.txt`)
add('wide/unmatched.txt')
add('wide/İstanbul.txt')
fs.symlinkSync(outside, path.join(project, 'external-link'), 'junction')
const remoteRoot = (root) => {
  if (!linux) return root
  const encoded = Buffer.from(root).toString('base64')
  return execFileSync('wsl.exe', ['-d', 'Ubuntu', '--exec', 'bash', '-c', `wslpath -u "$(base64 -d<<<${encoded})"`], { encoding: 'utf8' }).trim()
}
const directory = remoteRoot(project)
const otherDirectory = remoteRoot(outside)
let commands = 0, bytes = 0, holdCommand = false
const workers = new Set(), clients = new Set()
const hostKey = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs1', format: 'pem' })
const server = new ssh2.Server({ hostKeys: [hostKey] }, (client) => {
  clients.add(client)
  client.on('error', () => {})
  client.on('close', () => clients.delete(client))
  client.on('authentication', (context) => context.method === 'password' && context.password === 'fixture' ? context.accept() : context.reject())
  client.on('ready', () => client.on('session', (accept) => accept().on('exec', (accept, _reject, info) => {
    commands++
    const stream = accept()
    workers.add(stream)
    stream.on('close', () => workers.delete(stream))
    client.once('close', () => workers.delete(stream))
    if (holdCommand) return
    const encoded = Buffer.from(info.command).toString('base64')
    const child = linux
      ? spawn('wsl.exe', ['-d', 'Ubuntu', '--exec', 'bash', '-c', `exec bash <(base64 -d<<<${encoded})`], { windowsHide: true })
      : spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', info.command], { windowsHide: true })
    child.stdout.on('data', (chunk) => { bytes += chunk.length; if (!stream.destroyed) stream.write(chunk) })
    child.stderr.on('data', (chunk) => { if (!stream.destroyed) stream.stderr.write(chunk) })
    stream.pipe(child.stdin)
    child.stdin.on('error', () => {})
    child.on('close', (code) => { if (!stream.destroyed) { stream.exit(code ?? 1); stream.end() } })
    stream.on('close', () => child.kill())
  })))
})
const waitFor = async (condition) => {
  const deadline = Date.now() + 5000
  while (!condition() && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 20))
  assert.ok(condition(), 'Timed out waiting for an SSH channel state change')
}

async function measureSearchView(page, app) {
  await page.reload()
  await page.locator('[data-a=proj][data-id=remote]').click()
  await page.keyboard.press('Control+e')
  const input = page.locator('.file-name-search input')
  await input.waitFor()
  const view = []
  for (let index = 0; index < 3; index++) {
    await input.fill('')
    await page.locator('[data-a=search-file]').first().waitFor({ state: 'detached' })
    await app.evaluate(() => {
      globalThis.remoteSearchGap = { previous: performance.now(), max: 0 }
      globalThis.remoteSearchTimer = setInterval(() => {
        const now = performance.now(), state = globalThis.remoteSearchGap
        state.max = Math.max(state.max, now - state.previous)
        state.previous = now
      }, 5)
    })
    await input.evaluate((field) => {
      window.remoteSearchPaint = null
      field.addEventListener('keydown', () => {
        const start = performance.now()
        const observer = new MutationObserver(() => {
          if (!document.querySelector('[data-a=search-file]')) return
          observer.disconnect()
          requestAnimationFrame(() => requestAnimationFrame(() => { window.remoteSearchPaint = performance.now() - start }))
        })
        observer.observe(field.closest('.right') ?? document.body, { childList: true, subtree: true })
      }, { once: true })
    })
    await input.pressSequentially('Needle')
    await page.waitForFunction(() => window.remoteSearchPaint !== null)
    await page.locator(`[data-virtual-count="${expected.length}"]`).waitFor()
    const sample = {
      keyToPaintMs: await page.evaluate(() => window.remoteSearchPaint),
      mainThreadGapMs: await app.evaluate(() => {
        clearInterval(globalThis.remoteSearchTimer)
        return globalThis.remoteSearchGap.max
      }),
      mountedRows: await page.locator('[data-a=search-file]').count()
    }
    assert.ok(sample.keyToPaintMs > 0 && sample.mainThreadGapMs > 0)
    assert.ok(sample.mountedRows > 0 && sample.mountedRows < 100)
    view.push(sample)
  }
  await page.keyboard.press('Enter')
  await page.keyboard.press('End')
  await page.waitForFunction((count) => document.activeElement?.closest('[data-virtual-index]')?.getAttribute('data-virtual-index') === String(count - 1), expected.length)
  return view
}

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const env = { ...process.env, AWB_USER_DATA: data }; delete env.ELECTRON_RUN_AS_NODE
let app
try {
  app = await electron.launch({ args: ['.'], env })
  const page = await app.firstWindow()
  const setProject = (root) => page.evaluate((root) => window.awb.saveProjects([
    { id: 'remote', name: 'Remote filename search', host: 'filename-fixture', path: root, agent: 'shell' }
  ]), root)
  await page.evaluate(async ({ platform, port }) => {
    const { db } = await window.awb.getState()
    await window.awb.saveHosts([...db.hosts, { id: 'filename-fixture', name: 'Filename SSH fixture', platform, os: platform, on: true, addr: '127.0.0.1', port, user: 'fixture', auth: 'password', password: 'fixture' }])
  }, { platform, port: server.address().port })
  await setProject(directory)
  const search = (query) => page.evaluate(async (query) => {
    const id = crypto.randomUUID(), paths = []
    const start = performance.now()
    await window.awb.treeSearchStart('remote', id, query)
    let batch, firstMs, nonempty = 0
    do {
      batch = await window.awb.treeSearchNext(id)
      if (batch.items.length) { firstMs ??= performance.now() - start; nonempty++ }
      paths.push(...batch.items.map((file) => file.path))
    } while (!batch.done)
    return { paths, firstMs, completeMs: performance.now() - start, nonempty }
  }, query)
  const samples = []
  for (let sample = 0; sample < 3; sample++) {
    const before = { commands, bytes }
    const { paths, ...measurement } = await search('Needle')
    assert.deepEqual(paths.sort(), [...expected].sort())
    samples.push({ ...measurement, commands: commands - before.commands, bytes: bytes - before.bytes })
  }
  const report = { platform, samples, firstMedianMs: median(samples.map((sample) => sample.firstMs)), completeMedianMs: median(samples.map((sample) => sample.completeMs)) }
  if (process.argv.includes('--content')) {
    for (const relative of expected) fs.writeFileSync(path.join(project, relative), 'ordinary text\r\n'.repeat(500))
    const times = []
    for (let index = 0; index < 3; index++) {
      const relative = expected[index]
      fs.appendFileSync(path.join(project, relative), '📍 NeedLE-' + index)
      const before = { commands, bytes }
      const { files, elapsed } = await page.evaluate(async (index) => {
        const start = performance.now(), id = crypto.randomUUID(), files = []
        await window.awb.contentSearchStart('remote', id, 'needle-' + index, false)
        let batch
        do {
          batch = await window.awb.contentSearchNext(id)
          if (batch.limited || batch.errors || batch.skipped) throw Error(JSON.stringify(batch))
          files.push(...batch.items)
        } while (!batch.done)
        return { files, elapsed: performance.now() - start }
      }, index)
      assert.deepEqual(files.map(file => [file.path, file.matches.map(hit => [hit.line, hit.column])]), [[relative, [[501, 4]]]])
      assert.equal(commands - before.commands, 1)
      times.push({ elapsed, bytes: bytes - before.bytes })
    }
    report.content = { times, medianMs: median(times.map(item => item.elapsed)) }
    console.log('content', JSON.stringify(report.content))
  }
  const output = path.resolve('output/performance')
  fs.mkdirSync(output, { recursive: true })
  if (baseline) {
    assert.ok(samples.every((sample) => sample.commands > 1), 'Reproduce one command per visited directory')
  } else {
    assert.ok(samples.every((sample) => sample.commands === 1 && sample.nonempty > 1), 'One SSH command must return the complete result in multiple batches')
    const before = { commands, bytes }
    assert.deepEqual((await search('absent')).paths, [])
    assert.equal(commands - before.commands, 1)
    assert.equal(bytes - before.bytes, 0, 'A no-match search never transfers directory listings')
    assert.deepEqual((await search('[中文] $file')).paths, [expected[0]])
    assert.deepEqual((await search('istanbul')).paths, [])
    assert.deepEqual((await search('i\u0307stanbul')).paths, ['wide/İstanbul.txt'])
    await page.evaluate(() => window.awb.treeIgnoreSet('remote', []))
    assert.deepEqual((await search('excluded')).paths, ['node_modules/Needle-excluded.txt'])

    holdCommand = true
    await waitFor(() => workers.size === 0)
    await page.evaluate(() => window.awb.treeSearchStart('remote', 'cancel', 'Needle'))
    const pending = page.evaluate(() => window.awb.treeSearchNext('cancel'))
    await waitFor(() => workers.size === 1)
    await page.evaluate(() => window.awb.treeSearchCancel('cancel'))
    assert.deepEqual(await pending, { items: [], done: true })
    await waitFor(() => workers.size === 0)
    await page.evaluate(() => window.awb.treeSearchStart('remote', 'stale-target', 'Needle'))
    await setProject(otherDirectory)
    await assert.rejects(page.evaluate(() => window.awb.treeSearchNext('stale-target')), /项目环境已更改/)
    holdCommand = false
    assert.deepEqual((await search('Needle')).paths, ['Needle-outside.txt'])
    await setProject(remoteRoot(path.join(project, 'external-link')))
    assert.deepEqual((await search('Needle')).paths, ['Needle-outside.txt'], 'An explicitly selected root resolves to its own directory')
    await setProject(directory)
    await page.evaluate(() => window.awb.treeIgnoreSet('remote', ['node_modules']))
    console.log('PASS complete streamed results, no-match transport, literal paths, project ignores, link boundaries, cancellation and stale targets')
  }
  report.view = await measureSearchView(page, app)
  report.keyToPaintMedianMs = median(report.view.map((sample) => sample.keyToPaintMs))
  fs.writeFileSync(path.join(output, `remote-filename-${platform}-${baseline ? 'before' : 'after'}.json`), JSON.stringify(report, null, 2))
  console.log(JSON.stringify(report))
} finally {
  await app?.close()
  for (const client of clients) client.destroy()
  await new Promise((resolve) => server.close(resolve))
}
