import { ipcMain } from 'electron'
import { t } from '../shared/i18n'
import { PRESETS, type Executor, type ExecutorTemplate, type ResourceScope, type TemplateBinding, type TestExecRequest } from '../shared/types'
import { validateCustomSession } from './agent-resume'
import { bindTemplate, deleteTemplate, machine, pruneTemplateBindings, putTemplate, validateResourcePaths } from './executor-templates'
import { discoverLocalShells } from './local-shells'
import { commandExists } from './platform'
import { testExecutor } from './pty'
import { db, mutate } from './store'

export async function installedExecutors(): Promise<Record<string, boolean>> {
  const cmds = new Set<string>(PRESETS.map((p) => p.cmd))
  for (const custom of db().custom) if (custom.cmd) cmds.add(custom.cmd)
  const entries = await Promise.all([...cmds].map(async (cmd) => [cmd, await commandExists(cmd)] as const))
  return Object.fromEntries(entries)
}

export function registerExecutorIpc(isClosing: () => boolean): void {
  ipcMain.handle('shells:local', () => discoverLocalShells())
  ipcMain.handle('db:custom', (_e, custom: Executor[], bindings: TemplateBinding[] = []) => mutate((draft) => {
    for (const executor of custom) { validateResourcePaths(executor.resources, machine(draft, 'local').platform); validateCustomSession(executor.session) }
    draft.custom = custom
    pruneTemplateBindings(draft)
    for (const binding of bindings) {
      if (!custom.some((executor) => executor.id === binding.executorId)) throw new Error(t("执行器不存在"))
      bindTemplate(draft, binding, binding.templateId)
    }
  }))
  ipcMain.handle('templates:save', (_e, template: ExecutorTemplate) => mutate((draft) => { putTemplate(draft, template) }))
  ipcMain.handle('templates:bind', (_e, scope: ResourceScope, templateId: string) => mutate((draft) => { bindTemplate(draft, scope, templateId) }))
  ipcMain.handle('templates:delete', (_e, id: string) => mutate((draft) => { deleteTemplate(draft, id) }))
  ipcMain.handle('exec:test', async (_e, req: TestExecRequest) => {
    if (isClosing()) throw new Error(t("工作台正在关闭"))
    return testExecutor({
      cmd: req.cmd || '',
      args: req.args || '',
      shell: req.shell || 'bash',
      env: Array.isArray(req.env) ? req.env : [],
      cwd: req.cwd || '',
      hostId: req.hostId,
      executorId: req.executorId
    })
  })

}
