import type { AppUpdateState } from '../shared/types'

export interface UpdateDriver {
  on(event: string, listener: (...args: never[]) => void): unknown
  checkForUpdates(): Promise<{ isUpdateAvailable: boolean; updateInfo: { version: string } } | null>
  downloadUpdate(): Promise<unknown>
  quitAndInstall(silent?: boolean, runAfter?: boolean): void
}

// The stable channel supplies validated major.minor.patch versions.
function isNewer(candidate: string, downloaded: string): boolean {
  const parts = downloaded.split('.')
  for (const [index, part] of candidate.split('.').slice(0, 3).entries()) {
    const difference = parseInt(part, 10) - parseInt(parts[index], 10)
    if (difference) return difference > 0
  }
  return false
}

/** Serializes checks/downloads; installation only follows the normal close path. */
export class UpdateController {
  state: AppUpdateState
  private pending: Promise<AppUpdateState> | null = null
  constructor(private driver: UpdateDriver | null, private emit: (state: AppUpdateState) => void) {
    this.state = { phase: driver ? 'idle' : 'unsupported' }
    driver?.on('download-progress', (info: { percent: number }) => this.publish({ ...this.state, phase: 'downloading', percent: Math.max(0, Math.min(100, Math.round(info.percent))) }))
    driver?.on('update-downloaded', (info: { version: string }) => this.publish({ phase: 'downloaded', version: info.version }))
    // Checks and downloads reject their promises. The installer can emit a
    // synchronous error from its otherwise void quitAndInstall method.
    driver?.on('error', () => { if (this.state.phase === 'installing') this.fail() })
  }
  private publish(state: AppUpdateState): void { this.state = state; this.emit(state) }
  private fail(): void {
    const failed = this.state.phase === 'error' ? this.state.failed : this.state.phase === 'downloading' ? 'download' : this.state.phase === 'installing' ? 'install' : 'check'
    this.publish({ ...this.state, phase: 'error', failed })
  }
  check(shouldDownload: () => boolean): Promise<AppUpdateState> {
    if (this.pending) return this.pending
    const driver = this.driver
    if (!driver || this.state.phase === 'installing') return Promise.resolve(this.state)
    const previous = this.state
    const ready = previous.phase === 'downloaded' || (previous.phase === 'error' && previous.failed === 'install')
    this.publish({ phase: 'checking' })
    return this.run(async () => {
      const result = await driver.checkForUpdates().catch((error: unknown) => {
        if (ready) return null
        throw error
      })
      const version = result?.isUpdateAvailable ? result.updateInfo.version : undefined
      if (ready && previous.version && (!version || !isNewer(version, previous.version))) {
        this.publish(previous)
      } else if (version) {
        if (shouldDownload()) await this.downloadVersion(driver, version)
        else this.publish({ phase: 'available', version })
      } else {
        this.publish({ phase: 'current' })
      }
    })
  }
  download(): Promise<AppUpdateState> {
    if (this.pending) return this.pending
    const driver = this.driver, { phase, failed, version } = this.state
    if (!driver || !version || !(phase === 'available' || (phase === 'error' && failed === 'download'))) return Promise.resolve(this.state)
    return this.run(() => this.downloadVersion(driver, version))
  }
  private downloadVersion(driver: UpdateDriver, version: string): Promise<unknown> {
    this.publish({ phase: 'downloading', version, percent: 0 })
    return driver.downloadUpdate()
  }
  private run(operation: () => Promise<unknown>): Promise<AppUpdateState> {
    this.pending = Promise.resolve().then(operation).catch(() => this.fail()).then(() => this.state).finally(() => { this.pending = null })
    return this.pending
  }
  async install(prepare: () => Promise<boolean>): Promise<boolean> {
    if (!this.driver || !(this.state.phase === 'downloaded' || (this.state.phase === 'error' && this.state.failed === 'install'))) return false
    this.publish({ phase: 'installing', version: this.state.version })
    try {
      if (!await prepare()) { this.publish({ ...this.state, phase: 'downloaded' }); return false }
      this.driver.quitAndInstall(false, true)
      return this.state.failed !== 'install'
    } catch {
      this.fail()
      return false
    }
  }
}
