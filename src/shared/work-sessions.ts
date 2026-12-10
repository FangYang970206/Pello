import type { WorkSession } from './types'

export const legacySessionId = (projectId: string) => `session:${projectId}`
export const sessionOf = (tab: { projectId: string; sessionId?: string }) => tab.sessionId || legacySessionId(tab.projectId)
export const workspaceKey = (projectId: string, sessionId?: string) => `${projectId}:${sessionId || legacySessionId(projectId)}`
export function cleanSessions(value: unknown, temporaryName?: string): WorkSession[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  return value.flatMap((item) => {
    if (!item || typeof item.id !== 'string' || !item.id || typeof item.name !== 'string') return []
    const id = item.id.slice(0, 160)
    const name = item.name === temporaryName ? temporaryName : [...item.name.trim()].filter((char) => char.codePointAt(0)! >= 32).join('').slice(0, 80)
    if (!name || seen.has(id)) return []
    seen.add(id)
    return [{ id, name, ...(typeof item.activeTab === 'string' ? { activeTab: item.activeTab } : {}) }]
  })
}
