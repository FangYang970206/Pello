import { app, dialog, ipcMain, type BrowserWindow } from 'electron'
import { t } from '../shared/i18n'

export class AppShutdown {
  private unsaved = false
  private confirmed = false
  private complete = false
  private pending?: Promise<void>

  constructor(
    private readonly getWindow: () => BrowserWindow | null,
    private readonly flushHistory: (window: BrowserWindow | null) => Promise<void>,
    private readonly closeTasks: () => Promise<void>,
  ) {}

  get closing(): boolean { return !!this.pending || this.complete }

  register(): void {
    ipcMain.on('files:dirty', (event, dirty: boolean) => {
      if (event.sender === this.getWindow()?.webContents) this.unsaved = !!dirty
    })
    app.on('before-quit', (event) => {
      if (this.complete) return
      event.preventDefault()
      this.quit(this.getWindow())
    })
  }

  attach(window: BrowserWindow): void {
    window.on('close', (event) => {
      if (this.complete) return
      event.preventDefault()
      this.quit(window)
    })
    window.webContents.on('will-prevent-unload', (event) => {
      if (this.confirmed || this.confirm(window)) {
        this.confirmed = true
        event.preventDefault()
      }
    })
  }

  private confirm(window: BrowserWindow): boolean {
    const choice = dialog.showMessageBoxSync(window, {
      type: 'question', title: t("文件尚未保存"), message: t("有尚未保存的文件更改。"),
      buttons: [t("继续编辑"), t("放弃更改并关闭")], defaultId: 0, cancelId: 0,
    })
    return choice === 1
  }

  private approve(window: BrowserWindow | null): boolean {
    if (window && this.unsaved && !this.confirmed && !this.confirm(window)) return false
    this.confirmed = true
    return true
  }

  private drain(window: BrowserWindow | null): Promise<void> {
    const pending = Promise.resolve().then(async () => {
      // Keep the renderer and PTY parents available until each owner has flushed.
      await this.flushHistory(window)
      await this.closeTasks()
    })
    this.pending = pending
    return pending
  }

  private quit(window: BrowserWindow | null): void {
    if (this.closing || !this.approve(window)) return
    void this.drain(window).catch((error) => console.error('Failed to close workbench tasks', error)).finally(() => {
      this.complete = true
      if (window && !window.isDestroyed()) window.destroy()
      app.quit()
    })
  }

  async prepareUpdate(): Promise<boolean> {
    const window = this.getWindow()
    if (this.closing || !window || window.isDestroyed() || !this.approve(window)) return false
    try {
      await this.drain(window)
      this.complete = true
      return true
    } catch (error) {
      this.pending = undefined
      this.confirmed = false
      throw error
    }
  }
}
