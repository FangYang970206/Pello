import { t } from '../shared/i18n'
import type { TermTab } from './Workspace'
import type { SavedTerm } from '../shared/types'
import { sessionOf } from '../shared/work-sessions'

export function savedTerminal(tab: TermTab): SavedTerm {
  return { id: tab.id, kind: tab.kind === 'shell' && tab.agentKind && tab.agentSessionId ? tab.agentKind : tab.kind, shell: tab.shell, name: tab.name, sessionId: sessionOf(tab), agentSessionId: tab.agentSessionId }
}

export const activeAgentKind = (tab: TermTab) => tab.agentKind === undefined ? (tab.kind === 'shell' ? null : tab.kind) : tab.agentKind

export function terminalStatus(tab: TermTab) {
  if (tab.waking) return { color: 'busy', label: t("正在重新连接…"), state: 'starting', activity: 'sleeping', spinning: true }
  if (tab.sleeping) return { color: 'sleeping', label: t("已休眠"), state: 'sleeping', activity: 'sleeping', spinning: false }
  const agent = activeAgentKind(tab)
  if (!agent && tab.state !== 'failed' && tab.state !== 'exited') return { color: 'inactive', label: tab.state === 'running' ? t("Shell · 正在执行") : t("Shell · 空闲"), state: 'not-started', activity: 'shell', spinning: false }
  if (tab.state === 'running' && !tab.inputReady) return { color: 'busy', label: t("正在运行"), state: 'running', activity: 'running', spinning: true }
  if (tab.state === 'failed') return { color: 'failed', label: t("执行失败 · 退出码 {{0}}", tab.exitCode ?? 1), state: 'failed', activity: 'failed', spinning: false }
  if (tab.state === 'exited') {
    const label = tab.inputReady ? t("进程已退出 · 退出码 {{0}}", tab.exitCode ?? 0) : t("终端已退出 · 退出码 {{0}}", tab.exitCode ?? 0)
    return { color: 'inactive', label, state: 'completed', activity: 'closed', spinning: false }
  }
  if (tab.inputReady) return { color: agent ? 'ready' : 'inactive', label: agent ? t("空闲中") : t("Shell · 空闲"), state: tab.hasRun ? 'completed' : 'not-started', activity: 'waiting', spinning: false }
  return { color: 'inactive', label: t("正在启动"), state: 'not-started', activity: 'starting', spinning: false }
}
