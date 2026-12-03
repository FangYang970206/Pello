import { t } from '../shared/i18n'
import type { Host, Project } from '../shared/types'
import { targetFor, type Target } from './project-paths'
import { db } from './store'
import { terminalTarget } from './terminal-context'

export type ProjectTarget = { project: Project; host: Host; target: Target; identity: string; terminal: boolean }

export class ProjectTargets {
  constructor(private readonly isClosing: () => boolean) {}

  resolve(projectId: string): ProjectTarget {
    if (this.isClosing()) throw new Error(t("工作台正在关闭"))
    const { projects, hosts } = db()
    const context = terminalTarget(projectId)
    if (projectId.startsWith('terminal:') && !context) throw new Error(t('此文件所属的 SSH 会话已结束，请重新登录后打开文件。'))
    const stored = projects.find((project) => project.id === (context?.projectId || projectId))
    const project = stored && context ? { ...stored, id: projectId, path: context.cwd } : stored
    if (!project) throw new Error(t("项目不存在"))
    const configuredHost = hosts.find((host) => host.id === project.host)
    if (!configuredHost) throw new Error(t("机器已移除"))
    if (configuredHost.id !== 'local' && !configuredHost.on) throw new Error(t("这台机器未连接"))
    const host = context ? { ...context.host, platform: 'linux' as const, terminalRoute: context.route } : configuredHost
    if (host.id !== 'local' && !host.on) throw new Error(t("这台机器未连接"))
    const target = targetFor(project.path, host.id === 'local' ? null : host)
    const identity = JSON.stringify([target.cwd, target.platform, host.id, host.addr, host.port, host.user, host.auth, host.terminalRoute])
    return { project, host, target, identity, terminal: !!context }
  }

  assertCurrent({ project, identity }: Pick<ProjectTarget, 'project' | 'identity'>): ProjectTarget {
    return this.requireIdentity(project.id, identity)
  }

  requireIdentity(projectId: string, identity: string): ProjectTarget {
    const current = this.resolve(projectId)
    if (current.identity !== identity) throw new Error(t("项目环境已更改"))
    return current
  }

  async read<Result>(projectId: string, operation: (resolution: ProjectTarget) => Promise<Result>): Promise<Result> {
    const captured = this.resolve(projectId)
    const result = await operation(captured)
    this.assertCurrent(captured)
    return result
  }
}
