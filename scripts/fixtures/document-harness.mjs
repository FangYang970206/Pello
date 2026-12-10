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
        y: options.y,
        labels: this.items.filter((item) => item.type !== 'separator').map((item) => item.label),
        submenus: Object.fromEntries(this.items.filter((item) => item.submenu).map((item) => [item.label, item.submenu.items.filter((child) => child.type !== 'separator').map((child) => child.label)]))
      }
      options?.callback?.()
    }
  })
}

export async function openNativeMenu(app, owner, command, key) {
  await app.evaluate((_electron, command) => {
    globalThis.__documentMenuResult = null
    globalThis.__documentMenuProbe = { command }
  }, command)
  try {
    if (key) await owner.press(key)
    else await owner.click({ button: 'right' })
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
  await app.evaluate((_electron, command) => { globalThis.__documentMenuCommand = command }, command)
  await page.locator('.pane.focus .file-content').dispatchEvent('contextmenu')
}
