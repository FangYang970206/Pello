import { contextMenuPoint, isContextMenuKey } from './menu-interaction'
import { MenuItem, MenuSurface } from './MenuSurface'
import type { MenuPoint } from '../shared/api'
import { t } from '../shared/i18n'
import { useLayoutEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react'
import type { AgentInfo, Host, Project, WorkSession } from '../shared/types'
import { hostColor } from '../shared/host-colors'
import { legacySessionId, sessionOf } from '../shared/work-sessions'
import { hostDisplayName, shellLabel } from '../shared/types'
import type { TermTab } from './Workspace'
import { activeAgentKind, terminalStatus } from './terminal-state'
import { Icon } from './icons'
import { useAnchoredMenu } from './useAnchoredMenu'
import { useRenameDismiss } from './useRenameDismiss'

function MachineFilter({ hosts, value, onChange }: { hosts: Host[]; value: string; onChange: (value: string) => void }) {
  const [trigger, setTrigger] = useState<HTMLButtonElement>()
  const menu = useAnchoredMenu(!!trigger, () => setTrigger(undefined), { minWidth: 240, itemRole: 'menuitem', trigger })
  const choose = (id: string) => { onChange(id); setTrigger(undefined); trigger?.focus() }
  return <>
    <button type="button" className="sidebar-machine-filter" aria-label={t("按机器筛选")} title={t("按机器筛选")} aria-haspopup="menu" aria-expanded={!!trigger} data-filtered={!!value} onClick={(event) => setTrigger(trigger ? undefined : event.currentTarget)}><Icon name="filter" className="s" /></button>
    {trigger ? <MenuSurface ref={menu} className="sidebar-filter-menu" label={t("按机器筛选")}>
      <MenuItem role="menuitemcheckbox" aria-checked={!value} onClick={() => choose('')}><span className="filter-check">{!value ? <Icon name="check" className="s" /> : null}</span>{t("所有机器")}</MenuItem>
      {hosts.map((host) => <MenuItem key={host.id} role="menuitemcheckbox" aria-checked={value === host.id} onClick={() => choose(host.id)}><span className="filter-check">{value === host.id ? <Icon name="check" className="s" /> : null}</span><span className="host-color-mark" data-color={hostColor(host.color)} aria-hidden="true" /><span className="grow">{hostDisplayName(host)}</span></MenuItem>)}
    </MenuSurface> : null}
  </>
}

export function NameEditor({ initial, onSave, onCancel }: { initial: string; onSave: (value: string) => Promise<void>; onCancel: (restoreFocus: boolean) => void }) {
  const [value, setValue] = useState(initial), [busy, setBusy] = useState(false), [error, setError] = useState('')
  const saving = useRef(false)
  const ref = useRenameDismiss(busy, onCancel)
  return <form ref={ref} className="sidebar-name-editor" onContextMenu={(event) => event.stopPropagation()} onSubmit={(event) => {
    event.preventDefault()
    if (saving.current) return
    if (!value.trim()) { setError(t("名称不能为空")); return }
    saving.current = true; setBusy(true); setError('')
    void onSave(value.trim()).catch((error) => setError(String(error))).finally(() => { saving.current = false; setBusy(false) })
  }}>
    <div className="inrow"><input className="tx" aria-label={t("新名称")} autoFocus maxLength={80} value={value} disabled={busy} onFocus={(event) => event.target.select()} onChange={(event) => setValue(event.target.value)} onKeyDown={(event) => { if (event.nativeEvent.isComposing && event.key === 'Enter') event.preventDefault(); if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); if (!busy) onCancel(true) } }} />
      <button className="ib" type="submit" aria-label={t("保存名称")} disabled={busy}><Icon name="check" className="s" /></button>
      <button className="ib" type="button" aria-label={t("取消重命名")} disabled={busy} onClick={() => onCancel(true)}><Icon name="x" className="s" /></button></div>
    {error ? <small className="bad" role="alert">{error}</small> : null}
  </form>
}

type Props = {
  projects: Project[]; hosts: Host[]; terms: TermTab[]; agents: AgentInfo[]
  sessions: Record<string, WorkSession[]>; selectedSession?: string
  projectId: string | null; activeId?: string; menuId: string | null
  onMenu: (id: string | null) => void; onProject: (id: string) => void; onTerm: (id: string) => void
  onSession: (project: string, id: string) => void
  onRenameProject: (id: string, name: string) => Promise<void>; onRenameTerm: (id: string, name: string) => Promise<void>
  onRenameSession: (project: string, id: string, name: string) => Promise<void>
  onTogglePin: (id: string) => void
  onRemoveSession: (project: string, id: string) => void
  onRemoveProject: (id: string) => void; onCloseTerm: (id: string) => void; onNewSession: (id: string) => void
  onProjectAction: (id: string, action: 'reveal' | 'copy-full') => void
  onNewProject: () => void; onNewTemporary: () => void; temporaryBusy: boolean
}
const FILTERS = [{ id: 'running', get name() { return t("运行中") } }, { id: 'waiting', get name() { return t("空闲中") } }]

export function ProjectSidebar(props: Props) {
  const { projects, hosts, terms, agents, sessions, selectedSession, projectId, activeId, menuId, onMenu, onProject, onTerm, onSession, onRenameProject, onRenameTerm, onRenameSession, onTogglePin, onRemoveSession, onRemoveProject, onCloseTerm, onNewSession, onProjectAction } = props
  const [editing, setEditing] = useState<{ kind: 'project' | 'session' | 'term'; id: string } | null>(null)
  const pendingFocus = useRef<{ action: string; id: string } | null>(null)
  useLayoutEffect(() => {
    const target = pendingFocus.current
    if (editing || !target) return
    pendingFocus.current = null
    document.querySelector<HTMLElement>(`[data-a="${target.action}"][data-id="${CSS.escape(target.id)}"]`)?.focus()
  }, [editing])
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({})
  const [projectsOpen, setProjectsOpen] = useState(true)
  const [temporaryOpen, setTemporaryOpen] = useState(true)
  const [agentsOpen, setAgentsOpen] = useState(false)
  const [filters, setFilters] = useState(['running', 'waiting'])
  const [projectHost, setProjectHost] = useState('')
  const [temporaryHost, setTemporaryHost] = useState('')
  const projectFilter = hosts.some((host) => host.id === projectHost) ? projectHost : ''
  const temporaryFilter = hosts.some((host) => host.id === temporaryHost) ? temporaryHost : ''
  const recentTrigger = useRef<HTMLButtonElement>(null)
  const [recentPoint, setRecentPoint] = useState<MenuPoint>()
  const recentMenu = useAnchoredMenu(menuId === 'agents-filter', () => onMenu(null), { minWidth: 180, itemRole: 'menuitem', trigger: recentTrigger.current ?? undefined, point: recentPoint })
  const nativeMenu = (project: string, kind: 'project' | 'session' | 'terminal', onAction: (action: string) => void) => {
    const open = (event: MouseEvent | KeyboardEvent) => {
      event.preventDefault()
      event.stopPropagation()
      const target = event.target as HTMLElement
      const owner = target.closest<HTMLElement>('button') ?? event.currentTarget.querySelector<HTMLElement>('button')
      if (!owner || owner.closest('form')) return
      owner.focus({ preventScroll: true })
      const { x, y } = contextMenuPoint(event, owner)
      void window.awb.sidebarMenu(project, kind, x, y).then((action) => { if (action && owner.isConnected) onAction(action) })
    }
    return {
      onContextMenu: open,
      onKeyDown: (event: KeyboardEvent) => { if (isContextMenuKey(event)) open(event) }
    }
  }
  const openRecentMenu = (event: MouseEvent | KeyboardEvent) => {
    event.preventDefault()
    event.stopPropagation()
    recentTrigger.current?.focus({ preventScroll: true })
    setRecentPoint('clientX' in event ? contextMenuPoint(event) : undefined)
    onMenu('agents-filter')
  }
  const beginRename = (kind: 'project' | 'session' | 'term', id: string) => { onMenu(null); setEditing({ kind, id }) }
  const finishRename = (restoreFocus = true) => {
    const previous = editing
    const action = previous?.kind === 'project' ? 'proj' : previous?.kind === 'session' ? 'side-session' : 'side-term'
    if (previous && restoreFocus) pendingFocus.current = { action, id: previous.id }
    setEditing(null)
  }
  const toggle = (id: string) => setCollapsed((value) => ({ ...value, [id]: !value[id] }))
  const termName = (term: TermTab) => term.name || agents.find((agent) => agent.id === term.agentKind)?.name || (term.kind === 'shell' ? shellLabel(term.shell) : agents.find((agent) => agent.id === term.kind)?.name || term.kind)
  const ordered = projects.filter((project) => !project.temporary && (!projectFilter || project.host === projectFilter)).map((project, index) => ({ project, index })).sort((a, b) => Number(!!b.project.pinned) - Number(!!a.project.pinned) || a.index - b.index).map((item) => item.project)
  const temporaryProjects = projects.filter((project) => project.temporary && (!temporaryFilter || project.host === temporaryFilter))
  const filteredProjects = new Map([...ordered, ...temporaryProjects].map((project) => [project.id, project]))
  const recent = terms.flatMap((term) => {
    const project = filteredProjects.get(term.projectId)
    const openAgent = activeAgentKind(term) && term.state === 'running'
    if (!project || !openAgent) return []
    const status = terminalStatus(term)
    if (term.sleeping ? filters.length !== FILTERS.length : !filters.includes(status.activity)) return []
    const inSelectedSession = projectId === term.projectId && selectedSession === sessionOf(term)
    const priority = term.id === activeId ? 0 : status.activity === 'running' ? 1 : inSelectedSession ? 2 : 3
    return [{ term, project, status, priority }]
  }).sort((a, b) => a.priority - b.priority)
  const sessionRow = (project: Project, session: WorkSession, temporary = false) => {
    const name = temporary && session.name === '会话一' ? project.name : session.name
    const host = hosts.find((item) => item.id === project.host)
    return <div className={`sidebar-session ${projectId === project.id && selectedSession === session.id ? 'on' : ''}`} key={`${project.id}:${session.id}`} data-project-id={project.id} {...nativeMenu(project.id, 'session', (action) => { if (action === 'rename') beginRename('session', session.id); if (action === 'remove') onRemoveSession(project.id, session.id) })}>
      {editing?.kind === 'session' && editing.id === session.id ? <NameEditor initial={name} onCancel={finishRename} onSave={async (value) => { await onRenameSession(project.id, session.id, value); finishRename() }} /> :
        <button className="sidebar-session-open" data-a="side-session" data-id={session.id} aria-current={projectId === project.id && selectedSession === session.id ? 'true' : undefined} title={temporary ? `${name}\n${host?.id === 'local' ? t("本机") : host?.name || project.host}\n${project.path}` : name} onClick={() => onSession(project.id, session.id)} onDoubleClick={() => beginRename('session', session.id)} onKeyDown={(event) => { if (event.key === 'F2') { event.preventDefault(); beginRename('session', session.id) } }}>{temporary ? <span className="host-color-mark" data-color={hostColor(host?.color)} aria-hidden="true" /> : null}<span className="grow">{name}</span></button>}
    </div>
  }
  return <>
    <div className="sidebar-section-heading"><button data-a="projects-toggle" aria-expanded={projectsOpen} onClick={() => setProjectsOpen(!projectsOpen)} onKeyDown={(event) => { if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') { event.preventDefault(); setProjectsOpen(event.key === 'ArrowRight') } }}><span className="sidebar-heading-label">{t("项目")}</span><Icon name="chev" className={`s chev sidebar-disclosure${projectsOpen ? ' open' : ''}`} /></button><MachineFilter hosts={hosts} value={projectFilter} onChange={(id) => { setProjectHost(id); setProjectsOpen(true) }} /><button className="sidebar-add" data-a="newproj" title={t("新建项目")} aria-label={t("新建项目")} onClick={() => { setProjectsOpen(true); props.onNewProject() }}><Icon name="plus" className="s" /></button></div>
    {projectsOpen ? <div className="sidebar-projects">{ordered.map((project) => {
      const host = hosts.find((item) => item.id === project.host)
      const on = projectId === project.id
      const highlightProject = on && (!selectedSession || collapsed[project.id])
      return <section className="project-group" key={project.id} aria-label={project.name}>
        <div className={`proj${highlightProject ? ' on' : ''}`} data-id={project.id} {...nativeMenu(project.id, 'project', (action) => {
          if (action === 'rename') beginRename('project', project.id)
          if (action === 'remove') onRemoveProject(project.id)
          if (action === 'pin') onTogglePin(project.id)
          if (action === 'reveal' || action === 'copy-full') onProjectAction(project.id, action)
        })}>
          {editing?.kind === 'project' && editing.id === project.id ? <NameEditor initial={project.name} onCancel={finishRename} onSave={async (name) => { await onRenameProject(project.id, name); finishRename() }} /> : <>
            <button className="project-open" data-a="proj" data-id={project.id} aria-label={t("打开项目 {{0}}", project.name)} aria-current={on ? 'true' : undefined} aria-expanded={!collapsed[project.id]} title={t("{{0}}\n{{1}}\n双击收起或展开会话", project.name, project.path)} onClick={() => onProject(project.id)} onDoubleClick={() => toggle(project.id)} onKeyDown={(event) => {
              if (event.key === 'F2') { event.preventDefault(); beginRename('project', project.id) }
              if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') { event.preventDefault(); setCollapsed((value) => ({ ...value, [project.id]: event.key === 'ArrowLeft' })) }
            }}>{project.pinned ? <span className="project-pin" title={t("已置顶")} aria-hidden="true"><Icon name="pin" className="s" /></span> : null}<span className="project-folder" data-color={hostColor(host?.color)}><Icon name={collapsed[project.id] ? 'folder' : 'folder-open'} /></span><span className="n grow">{project.name}</span></button>
            <button className="project-add" data-a="new-session" data-id={project.id} aria-label={t("为 {{0}} 新建会话", project.name)} onClick={() => { setCollapsed((value) => ({ ...value, [project.id]: false })); onNewSession(project.id) }}><Icon name="plus" className="s" /></button>
          </>}
        </div>
        {!collapsed[project.id] ? <div className="sidebar-sessions">{(sessions[project.id] || []).map((session) => sessionRow(project, session))}</div> : null}
      </section>
    })}{!ordered.length ? <p className="sidebar-empty">{projectFilter ? t("此机器暂无项目") : t("暂无项目")}</p> : null}</div> : null}
    <section className="temporary-group" aria-label={t("临时会话")}>
      <div className="sidebar-section-heading"><button data-a="temporary-toggle" aria-expanded={temporaryOpen} onClick={() => setTemporaryOpen(!temporaryOpen)} onKeyDown={(event) => { if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') { event.preventDefault(); setTemporaryOpen(event.key === 'ArrowRight') } }}><span className="sidebar-heading-label">{t("临时会话")}</span><Icon name="chev" className={`s chev sidebar-disclosure${temporaryOpen ? ' open' : ''}`} /></button><MachineFilter hosts={hosts} value={temporaryFilter} onChange={(id) => { setTemporaryHost(id); setTemporaryOpen(true) }} /><button className="sidebar-add" data-a="temporary-session" title={t("新建临时会话")} aria-label={t("新建临时会话")} disabled={props.temporaryBusy} onClick={() => { setTemporaryOpen(true); props.onNewTemporary() }}><Icon name="plus" className="s" /></button></div>
      {temporaryOpen ? <div className="sidebar-sessions">{temporaryProjects.flatMap((project) => (sessions[project.id] ?? [{ id: legacySessionId(project.id), name: project.name }]).map((session) => sessionRow(project, session, true)))}{!temporaryProjects.length && temporaryFilter ? <p className="sidebar-empty">{t("此机器暂无临时会话")}</p> : null}</div> : null}
    </section>
    <div className="sidebar-section-heading agents-heading" onContextMenu={openRecentMenu} onKeyDown={(event) => { if (isContextMenuKey(event)) openRecentMenu(event) }}><button ref={recentTrigger} data-a="agents-toggle" aria-expanded={agentsOpen} onClick={() => setAgentsOpen(!agentsOpen)} onKeyDown={(event) => { if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') { event.preventDefault(); setAgentsOpen(event.key === 'ArrowRight') } }}><span className="sidebar-heading-label">{t("最近")}</span><Icon name="chev" className={`s chev sidebar-disclosure${agentsOpen ? ' open' : ''}`} /></button>
      {menuId === 'agents-filter' ? <MenuSurface ref={recentMenu} label={t("筛选最近终端")}>{FILTERS.map((filter) => <MenuItem key={filter.id} role="menuitemcheckbox" aria-checked={filters.includes(filter.id)} onClick={() => setFilters((value) => value.includes(filter.id) ? value.filter((item) => item !== filter.id) : [...value, filter.id])}><span className="filter-check">{filters.includes(filter.id) ? <Icon name="check" className="s" /> : null}</span>{filter.name}</MenuItem>)}</MenuSurface> : null}
    </div>
    {agentsOpen ? <div className="sidebar-agents">{recent.map(({ term, project, status }) => {
      const session = sessions[term.projectId]?.find((item) => item.id === sessionOf(term))
      const name = termName(term)
      return <div className={`sidebar-term ${activeId === term.id ? 'on' : ''}`} key={term.id} {...nativeMenu(term.projectId, 'terminal', (action) => { if (action === 'rename') beginRename('term', term.id); if (action === 'remove') onCloseTerm(term.id) })}>
        {editing?.kind === 'term' && editing.id === term.id ? <NameEditor initial={name} onCancel={finishRename} onSave={async (value) => { await onRenameTerm(term.id, value); finishRename() }} /> : <>
          <button className="sidebar-term-open" data-a="side-term" data-id={term.id} data-status={status.activity} title={`${name} · ${status.label}\n${project.name} / ${session?.name}`} aria-label={`${name} · ${status.label} · ${project.name} / ${session?.name}`} onClick={() => {
            if (project.temporary) setTemporaryOpen(true)
            else {
              setCollapsed((value) => ({ ...value, [project.id]: false }))
              setProjectsOpen(true)
            }
            onTerm(term.id)
          }} onKeyDown={(event) => { if (event.key === 'F2') { event.preventDefault(); beginRename('term', term.id) } }}><span className={`dot terminal-status ${status.color}${status.spinning ? ' spinning' : ''}`} role="img" aria-label={status.label} /><span className="grow"><span className="agent-terminal-name">{name}</span><small>{project.name} / {session?.name}</small></span></button>
        </>}
      </div>
    })}{!recent.length ? <p className="sidebar-empty">{t("没有符合筛选条件的终端")}</p> : null}</div> : null}
  </>
}
