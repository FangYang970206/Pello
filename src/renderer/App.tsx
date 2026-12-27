import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from 'react'
import { getLanguage, setLanguage, subscribeLanguage, t } from '../shared/i18n'
import type { AgentInfo, Database, FileDiff, GitPanel, Host, Settings, SettingsSection, ShellKind, TerminalLibraryChange, TerminalLibraryEntry, ThemeName, TreeEntry, TreeNode, WorkSession } from '../shared/types'
import { legacySessionId, sessionOf, workspaceKey } from '../shared/work-sessions'
import { AgentNotices } from './AgentNotices'
import { terminalLibraryChildren, terminalLibraryDescendants } from '../shared/terminal-library'
import { PRESETS, SHELL_AGENT, cmdline, hostDisplayName, resolveAgent, shellLabel, uid } from '../shared/types'
import { Icon } from './icons'
import appIcon from '../../assets/pello-rounded-small.svg'
import { bindTerminalHistorySnapshots, paint, prepareTerminalHistory, queueSnapshot, replayTerminalHistory, resetDisconnectedTerminal, scheduleTerminalHistoryReplay, setTerminalHistoryEnabled, snapshotTerms, syncTermSize, visibleTerminal, writeNotice, writeTerm } from './terms'
import { closeWorkspaceTerminals, isClosingTerminal, openTerminalRecord } from './workspace-terminals'
import { SettingsView } from './SettingsView'
import { SidebarUpdate } from './AppUpdate'
import { ConfirmDialog, ExecDialog, Frame, HostDialog, NewProjectDialog, NewTermDialog, dialogOpener, focusableIn } from './Dialogs'
import { RightPanel, type RightPanelMode, type PanelQueries } from './RightPanel'
import { ProjectSidebar } from './ProjectSidebar'
import { SidebarResize } from './SidebarResize'
import { TemporarySessionDialog, type TemporarySessionDraft } from './TemporarySessionDialog'
import { Workspace, fileTarget, tabWorkspace, type DiffTab, type FileTab, type Tab, type TermTab } from './Workspace'
import { codeFont, uiFont } from '../shared/fonts'
import { themeVariables, workbenchTheme } from '../shared/themes'
import { documentKey, editableText, isDirty, recordChange, undoDocument, type DocumentDraft } from './documents'
import { SNIPPET_DOCUMENT_TARGET, useDocumentLifecycle } from './useDocumentLifecycle'
import { useTransferFeedback } from './useTransferFeedback'
import { loadTerminalLayouts } from './terminal-layout'
import { preferredGroupTab } from './workspace-layout'
import { executorForHost } from '../shared/executor'
import { savedTerminal } from './terminal-state'

type Modal =
  | { type: 'project' }
  | { type: 'temporary'; draft?: TemporarySessionDraft }
  | { type: 'temporary-term'; draft: TemporarySessionDraft; project?: Database['projects'][number] }
  | { type: 'term'; newSession?: boolean }
  | { type: 'exec'; id?: string; hostId?: string }
  | { type: 'host'; id?: string }
  | { type: 'git-result'; title: string; body: ReactNode }
  | { type: 'confirm'; title: string; body: ReactNode; ok: string; run: () => void | Promise<void>; save?: () => void; cancel?: () => void; replacementId?: string; className?: string }

type GitState = GitPanel & { untracked: Record<string, boolean> }

function shellFor(host: Host | undefined, pref: ShellKind): ShellKind {
  if (host?.platform === 'linux') return pref === 'zsh' ? 'zsh' : 'bash'
  if (host?.id === 'local' && pref === 'bash') return 'bash'
  if (pref === 'cmd') return 'cmd'
  return 'pwsh'
}

export function App() {
  const language = useSyncExternalStore(subscribeLanguage, getLanguage)
  useLayoutEffect(() => { document.documentElement.lang = language }, [language])
  const [db, setDb] = useState<Database | null>(null)
  const [installed, setInstalled] = useState<Record<string, boolean>>({})
  const [route, setRoute] = useState<'work' | 'settings'>('work')
  const [section, setSection] = useState<SettingsSection>('general')
  const [projectId, setProjectId] = useState<string | null>(null)
  const projectIdRef = useRef(projectId)
  projectIdRef.current = projectId
  const [tabs, setTabs] = useState<Tab[]>([])
  const tabsRef = useRef(tabs)
  tabsRef.current = tabs
  const [workSessions, setWorkSessions] = useState<Record<string, WorkSession[]>>({})
  const sessionsRef = useRef(workSessions)
  const [selectedSessions, setSelectedSessions] = useState<Record<string, string>>({})
  const selectedSessionsRef = useRef(selectedSessions)
  const currentWorkspace = useCallback((id: string) => workspaceKey(id, selectedSessionsRef.current[id] || sessionsRef.current[id]?.[0]?.id), [])
  function putSessions(next: Record<string, WorkSession[]>) { sessionsRef.current = next; setWorkSessions(next) }
  function pickSession(project: string, id: string) {
    const next = { ...selectedSessionsRef.current, [project]: id }
    selectedSessionsRef.current = next; setSelectedSessions(next)
  }
  const [activeMap, setActiveMap] = useState<Record<string, string | undefined>>({})
  const activeMapRef = useRef(activeMap)
  activeMapRef.current = activeMap
  const lastTerminal = useRef<Record<string, string>>({})
  useEffect(() => {
    for (const tab of tabs) {
      if (tab.type !== 'term') continue
      const key = tabWorkspace(tab)
      if (activeMap[key] === tab.id) lastTerminal.current[key] = tab.id
    }
  }, [activeMap, tabs])
  const [menuId, setMenuId] = useState<string | null>(null)
  const [right, setRight] = useState(false)
  const [rightWidth, setRightWidth] = useState(() => Number(localStorage.getItem('awb:rightWidth')) || 296)
  const [sidebarWidth, setSidebarWidth] = useState(() => Math.max(180, Math.min(480, Number(localStorage.getItem('awb:sidebarWidth')) || (innerWidth <= 1180 ? 216 : 240))))
  const [temporaryBusy, setTemporaryBusy] = useState(false)
  const temporaryStarting = useRef(false)
  const [rmode, setRmode] = useState<RightPanelMode>('changes')
  const [diffModes, setDiffModes] = useState<Record<string, 'unified' | 'split'>>({})
  const [defaultDiffMode, setDefaultDiffMode] = useState<'unified' | 'split'>('unified')
  const [openDirs, setOpenDirs] = useState<Record<string, boolean>>({})
  const panelQueries = useRef<PanelQueries>({ names: {}, content: {}, options: {} })
  const [panelSearchFocus, setPanelSearchFocus] = useState({ mode: 'files' as 'files' | 'search', sequence: 0 })
  const [treeSelections, setTreeSelections] = useState<Record<string, TreeEntry[]>>({})
  const [copiedTreeProject, setCopiedTreeProject] = useState<string>()
  const treeScrollPositions = useRef<Record<string, number>>({})
  const openDirsRef = useRef(openDirs)
  openDirsRef.current = openDirs
  const [modal, setModal] = useState<Modal | null>(null)
  const [toasts, setToasts] = useState<{ id: string; text: string; bad?: boolean }[]>([])
  const [git, setGit] = useState<GitState | null>(null)
  const [tree, setTree] = useState<TreeNode[]>([])
  const [treeProjectId, setTreeProjectId] = useState<string | null>(null)
  const [treeChildren, setTreeChildren] = useState<Record<string, TreeNode[]>>({})
  const directoryRequests = useRef(new Set<string>())
  const [diffs, setDiffs] = useState<Record<string, FileDiff>>({})
  const [diffBaselines, setDiffBaselines] = useState<Record<string, DocumentDraft>>({})
  const [gitTick, setGitTick] = useState(0)
  const transfersChanged = useCallback(() => setGitTick((tick) => tick + 1), [])
  const { transferStates, dismissTransfer } = useTransferFeedback(transfersChanged)
  const booted = useRef(false)
  const restoring = useRef(false)
  const touring = useRef(false)
  const modalRef = useRef<Modal | null>(null)
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => modal?.type === 'confirm' ? modal.cancel : undefined, [modal])
  const settingsOpener = useRef<HTMLElement | null>(null)
  const settingsReturn = useRef<HTMLElement | null>(null)
  modalRef.current = modal

  function resizeRight(width: number) {
    const next = Math.max(220, Math.min(width, window.innerWidth - sidebarWidth - 320, 800))
    setRightWidth(next)
    localStorage.setItem('awb:rightWidth', String(next))
  }

  function resizeSidebar(width: number) {
    const next = Math.max(180, Math.min(480, width, innerWidth - (right ? rightWidth : 0) - 320))
    setSidebarWidth(next)
    localStorage.setItem('awb:sidebarWidth', String(next))
  }

  useEffect(() => {
    const onResize = () => setRightWidth((width) => Math.max(220, Math.min(width, window.innerWidth - sidebarWidth - 320, 800)))
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [sidebarWidth])

  async function toggleDirectory(rel: string) {
    if (!project) return
    const key = `${panelProject!.id}:${rel}`
    const open = !openDirs[key]
    setOpenDirs((map) => ({ ...map, [key]: open }))
    if (!open || directoryRequests.current.has(key)) return
    directoryRequests.current.add(key)
    try {
      const nodes = await window.awb.gitTree(panelProject!.id, rel)
      setTreeChildren((map) => ({ ...map, [key]: nodes }))
    } catch (error) {
      setOpenDirs((map) => ({ ...map, [key]: false }))
      toast(error instanceof Error ? error.message : t("无法读取目录"), true)
    } finally { directoryRequests.current.delete(key) }
  }

  async function revealFile(projectId: string, rel: string) {
    const segments = rel.split('/')
    segments.pop()
    const dirs = segments.map((_, index) => segments.slice(0, index + 1).join('/'))
    const listings = await Promise.all(dirs.map(async (dir) => [dir, await window.awb.gitTree(projectId, dir)] as const))
    if (projectIdRef.current !== projectId && panelTarget.current !== projectId) return false
    setTreeChildren((current) => {
      const next = { ...current }
      for (const [dir, nodes] of listings) next[`${projectId}:${dir}`] = nodes
      return next
    })
    setOpenDirs((current) => {
      const next = { ...current }
      for (const dir of dirs) next[`${projectId}:${dir}`] = true
      return next
    })
    return true
  }

  const toast = useCallback((text: string, bad = false) => {
    const id = uid('z')
    if (toastTimer.current) clearTimeout(toastTimer.current)
    setToasts([{ id, text, bad }])
    toastTimer.current = setTimeout(() => {
      setToasts((list) => list.filter((item) => item.id !== id))
      toastTimer.current = null
    }, 2000)
  }, [])

  useEffect(() => {
    void window.awb.getState().then((state) => {
      setLanguage(state.db.settings.language)
      setDb(state.db)
      putSessions(state.db.workSessions || {})
      selectedSessionsRef.current = state.db.activeSession || {}
      setSelectedSessions(selectedSessionsRef.current)
      setInstalled(state.installed)
    })
  }, [])

  useEffect(() => {
    if (!db) return
    document.documentElement.dataset.theme = workbenchTheme(db.settings.theme).mode
    document.documentElement.dataset.palette = db.settings.theme
    document.documentElement.dataset.density = db.settings.density || 'comfortable'
    for (const [key, value] of Object.entries(themeVariables(db.settings.theme))) document.documentElement.style.setProperty(key, value)
    document.documentElement.style.setProperty('--fs', `${db.settings.fontSize}px`)
    document.documentElement.style.setProperty('--mono', codeFont(db.settings.fontFamily))
    document.documentElement.style.setProperty('--ui', uiFont(db.settings.uiFontFamily))
    document.documentElement.style.setProperty('--ui-size', `${db.settings.uiFontSize || 13}px`)
    document.documentElement.style.setProperty('--editor-size', `${db.settings.editorFontSize || 14}px`)
    setTerminalHistoryEnabled(db.settings.restore !== false)
  }, [db])

  useEffect(() => {
    if (projectId) localStorage.setItem('awb:lastProject', projectId)
  }, [projectId])

  useEffect(() => {
    const layout = db?.settings.layout || 'focus'
    setRight(layout !== 'focus')
    if (layout === 'review') { setRightWidth(360); setDefaultDiffMode(window.innerWidth >= 1180 ? 'split' : 'unified') }
    else if (layout === 'balanced') { setRightWidth(Number(localStorage.getItem('awb:rightWidth')) || 296); setDefaultDiffMode('unified') }
  }, [db?.settings.layout])

  useEffect(() => {
    if (!menuId) return
    const close = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null
      if (target?.closest('.menu-surface, .more')) return
      setMenuId(null)
    }
    window.addEventListener('mousedown', close)
    return () => window.removeEventListener('mousedown', close)
  }, [menuId])

  const project = db?.projects.find((item) => item.id === projectId) || null
  const host = db?.hosts.find((item) => item.id === project?.host) || db?.hosts[0]
  const theme: ThemeName = db?.settings.theme || 'light'
  const sessionId = project ? selectedSessions[project.id] || workSessions[project.id]?.[0]?.id : undefined
  const scope = project ? workspaceKey(project.id, sessionId) : ''
  const sessionTabs = tabs.filter((tab) => tabWorkspace(tab) === scope)
  const active = sessionTabs.find((tab) => tab.id === activeMap[scope]) ?? sessionTabs[0]
  const panelTerminal = active?.type === 'term' ? active : sessionTabs.find((tab): tab is TermTab => tab.type === 'term' && tab.id === lastTerminal.current[scope]) || sessionTabs.find((tab): tab is TermTab => tab.type === 'term')
  const terminalContext = panelTerminal?.context
  const panelProject = project && terminalContext ? { ...project, id: terminalContext.id, path: terminalContext.cwd, branch: '' } : project
  const panelTarget = useRef(panelProject?.id)
  panelTarget.current = panelProject?.id
  const agents: AgentInfo[] = db
    ? [...PRESETS.map((item) => resolveAgent(item.id, db.custom, installed)), ...db.custom.map((item) => resolveAgent(item.id, db.custom, installed)), SHELL_AGENT]
    : []

  const persist = useCallback((next: Tab[], activeIds?: Record<string, string | undefined>, projectId?: string) => {
    if (!db) return
    const map = activeIds ?? activeMapRef.current
    for (const id of projectId ? [projectId] : db.projects.map((item) => item.id)) {
      const terms = next
        .filter((tab): tab is TermTab => tab.type === 'term' && tab.projectId === id)
        .map(savedTerminal)
      const groups = (sessionsRef.current[id] || []).map((session) => {
        const key = workspaceKey(id, session.id)
        const mine = terms.filter((term) => term.sessionId === session.id)
        const activeTab = [map[key], lastTerminal.current[key], session.activeTab].find((id) => mine.some((term) => term.id === id))
        return { ...session, activeTab: activeTab || mine[0]?.id }
      })
      const key = currentWorkspace(id)
      const activeId = groups.find((session) => workspaceKey(id, session.id) === key)?.activeTab ?? null
      sessionsRef.current = { ...sessionsRef.current, [id]: groups }
      void window.awb.saveSessions(id, terms, activeId, groups, selectedSessionsRef.current[id]).catch((error) => toast(String(error), true))
    }
  }, [currentWorkspace, db, toast])

  useEffect(() => {
    if (!db) return
    if (tabs.some((tab) => tab.type === 'term' && tab.agentSessionId)) persist(tabs)
  }, [db, persist, tabs])

  useEffect(bindTerminalHistorySnapshots, [])

  const openTerm = useCallback(async (target: NonNullable<typeof project>, kind: string, shell: ShellKind, activate = true, existingId?: string, existingName?: string, targetSession?: string, restoreHistory = false, existingAgentSessionId?: string, sleeping = false) => {
    const id = existingId || uid('t')
    const groupId = targetSession || selectedSessionsRef.current[target.id] || sessionsRef.current[target.id]?.[0]?.id || legacySessionId(target.id)
    const key = workspaceKey(target.id, groupId)
    if (!sessionsRef.current[target.id]?.some((session) => session.id === groupId)) {
      const next = { ...sessionsRef.current, [target.id]: [...(sessionsRef.current[target.id] || []), { id: groupId, name: target.temporary ? target.name : t("会话一") }] }
      sessionsRef.current = next; setWorkSessions(next)
    }
    if (activate) {
      const next = { ...selectedSessionsRef.current, [target.id]: groupId }
      selectedSessionsRef.current = next; setSelectedSessions(next)
    }
    openTerminalRecord(id)
    const tab: TermTab = {
      id,
      type: 'term',
      projectId: target.id,
      sessionId: groupId,
      kind,
      shell,
      state: kind === 'shell' ? 'idle' : 'running',
      startedAt: kind === 'shell' ? null : Date.now(),
      exitCode: null,
      inputReady: true,
      name: existingName,
      hasRun: kind !== 'shell',
      agentKind: kind === 'shell' ? null : kind,
      sleeping,
      agentSessionId: existingAgentSessionId
    }
    setTabs((list) => (list.some((item) => item.id === id) ? list : [...list, tab]))
    if (activate) setActiveMap((map) => ({ ...map, [key]: id }))
    if (activate) lastTerminal.current[key] = id
    try {
      if (sleeping) {
        const history = await window.awb.terminalHistory(id)
        if (isClosingTerminal(id)) return null
        if (history) writeTerm(id, history.replace(/\r?\n/g, '\r\n').trimEnd() + '\r\n')
        writeNotice(id, db?.settings.theme || 'light', 'faint', t("Agent 已休眠，按 Enter 重新连接并继续原对话"))
        return id
      }
      if (restoreHistory && existingId) {
        await prepareTerminalHistory(id)
        if (isClosingTerminal(id)) return null
      }
      const info = await window.awb.ptyCreate({ id, projectId: target.id, kind, shell, agentSessionId: existingAgentSessionId })
      scheduleTerminalHistoryReplay(id)
      syncTermSize(id)
      setTabs((list) => {
        const next = list.map((item) =>
          item.id === id && item.type === 'term'
            ? { ...item, sleeping: false, waking: false, shell: info.shell, state: info.state as TermTab['state'], startedAt: info.startedAt, exitCode: info.exitCode, inputReady: info.inputReady, disconnected: info.disconnected, context: info.context, agentKind: info.agentKind, agentSessionId: info.agentSessionId ?? item.agentSessionId }
            : item
        )
        persist(next, undefined, target.id)
        return next
      })
      return id
    } catch (err) {
      if (isClosingTerminal(id)) return null
      if (existingId) {
        const message = err instanceof Error ? err.message : t("无法启动终端")
        void replayTerminalHistory(id)
        writeNotice(id, db?.settings.theme || 'light', 'red', t("[无法恢复会话：{{0}}。右键终端可选择重新连接。]", message))
        if (target.host !== 'local') writeNotice(id, db?.settings.theme || 'light', 'faint', t("按 Enter 重新连接"))
        setTabs((list) => list.map((item) => item.id === id && item.type === 'term' ? { ...item, waking: false, state: item.sleeping ? 'running' : 'failed', startedAt: null, exitCode: null, inputReady: false, disconnected: target.host !== 'local' } : item))
        toast(t("会话 {{0}} 未能恢复：{{1}}", existingName || id, message), true)
        return null
      }
      setTabs((list) => {
        const next = list.filter((item) => item.id !== id)
        const mine = next.filter((item) => tabWorkspace(item) === key)
        const current = activeMapRef.current[key]
        const keep = current !== id && mine.some((item) => item.id === current) ? current : mine[0]?.id
        const activeIds = { ...activeMapRef.current, [key]: keep }
        setActiveMap(activeIds)
        persist(next, activeIds, target.id)
        return next
      })
      toast(err instanceof Error ? err.message : t("无法启动终端"), true)
      return null
    }
  }, [db?.settings.theme, persist, toast])

  const reconnecting = useRef(new Set<string>())
  async function reconnectTerminal(id: string) {
    const term = tabs.find((tab): tab is TermTab => tab.id === id && tab.type === 'term')
    const target = db?.projects.find((item) => item.id === term?.projectId)
    if (!term || !target || isClosingTerminal(id) || reconnecting.current.has(id)) return
    if (!term.sleeping && !term.disconnected && term.state !== 'failed') return
    reconnecting.current.add(id)
    try {
      if (term.sleeping) setTabs(list => list.map(tab => tab.type === 'term' && tab.id === id ? { ...tab, waking: true } : tab))
      if (term.disconnected || term.sleeping) {
        await resetDisconnectedTerminal(id)
        if (isClosingTerminal(id)) return
        writeNotice(id, theme, 'faint', t("正在重新连接…"))
      }
      const result = await openTerm(target, term.kind, term.shell, false, term.id, term.name, sessionOf(term), false, term.agentSessionId)
      if (!result && term.sleeping && !isClosingTerminal(id)) writeNotice(id, theme, 'faint', t("按 Enter 重试"))
    } finally { reconnecting.current.delete(id) }
  }

  useEffect(() => {
    if (!db || touring.current) return
    touring.current = true
    void window.awb.meta().then((meta) => {
      if (!meta.capture) return
      void import('./tour').then((mod) => mod.runTour())
    })
  }, [db])

  useEffect(() => {
    if (!db || booted.current) return
    booted.current = true
    const last = localStorage.getItem('awb:lastProject')
    const first = db.projects.find((item) => item.id === last)?.id ?? db.projects[0]?.id ?? null
    setProjectId(first)
    if (!db.settings.restore) return
    restoring.current = true
    const seeded: Record<string, string | undefined> = {}
    const pending: Promise<unknown>[] = []
    for (const item of db.projects) {
      const saved = db.sessions[item.id] || []
      if (!saved.length) continue
      for (const session of sessionsRef.current[item.id] || []) {
        const mine = saved.filter((term) => sessionOf({ ...term, projectId: item.id }) === session.id)
        const wanted = session.activeTab
        const key = workspaceKey(item.id, session.id)
        seeded[key] = mine.find((term) => term.id === wanted)?.id || mine[0]?.id
        if (seeded[key]) lastTerminal.current[key] = seeded[key]
      }
      for (const term of saved) pending.push(openTerm(item, term.kind, term.shell, false, term.id, term.name, term.sessionId, true, term.agentSessionId, !!term.sleepKey))
    }
    activeMapRef.current = seeded
    setActiveMap(seeded)
    void Promise.allSettled(pending).then(() => { restoring.current = false; setTabs((list) => [...list]) })
  }, [db, openTerm])

  useEffect(() => {
    if (restoring.current) return
    setActiveMap((map) => {
      const next: typeof map = {}
      for (const tab of tabs) {
        const key = tabWorkspace(tab)
        if (!next[key] || map[key] === tab.id) next[key] = tab.id
      }
      return Object.keys(next).length === Object.keys(map).length && Object.entries(next).every(([key, id]) => map[key] === id) ? map : next
    })
  }, [tabs])

  useEffect(() => {
    return window.awb.onPty((event) => {
      if (isClosingTerminal(event.id)) return
      if (event.type === 'sleep') {
        const mode = (document.documentElement.dataset.theme || 'light') as ThemeName
        if (event.error) { writeNotice(event.id, mode, 'red', event.error); return }
        setTabs(list => list.map(tab => tab.id === event.id && tab.type === 'term'
          ? { ...tab, sleeping: true, inputReady: false, startedAt: null } : tab))
        void resetDisconnectedTerminal(event.id).then(() => {
          if (!isClosingTerminal(event.id)) writeNotice(event.id, mode, 'faint', t("Agent 已休眠，按 Enter 重新连接并继续原对话"))
        })
        return
      }
      if (event.type === 'data') {
        writeTerm(event.id, event.data)
        return
      }
      queueSnapshot(event.id)
      setTabs((list) =>
        list.map((tab) =>
          tab.id === event.id && tab.type === 'term' && !tab.sleeping
            ? { ...tab, context: event.context === undefined ? tab.context : event.context, disconnected: event.disconnected, hasRun: tab.hasRun || event.state === 'running', state: event.state, exitCode: event.exitCode, startedAt: event.startedAt, inputReady: event.inputReady, agentKind: event.agentKind, agentSessionId: event.agentSessionId ?? tab.agentSessionId }
            : tab
        )
      )
      if (!event.announce && !event.disconnected) return
      const mode = (document.documentElement.dataset.theme || 'light') as ThemeName
      if (event.reason === 'kill') writeNotice(event.id, mode, 'red', t("[进程已被强制结束]"))
      if (event.announce) writeNotice(event.id, mode, 'faint', t("[进程已退出，退出码 {{0}}]", event.exitCode ?? 0))
      if (event.disconnected) writeNotice(event.id, mode, 'faint', t("按 Enter 重新连接"))
    })
  }, [])

  useEffect(() => {
    const project = panelProject
    if (!project || route !== 'work' || !right) return
    let stop = false
    let loading = false
    const load = () => {
      if (loading || stop) return
      loading = true
      void window.awb
        .gitStatus(project.id)
        .then((panel) => {
          if (!stop) setGit(panel)
        })
        .catch(() => { if (!stop) setGit({ isRepo: false, branch: '', files: [], untracked: {}, errors: [t("{{0}}：无法读取 Git 状态", project.name)] }) })
        .finally(() => { loading = false })
      if (rmode === 'files') {
        void window.awb
          .gitTree(project.id)
          .then((nodes) => {
            if (!stop) { setTree(nodes); setTreeProjectId(project.id) }
          })
          .catch(() => undefined)
        for (const [key, open] of Object.entries(openDirsRef.current)) {
          if (!open || !key.startsWith(`${project.id}:`) || directoryRequests.current.has(key)) continue
          directoryRequests.current.add(key)
          void window.awb.gitTree(project.id, key.slice(project.id.length + 1)).then((nodes) => {
            if (!stop) setTreeChildren((map) => ({ ...map, [key]: nodes }))
          }).catch(() => undefined).finally(() => directoryRequests.current.delete(key))
        }
      }
    }
    load()
    const timer = setInterval(load, rmode === 'files' ? 4000 : 2000)
    return () => {
      stop = true
      clearInterval(timer)
    }
  }, [panelProject?.id, route, right, rmode, gitTick])

  useEffect(() => {
    setGit(null)
    setTree([])
    setTreeProjectId(null)
  }, [projectId, panelProject?.id])

  const openDiffPaths = JSON.stringify(tabs.filter((tab): tab is DiffTab => tab.projectId === projectId && tab.type === 'diff').map((tab) => ({ path: tab.path, target: fileTarget(tab), untracked: tab.untracked })))
  const untrackedPaths = JSON.stringify(git?.untracked || {})
  useEffect(() => {
    if (!projectId) return
    let stop = false
    const untracked: Record<string, boolean> = JSON.parse(untrackedPaths)
    for (const { path, target, untracked: prior } of JSON.parse(openDiffPaths) as { path: string; target: string; untracked?: boolean }[]) void window.awb.gitDiff(target, path, target === panelProject?.id ? !!untracked[path] : !!prior).then((file) => {
      if (!stop) setDiffs((current) => ({ ...current, [documentKey(target, path)]: file }))
    }).catch((err) => { if (!stop) toast(err instanceof Error ? err.message : t("无法读取差异"), true) })
    return () => {
      stop = true
    }
  }, [projectId, panelProject?.id, openDiffPaths, untrackedPaths, gitTick])

  const openDocuments = useMemo(() => tabs.flatMap((tab) => {
    if (tab.type === 'term') return []
    const target = fileTarget(tab)
    return [{ target, path: tab.path, load: tab.projectId === projectId && target !== SNIPPET_DOCUMENT_TARGET, compare: tab.type === 'diff' }]
  }), [tabs, projectId])
  const activeFileTarget = active && active.type !== 'term' ? fileTarget(active) : undefined
  const {
    documents, getDocuments, updateDocuments, putDocument, openSnippet: loadSnippet,
    edit, undo, compose, saveDocument, refreshDocument, isSaving, cancelAutosave,
    isReplacing, isPathLocked, withPathMutation, withPathMutations, relocate,
  } = useDocumentLifecycle({
    openDocuments,
    activeDocument: route === 'work' && active && active.type !== 'term' && activeFileTarget
      ? { id: active.id, target: activeFileTarget, path: active.path, poll: activeFileTarget === project?.id && project?.host === 'local' }
      : undefined,
    pauseAutosave: modal?.type === 'confirm',
    snippets: db?.terminalLibrary,
    updateSnippets,
    canConfirmReplacement: () => !modalRef.current && !document.querySelector('dialog[open]'),
    onConfirmReplacement: (event, dirty, answer) => {
      setModal({
        type: 'confirm', replacementId: event.id, title: t("覆盖未保存的文件？"), ok: t("放弃草稿并覆盖"),
        body: <>{event.directory ? t("替换目录") : t("文件")} <span className="mono">{event.path}</span> {t(" 会影响 ")}{dirty.length} {t(" 个未保存的文件。")}{dirty.map((doc) => <span className="mono" style={{ display: 'block' }} key={documentKey(doc.projectId, doc.path)}>{doc.path}</span>)}{t("覆盖成功后将读取新内容，撤销历史仍会保留。")}</>,
        run: () => { setModal(null); answer(true) },
        cancel: () => answer(false),
      })
    },
    onReplacementFinished: (event, targets) => {
      setModal((current) => current?.type === 'confirm' && current.replacementId === event.id ? null : current)
      if (event.success && event.directory) setTreeChildren((map) => Object.fromEntries(Object.entries(map).filter(([key]) =>
        !targets.some((target) => key === `${target.projectId}:${target.path}` || key.startsWith(`${target.projectId}:${target.path}${target.path ? '/' : ''}`)))))
    },
    onFilesChanged: () => setGitTick((tick) => tick + 1),
    toast,
  })

  function documentTab(id: string) {
    return tabs.find((tab): tab is FileTab | DiffTab => tab.id === id && tab.type !== 'term')
  }

  function editFile(id: string, draft: string, separateHistory = false) {
    const tab = documentTab(id)
    if (tab) edit(fileTarget(tab), tab.path, draft, separateHistory)
  }

  function historyFile(id: string, redo: boolean) {
    const tab = documentTab(id)
    if (tab) undo(fileTarget(tab), tab.path, redo)
  }

  function composeFile(id: string, composing: boolean) {
    const tab = documentTab(id)
    if (tab) compose(fileTarget(tab), tab.path, composing)
  }

  function saveFile(tab: FileTab | DiffTab) {
    return saveDocument(fileTarget(tab), tab.path)
  }

  async function updateSnippets(change: TerminalLibraryChange) {
    const removed = change.action === 'delete' ? terminalLibraryDescendants(terminalLibraryChildren(db?.terminalLibrary ?? []), change.id) : new Set<string>()
    if (change.action === 'delete') removed.add(change.id)
    for (const id of removed) {
      const doc = getDocuments()[documentKey(SNIPPET_DOCUMENT_TARGET, id)]
      if (doc && (isDirty(doc) || doc.composing || doc.saving)) throw new Error(t("请先保存或放弃常用文本的更改"))
    }
    const entries = await window.awb.updateTerminalLibrary(change)
    setDb((current) => current ? { ...current, terminalLibrary: entries } : current)
    if (change.action === 'rename') {
      const name = entries.find((entry) => entry.id === change.id)?.name
      setTabs((list) => list.map((tab) => tab.type === 'file' && tab.targetId === SNIPPET_DOCUMENT_TARGET && tab.path === change.id ? { ...tab, name } : tab))
    }
    if (removed.size) {
      const next = { ...getDocuments() }
      for (const id of removed) delete next[documentKey(SNIPPET_DOCUMENT_TARGET, id)]
      updateDocuments(() => next)
      setTabs((list) => list.filter((tab) => tab.type !== 'file' || tab.targetId !== SNIPPET_DOCUMENT_TARGET || !removed.has(tab.path)))
    }
    return entries
  }

  async function previewHtml(id: string) {
    const tab = tabs.find((item): item is FileTab => item.id === id && item.type === 'file')
    if (!tab) return
    const doc = getDocuments()[documentKey(fileTarget(tab), tab.path)]
    if (doc && isDirty(doc) && !await saveFile(tab)) return
    try { await window.awb.openHtmlPreview(fileTarget(tab), tab.path) } catch (error) { toast(String(error), true) }
  }

  function reloadPath(target: string, path: string) {
    const doc = getDocuments()[documentKey(target, path)]
    if (!doc) { openFile(path, undefined, undefined, target); return }
    if (doc.saving || doc.composing) { toast(t("文件操作正在进行"), true); return }
    const reload = () => { setModal(null); void refreshDocument(target, path, true) }
    if (isDirty(doc)) setModal({ type: 'confirm', title: t("重新读取文件？"), body: t("这会放弃此文件尚未保存的更改。"), ok: t("放弃并重新读取"), run: reload })
    else reload()
  }

  function reloadFile(id: string) {
    const tab = tabs.find((item) => item.id === id)
    if (tab && tab.type !== 'term') reloadPath(fileTarget(tab), tab.path)
  }

  async function closeTab(id: string) {
    const tab = tabs.find((item) => item.id === id)
    if (!tab || isClosingTerminal(id)) return
    if (tab.type === 'term') {
      try {
        await closeWorkspaceTerminals([id])
      } catch (error) {
        toast(error instanceof Error ? error.message : t("无法关闭终端"), true)
        return
      }
    }
    removeTabs(new Set([id]))
  }

  function closingDocuments(removed: ReadonlySet<string>) {
    const documents = new Map<string, FileTab | DiffTab>()
    for (const tab of tabsRef.current) {
      if (tab.type !== 'term' && removed.has(tab.id)) documents.set(documentKey(fileTarget(tab), tab.path), tab)
    }
    for (const tab of tabsRef.current) {
      if (tab.type !== 'term' && !removed.has(tab.id)) documents.delete(documentKey(fileTarget(tab), tab.path))
    }
    return documents
  }

  function removeTabs(removed: ReadonlySet<string>) {
    const current = tabsRef.current
    const closed = current.filter((tab) => removed.has(tab.id))
    const remainingDiffs = new Set(current.flatMap((tab) => tab.type === 'diff' && !removed.has(tab.id) ? [documentKey(fileTarget(tab), tab.path)] : []))
    const closedDiffs = closed.filter((tab): tab is DiffTab => tab.type === 'diff')
    const diffKeys = new Set(closedDiffs.map((tab) => documentKey(fileTarget(tab), tab.path)).filter((key) => !remainingDiffs.has(key)))
    const documents = closingDocuments(removed)
    if (documents.size) {
      for (const key of documents.keys()) cancelAutosave(key)
      updateDocuments((map) => Object.fromEntries(Object.entries(map).filter(([key]) => !documents.has(key))))
    }
    if (closedDiffs.length) {
      setDiffModes((map) => Object.fromEntries(Object.entries(map).filter(([id]) => !removed.has(id))))
      setDiffBaselines((map) => Object.fromEntries(Object.entries(map).filter(([key]) => !diffKeys.has(key))))
      setDiffs((map) => Object.fromEntries(Object.entries(map).filter(([key]) => !diffKeys.has(key))))
    }
    setTabs((list) => {
      const next = list.filter((item) => !removed.has(item.id))
      const activeIds = { ...activeMapRef.current }
      const layouts = loadTerminalLayouts()
      for (const key of new Set(closed.map(tabWorkspace))) {
        const mine = next.filter((item) => tabWorkspace(item) === key).map((item) => item.id)
        const preferred = activeIds[key]
        activeIds[key] = preferred && mine.includes(preferred) ? preferred : preferredGroupTab(layouts[key], mine, preferred) ?? mine[0]
      }
      activeMapRef.current = activeIds
      setActiveMap(activeIds)
      persist(next, activeIds)
      return next
    })
  }

  function requestCloseAll(owner: string, terminals: boolean) {
    if (modalRef.current || document.querySelector('dialog[open]') || !project || projectIdRef.current !== project.id || currentWorkspace(project.id) !== owner) return
    const matching = tabsRef.current.filter((tab) => tabWorkspace(tab) === owner && (tab.type === 'term') === terminals)
    if (!matching.length || matching.some((tab) => isClosingTerminal(tab.id))) return
    const ids = new Set(matching.map((tab) => tab.id))
    const busy = () => [...closingDocuments(ids).keys()].some((key) => isSaving(key) || getDocuments()[key]?.composing || getDocuments()[key]?.replacing)
    if (!terminals && busy()) { toast(t("文件操作正在进行"), true); return }
    const dirty = [...closingDocuments(ids).keys()].filter((key) => getDocuments()[key] && isDirty(getDocuments()[key])).length
    const title = terminals ? t("关闭所有终端") : t("关闭所有文件")
    setModal({
      type: 'confirm', title, ok: dirty ? t("放弃并关闭") : title,
      body: <>{terminals ? t("将结束当前会话的 {{0}} 个终端。", ids.size) : t("将关闭当前会话的 {{0}} 个文件标签。", ids.size)}
        {dirty ? <span className="git-confirm-path">{t("确认后将放弃 {{0}} 个文件的未保存更改。", dirty)}</span> : null}</>,
      run: async () => {
        if (terminals) {
          try { await closeWorkspaceTerminals([...ids]) }
          catch (error) { toast(error instanceof Error ? error.message : t("无法关闭终端"), true); return }
        } else if (busy()) { toast(t("文件操作正在进行"), true); return }
        removeTabs(ids)
        setModal(null)
      }
    })
  }

  function requestClose(id: string, requireConfirm = false) {
    if (modalRef.current || document.querySelector('dialog[open]') || isClosingTerminal(id)) return
    const tab = tabs.find((item) => item.id === id)
    if (!tab || !db) return
    if (tab.type !== 'term') {
      const doc = getDocuments()[documentKey(fileTarget(tab), tab.path)]
      if (doc?.saving) { toast(t("文件正在保存，请稍候")); return }
      const shared = tabs.some((item) => item.id !== id && item.type !== 'term' && fileTarget(item) === fileTarget(tab) && item.path === tab.path)
      if (doc && isDirty(doc) && !shared) {
        const name = tab.type === 'file' ? tab.name ?? tab.path : tab.path
        setModal({ type: 'confirm', title: t("文件尚未保存"), body: t("{{0}} 有未保存的更改。", name), ok: t("放弃并关闭"),
          run: () => { setModal(null); void closeTab(id) },
          save: () => { void saveFile(tab).then((saved) => { if (saved) { setModal(null); void closeTab(id) } }) }
        })
        return
      }
    }
    if (tab.type !== 'term' || (!requireConfirm && tab.kind === 'shell' && (tab.state !== 'running' || !db.settings.confirmKill))) {
      void closeTab(id)
      return
    }
    const agent = resolveAgent(tab.kind, db.custom, installed)
    const procName = tab.kind === 'shell' ? shellLabel(tab.shell) : agent.name
    const procCmd = cmdline(agent) || shellLabel(tab.shell)
    setModal({
      type: 'confirm',
      title: t("关闭标签？"),
      ok: t("结束并关闭"),
      body: (
        <>
          {t("关闭标签会结束正在运行的 ")}<b>{procName}</b>{t('（')}<span className="mono">{procCmd}</span>{t("）。未保存的会话会丢失，已写入磁盘的文件不受影响。")}</>
      ),
      run: () => {
        setModal(null)
        void closeTab(id)
      }
    })
  }

  function selectProject(id: string) {
    setProjectId(id)
    setRoute('work')
    setModal(null)
    setMenuId(null)
  }

  function selectTab(id: string) {
    const tab = tabs.find((item) => item.id === id)
    if (!tab) return
    if (tab.type === 'term') pickSession(tab.projectId, sessionOf(tab))
    const activeIds = { ...activeMapRef.current, [tabWorkspace(tab)]: id }
    activeMapRef.current = activeIds
    setProjectId(tab.projectId); setRoute('work'); setActiveMap(activeIds)
    if (tab.type === 'term') persist(tabs, activeIds)
  }

  function selectSession(project: string, id: string) {
    pickSession(project, id)
    setProjectId(project); setRoute('work'); setMenuId(null)
    persist(tabs)
  }

  async function renameSession(project: string, id: string, name: string) {
    const existing = sessionsRef.current[project] || [{ id, name }]
    const groups = existing.map((item) => item.id === id ? { ...item, name } : item)
    const terms = tabs.filter((tab): tab is TermTab => tab.type === 'term' && tab.projectId === project).map(savedTerminal)
    await window.awb.saveSessions(project, terms, lastTerminal.current[currentWorkspace(project)], groups, selectedSessionsRef.current[project])
    putSessions({ ...sessionsRef.current, [project]: groups })
  }

  function removeSession(project: string, id: string) {
    const group = sessionsRef.current[project]?.find((item) => item.id === id)
    if (!group) return
    const key = workspaceKey(project, id)
    const terms = tabs.filter((tab): tab is TermTab => tab.type === 'term' && tabWorkspace(tab) === key)
    const remaining = tabs.filter((tab) => tabWorkspace(tab) !== key)
    const retained = new Set(remaining.flatMap((tab) => tab.type === 'term' ? [] : [documentKey(fileTarget(tab), tab.path)]))
    const discarded = new Set(tabs.flatMap((tab) => tab.type === 'term' || tabWorkspace(tab) !== key ? [] : [documentKey(fileTarget(tab), tab.path)]).filter((doc) => !retained.has(doc)))
    const hasPendingSave = () => [...discarded].some((doc) => getDocuments()[doc]?.saving || isSaving(doc))
    const dirty = [...discarded].filter((doc) => getDocuments()[doc] && isDirty(getDocuments()[doc])).length
    setModal({ type: 'confirm', title: t("删除会话？"), body: <>{t("删除 {{0}} 将关闭其中的 {{1}} 个终端，项目文件会保留。", group.name, terms.length)}{dirty ? <p>{t("其中有 {{0}} 个未保存的文件，删除后这些草稿将被放弃。", dirty)}</p> : null}</>, ok: t("删除会话"), run: async () => {
      if (hasPendingSave()) { toast(t("文件正在保存，请稍候")); return }
      try { await closeWorkspaceTerminals(terms.map((term) => term.id)) }
      catch (error) { toast(String(error), true); return }
      const groups = (sessionsRef.current[project] || []).filter((item) => item.id !== id)
      putSessions({ ...sessionsRef.current, [project]: groups })
      if (selectedSessionsRef.current[project] === id) pickSession(project, groups[0]?.id || '')
      const retainDocuments = <T,>(map: Record<string, T>) => Object.fromEntries(Object.entries(map).filter(([doc]) => !discarded.has(doc)))
      updateDocuments(retainDocuments)
      setDiffs(retainDocuments)
      setDiffBaselines(retainDocuments)
      setTabs((list) => {
        const next = list.filter((tab) => tabWorkspace(tab) !== key)
        persist(next)
        return next
      })
      setModal(null)
    } })
  }

  async function createTerminal(kind: string, shell: ShellKind, newSession = false) {
    if (!project) return
    let groupId = sessionId
    const created = newSession || !groupId
    if (created) {
      groupId = sessionId ? uid('s') : legacySessionId(project.id)
      const groups = sessionsRef.current[project.id] || []
      let number = groups.length + 1
      while (groups.some((group) => group.name === `会话 ${number}`)) number++
      putSessions({ ...sessionsRef.current, [project.id]: [...groups, { id: groupId, name: t("会话 {{0}}", number) }] })
    }
    const result = await openTerm(project, kind, shell, true, undefined, undefined, groupId)
    if (result) setModal(null)
    else {
      if (created) {
        putSessions({ ...sessionsRef.current, [project.id]: (sessionsRef.current[project.id] || []).filter((group) => group.id !== groupId) })
        pickSession(project.id, sessionId || '')
        setTabs((list) => { persist(list); return [...list] })
      }
      throw new Error(t("终端启动失败，请检查项目目录、环境连接与执行器配置后重试。"))
    }
  }

  async function createTemporary(kind: string, shell: ShellKind) {
    if (modal?.type !== 'temporary-term') return
    let target = modal.project
    if (!target) {
      const { root, hostId, directoryName } = modal.draft
      const result = await window.awb.createTemporarySession(root, hostId, directoryName)
      setDb(result.database)
      target = result.database.projects.find((item) => item.id === result.projectId)!
      setModal({ ...modal, project: target })
    }
    setProjectId(target.id); setRoute('work')
    if (!await openTerm(target, kind, shell, true)) throw new Error(t("临时终端启动失败，请重试"))
    setModal(null)
  }

  async function newTemporary() {
    if (temporaryStarting.current) return
    temporaryStarting.current = true; setTemporaryBusy(true)
    try {
      setModal({ type: 'temporary' })
    } catch (error) { toast(String(error), true) }
    finally { temporaryStarting.current = false; setTemporaryBusy(false) }
  }

  async function renameProject(id: string, name: string) {
    if (!db) return
    const projects = db.projects.map((item) => item.id === id ? { ...item, name } : item)
    setDb(await window.awb.saveProjects(projects))
  }

  async function togglePin(id: string) {
    if (!db) return
    const target = db.projects.find((item) => item.id === id)
    if (!target) return
    const projects = db.projects.map((item) => item.id === id ? { ...item, pinned: !item.pinned } : item)
    setDb(await window.awb.saveProjects(projects))
    toast(target.pinned ? t("已取消置顶 {{0}}", target.name) : t("已置顶 {{0}}", target.name))
  }

  async function renameTerm(id: string, name: string) {
    const tab = tabs.find((item) => item.id === id && item.type === 'term')
    if (!tab) return
    const terms = tabs.filter((item): item is TermTab => item.type === 'term' && item.projectId === tab.projectId).map((item) => ({ ...savedTerminal(item), name: item.id === id ? name : item.name }))
    await window.awb.saveSessions(tab.projectId, terms, lastTerminal.current[currentWorkspace(tab.projectId)], sessionsRef.current[tab.projectId], selectedSessionsRef.current[tab.projectId])
    setTabs((list) => list.map((item) => item.id === id ? { ...item, name } : item))
  }

  function askRevert(id: string) {
    const tab = tabs.find((item): item is DiffTab => item.id === id && item.type === 'diff')
    if (!tab) return
    const target = fileTarget(tab)
    const untracked = target === panelProject?.id && git ? !!git.untracked[tab.path] : !!tab.untracked
    askRevertChanges(target, [tab.path], { [tab.path]: untracked })
  }

  function askRevertChanges(target: string, paths: string[], flags = git?.untracked) {
    if (!project || !paths.length || modalRef.current) return
    const ownerScope = scope
    const entries = paths.map((path) => ({ path, key: documentKey(target, path), untracked: !!flags?.[path] }))
    const locked = () => entries.some(({ path, key }) => isSaving(key) || getDocuments()[key]?.composing ||
      isPathLocked(target, path))
    if (locked()) { toast(t("文件操作正在进行"), true); return }
    const dirty = entries.filter(({ key }) => { const doc = getDocuments()[key]; return doc && isDirty(doc) }).length
    const impact = <>
      {t("已跟踪文件将恢复到 HEAD，无 HEAD 版本的新文件将被移除，暂存区也会更新。")}
      {entries.map(({ path }) => <span className="mono git-confirm-path" key={path}>{path}</span>)}
      {dirty ? t("其中有 {{0}} 个未保存的文件，确认后将放弃操作成功的文件草稿。", dirty) : null}
    </>
    const run = async () => {
      if (locked()) { toast(t("文件操作正在进行"), true); return }
      const succeeded = new Set<string>(), removed = new Set<string>(), failures: string[] = []
      for (const { path, key, untracked } of entries) {
        try {
          await window.awb.gitDiscard(target, path, untracked)
        } catch (error) {
          failures.push(t("{{0}}：{{1}}", path, error instanceof Error ? error.message : t("还原失败")))
          continue
        }
        succeeded.add(path)
        const previous = getDocuments()[key]
        if (previous) {
          try {
            const file = await window.awb.gitRead(target, path)
            if (file.missing) removed.add(path)
            else {
              const draft = editableText(file.text)
              putDocument(key, { ...recordChange({ ...previous, editAt: 0 }, draft), ...file, draft,
                tooBig: file.tooBig, assetToken: file.assetToken, fileStamp: file.fileStamp, error: undefined, replacementId: crypto.randomUUID() })
            }
          } catch (error) { failures.push(t("{{0}}：{{1}}", path, error instanceof Error ? error.message : t("无法读取文件"))) }
        }
      }
      if (removed.size) {
        const next = { ...getDocuments() }
        for (const path of removed) delete next[documentKey(target, path)]
        updateDocuments(() => next)
        setTreeSelections((current) => current[target]?.some((entry) => removed.has(entry.path)) ? {
          ...current, [target]: current[target].filter((entry) => !removed.has(entry.path))
        } : current)
      }
      if (succeeded.size) {
        const clear = <T,>(current: Record<string, T>) => {
          const next = { ...current }
          for (const path of succeeded) delete next[documentKey(target, path)]
          return next
        }
        setDiffBaselines(clear)
        setDiffs(clear)
        setTabs((list) => {
          const next = list.filter((tab) => tab.type === 'term' || fileTarget(tab) !== target || !(tab.type === 'diff' ? succeeded : removed).has(tab.path))
          const wanted = activeMapRef.current[ownerScope]
          if (wanted && !next.some((tab) => tab.id === wanted)) {
            const rest = next.filter((tab) => tabWorkspace(tab) === ownerScope)
            const layout = loadTerminalLayouts()[ownerScope]
            const keep = preferredGroupTab(layout, rest.map((item) => item.id), wanted) || rest[0]?.id
            const activeIds = { ...activeMapRef.current, [ownerScope]: keep }
            activeMapRef.current = activeIds
            setActiveMap(activeIds)
            persist(next, activeIds)
          }
          return next
        })
      }
      setGitTick((tick) => tick + 1)
      if (failures.length) {
        setModal({ type: 'git-result', title: succeeded.size ? t("部分文件操作失败") : t("文件操作失败"),
          body: <>{t("已处理 {{0}} 项。", succeeded.size)}{failures.map((message, index) => <span className="git-confirm-path" key={index}>{message}</span>)}</> })
      } else {
        setModal(null)
        toast(t("已还原 {{0}} 项更改", succeeded.size))
      }
    }
    setModal({ type: 'confirm', title: t("还原更改？"), ok: t("还原更改"), body: impact, run })
  }

  function askIgnoreChange(target: string, path: string, directory: boolean, repository: string) {
    setModal({ type: 'confirm', title: t("从 Git 追踪中排除？"), ok: t("忽略"), body: <>
      <span className="mono git-confirm-path">{path}</span>
      <span className="git-confirm-path">{directory ? t("已跟踪的目录内容将从 Git 索引移除。") : t("如果文件已被 Git 跟踪，确认后将从索引移除。")}</span>
      <span className="git-confirm-path">{t("规则将写入 {{0}}，磁盘文件会保留。", repository ? `${repository}/.gitignore` : '.gitignore')}</span>
    </>, run: () => ignoreChange(target, path, directory, repository) })
  }

  async function ignoreChange(target: string, path: string, directory: boolean, repository: string) {
    const rel = repository ? `${repository}/.gitignore` : '.gitignore'
    const key = documentKey(target, rel)
    const doc = getDocuments()[key]
    if (doc && isDirty(doc)) { toast(t("请先保存 .gitignore 中的更改"), true); return }
    if (isSaving(key) || isPathLocked(target, rel)) {
      toast(t("文件操作正在进行"), true)
      return
    }
    try {
      await withPathMutation({ projectId: target, path: rel }, () => window.awb.gitIgnore(target, path, directory, repository))
      setModal(null)
      toast(t("已加入 {{0}}", rel))
    } catch (error) {
      setModal({ type: 'git-result', title: t("文件操作失败"), body: error instanceof Error ? error.message : t("无法将此路径加入 .gitignore") })
    } finally {
      setGitTick((tick) => tick + 1)
      void refreshDocument(target, rel, false)
    }
  }


  function openedDocument(type: 'file' | 'diff', rel: string, targetId = panelProject?.id): FileTab | DiffTab | undefined {
    if (!project) return
    const selected = activeMapRef.current[scope]
    const layout = loadTerminalLayouts()[scope]
    const group = layout?.find((group) => (group.tabs || [group.id]).includes(selected || ''))
    const candidates = sessionTabs.filter((tab): tab is FileTab | DiffTab => tab.type === type && fileTarget(tab) === targetId && tab.path === rel)
    return candidates.find((tab) => tab.id === selected) || (group ? candidates.find((tab) => (group.tabs || [group.id]).includes(tab.id)) : candidates[0])
  }

  function openDiff(rel: string) {
    if (!project) return
    const existing = openedDocument('diff', rel)
    if (existing) {
      setActiveMap((map) => ({ ...map, [scope]: existing.id }))
      return
    }
    const id = uid('d')
    setTabs((list) => [...list, { id, type: 'diff', projectId: project.id, sessionId: sessionId || legacySessionId(project.id), targetId: panelProject!.id, untracked: !!git?.untracked[rel], path: rel }])
    setActiveMap((map) => ({ ...map, [scope]: id }))
  }

  function openFile(rel: string, anchor?: string, location?: import('../shared/types').SearchLocation, targetId = panelProject?.id) {
    if (!project || !targetId) return
    const opened = openedDocument('file', rel, targetId)
    if (opened) { setTabs((list) => list.map((tab) => tab.id === opened.id ? { ...tab, anchor, location } : tab)); selectTab(opened.id); void refreshDocument(targetId, rel, false); return }
    if (isReplacing(targetId, rel)) { toast(t("此目录正在替换，完成后可打开文件")); return }
    const id = uid('f')
    setTabs((list) => [...list, { id, type: 'file', projectId: project.id, sessionId: sessionId || legacySessionId(project.id), targetId, path: rel, anchor, location }])
    setActiveMap((map) => ({ ...map, [scope]: id }))
  }

  const terminalNavigation = useRef(0)
  async function openTerminalFile(tab: TermTab, file: import('./terminal-file').TerminalFile) {
    const target = tab.context?.id ?? tab.projectId
    const request = ++terminalNavigation.current
    const current = () => {
      const source = tabsRef.current.find((item) => item.id === tab.id)
      return request === terminalNavigation.current && source?.type === 'term' && source.context?.id === tab.context?.id &&
        projectIdRef.current === tab.projectId && currentWorkspace(tab.projectId) === scope && activeMapRef.current[scope] === tab.id &&
        !document.querySelector('#workspace[inert],dialog[open],[aria-modal=true]')
    }
    try {
      const rel = await window.awb.terminalFile(target, file.path)
      if (!current()) return
      const location = file.line ? { line: file.line, column: file.column || 1, query: '', sensitive: true, id: uid('location') } : undefined
      openFile(rel, undefined, location, target)
    } catch (error) { if (current()) toast(String(error), true) }
  }

  function openSnippet(entry: Extract<TerminalLibraryEntry, { kind: 'text' }>) {
    if (!project || projectIdRef.current !== project.id || currentWorkspace(project.id) !== scope) return
    const existing = openedDocument('file', entry.id, SNIPPET_DOCUMENT_TARGET)
    if (existing) { selectTab(existing.id); return }
    loadSnippet(entry.id, entry.text)
    const id = uid('f')
    setTabs((list) => [...list, { id, type: 'file', projectId: project.id, sessionId: sessionId || legacySessionId(project.id), targetId: SNIPPET_DOCUMENT_TARGET, path: entry.id, name: entry.name }])
    setActiveMap((map) => ({ ...map, [scope]: id }))
  }

  async function renameTree(projectId: string, rel: string, name: string, directory: boolean): Promise<void> {
    await relocateTree(projectId, rel, directory, () => window.awb.treeRename(projectId, rel, name, directory))
  }

  function moveTree(projectId: string, rel: string, parent: string, directory: boolean): Promise<boolean> {
    return relocateTree(projectId, rel, directory, () => window.awb.treeMove(projectId, rel, parent, directory))
  }

  async function relocateTree(projectId: string, rel: string, directory: boolean, operation: () => Promise<string | null>): Promise<boolean> {
    const affected = (value: string) => value === rel || (directory && value.startsWith(`${rel}/`))
    const nextPath = await relocate({ projectId, path: rel, directory }, operation)
    if (!nextPath) return false
    const remap = (value: string) => affected(value) ? nextPath + value.slice(rel.length) : value
    const destination = (value: string) => value === nextPath || (directory && value.startsWith(`${nextPath}/`))
    const parentOf = (value: string) => value.split('/').slice(0, -1).join('/')
    const oldParent = parentOf(rel), newParent = parentOf(nextPath)
    const oldList = oldParent ? treeChildren[`${projectId}:${oldParent}`] || [] : tree
    const movingNode = oldList.find((node) => node.path === rel)
    setTabs((list) => list.map((tab) => {
      if (tab.type === 'term' || fileTarget(tab) !== projectId || (!affected(tab.path) && !destination(tab.path))) return tab
      return { ...tab, path: remap(tab.path) }
    }))
    const rewriteNodes = (nodes: TreeNode[], parent: string) => {
      const result = nodes.filter((node) => oldParent === newParent || node.path !== rel).map((node) => affected(node.path) ? { ...node, path: remap(node.path), name: node.path === rel ? nextPath.split('/').pop()! : node.name } : node)
      if (oldParent !== newParent && parent === newParent && movingNode && !result.some((node) => node.path === nextPath)) result.push({ ...movingNode, path: nextPath, name: nextPath.split('/').pop()! })
      return result
    }
    if (projectIdRef.current === projectId) setTree((nodes) => rewriteNodes(nodes, ''))
    setTreeChildren((current) => Object.fromEntries(Object.entries(current).filter(([key]) => !key.startsWith(`${projectId}:`) || !destination(key.slice(projectId.length + 1))).map(([key, nodes]) => {
      const prefix = `${projectId}:`
      if (!key.startsWith(prefix)) return [key, nodes]
      const path = key.slice(prefix.length)
      return [`${prefix}${remap(path)}`, rewriteNodes(nodes, remap(path))]
    })))
    setOpenDirs((current) => Object.fromEntries(Object.entries(current).map(([key, open]) => { const prefix = `${projectId}:`; return key.startsWith(prefix) ? [`${prefix}${remap(key.slice(prefix.length))}`, open] : [key, open] })))
    if (newParent && oldParent !== newParent) setOpenDirs((current) => ({ ...current, [`${projectId}:${newParent}`]: true }))
    setTreeSelections((current) => current[projectId]?.some((entry) => affected(entry.path)) ? {
      ...current, [projectId]: [...new Map(current[projectId].map((entry) => [remap(entry.path), { ...entry, path: remap(entry.path) }])).values()]
    } : current)
    setGitTick((tick) => tick + 1)
    return true
  }

  function askTrash(projectId: string, rel: string, directory: boolean) {
    askTrashEntries(projectId, [{ path: rel, dir: directory }])
  }

  function askTrashEntries(projectId: string, entries: TreeEntry[]) {
    if (!entries.length || entries.some((entry) => !entry.path) || modalRef.current) return
    const context = terminalContext?.id === projectId
    const owner = context ? project : db?.projects.find((item) => item.id === projectId)
    const projectHost = db?.hosts.find((item) => item.id === owner?.host)
    if (!owner || !projectHost) { toast(t("项目或环境不存在"), true); return }
    const remote = context || projectHost.id !== 'local'
    const impactOf = (path: string, items: TreeEntry[]) => items.some((entry) => path === entry.path || (entry.dir && path.startsWith(`${entry.path}/`)))
    const affected = (path: string) => impactOf(path, entries)
    const relevant = Object.values(getDocuments()).filter((doc) => doc.projectId === projectId && affected(doc.path))
    if (relevant.some((doc) => doc.saving || isSaving(documentKey(projectId, doc.path)))) { toast(t("文件正在保存，请稍候"), true); return }
    const dirty = relevant.filter(isDirty).length
    const remove = async () => {
      try {
        const scopes = entries.map(({ path, dir }) => ({ projectId, path, directory: dir }))
        await withPathMutations(scopes, async () => {
          const results = await window.awb.treeTrashMany(projectId, entries)
          const successes = new Set(results.filter((item) => !item.error).map((item) => item.path))
          const removed = entries.filter((entry) => successes.has(entry.path))
          const gone = (path: string) => impactOf(path, removed)
          updateDocuments((map) => Object.fromEntries(Object.entries(map).filter(([, doc]) => doc.projectId !== projectId || !gone(doc.path))))
          removeTabs(new Set(tabsRef.current.filter((tab) => tab.type !== 'term' && fileTarget(tab) === projectId && gone(tab.path)).map((tab) => tab.id)))
          setTreeSelections((current) => ({ ...current, [projectId]: (current[projectId] || []).filter((entry) => !gone(entry.path)) }))
          setOpenDirs((current) => Object.fromEntries(Object.entries(current).filter(([key]) => !key.startsWith(`${projectId}:`) || !gone(key.slice(projectId.length + 1)))))
          setGitTick((tick) => tick + 1)
          const failures = results.filter((item) => item.error)
          if (failures.length) setModal({ type: 'git-result', title: t("删除失败"), body: <>{t("已处理 {{0}} 项。", successes.size)}{failures.map(({ path, error }) =>
            <span className="git-confirm-path" key={path}>{t("{{0}}：{{1}}", path, error)}</span>)}</> })
          else { setModal(null); toast(remote ? t("远程对象已永久删除") : t("已移入回收站")) }
        })
      } catch (error) { toast(error instanceof Error ? error.message : t("删除失败"), true) }
    }
    const impact = <>{remote ? t('将从远程机器永久删除以下对象，无法通过工作台恢复。') : t('将以下对象移入系统回收站。')}
      {entries.map(({ path }) => <span className="mono git-confirm-path" key={path}>{path}</span>)}{entries.some((entry) => entry.dir) ? t('包含文件夹内的全部内容。') : null}
      {dirty ? t('其中有 {{0}} 个未保存的文件，删除后这些草稿将被放弃。', dirty) : null}</>
    if (remote) setModal({ type: 'confirm', title: t("删除远程对象？"), ok: t("继续"), body: impact, run: () => setModal({ type: 'confirm', title: t("再次确认永久删除？"), ok: t("永久删除"), body: impact, run: remove }) })
    else setModal({ type: 'confirm', title: t("移入回收站？"), ok: t("移入回收站"), body: impact, run: remove })
  }

  function askRemove(id: string) {
    if (!db) return
    const item = db.projects.find((projectItem) => projectItem.id === id)
    if (!item) return
    const targetIds = new Set([id, ...tabs.filter((tab) => tab.projectId === id).map(fileTarget)])
    const unsaved = Object.values(getDocuments()).filter((doc) => targetIds.has(doc.projectId) && isDirty(doc)).length
    if (Object.values(getDocuments()).some((doc) => targetIds.has(doc.projectId) && doc.saving)) { toast(t("文件正在保存，请稍候")); return }
    const itemHost = db.hosts.find((hostItem) => hostItem.id === item.host) || db.hosts[0]
    const running = tabs.filter((tab) => tab.projectId === id && tab.type === 'term' && tab.state === 'running').length
    setMenuId(null)
    setModal({
      type: 'confirm',
      title: t("移除项目？"),
      ok: t("移除"),
      body: (
        <>
          {t("将从列表中移除 ")}{item.name}{t("，并关闭它的所有终端。")}{itemHost ? hostDisplayName(itemHost) : t("本机")}{t("上的目录 ")}<span className="mono">{item.path}</span> {t(" 及其中的文件不会被删除。")}{running ? <> {t(" 有 ")}{running} {t(" 个正在运行的进程会被结束。")}</> : null}
          {unsaved ? <> {t(" 此项目有 ")}{unsaved} {t(" 个文件尚未保存，更改会被放弃。")}</> : null}
        </>
      ),
      run: async () => {
        const terminals = tabs.filter((tab) => tab.projectId === id && tab.type === 'term').map((tab) => tab.id)
        try {
          await closeWorkspaceTerminals(terminals)
        } catch (error) {
          toast(error instanceof Error ? error.message : t("无法关闭项目终端"), true)
          return
        }
        const projects = db.projects.filter((projectItem) => projectItem.id !== id)
        setTabs((list) => list.filter((tab) => tab.projectId !== id))
        updateDocuments((map) => Object.fromEntries(Object.entries(map).filter(([, doc]) => !targetIds.has(doc.projectId))))
        setDb({ ...db, projects })
        if (projectId === id) setProjectId(projects[0]?.id ?? null)
        setModal(null)
        void window.awb.saveProjects(projects)
        void window.awb.saveSessions(id, [], null)
        toast(t("已移除 {{0}}", item.name))
      }
    })
  }

  function openSettings(next?: SettingsSection) {
    if (route !== 'settings') {
      settingsOpener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    }
    if (next) setSection(next)
    setRoute('settings')
  }

  function closeSettings() {
    settingsReturn.current = settingsOpener.current
    settingsOpener.current = null
    setRoute('work')
  }

  function onAppKey(key: string) {
    if (modalRef.current || document.querySelector('dialog[open]')) return
    if (key === 'n') setModal({ type: 'project' })
    else if (key === 't') {
      if (!project) setModal({ type: 'project' })
      else setModal({ type: 'term' })
    } else if (key === ',') openSettings()
    else if (key === 'b') setRight((value) => !value)
    else if (key === 'w' && active && route === 'work') {
      const target = document.activeElement
      if (target?.matches('input,textarea,select') && !target.closest('.xterm')) return
      requestClose(active.id, true)
    }
    else if (key === 's' && active && active.type !== 'term') void saveFile(active)
  }

  useEffect(() => window.awb.onCloseTab(() => onAppKey('w')))

  useEffect(() => {
    const onSearchKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || !event.ctrlKey || event.altKey || event.metaKey || route !== 'work' || !project || modalRef.current || document.querySelector('dialog[open],[role=dialog][aria-modal=true]')) return
      const key = event.key.toLowerCase()
      const mode = key === 'e' && !event.shiftKey ? 'files' : key === 'f' && event.shiftKey ? 'search' : null
      if (!mode) return
      event.preventDefault(); event.stopPropagation()
      setRight(true); setRmode(mode)
      setPanelSearchFocus((current) => ({ mode, sequence: current.sequence + 1 }))
    }
    window.addEventListener('keydown', onSearchKey, true)
    return () => window.removeEventListener('keydown', onSearchKey, true)
  })

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || document.querySelector('dialog[open]')) return
      const target = event.target instanceof Element ? event.target : null
      const field = !!target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')
      const inTerm = !!target?.closest('.xterm')
      if (event.key === 'Escape') {
        if (modalRef.current) {
          setModal(null)
          return
        }
        if (menuId) {
          setMenuId(null)
          return
        }
        if (!field && route === 'settings') {
          closeSettings()
          return
        }
      }
      if (field || inTerm || modalRef.current) return
      if (!event.ctrlKey || event.altKey || event.metaKey) return
      const key = event.key.toLowerCase()
      if (key === 'n' || key === 't' || key === ',' || key === 'b' || key === 'w' || (key === 's' && active && active.type !== 'term')) {
        event.preventDefault()
        onAppKey(key)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  const workspaceLocked = route === 'settings' || modal !== null
  useLayoutEffect(() => {
    document.querySelectorAll<HTMLElement>('aside.side, #center, aside.right').forEach((el) => {
      if (workspaceLocked) {
        el.setAttribute('inert', '')
        el.setAttribute('aria-hidden', 'true')
      } else {
        el.removeAttribute('inert')
        el.removeAttribute('aria-hidden')
      }
    })
    const restore = (node: HTMLElement | null) => {
      if (!node?.isConnected || node.closest('[inert]')) return false
      node.focus()
      return true
    }
    if (restore(dialogOpener.current)) dialogOpener.current = null
    if (route === 'work' && restore(settingsReturn.current)) settingsReturn.current = null
  }, [workspaceLocked, route])

  useEffect(() => {
    if (route !== 'settings' || modal) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Tab' || document.querySelector('dialog[open], .radix-menu[data-state=open]')) return
      const root = document.querySelector('.settings')
      if (!root) return
      const items = focusableIn(root)
      const themeControl = document.querySelector<HTMLButtonElement>('.settings-theme')
      if (themeControl) items.unshift(themeControl)
      if (!items.length) return
      const current = document.activeElement instanceof HTMLElement ? document.activeElement : null
      const index = current ? items.indexOf(current) : -1
      const next = event.shiftKey ? (index <= 0 ? items.length - 1 : index - 1) : index === -1 || index >= items.length - 1 ? 0 : index + 1
      event.preventDefault()
      event.stopPropagation()
      items[next].focus()
    }
    document.addEventListener('keydown', onKey, true)
    return () => document.removeEventListener('keydown', onKey, true)
  }, [route, modal])

  const withRight = route === 'work' && !!project && right
  const editing = modal?.type === 'exec' ? db?.custom.find((item) => item.id === modal.id) || null : null
  const editingHost = modal?.type === 'host' && modal.id ? db?.hosts.find((item) => item.id === modal.id) || null : null
  const temporaryHost = modal?.type === 'temporary-term' ? db?.hosts.find((item) => item.id === modal.draft.hostId) : undefined
  let temporaryCwd = ''
  if (modal?.type === 'temporary-term' && temporaryHost) {
    const { root, directoryName } = modal.draft
    const separator = temporaryHost.platform === 'windows' ? '\\' : '/'
    temporaryCwd = modal.project?.path ?? (directoryName ? `${root}${root.endsWith(separator) ? '' : separator}${directoryName}` : root)
  }
  const savePreferences = (settings: Settings, options?: { inlineError: boolean }) =>
    window.awb.saveSettings(settings).then((saved) => {
      setLanguage(saved.settings.language)
      setDb(saved)
      return true
    }).catch((error) => {
      if (!options?.inlineError) toast(String(error), true)
      return false
    })

  const removeHost = (id: string) => {
    if (!db) return
    const machine = db.hosts.find((host) => host.id === id)
    if (!machine || machine.id === 'local') return
    const templateCount = db.templates.filter((item) => item.hostId === id).length
    const bindingCount = db.templateBindings.filter((item) => item.hostId === id).length
    setModal({
      type: 'confirm',
      className: 'settings-dialog settings-dialog-narrow',
      title: t("移除机器？"),
      ok: t("移除机器"),
      body: <>
        <p>{t("确定移除「{{0}}」？", hostDisplayName(machine))}</p>
        <div className="settings-warning">
          <p>{t("同时删除该机器的 {{0}} 个模板、{{1}} 个模板绑定以及执行器在这台机器上的专属配置。", templateCount, bindingCount)}</p>
          <p className="resource-help">{t("使用这台机器的项目将无法打开终端。")} {t("机器上的 Skill 和 MCP 文件会保留。")}</p>
        </div>
      </>,
      run: async () => {
        try {
          const saved = await window.awb.saveHosts(db.hosts.filter((item) => item.id !== id))
          setDb((current) => current ? { ...current, hosts: saved.hosts, custom: saved.custom, templates: saved.templates, templateBindings: saved.templateBindings } : current)
          setModal(null)
        } catch (error) { toast(String(error), true) }
      }
    })
  }

  return (
    <>
      <div id="app" className={withRight ? 'with-right' : ''} data-panel-side={db?.settings.panelSide || 'right'} style={{ '--right-width': `${rightWidth}px`, '--sidebar-width': `${sidebarWidth}px` } as CSSProperties}>
        <header className={route === 'settings' ? 'title settings-title' : 'title'}>
          <div className="brand">
            <img className="logo" src={appIcon} width="18" height="18" alt="" aria-hidden="true" />
            Pello
          </div>
          <span className="grow" />
          <div className="wc">
            {route === 'settings' && db ? <>
              <button className="settings-theme" aria-label={t("切换深浅主题")} onClick={() => void savePreferences({ ...db.settings, theme: workbenchTheme(theme).mode === 'light' ? 'dark' : 'light' })}>
                <Icon name="palette" />
              </button><span className="window-rule" aria-hidden="true" />
            </> : null}
            <button aria-label={t("最小化")} onClick={() => void window.awb.winMin()}>
              <Icon name="minus" className="s" />
            </button>
            <button aria-label={t("最大化")} onClick={() => void window.awb.winMax()}>
              <Icon name="square" className="s" />
            </button>
            <button className="close" aria-label={t("关闭窗口")} onClick={() => { snapshotTerms(); void window.awb.winClose() }}>
              <Icon name="x" className="s" />
            </button>
          </div>
        </header>
        <div className="body">
          <div id="workspace" style={{ display: route === 'settings' ? 'none' : 'contents' }} inert={workspaceLocked ? true : undefined} aria-hidden={workspaceLocked ? true : undefined}>
              <aside className="side" aria-label={t("项目")}>
                <SidebarResize width={sidebarWidth} onResize={resizeSidebar} />
                <nav className="plist" aria-label={t("项目")}>
                  <ProjectSidebar projects={db?.projects || []} hosts={db?.hosts || []} terms={tabs.filter((tab): tab is TermTab => tab.type === 'term')} agents={agents} onNewTemporary={() => void newTemporary()} temporaryBusy={temporaryBusy}
                    sessions={workSessions} selectedSession={sessionId} onSession={selectSession} onRenameSession={renameSession} onRemoveSession={removeSession}
                    projectId={projectId} activeId={active?.id} menuId={menuId} onMenu={setMenuId} onProject={selectProject} onTerm={selectTab}
                    onRenameProject={renameProject} onRenameTerm={renameTerm} onRemoveProject={askRemove} onCloseTerm={requestClose}
                    onTogglePin={togglePin} onNewProject={() => setModal({ type: 'project' })}
                    onProjectAction={(id, action) => { void window.awb.treeAction(id, '', true, action).catch((error) => toast(String(error))) }}
                    onNewSession={(id) => { selectProject(id); setModal({ type: 'term', newSession: true }) }} />
                </nav>
                <div className="sfoot">
                  <button type="button" className="navb" data-a="settings" onClick={() => openSettings()}>
                    <Icon name="settings" />
                    {t("设置")}</button>
                  <SidebarUpdate onError={() => toast(t("更新操作失败，请重试"), true)} />
                </div>
              </aside>
              <div id="mainwrap" style={{ display: 'contents' }}>
                <Workspace
                  project={project}
                  workspaceVisible={route === 'work'}
                  sessionId={sessionId}
                  tabs={tabs}
                  active={active}
                  rightOpen={right}
                  diffModes={diffModes}
                  defaultDiffMode={defaultDiffMode}
                  theme={theme}
                  fontSize={db?.settings.fontSize || 13}
                  fontFamily={db?.settings.fontFamily}
                  agents={agents}
                  installed={installed}
                  diffs={diffs}
                  baselines={diffBaselines}
                  onBaseline={(id, text) => {
                    const tab = tabs.find((item) => item.id === id)
                    if (tab?.type !== 'diff') return
                    const key = documentKey(fileTarget(tab), tab.path), diff = diffs[key]
                    if (!diff) return
                    setDiffBaselines((map) => ({ ...map, [key]: recordChange(map[key] || { projectId: fileTarget(tab), path: tab.path, text: diff.before, draft: editableText(diff.before), binary: false, missing: false, version: null }, text) }))
                  }}
                  onBaselineHistory={(id, redo) => {
                    const tab = tabs.find((item) => item.id === id)
                    if (tab?.type !== 'diff') return
                    const key = documentKey(fileTarget(tab), tab.path)
                    setDiffBaselines((map) => map[key] ? { ...map, [key]: undoDocument(map[key], redo) } : map)
                  }}
                  documents={documents}
                  onSelect={selectTab}
                  onRenameTerm={renameTerm}
                  onNavigateFile={(path, anchor, targetId) => openFile(path, anchor, undefined, targetId)}
                  onTerminalFile={openTerminalFile}
                  onSplitTab={async (id) => {
                    const tab = tabs.find((tab) => tab.id === id)
                    if (!tab) throw new Error(t("标签已关闭"))
                    if (tab.type !== 'term') {
                      const nextId = uid(tab.type === 'file' ? 'f' : 'd')
                      if (tab.type === 'diff') setDiffModes((current) => ({ ...current, [nextId]: current[tab.id] || defaultDiffMode }))
                      setTabs((list) => [...list, { ...tab, id: nextId, anchor: undefined, location: undefined }])
                      setActiveMap((map) => ({ ...map, [tabWorkspace(tab)]: nextId }))
                      return nextId
                    }
                    const term = tab
                    const target = db?.projects.find((item) => item.id === term?.projectId)
                    if (!term || !target) throw new Error(t("终端已关闭"))
                    const result = await openTerm(target, term.kind, term.shell, true, undefined, undefined, sessionOf(term))
                    if (!result) throw new Error(t("分栏终端启动失败"))
                    return result
                  }}
                  onClose={requestClose}
                  onCloseAll={requestCloseAll}
                  onNewTerm={() => (project ? setModal({ type: 'term' }) : setModal({ type: 'project' }))}
                  onQuick={() => {
                    if (!project || !db || !host) return
                    const custom = db.custom.find((item) => item.id === project.agent)
                    void openTerm(project, project.agent, shellFor(host, custom ? executorForHost(custom, project.host).shell : db.settings.defShell))
                  }}
                  onInterrupt={(id) => {
                    void window.awb.ptyInterrupt(id).then((action) => {
                      if (action === 'hint') writeTerm(id, paint(theme, 'amber', t("再次按 Ctrl+C 退出")))
                    })
                  }}
                  onReconnect={reconnectTerminal}
                  onToggleRight={() => setRight((value) => !value)}
                  onDmode={(id, mode) => {
                    setDiffModes((current) => ({ ...Object.fromEntries(tabs.filter((tab) => tab.type === 'diff').map((tab) => [tab.id, current[tab.id] || defaultDiffMode])), [id]: mode }))
                    setDefaultDiffMode(mode)
                  }}
                  onDiscard={askRevert}
                  onAppKey={onAppKey}
                  onEditFile={editFile}
                  onSaveFile={(id) => { const tab = documentTab(id); if (tab) void saveFile(tab) }}
                  onReloadFile={reloadFile}
                  onHistoryFile={historyFile}
                  onComposeFile={composeFile}
                  onPreviewHtml={(id) => void previewHtml(id)}
                />
                {withRight && project && host ? (
                  <RightPanel
                    project={panelProject!}
                    context={terminalContext}
                    host={host}
                    mode={rmode}
                    files={git?.files || []}
                    loaded={!!git}
                    isRepo={!!git?.isRepo}
                    branch={git?.branch || panelProject!.branch}
                    repositories={git?.repositories}
                    errors={git?.errors}
                    tree={treeProjectId === panelProject?.id ? tree : []}
                    treeRevision={gitTick}
                    treeLoaded={treeProjectId === panelProject?.id}
                    treeChildren={treeChildren}
                    openDirs={openDirs}
                    panelQueries={panelQueries}
                    searchFocus={panelSearchFocus}
                    selections={treeSelections}
                    setSelections={setTreeSelections}
                    copiedProject={copiedTreeProject}
                    setCopiedProject={setCopiedTreeProject}
                    scrollPositions={treeScrollPositions}
                    width={rightWidth}
                    placement={db?.settings.panelSide}
                    onResize={resizeRight}
                    activePath={active && active.type !== 'term' && fileTarget(active) === panelProject?.id ? active.path : undefined}
                    activeSnippetId={active?.type === 'file' && active.targetId === SNIPPET_DOCUMENT_TARGET ? active.path : undefined}
                    onMode={setRmode}
                    terminalLibrary={db?.terminalLibrary ?? []}
                    onSnippetsChange={updateSnippets}
                    onOpenSnippet={openSnippet}
                    onPasteSnippet={(text) => {
                      const tab = active?.type === 'term' ? active : sessionTabs.find((entry) => entry.type === 'term' && entry.id === lastTerminal.current[scope] && visibleTerminal(entry.id))
                        ?? sessionTabs.find((entry) => entry.type === 'term' && visibleTerminal(entry.id))
                      const terminal = tab?.type === 'term' && !tab.sleeping && !tab.disconnected && !isClosingTerminal(tab.id) && (tab.inputReady || tab.state === 'idle' || tab.state === 'running') ? visibleTerminal(tab.id) : undefined
                      if (!terminal || !tab) { toast(t("请先打开要粘贴的终端"), true); return }
                      if (/[\r\n\t]/.test(text) && !terminal.modes.bracketedPasteMode) { toast(t("当前终端不支持安全粘贴多行文本或制表符"), true); return }
                      selectTab(tab.id)
                      terminal.focus()
                      terminal.paste(text)
                    }}
                    onToggleDir={(dir) => void toggleDirectory(dir)}
                    onOpenDiff={openDiff}
                    onRevertChanges={askRevertChanges}
                    onIgnoreChange={askIgnoreChange}
                    onOpenFile={openFile}
                    onReloadFile={reloadPath}
                    onRevealFile={revealFile}
                    onTreeRulesChanged={() => setGitTick((tick) => tick + 1)}
                    referenceTerms={tabs.filter((tab): tab is TermTab => tab.type === 'term' && tab.projectId === project.id && !tab.sleeping && tab.state !== 'exited' && tab.state !== 'failed').sort((a, b) => Number(b.id === lastTerminal.current[scope]) - Number(a.id === lastTerminal.current[scope]))}
                    onReference={(id, text) => { const term = tabs.find((tab): tab is TermTab => tab.id === id && tab.type === 'term' && tab.projectId === project.id && !tab.sleeping && tab.state !== 'exited' && tab.state !== 'failed'); if (!term) { toast(t("目标终端已关闭"), true); return }; window.awb.ptyWrite(id, text); selectTab(id) }}
                    onTrash={askTrash}
                    onTrashEntries={askTrashEntries}
                    onRename={renameTree}
                    onMove={moveTree}
                    transfers={Object.values(transferStates).filter((item) => item.projectId === panelProject?.id)}
                    onDismissTransfer={dismissTransfer}
                    onCollapse={() => setRight(false)}
                    onRescan={async () => { const id = panelProject!.id; try { const panel = await window.awb.gitStatus(id, true); if (panelTarget.current === id) setGit(panel) } catch { if (panelTarget.current === id) toast(t("无法重新扫描仓库，请检查连接和目录权限"), true) } }}
                  />
                ) : null}
              </div>
          </div>
          {route === 'settings' && db ? (
            <SettingsView
              section={section}
              settings={db.settings}
              custom={db.custom}
              hosts={db.hosts}
              templates={db.templates}
              templateBindings={db.templateBindings}
              onDatabase={(saved) => setDb((current) => current ? { ...current, templates: saved.templates, templateBindings: saved.templateBindings } : current)}
              onPackageData={(saved) => setDb((current) => current ? { ...current, ...saved } : current)}
              projects={db.projects}
              installed={installed}
              onSection={(id) => {
                setSection(id)
                document.querySelector('.scontent')?.scrollTo(0, 0)
              }}
              onBack={() => closeSettings()}
              onSettings={savePreferences}
              onEditExec={(id, hostId) => setModal({ type: 'exec', id, hostId })}
              onNewExec={(hostId) => setModal({ type: 'exec', hostId })}
              onEditHost={(id) => setModal({ type: 'host', id })}
              onRemoveHost={removeHost}
              onNewHost={() => setModal({ type: 'host' })}
              onInstall={(name, cmd) => toast(cmd ? t("请先安装 {{0}}，并确保命令 {{1}} 在 PATH 中", name, cmd) : name)}
              onLocalHost={() => setModal({ type: 'host', id: 'local' })}
            />
          ) : null}
        </div>
      </div>
      <div id="modal">
        {modal?.type === 'confirm' ? <ConfirmDialog title={modal.title} body={modal.body} ok={modal.ok} onOk={modal.run} onSave={modal.save} className={modal.className} onClose={() => setModal(null)} /> : null}
        {modal?.type === 'git-result' ? <Frame title={modal.title} small onClose={() => setModal(null)} footer={<><span className="grow" /><button className="btn ghost" data-autofocus onClick={() => setModal(null)}>{t("关闭")}</button></>}>{modal.body}</Frame> : null}
        {modal?.type === 'temporary' && db ? <TemporarySessionDialog hosts={db.hosts} initial={modal.draft} onCreate={async (draft) => {
          const root = await window.awb.configureTemporaryDirectory(draft.root, draft.hostId)
          setModal({ type: 'temporary-term', draft: { ...draft, root } })
        }} onClose={() => setModal(null)} /> : null}
        {modal?.type === 'temporary-term' && db && temporaryHost ? <NewTermDialog newSession temporary host={temporaryHost} cwd={temporaryCwd} initialKind={db.settings.defAgent} initialShell={shellFor(temporaryHost, db.settings.defShell)} agents={temporaryHost.id === 'local' ? agents : agents.map((agent) => ({ ...agent, installed: true }))}
          onBack={modal.project ? undefined : () => setModal({ type: 'temporary', draft: modal.draft })} onClose={() => setModal(null)} onManage={() => { setModal(null); openSettings('agents') }} onOpen={createTemporary} /> : null}
        {modal?.type === 'project' && db ? (
          <NewProjectDialog
            hosts={db.hosts}
            settings={db.settings}
            custom={db.custom}
            installed={installed}
            onClose={() => setModal(null)}
            onToast={toast}
            onHosts={async (hosts) => {
              const saved = await window.awb.saveHosts(hosts)
              setDb((current) => current ? { ...current, hosts: saved.hosts, custom: saved.custom, templates: saved.templates, templateBindings: saved.templateBindings } : current)
            }}
            onCreate={(draft) => {
              const created = { id: uid('p'), name: draft.name, host: draft.host, path: draft.path, branch: draft.branch, agent: draft.agent }
              const projects = [created, ...db.projects]
              setDb({ ...db, projects })
              setProjectId(created.id)
              setRoute('work')
              setModal(null)
              void window.awb.saveProjects(projects)
              toast(t("已创建项目"))
            }}
          />
        ) : null}
        {modal?.type === 'term' && project && host ? (
          <NewTermDialog
            newSession={modal.newSession || !sessionId}
            host={host}
            cwd={project.path}
            initialKind={project.agent}
            initialShell={shellFor(host, db?.settings.defShell || 'pwsh')}
            agents={agents}
            onClose={() => setModal(null)}
            onManage={() => {
              setModal(null)
              openSettings('agents')
            }}
            onOpen={(kind, shell) => createTerminal(kind, shell, modal.newSession)}
          />
        ) : null}
        {modal?.type === 'exec' && db ? (
          <ExecDialog
            initial={editing && modal.id ? editing : null}
            hostId={modal.hostId}
            cwd={project?.path || ''}
            hosts={db.hosts}
            templates={db.templates}
            templateBindings={db.templateBindings}
            onClose={() => setModal(null)}
            onToast={toast}
            onDelete={async (id) => {
              const custom = db.custom.filter((item) => item.id !== id)
              const saved = await window.awb.saveCustom(custom)
              setDb((current) => current ? { ...current, custom: saved.custom, templateBindings: saved.templateBindings } : current)
              setModal(null)
            }}
            onSave={async (exec, changes) => {
              const id = exec.id || uid('c')
              const custom = exec.id ? db.custom.map((item) => (item.id === id ? exec : item)) : [...db.custom, { ...exec, id }]
              const saved = await window.awb.saveCustom(custom, [...changes].map(([hostId, templateId]) => ({ hostId, executorId: id, templateId })))
              setDb((current) => current ? { ...current, custom: saved.custom, templateBindings: saved.templateBindings } : current)
              setModal(null)
              const state = await window.awb.getState(); setInstalled(state.installed)
              toast(t("已保存执行器"))
            }}
          />
        ) : null}
        {modal?.type === 'host' && db ? (
          <HostDialog
            hosts={db.hosts}
            initial={editingHost}
            alignToSettings={route === 'settings'}
            onClose={() => setModal(null)}
            onToast={toast}
            onDelete={removeHost}
            onSave={async (item) => {
              const hosts = item.id ? db.hosts.map((hostItem) => (hostItem.id === item.id ? item : hostItem)) : [...db.hosts, { ...item, id: uid('h') }]
              const saved = await window.awb.saveHosts(hosts)
              setDb((current) => current ? { ...current, hosts: saved.hosts } : current)
              setModal(null)
              toast(t("已保存"))
            }}
          />
        ) : null}
      </div>
      <AgentNotices onSelect={selectTab} blocked={!!modal} label={(id) => {
        const term = tabs.find((tab): tab is TermTab => tab.type === 'term' && tab.id === id)
        if (!term) return
        return [db?.projects.find(item => item.id === term.projectId)?.name,
          workSessions[term.projectId]?.find(item => item.id === sessionOf(term))?.name,
          term.name || agents.find(item => item.id === (term.agentKind || term.kind))?.name || term.kind].filter(Boolean).join(' · ')
      }} />
      <div id="toasts" aria-live="polite">
        {toasts.map((item) => (
          <div key={item.id} className={`toast ${item.bad ? 'bad' : ''}`}>
            <Icon name={item.bad ? 'x' : 'check'} className="s" />
            {item.text}
          </div>
        ))}
      </div>
    </>
  )
}
