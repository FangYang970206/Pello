import { app, dialog, ipcMain, shell, type BrowserWindow } from 'electron'
import { t } from '../shared/i18n'
import { SKILL_REPOSITORIES } from '../shared/skill-catalog'
import type { ResourceScope } from '../shared/types'
import { machine, resourcePath } from './executor-templates'
import { browseRemoteResources } from './remote-resources'
import { ScopedResources, scopeOf, type ResourceKind } from './resource-scopes'
import { db } from './store'

export class ResourceIpc {
  private listing: AbortController | undefined
  constructor(private readonly getWindow: () => BrowserWindow | null) {}

  cancelListing(): void { this.listing?.abort() }

  registerIpc(): void {
    const resources = new ScopedResources(app.getPath('userData'), db)
    ipcMain.handle('resources:targets', (_e, hostId = 'local') => resources.targets(hostId))
    ipcMain.handle('resources:open-recommendation', async (_e, id: string) => {
      const item = SKILL_REPOSITORIES.find((entry) => entry.id === id)
      if (!item) throw new Error(t("推荐仓库不存在"))
      await shell.openExternal(`https://github.com/${item.repository}`)
    })
    ipcMain.handle('resources:list', async (_e, kind: ResourceKind, agent: ResourceScope | string, page: number, query: string) => {
      this.cancelListing()
      const controller = this.listing = new AbortController()
      try { return await resources.list(kind, scopeOf(agent), page, query, controller.signal) }
      finally { if (this.listing === controller) this.listing = undefined }
    })
    ipcMain.handle('resources:toggle', (_e, kind, agent, item, enabled) => resources.toggle(kind, scopeOf(agent), item, enabled))
    ipcMain.handle('resources:detail', (_e, kind, agent, item) => resources.detail(kind, scopeOf(agent), item))
    ipcMain.handle('resources:skill-open', async (_e, agent, item) => {
      const error = await shell.openPath(await resources.skillDirectory(scopeOf(agent), item))
      if (error) throw new Error(error)
    })
    ipcMain.handle('resources:skill-delete', async (_e, agent, item) => {
      await shell.trashItem(await resources.skillDirectory(scopeOf(agent), item, true))
    })
    ipcMain.handle('resources:mcp', (_e, name: string, config: Record<string, unknown>, agents: (ResourceScope | string)[]) => resources.addMcp(name, config, agents.map(scopeOf)))
    ipcMain.handle('resources:scan', (_e, kind: ResourceKind, source: string, hostId?: string) => resources.scan(kind, source, hostId))
    ipcMain.handle('resources:scan-agent', (_e, kind: ResourceKind, source: ResourceScope | string) => resources.scanAgent(kind, scopeOf(source)))
    ipcMain.handle('resources:import-agent', (_e, kind: ResourceKind, source: ResourceScope | string, targets: ResourceScope[], ids: string[]) => resources.importAgent(kind, scopeOf(source), targets, ids))
    ipcMain.handle('resources:import-mcp', (_e, source: string, agents: (ResourceScope | string)[], ids: string[], hostId?: string) => resources.importMcp(source, agents.map(scopeOf), ids, hostId))
    ipcMain.handle('resources:skills', (_e, source: string, agents: (ResourceScope | string)[], names?: string[]) => resources.importSkills(source, agents.map(scopeOf), names))
    ipcMain.handle('resources:browse', async (_e, hostId: string, input: string, files: boolean) => {
      const host = machine(db(), hostId, true)
      if (host.id === 'local') throw new Error(t("请选择 SSH 机器"))
      return browseRemoteResources(host, input ? resourcePath(input, host.platform) : '', files)
    })
    ipcMain.handle('resources:pick', async (_e, kind: string) => {
      const win = this.getWindow()
      if (!win) return null
      const result = await dialog.showOpenDialog(win, { properties: [kind === 'folder' ? 'openDirectory' : 'openFile'],
        filters: kind === 'folder' || kind === 'file' ? undefined : [{ name: kind === 'zip' ? t("ZIP 压缩包") : t("Agent 配置"), extensions: kind === 'zip' ? ['zip'] : ['json', 'jsonc', 'toml', 'yaml', 'yml'] }] })
      return result.canceled ? null : result.filePaths[0] || null
    })
  }
}
