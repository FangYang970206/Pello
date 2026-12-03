import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { ipcMain } from 'electron'
import { t } from '../shared/i18n'
import { hostColor } from '../shared/host-colors'
import type { Host } from '../shared/types'
import { clearAssetSnapshots } from './asset-snapshots'
import { publicHost, rememberPassword } from './credentials'
import { machine, pruneTemplateBindings } from './executor-templates'
import { checkPath } from './git'
import { osLabel, sshBatchArgs } from './platform'
import { targetFor } from './project-paths'
import { listDir } from './project-tree'
import { closeRemoteReaders } from './remote-read'
import { needsSshClient, runPasswordCommand } from './ssh'
import { db, mutate } from './store'

const execFileP = promisify(execFile)

async function testHostConnection(host: Host): Promise<import('../shared/types').HostTest> {
  if (!host.addr || !host.user) return { ok: false, error: t("请填写用户和地址") }
  try {
    const probe = 'uname -s 2>/dev/null || ver'
    const stdout = needsSshClient(host)
      ? await runPasswordCommand(host, probe)
      : (await execFileP('ssh', sshBatchArgs(host, [probe]), { timeout: 12000, windowsHide: true })).stdout
    const text = stdout.trim()
    const linux = /linux/i.test(text)
    const platform = linux ? 'linux' : 'windows'
    const os = text.split(/\r?\n/).filter(Boolean).pop() || (linux ? 'Linux' : 'Windows')
    return { ok: true, os: os.slice(0, 80), platform }
  } catch (err) {
    const e = err as { stderr?: string; message?: string }
    const message = (e.stderr || e.message || t("连接失败")).trim().split(/\r?\n/).pop() || t("连接失败")
    return { ok: false, error: message.slice(0, 240) }
  }
}

export function registerMachineIpc(): void {
  ipcMain.handle('host:test', (_e, host: Host) => testHostConnection(host))
  ipcMain.handle('db:hosts', async (_e, hosts: Host[]) => {
    for (const host of hosts) {
      if (host.id === 'local') continue
      const old = db().hosts.find((item) => item.id === host.id)
      const changed = !old || ['addr', 'port', 'user', 'auth'].some((key) => old[key as keyof Host] !== host[key as keyof Host]) || host.password !== undefined
      if (changed) {
        const result = await testHostConnection(host)
        if (!result.ok) throw new Error(result.error || t("SSH 连接失败，未保存机器"))
        Object.assign(host, { on: true, os: result.os, platform: result.platform })
      }
    }
    return mutate((draft) => {
      closeRemoteReaders()
      clearAssetSnapshots()
      const local = hosts.find((h) => h.id === 'local')
      if (local) {
        local.on = true
        local.os = local.os || osLabel()
      }
      draft.hosts = hosts.map((host) => {
        rememberPassword(host)
        return publicHost({ ...host, color: hostColor(host.color) })
      })
      pruneTemplateBindings(draft)
      for (const executor of draft.custom) {
        if (!executor.hosts) continue
        executor.hosts = Object.fromEntries(Object.entries(executor.hosts).filter(([id]) => draft.hosts.some((host) => host.id === id)))
      }
    })
  })
  ipcMain.handle('path:check', async (_e, hostId: string, input: string) => {
    const draft = db()
    const host = draft.hosts.find((h) => h.id === hostId) || draft.hosts[0]
    const target = targetFor(host.id === 'local' ? input || process.cwd() : input || '/', host.id === 'local' ? null : host)
    return checkPath(target, input)
  })
  ipcMain.handle('path:list', async (_e, hostId: string, input: string) => {
    const draft = db()
    const host = machine(draft, hostId, true)
    const target = targetFor(input || '/', host.id === 'local' ? null : host)
    return listDir(target, input)
  })

}
