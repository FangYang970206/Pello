import fs from 'node:fs'
export async function installDocumentHarness(app, page, accelerate = true) {
  if (accelerate) await page.evaluate(() => {
    const original = window.setTimeout.bind(window)
    window.__autosaveDelays = []
    window.__autosaveDelay = 800
    window.setTimeout = (callback, delay, ...args) => {
      if (delay === 120000) window.__autosaveDelays.push(delay)
      return original(callback, delay === 120000 ? window.__autosaveDelay : delay, ...args)
    }
  })
  if (app.menuFile) return
  await app.evaluate(({ Menu }) => {
    if (globalThis.__documentMenuInstalled) return
    globalThis.__documentMenuInstalled = true
    const original = Menu.prototype.popup
    Menu.prototype.popup = function (options) {
      const probe = globalThis.__documentMenuProbe
      const command = probe?.command ?? globalThis.__documentMenuCommand
      if (!probe && !command) return original.call(this, options)
      globalThis.__documentMenuProbe = null
      globalThis.__documentMenuCommand = null
      globalThis.__documentMenuIds = this.items.map((item) => item.id)
      if (command) {
        const item = this.getMenuItemById(command)
        if (!item || !item.enabled) throw new Error(`Missing or disabled native menu command: ${command}`)
        item.click()
      }
      if (probe) globalThis.__documentMenuResult = {
        x: options.x,
        labels: this.items.filter((item) => item.type !== 'separator').map((item) => item.label)
      }
      options?.callback?.()
    }
  })
}

export async function openNativeMenu(app, owner, command) {
  if (app.menuFile) {
    fs.writeFileSync(app.menuFile, command || '')
    await owner.click({ button: 'right' })
    await consumedMenu(app, command)
    const items = JSON.parse(fs.readFileSync(`${app.menuFile}.json`, 'utf8'))
    const point = fs.existsSync(`${app.menuFile}.point.json`) ? JSON.parse(fs.readFileSync(`${app.menuFile}.point.json`, 'utf8')) : {}
    return { x: point?.x, labels: items.filter((item) => item.type !== 'separator').map((item) => item.label) }
  }
  await app.evaluate((_electron, command) => {
    globalThis.__documentMenuResult = null
    globalThis.__documentMenuProbe = { command }
  }, command)
  try {
    await owner.click({ button: 'right' })
    return await app.evaluate(async () => {
      for (let attempt = 0; attempt < 60 && !globalThis.__documentMenuResult; attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 25))
      }
      if (!globalThis.__documentMenuResult) throw new Error('Electron did not open the native menu')
      return globalThis.__documentMenuResult
    })
  } finally { await app.evaluate(() => { globalThis.__documentMenuProbe = null }) }
}

export async function documentCommand(app, page, command) {
  if (app.menuFile) fs.writeFileSync(app.menuFile, command)
  else await app.evaluate((_electron, command) => { globalThis.__documentMenuCommand = command }, command)
  await page.locator('.pane.focus .file-content').dispatchEvent('contextmenu')
  if (app.menuFile) await consumedMenu(app, command)
}

async function consumedMenu(app, command) {
  const end = Date.now() + 5000
  while (Date.now() < end) {
    if (fs.existsSync(`${app.menuFile}.json`) && fs.readFileSync(app.menuFile, 'utf8').trim() !== command) return
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  throw new Error(`Native menu did not consume ${command}`)
}
