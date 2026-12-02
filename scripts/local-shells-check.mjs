import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import ts from 'typescript'
import { fileURLToPath } from 'node:url'
import { _electron as electron } from 'playwright'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const source = ts.transpileModule(fs.readFileSync(path.join(root, 'src/main/local-shells.ts'), 'utf8'), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText
const { findLocalShells } = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`)
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'awb-local-shells-'))
const stub = (relative) => { const file = path.join(data, relative); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.copyFileSync(process.execPath, file); return file }
const windows = path.join(data, 'Windows')
stub('Windows/System32/bash.exe')
stub('Windows/System32/cmd.exe')
stub('Windows/System32/WindowsPowerShell/v1.0/powershell.exe')
const environment = { SystemRoot: windows, PATH: path.join(windows, 'System32') }
assert.deepEqual(findLocalShells('win32', environment).map((item) => item.id), ['pwsh', 'cmd'], 'The legacy WSL bash launcher must be excluded')
const bash = stub('自定义 Git/bin/bash.exe')
stub('自定义 Git/cmd/git.exe')
environment.PATH += `;${path.join(data, '自定义 Git/cmd')}`
assert.equal(findLocalShells('win32', environment).find((item) => item.id === 'bash')?.path, fs.realpathSync(bash))
assert.equal(findLocalShells('win32', environment).find((item) => item.id === 'bash')?.label, 'Git Bash')
environment.PATH = path.join(windows, 'System32')
assert.equal(findLocalShells('win32', environment, [path.join(data, '自定义 Git')]).find((item) => item.id === 'bash')?.path, fs.realpathSync(bash))
fs.unlinkSync(bash)
assert.equal(findLocalShells('win32', environment, [path.join(data, '自定义 Git')]).some((item) => item.id === 'bash'), false)
console.log('PASS local Shell detection handles custom Git paths, missing binaries and WSL launcher exclusion')

const project = path.join(data, '中文 项目')
const home = path.join(data, 'isolated-home')
fs.mkdirSync(project); fs.mkdirSync(home)
fs.writeFileSync(path.join(home, '.bashrc'), 'export AWB_BASHRC_FIXTURE=用户配置已加载\n')
fs.writeFileSync(path.join(project, '中文 文件.txt'), '中文内容\n')
fs.mkdirSync(path.join(project, 'Directory777'))
fs.writeFileSync(path.join(project, 'Executable777.sh'), '#!/bin/bash\n', { mode: 0o755 })
const initialShell = process.platform === 'win32' ? 'pwsh' : 'bash'
fs.writeFileSync(path.join(data, 'workbench.json'), JSON.stringify({
  settings: { defShell: initialShell, defAgent: 'shell', restore: true, confirmKill: false, theme: 'dark' },
  projects: [{ id: 'p', name: 'Shell regression', host: 'local', path: project, agent: 'shell' }],
  sessions: { p: [{ id: 'original', kind: 'shell', shell: initialShell }] }
}))
const env = { ...process.env, AWB_USER_DATA: data, HOME: home }
delete env.ELECTRON_RUN_AS_NODE
let app
const dpi = Number(process.env.AWB_TEST_DPI || 1)
const launch = async () => { app = await electron.launch({ args: [root, `--force-device-scale-factor=${dpi}`], cwd: root, env }); const page = await app.firstWindow(); page.setDefaultTimeout(15000); return page }

async function checkBashColors(page, id, shots) {
  // Git Bash may map NTFS directories to 755. Use the same ANSI pair for di
  // as for the GNU dircolors ow entry, so the rendered output is identical.
  const command = "chmod 777 Directory777 Executable777.sh; LS_COLORS='di=34;42:ow=34;42:ex=01;32' command ls --color=always -1d -- Directory777 Executable777.sh\r"
  const screen = page.locator(`[data-term="${id}"] .xterm-screen`)
  const captures = path.join(shots, `${dpi * 100}dpi`)
  fs.mkdirSync(captures, { recursive: true })
  const themes = ['dark', 'light', 'nord', 'dracula', 'catppuccin', 'solarized-light']
  for (const [index, theme] of themes.entries()) {
    const size = index % 2 ? [1024, 680] : [1440, 900]
    await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setContentSize(...size), size)
    await page.click('[data-a=settings]')
    await page.click('[data-a=sec][data-id=look]')
    await page.click(`[data-a=theme][data-id=${theme}]`)
    await page.click('[data-a=back]')
    if (index === 0) await page.evaluate(({ id, command }) => window.awb.ptyWrite(id, command), { id, command })
    // Inspect the same scrollback cells after each live theme change.
    await page.waitForFunction((id) => window.__awbGeometry(id)?.visibleText.includes('Directory777\nExecutable777.sh'), id)
    const { cols, rows, visibleText } = await page.evaluate((id) => window.__awbGeometry(id), id)
    const { x, y, width, height } = await screen.boundingBox()
    const lines = visibleText.split('\n')
    for (const [name, background] of [['Directory777', 'green'], ['Executable777.sh', 'panel']]) {
      const top = y + lines.indexOf(name) * height / rows
      const clip = { x: Math.ceil(x), y: Math.ceil(top) + 1, width: Math.floor(name.length * width / cols) - 1, height: Math.floor(height / rows) - 2 }
      const png = await page.screenshot({ clip, scale: 'device', path: path.join(captures, `${theme}-${name}.png`) })
      const { matching, ratio } = await page.evaluate(async ({ png, background }) => {
        const hex = getComputedStyle(document.documentElement).getPropertyValue(`--${background}`).trim()
        const rgb = hex.slice(1).match(/../g).map((value) => parseInt(value, 16))
        const luminance = (rgb) => rgb.map((value) => value / 255)
          .map((value) => value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4)
          .reduce((sum, value, index) => sum + value * [.2126, .7152, .0722][index], 0)
        const image = new Image()
        image.src = `data:image/png;base64,${png}`
        await image.decode()
        const canvas = document.createElement('canvas')
        canvas.width = image.width
        canvas.height = image.height
        const context = canvas.getContext('2d')
        context.drawImage(image, 0, 0)
        const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data
        const bg = luminance(rgb)
        let matching = 0
        let ratio = 1
        for (let offset = 0; offset < pixels.length; offset += 4) {
          const pixel = Array.from(pixels.subarray(offset, offset + 3))
          if (pixel.every((value, index) => value === rgb[index])) matching++
          const fg = luminance(pixel)
          ratio = Math.max(ratio, (Math.max(fg, bg) + .05) / (Math.min(fg, bg) + .05))
        }
        return { matching: matching / (pixels.length / 4), ratio }
      }, { png: png.toString('base64'), background })
      assert.ok(matching > .4, `${theme} ${name} must retain its ${background} background`)
      assert.ok(ratio >= 4.5, `${theme} ${name} rendered at ${ratio.toFixed(2)}:1, expected at least 4.5:1`)
    }
  }
  console.log(`PASS Bash ls colors retain their backgrounds and meet 4.5:1 across six themes at ${dpi * 100}% DPI`)
}
try {
  let page = await launch()
  await page.waitForFunction(() => window.__awbBuffer?.('original')?.includes('>') || window.__awbBuffer?.('original')?.includes('$'))
  await page.evaluate(() => { window.__originalTerminal = document.querySelector('.termhost .xterm') })
  const detected = await page.evaluate(() => window.awb.localShells())
  assert.ok(detected.some((item) => item.id === initialShell))
  const nativeBash = detected.find((item) => item.id === 'bash')
  assert.ok(nativeBash, 'Native Bash is required for this behavioral acceptance test')
  console.log(`Detected native Bash: ${nativeBash.path}`)
  await page.click('[data-a=settings]')
  const select = page.getByLabel('默认 Shell', { exact: true })
  await page.waitForFunction(() => !document.querySelector('[aria-label="默认 Shell"]').disabled)
  assert.ok((await select.locator('option').allTextContents()).some((value) => value === nativeBash.label))
  await select.selectOption('bash')
  await page.waitForFunction(async () => (await window.awb.getState()).db.settings.defShell === 'bash')
  await page.click('[data-a=back]')
  assert.equal(await page.evaluate(() => window.__originalTerminal === document.querySelector('.termhost .xterm')), true)
  await page.evaluate(() => { window.__shellStates = {}; window.awb.onPty((event) => { if (event.type === 'state') window.__shellStates[event.id] = event }) })
  await page.locator('.addtab[data-a=newterm]').locator('..').hover()
  await page.click('.addtab[data-a=newterm]')
  const bashOption = page.getByRole('radio', { name: nativeBash.label, exact: true })
  if (detected.length > 1) { await bashOption.waitFor(); assert.equal(await bashOption.getAttribute('aria-checked'), 'true') }
  await page.click('[data-a=nt-ok]')
  await page.waitForSelector('#modal .dlg', { state: 'hidden' })
  const id = await page.locator('.tab.on [data-a=tab]').getAttribute('data-id')
  assert.notEqual(id, 'original')
  await page.waitForFunction((id) => window.__awbBuffer?.(id)?.includes('$'), id)
  await page.evaluate((id) => window.awb.ptyWrite(id, `printf '\\nAWB_BASH_OK:%s:%s\\n' "$BASH_VERSION" "$AWB_BASHRC_FIXTURE"; pwd; cat '中文 文件.txt'; command -v ls; printf '\\nAWB_PATH_DONE:%s\\n' "$?"\r`), id)
  await page.waitForFunction((id) => /AWB_BASH_OK:[0-9].*:用户配置已加载/.test(window.__awbBuffer(id)) && window.__awbBuffer(id).includes('中文内容') && window.__awbBuffer(id).includes('AWB_PATH_DONE:0') && window.__shellStates[id]?.inputReady, id)
  const contents = await page.evaluate((id) => window.__awbBuffer(id), id)
  assert.ok(contents.includes('中文 项目'))
  assert.ok(contents.includes('/usr/bin/ls') || contents.includes('/bin/ls'), contents)
  const shellInfo = await page.evaluate(async (id) => (await window.awb.getState()).db.sessions.p.find((item) => item.id === id), id)
  assert.equal(shellInfo.shell, 'bash')
  const reference = await page.evaluate(() => window.awb.treeReference('p', '中文 文件.txt', 'shell', 'bash'))
  assert.equal(reference.includes('\\'), false)
  await page.evaluate(({ id, reference }) => window.awb.ptyWrite(id, `cat ${reference}\r`), { id, reference })
  await page.waitForFunction((id) => window.__awbBuffer(id).split('中文内容').length >= 3, id)
  const shots = path.join(root, 'output/playwright/local-shells')
  fs.mkdirSync(shots, { recursive: true })
  await page.screenshot({ path: path.join(shots, 'git-bash.png') })
  await checkBashColors(page, id, shots)
  await page.click('[data-a=settings]')
  await page.click('[data-a=sec][data-id=general]')
  await page.getByLabel('默认 Shell', { exact: true }).selectOption(initialShell)
  await page.click('[data-a=back]')
  assert.ok((await page.evaluate((id) => window.__awbBuffer(id), id)).includes('AWB_BASH_OK:'))
  await page.click('[data-a=settings]')
  await page.getByLabel('默认 Shell', { exact: true }).selectOption('bash')
  await page.waitForFunction(async () => (await window.awb.getState()).db.settings.defShell === 'bash')
  await page.screenshot({ path: path.join(shots, 'shell-settings.png') })
  await app.close(); app = undefined
  page = await launch()
  await page.waitForFunction((id) => window.__awbBuffer?.(id)?.includes('$'), id)
  await page.evaluate((id) => window.awb.ptyWrite(id, 'printf "\\nAWB_RESTORED:%s\\n" "$BASH_VERSION"\r'), id)
  await page.waitForFunction((id) => /AWB_RESTORED:[0-9]/.test(window.__awbBuffer(id)), id)
  assert.equal(await page.evaluate(async () => (await window.awb.getState()).db.settings.defShell), 'bash')
  console.log('PASS default Git Bash starts internally, loads user bashrc, handles Unicode paths and survives default changes and restart')
  await app.evaluate(({ ipcMain }, shells) => {
    globalThis.__shellDetectionMode = 'error'
    ipcMain.removeHandler('shells:local')
    ipcMain.handle('shells:local', () => {
      if (globalThis.__shellDetectionMode === 'error') throw new Error('Shell 检测测试失败')
      return globalThis.__shellDetectionMode === 'missing' ? shells.filter((item) => item.id !== 'bash') : shells
    })
  }, detected)
  await page.click('[data-a=settings]')
  await page.getByText(/Shell 检测测试失败/).waitFor()
  assert.equal(await page.getByLabel('默认 Shell', { exact: true }).isDisabled(), true)
  assert.equal(await page.evaluate(async () => (await window.awb.getState()).db.settings.defShell), 'bash')
  await app.evaluate(() => { globalThis.__shellDetectionMode = 'missing' })
  await page.getByRole('button', { name: '重新检测', exact: true }).click()
  await page.getByRole('option', { name: 'bash（未检测到）', exact: true }).waitFor({ state: 'attached' })
  assert.equal(await page.getByLabel('默认 Shell', { exact: true }).inputValue(), 'bash')
  await app.evaluate(() => { globalThis.__shellDetectionMode = 'available' })
  await page.getByRole('button', { name: '重新检测', exact: true }).click()
  await page.getByRole('option', { name: nativeBash.label, exact: true }).waitFor({ state: 'attached' })
  await page.click('[data-a=back]')
  await app.evaluate(() => { globalThis.__shellDetectionMode = 'missing' })
  if (detected.length > 1) {
    await page.locator('.addtab[data-a=newterm]').locator('..').hover()
    await page.click('.addtab[data-a=newterm]')
    await page.getByRole('alert').filter({ hasText: '未检测到 bash' }).waitFor()
    assert.equal(await page.locator('[data-a=nt-ok]').isDisabled(), true)
    await page.getByRole('radio', { name: detected.find((item) => item.id !== 'bash').label, exact: true }).click()
    assert.equal(await page.locator('[data-a=nt-ok]').isDisabled(), false)
    await page.keyboard.press('Escape')
  }
  console.log('PASS detection failures retry without resetting the saved Shell; unavailable defaults require an explicit available choice')
} finally {
  if (app) await app.close()
}
