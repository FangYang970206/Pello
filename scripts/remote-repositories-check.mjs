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
const platform = 'linux'
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'pello-repos-'))
const directory = '/tmp/pello-' + crypto.randomUUID()
const wsl = (code) => execFileSync('wsl.exe', ['-d', 'Ubuntu', '--exec', 'bash', '-ec', code])
wsl(`mkdir ${directory}
for i in {1..15}; do
 cd ${directory}
 git init -q repo-$i
 cd repo-$i
 mkdir deep
 for j in {1..12}; do echo hello > "deep/中文 $j.txt"; done
done`)
let commands = 0
const clients = new Set()
const hostKey = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs1', format: 'pem' })
const server = new ssh2.Server({ hostKeys: [hostKey] }, (client) => {
  clients.add(client)
  client.on('error', () => {})
  client.on('close', () => clients.delete(client))
  client.on('authentication', (context) => context.method === 'password' && context.password === 'fixture' ? context.accept() : context.reject())
  client.on('ready', () => client.on('session', (accept) => accept().on('exec', (accept, _reject, info) => {
    commands++
    const stream = accept()
    const encoded = Buffer.from(info.command).toString('base64')
    const child = spawn('wsl.exe', ['-d', 'Ubuntu', '--exec', 'bash', '-c', `exec bash <(base64 -d<<<${encoded})`], { windowsHide: true })
    child.stdout.on('data', (chunk) => { if (!stream.destroyed) stream.write(chunk) })
    child.stderr.on('data', (chunk) => { if (!stream.destroyed) stream.stderr.write(chunk) })
    stream.pipe(child.stdin)
    child.stdin.on('error', () => {})
    child.on('close', (code) => { if (!stream.destroyed) { stream.exit(code ?? 1); stream.end() } })
    stream.on('close', () => child.kill())
  })))
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const env = { ...process.env, AWB_USER_DATA: data }; delete env.ELECTRON_RUN_AS_NODE
let app
try {
  app = await electron.launch({ args: ['.'], env })
  const page = await app.firstWindow()
  const setProject = (root) => page.evaluate((root) => window.awb.saveProjects([
    { id: 'remote', name: 'Remote repositories', host: 'repo-fixture', path: root, agent: 'shell' }
  ]), root)
  await page.evaluate(async ({ platform, port }) => {
    const { db } = await window.awb.getState()
    await window.awb.saveHosts([...db.hosts, { id: 'repo-fixture', name: 'Git SSH fixture', platform, os: platform, on: true, addr: '127.0.0.1', port, user: 'fixture', auth: 'password', password: 'fixture' }])
  }, { platform, port: server.address().port })
  await setProject(directory)
  const samples = []
  for (let i = 0; i < 3; i++) {
    commands = 0
    await app.evaluate(() => {
      let previous = performance.now()
      globalThis.maxGap = 0
      globalThis.gapTimer = setInterval(() => {
        const now = performance.now()
        globalThis.maxGap = Math.max(globalThis.maxGap, now - previous)
        previous = now
      }, 5)
    })
    const start = Date.now()
    const panel = await page.evaluate(() => window.awb.gitStatus('remote', true))
    const ms = Date.now() - start
    const gap = await app.evaluate(() => { clearInterval(globalThis.gapTimer); return globalThis.maxGap })
    assert.ok(gap > 0)
    samples.push({ ms, commands, gap })
    console.log(samples.at(-1), panel.errors?.slice(0, 2), panel.files.length)
    assert.equal(panel.repositories?.length, 15)
    assert.equal(panel.files.length, 180)
    assert.ok(panel.files.every(file => file.add === 1 && panel.untracked[file.path]))
  }
  console.log(median(samples.map(s => s.ms)))
  if (!baseline) {
    assert.ok(samples.every(s => s.commands === 1))
    wsl(`cd ${directory}
mkdir -p broken/.git
cd repo-1
echo old > tracked
git add tracked
git -c user.name=Fixture -c user.email=user@example.invalid commit -qm fixture
echo new > tracked
ln -s /dev/null link
printf 'a\\0b\\n' > binary
for i in {1..15}; do
 for j in {13..42}; do echo hello > "../repo-$i/deep/中文 $j.txt"; done
done`)
    const panel = await page.evaluate(() => window.awb.gitStatus('remote', true))
    assert.equal(panel.repositories.length, 15)
    assert.equal(panel.files.length, 633)
    assert.equal(panel.errors.length, 1)
    assert.match(panel.errors[0], /broken/)
    const tracked = panel.files.find(file => file.path === 'repo-1/tracked')
    assert.ok(tracked.add === 1 && tracked.del === 1 && !panel.untracked[tracked.path])
    for (const name of ['link', 'binary']) assert.equal(panel.files.find(file => file.path === 'repo-1/' + name).add, 0)
    await page.reload()
    await page.locator('[data-a=proj][data-id=remote]').click()
    const toggle = page.locator('[data-a=git-view]')
    if (!await toggle.isVisible()) await page.getByRole('button', { name: '显示文件面板', exact: true }).click()
    await page.locator('[data-a=rmode][data-id=changes]').click()
    await page.locator('[data-repository]').first().waitFor()
    assert.equal(await page.locator('[data-repository]').count(), 15)
    const view = []
    for (let i = 0; i < 3; i++) {
      await toggle.click()
      await toggle.evaluate(button => {
        window.treeMs = null
        button.addEventListener('keydown', () => {
          const start = performance.now()
          requestAnimationFrame(() => requestAnimationFrame(() => { window.treeMs = performance.now() - start }))
        }, { once: true })
      })
      await toggle.press('Enter')
      await page.waitForFunction(() => window.treeMs && document.querySelector('.git-change-rows.tree'))
      const mounted = await page.locator('.git-change-item').count()
      assert.ok(mounted > 0 && mounted < 100)
      assert.equal(await page.locator('[data-virtual-count]').evaluateAll(nodes => nodes.reduce((n, row) => n + Number(row.dataset.virtualCount), 0)), 648)
      view.push({ keyToPaint: await page.evaluate(() => window.treeMs), mounted })
    }
    const groups = page.locator('.repository-group')
    await groups.first().locator('[data-a=git-dir]').click()
    await groups.nth(1).locator('[data-a=diff]').first().waitFor({ timeout: 1500 })
    await groups.last().locator('summary').scrollIntoViewIfNeeded()
    await page.locator('.repository-group').last().locator('[data-a=diff]').first().waitFor()
    const report = { samples, medianMs: median(samples.map(s => s.ms)), view, medianPaintMs: median(view.map(s => s.keyToPaint)) }
    fs.mkdirSync('output/performance', { recursive: true })
    fs.writeFileSync('output/performance/remote-repositories.json', JSON.stringify(report, null, 2))
    console.log(report)

    wsl(`cd ${directory}
git init -q .hidden-repo
mkdir -p group/build
git init -q group/build/embedded
cd repo-1
mkdir -p .cache-dir deep/.local target/debug module/__pycache__
printf '*.hidden-by-git\\n' > .gitignore
for entry in .cache-dir/a.txt deep/.local/b.txt deep/Foo.class target/debug/output module/__pycache__/foo.pyc main.hidden-by-git tracked.class; do echo fixture > "$entry"; done
git add -f tracked.class
git -c user.name=Fixture -c user.email=user@example.invalid commit -qm 'tracked artifact' -- tracked.class
echo modified >> tracked.class
echo 'class Source {}' > deep/Source.java
`)
    const checkExclusions = async (root, names) => {
      await setProject(root)
      const filtered = await page.evaluate(() => window.awb.gitStatus('remote', true))
      assert.deepEqual(filtered.errors ?? [], root === directory ? ['broken：无法读取 Git 状态'] : [])
      const paths = new Set(filtered.files.map((file) => file.path))
      for (const name of names.visible) assert.ok(paths.has(name), name)
      for (const name of names.excluded) assert.equal(paths.has(name), false, name)
      return filtered
    }
    const filtered = await checkExclusions(directory, {
      visible: ['repo-1/.gitignore', 'repo-1/tracked.class', 'repo-1/deep/Source.java'],
      excluded: ['.cache-dir/a.txt', 'deep/.local/b.txt', 'deep/Foo.class', 'target/debug/output', 'module/__pycache__/foo.pyc', 'main.hidden-by-git'].map(name => 'repo-1/' + name)
    })
    assert.equal(filtered.repositories.length, 15)
    assert.equal(filtered.untracked['repo-1/tracked.class'], false)
    await checkExclusions(directory + '/repo-1/deep', { visible: ['Source.java'], excluded: ['.local/b.txt', 'Foo.class'] })
    console.log('PASS SSH batch and scoped Git status apply default exclusions, keep tracked changes and prune repository discovery')
    wsl(`cd ${directory}/repo-1/deep
python3 -c "print('远程文件' * 180000)" > large.txt
git add large.txt
git -c user.name=Fixture -c user.email=user@example.invalid commit -qm 'large baseline' -- large.txt
echo modified >> large.txt`)
    const large = await page.evaluate(() => window.awb.gitDiff('remote', 'large.txt', false))
    assert.equal(large.tooBig, false)
    assert.ok(large.before === '远程文件'.repeat(180000) + '\n')
    assert.ok(large.after === large.before + 'modified\n')
    console.log('PASS SSH comparison preserves both UTF-8 versions over 2 MB in a repository subdirectory')
  }
} finally {
  await app?.close()
  for (const client of clients) client.destroy()
  await new Promise((resolve) => server.close(resolve))
  execFileSync('wsl.exe', ['-d', 'Ubuntu', '--exec', 'rm', '-rf', '--', directory])
  fs.rmSync(data, { recursive: true, force: true })
}
