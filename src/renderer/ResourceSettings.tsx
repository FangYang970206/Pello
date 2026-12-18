import * as Tabs from '@radix-ui/react-tabs'
import { SettingsSwitch } from './SettingsSwitch'
import { t } from '../shared/i18n'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { PRESETS, hostDisplayName, type ResourcePage, type ResourceTarget, type ResourceItem, type ResourceDetail } from '../shared/types'
import { executorTemplate } from '../shared/executor'
import { ResourceMachineSelect } from './ResourceMachineSelect'
import { ResourceDistribution, type ResourceSettingsState, type ResourceKind } from './ResourceDistribution'
import { ResourceDialog } from './ResourceDialog'
import { isContextMenuKey } from './menu-interaction'
import { ResourceItemMenu } from './ResourceItemMenu'
import { Icon } from './icons'
import { SkillRecommendations } from './SkillRecommendations'
import { SkillReadme } from './SkillReadme'
import { ConfigPackageDialog } from './ConfigPackageDialog'
import type { PackageDatabase } from '../shared/config-package'

export function ResourceSettings({ kind, state, hostId, onHost, onManageTemplate, onPackageData }: {
  kind: ResourceKind; state: ResourceSettingsState; hostId: string; onHost: (id: string) => void; onManageTemplate: (agent: string, id?: string) => void
  onPackageData: (data: PackageDatabase) => void
}) {
  const [agent, setAgent] = useState('claude')
  const restoreFocus = useRef<'agent' | 'machine' | null>(null)
  const tabs = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const target = restoreFocus.current
    restoreFocus.current = null
    if (!target) return
    const selector = target === 'agent' ? '[role=tab][aria-selected=true]' : '.resource-machine-field select'
    tabs.current?.querySelector<HTMLElement>(selector)?.focus()
  }, [agent, hostId])
  const currentAgent = [...PRESETS, ...state.custom].some((item) => item.id === agent) ? agent : 'claude'
  const template = executorTemplate(state, hostId, currentAgent)
  const host = state.hosts.find((item) => item.id === hostId)
  const key = JSON.stringify([host, currentAgent, template?.id, template?.name, template?.mcpPath, template?.skillPath, template?.skillConfigPath, template?.format, template?.skillAdapter])
  return <Tabs.Root ref={tabs} value={currentAgent} activationMode="manual" onValueChange={(next) => {
    restoreFocus.current = 'agent'
    setAgent(next)
  }}>
    <ResourceScopeList key={key} kind={kind} state={state} hostId={hostId} agent={currentAgent} onManageTemplate={onManageTemplate} onPackageData={onPackageData}
      onHost={(next) => { restoreFocus.current = 'machine'; onHost(next) }} />
  </Tabs.Root>
}

function ResourceScopeList({ kind, state, hostId, agent, onHost, onManageTemplate, onPackageData }: {
  kind: ResourceKind; state: ResourceSettingsState; hostId: string; agent: string;
  onHost: (id: string) => void; onManageTemplate: (agent: string, id?: string) => void
  onPackageData: (data: PackageDatabase) => void
}) {
  const [menuItem, setMenuItem] = useState<ResourceItem | null>(null)
  const scope = { hostId, executorId: agent }
  const packageScope = useMemo(() => ({ hostId, executorId: agent, kind }), [hostId, agent, kind])
  const template = executorTemplate(state, hostId, agent)
  const choices = [...PRESETS, ...state.custom]
  const builtin = PRESETS.some((item) => item.id === agent)
  const [targets, setTargets] = useState<ResourceTarget[]>([])
  const [page, setPage] = useState(1)
  const [query, setQuery] = useState('')
  const [loaded, setLoaded] = useState<{ query: string; page: number; result: ResourcePage } | null>(null)
  const listing = loaded?.query === query && loaded.page === page ? loaded.result : null
  const [error, setError] = useState('')
  const [locationError, setLocationError] = useState('')
  const [adding, setAdding] = useState(false)
  const [packageMode, setPackageMode] = useState<'import' | 'export'>()
  const addButton = useRef<HTMLButtonElement>(null)
  const [recommending, setRecommending] = useState(false)
  const [busy, setBusy] = useState(false)
  const [tick, setTick] = useState(0)
  const [details, setDetails] = useState<ResourceDetail | null>(null)
  const detailOpener = useRef<HTMLButtonElement | null>(null)
  const [pending, setPending] = useState<string | null>(null)
  const [deleting, setDeleting] = useState<ResourceItem | null>(null)
  const [deleteError, setDeleteError] = useState('')
  const target = targets.find((item) => item.id === agent)
  const host = state.hosts.find((item) => item.id === hostId)
  const searchLabel = kind === 'mcp' ? t("搜索 MCP") : t("搜索 Skill")
  const paths = template || target
  const resourcePath = kind === 'mcp' ? paths?.mcpPath : paths?.skillPath
  const missing = (!builtin && !template) || (!!paths && !resourcePath)
  useEffect(() => {
    let stopped = false
    void window.awb.resourceTargets(hostId).then((value) => { if (!stopped) setTargets(value) }).catch((reason) => { if (!stopped) setLocationError(String(reason)) })
    return () => { stopped = true }
  }, [hostId])
  useEffect(() => {
    let stopped = false
    setError('')
    if (!missing) void window.awb.resourceList(kind, { hostId, executorId: agent }, page, query).then((result) => { if (!stopped) setLoaded({ query, page, result }) })
      .catch((reason) => { if (!stopped) setError(String(reason)) })
    return () => { stopped = true }
  }, [kind, hostId, agent, page, query, tick, missing])
  async function inspect(item: ResourceItem, opener: HTMLButtonElement) {
    detailOpener.current = opener
    setPending(item.path + item.name); setError('')
    try { setDetails(await window.awb.resourceDetail(kind, scope, item)) }
    catch (reason) { setError(String(reason)) } finally { setPending(null) }
  }
  async function toggle(item: ResourceItem) {
    if (pending) return
    setPending(item.path + item.name); setError('')
    const enabled = item.enabled === false
    try {
      await window.awb.resourceToggle(kind, scope, item, enabled)
      setLoaded((current) => current && { ...current, result: { ...current.result, items: current.result.items.map((entry) =>
        entry.path === item.path && entry.name === item.name ? { ...entry, enabled } : entry) } })
      setTick((value) => value + 1)
    }
    catch (reason) { setError(String(reason)) } finally { setPending(null) }
  }
  async function openFolder(item: ResourceItem) {
    setPending(item.path + item.name); setError('')
    try { await window.awb.openSkillFolder(scope, item) }
    catch (reason) { setError(String(reason)) } finally { setPending(null) }
  }
  async function removeSkill() {
    if (!deleting || busy) return
    setBusy(true); setDeleteError('')
    try { await window.awb.deleteSkill(scope, deleting); setDeleting(null); setTick((value) => value + 1) }
    catch (reason) { setDeleteError(String(reason)) } finally { setBusy(false) }
  }
  return <div className="group resources">
    {packageMode ? <ConfigPackageDialog mode={packageMode} scope={packageScope} data={state}
      returnFocus={packageMode === 'import' ? addButton.current : undefined} onClose={() => setPackageMode(undefined)}
      onApply={(database) => { onPackageData(database); setTick((value) => value + 1) }} /> : null}
    {recommending ? <SkillRecommendations onClose={() => setRecommending(false)} /> : null}
    {details ? <ResourceDialog className="settings-dialog settings-dialog-narrow" title={details.name} compact={kind === 'skills'} dismissOnBackdrop returnFocus={detailOpener.current} onClose={() => setDetails(null)} footer={<button className="btn pri" onClick={() => setDetails(null)}>{t("关闭")}</button>}>
      <div className="resource-details">
        <p>{host ? `${hostDisplayName(host)} · ` : ''}{choices.find((item) => item.id === agent)?.name}</p>
        <p className="mono">{details.path}</p>
        <p>{details.enabled === false ? t("已停用") : t("已启用")}{details.transport ? ` · ${details.transport}` : ''}</p>
        {details.description ? <p>{details.description}</p> : null}
      </div>
      {details.notice ? <p className="resource-help">{details.notice}</p> : null}{kind === 'skills' ? <SkillReadme content={details.content} /> : <pre className="resource-content">{details.content}</pre>}
    </ResourceDialog> : null}
    {deleting ? <ResourceDialog className="settings-dialog settings-dialog-narrow" title={t("删除 Skill")} onClose={() => setDeleting(null)} busy={busy} footer={<>
      <button className="btn ghost" disabled={busy} onClick={() => setDeleting(null)}>{t("取消")}</button><button className="btn dangerf" disabled={busy} onClick={() => void removeSkill()}>{busy ? t("正在删除…") : t("删除")}</button>
    </>}><p>{t("将 ")}<strong>{deleting.name}</strong> {t(" 的文件夹及附属文件移到系统回收站，可从回收站恢复。共享此目录的其他 Agent 也会受影响。")}</p>
      <p className="resource-path">{deleting.path}</p>{deleteError ? <p className="file-error" role="alert">{deleteError}</p> : null}
    </ResourceDialog> : null}
    <div className="settings-toolbar">
      <ResourceMachineSelect showIcon hosts={state.hosts} value={hostId} onChange={onHost} />
      <span className="resource-header-actions"><button className="btn" disabled={missing || !host?.on} onClick={() => setPackageMode('export')}>{t("导出")}</button>
        {kind === 'skills' ? <button className="btn" onClick={() => setRecommending(true)}>{t("推荐")}</button> : null}
        <button ref={addButton} className="btn pri" aria-label={kind === 'mcp' ? t("添加 MCP") : undefined} onClick={() => setAdding(true)}>{t("添加")}</button></span>
    </div>
    <Tabs.List className="resource-agents" aria-label="Code Agent">
      {choices.map((item) => <Tabs.Trigger key={item.id} className="btn" value={item.id}>{item.name}</Tabs.Trigger>)}
    </Tabs.List>
    {choices.filter((item) => item.id !== agent).map((item) => <Tabs.Content key={item.id} value={item.id} />)}
    <Tabs.Content value={agent}>
      <div className="resource-location"><Icon name={missing ? 'info' : 'file'} /><div>
        {missing ? <span>{template ? t("模板尚未填写资源路径") : t("请为当前机器上的执行器选择模板")}</span> : <>
          <b>{template?.name || t("原生默认")}</b>
          {resourcePath ? <div className="mono resource-help">{resourcePath}</div> : null}
        </>}
      </div><button className="btn ghost settings-link" onClick={() => onManageTemplate(agent, missing ? template?.id : undefined)}>{template && missing ? t("编辑模板") : missing ? t("选择模板") : t("管理模板")}</button></div>
      {adding ? <ResourceDistribution kind={kind} state={state} current={scope} currentValid={!missing && !!host?.on} onRefresh={() => setTick((value) => value + 1)}
        onPackage={() => { setAdding(false); setPackageMode('import') }} onClose={() => setAdding(false)} /> : null}
      {error ? <p role="alert" className="file-error">{error}</p> : null}
      {!error && !resourcePath && locationError ? <p role="alert" className="file-error">{locationError}</p> : null}
      <div className="resource-controls">
        <div className="settings-icon-field"><Icon name="search" /><input className="tx" type="search" aria-label={searchLabel} placeholder={searchLabel} value={query}
          onChange={(event) => { setQuery(event.target.value); setPage(1) }} /></div>
        {listing ? <span className="resource-help" role="status">{t("{{0}} 项", listing.total)}</span> : null}
      </div>
      {listing?.errors.map((value) => <p key={value} className="file-error" role="alert">{value}</p>)}
      <div className="card">
        {!listing ? missing || error ? <div className="settings-empty"><strong>{missing ? t("尚未配置资源位置") : t("无法读取资源")}</strong>
          {missing ? t("为当前机器和执行器选择模板后即可查看。") : null}</div> : <div className="settings-empty" role="status">{t("正在读取…")}</div> : listing.items.length ? listing.items.map((item) => <div className="srow resource-item" key={item.path + item.name}
          onContextMenu={(event) => {
            if (kind !== 'skills' || hostId !== 'local') return
            event.preventDefault()
            if (!pending && !busy) setMenuItem(item)
          }}
          onKeyDown={(event) => {
            if (kind !== 'skills' || hostId !== 'local' || !isContextMenuKey(event)) return
            event.preventDefault()
            if (!pending && !busy) setMenuItem(item)
          }}>
          {kind === 'skills' ? <button className="resource-name resource-open" disabled={!!pending} onClick={(event) => void inspect(item, event.currentTarget)}>{item.name}</button> : <b className="resource-name">{item.name}</b>}<span className="grow" />
          <button className="ib" aria-label={t("查看 {{0}} 详情", item.name)} disabled={!!pending} onClick={(event) => void inspect(item, event.currentTarget)}><Icon name="eye" /></button>
          <SettingsSwitch checked={item.enabled !== false} aria-label={t("启用 {{0}}", item.name)} aria-disabled={pending ? true : undefined}
            onCheckedChange={() => void toggle(item)} />
          {kind === 'skills' && hostId === 'local' ? <ResourceItemMenu open={menuItem === item} onOpenChange={open => setMenuItem(open ? item : null)} name={item.name} disabled={!!pending || busy} onOpen={() => void openFolder(item)} onDelete={() => { setDeleteError(''); setDeleting(item) }} /> : null}
        </div>) : <div className="settings-empty"><strong>{query ? t("没有匹配的结果") : t("尚未发现 {{0}}", kind === 'mcp' ? 'MCP' : 'Skill')}</strong>
          {query ? t("试试其他搜索词。") : t("使用「添加」把资源分发到这台机器。")}</div>}
      </div>
      {listing && listing.pages > 1 ? <div className="resource-pagination"><span>{t('共 {{0}} 项 · 第 {{1}} / {{2}} 页', listing.total, listing.page, listing.pages)}</span><span className="grow" />
        <button className="btn sm" disabled={listing.page <= 1} onClick={() => setPage(listing.page - 1)}>{t("上一页")}</button>
        <button className="btn sm" disabled={listing.page >= listing.pages} onClick={() => setPage(listing.page + 1)}>{t("下一页")}</button>
      </div> : null}
    </Tabs.Content>
  </div>
}
