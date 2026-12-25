import { Notification, type BrowserWindow } from 'electron'
import { t } from '../shared/i18n'
import { db } from './store'

const notices = new Map<string, Notification>()

export function clearAgentNotice(id: string) {
  const notice = notices.get(id)
  notices.delete(id)
  notice?.close()
}

export function notifyAgent(window: BrowserWindow, projectId: string, id: string) {
  clearAgentNotice(id)
  const available = () => !window.isDestroyed() && !window.webContents.isDestroyed()
  const foreground = () => window.isVisible() && !window.isMinimized() && window.isFocused()
  const showInApp = () => {
    if (!available()) return
    if (!foreground()) window.flashFrame(true)
    window.webContents.send('agent:notice', id, false)
  }
  if (foreground() || !Notification.isSupported()) return showInApp()
  const state = db()
  const term = state.sessions[projectId]?.find(item => item.id === id)
  const project = state.projects.find(item => item.id === projectId)
  const session = state.workSessions?.[projectId]?.find(item => item.id === term?.sessionId)
  // Only display user-facing labels. Never include prompts, output or session IDs.
  const label = [project?.name, session?.name, term?.name].filter(Boolean).join(' · ')
  try {
    const notice = new Notification({ title: t("Agent 本轮已完成"), body: [label, t("查看会话")].filter(Boolean).join('\n'), silent: true })
    notices.set(id, notice)
    const release = () => notices.get(id) === notice && notices.delete(id)
    notice.once('close', release)
    notice.once('failed', () => { if (release()) showInApp() })
    notice.once('click', () => {
      if (!release() || !available()) return
      if (window.isMinimized()) window.restore()
      window.show()
      window.focus()
      window.webContents.send('agent:notice', id, true)
    })
    notice.show()
  } catch {
    notices.delete(id)
    showInApp()
  }
}
