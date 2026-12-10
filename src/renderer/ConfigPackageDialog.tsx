import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { t } from '../shared/i18n'
import { PRESETS, hostDisplayName, type Database } from '../shared/types'
import type { PackageCatalog, PackageDatabase, PackageImportSelection, PackageItem, PackageKind, PackagePlan, PackageResourceBranch, PackageResourceKind, PackageResult, PackageScope } from '../shared/config-package'
import { Icon } from './icons'
import { ResourceDialog } from './ResourceDialog'

type Mode = 'export' | 'import'
type ConfigState = Pick<Database, 'hosts' | 'custom'>
type DialogProps = { mode: Mode; data: ConfigState; scope?: PackageScope; returnFocus?: HTMLElement | null; onClose: () => void; onApply: (data: PackageDatabase) => void }
type Group = { id: PackageKind; title: string; items: PackageItem[] }
const message = (value: unknown) => value instanceof Error ? value.message : String(value)
const actionable = (item: PackagePlan['items'][number]) => item.state === 'add' || item.state === 'replace'

function labeledGroups(items: PackageItem[], scope?: PackageScope): Group[] {
  const groups: Group[] = [
    { id: 'texts', title: t("常用文本"), items: [] },
    { id: 'hosts', title: t("远程机器"), items: [] },
    { id: 'executors', title: t("执行器与模板"), items: [] },
    { id: 'skills', title: 'Skill', items: [] },
    { id: 'mcp', title: 'MCP', items: [] }
  ]
  for (const item of items) groups.find((group) => group.id === (item.kind === 'templates' || item.kind === 'bindings' ? 'executors' : item.kind))?.items.push(item)
  return scope ? groups.filter((group) => group.id === scope.kind) : groups
}

function toggleSet<T>(current: Set<T>, values: T[], enabled: boolean) {
  const next = new Set(current)
  for (const value of values) {
    if (enabled) next.add(value)
    else next.delete(value)
  }
  return next
}

function GroupCheck({ name, ids, chosen, disabled, onSelect }: {
  name: string; ids: string[]; chosen: Set<string>; disabled: boolean; onSelect: (ids: string[], enabled: boolean) => void
}) {
  const checked = ids.filter((id) => chosen.has(id)).length
  return <input ref={(input) => { if (input) input.indeterminate = checked > 0 && checked < ids.length }} type="checkbox"
    aria-label={t("选择 {{0}}", name)} checked={ids.length > 0 && checked === ids.length}
    disabled={disabled || !ids.length} onChange={(event) => onSelect(ids, event.target.checked)} />
}

function PackagePicker({ items, data, catalog, scope, choices, passwords, busy, plans, onSelect, onPassword, onReplace, resourceTree }: {
  items: PackageItem[]; data: ConfigState; catalog: PackageCatalog; scope?: PackageScope; choices: Set<string>; passwords: Set<string>; busy: boolean;
  plans?: PackagePlan; onSelect: (ids: string[], enabled: boolean) => void; onPassword: (id: string, selected: boolean) => void;
  onReplace?: (id: string, replace: boolean) => void; resourceTree?: (kind: PackageResourceKind) => ReactNode
}) {
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set(scope ? [scope.kind] : ['hosts', 'texts']))
  const available = items.filter((item) => !item.error).map((item) => item.id)
  const planById = new Map(plans?.items.map((item) => [item.id, item]))
  const agentName = (id: string) => [...PRESETS, ...data.custom].find((agent) => agent.id === id)?.name || id
  const hostName = (id: string) => catalog.sources.find((source) => source.id === id)?.name ||
    (data.hosts.some((host) => host.id === id) ? hostDisplayName(data.hosts.find((host) => host.id === id)!) : id)
  return <>
    <div className="config-package-toolbar">
      <strong>{onReplace ? t("选择要导入的内容") : t("选择要导出的内容")}</strong>
      <span className="settings-actions">
        <button type="button" className="btn ghost settings-link" disabled={busy || !available.length} onClick={() => onSelect(available, true)}>{t("全选")}</button>
        <button type="button" className="btn ghost settings-link" disabled={busy || !choices.size} onClick={() => onSelect([...choices], false)}>{t("清空")}</button>
      </span>
    </div>
    <div className="config-package-list">
      {labeledGroups(items, scope).map((group) => {
        const ids = group.items.filter((item) => !item.error).map((item) => item.id)
        const open = expanded.has(group.id), controlId = 'package-group-' + group.id
        const tree = group.id === 'skills' || group.id === 'mcp' ? resourceTree?.(group.id) : undefined
        const partitions = new Map<string, PackageItem[]>()
        for (const item of group.items) {
          const label = item.source ? [hostName(item.source), item.agent ? agentName(item.agent) : ''].filter(Boolean).join(' · ') :
            group.id === 'texts' ? item.detail || '' : ''
          const entries = partitions.get(label)
          if (entries) entries.push(item)
          else partitions.set(label, [item])
        }
        return <section key={group.id} className="config-package-group">
          <div className="config-package-group-bar">
            <button type="button" className="ib" aria-expanded={open} aria-controls={controlId} aria-label={t("展开或收起 {{0}}", group.title)}
              onClick={() => setExpanded(toggleSet(expanded, [group.id], !open))}><Icon name="chev" /></button>
            <label><GroupCheck name={group.title} ids={ids} chosen={choices} disabled={busy} onSelect={onSelect} /><strong>{group.title}</strong></label>
            <small>{ids.filter((id) => choices.has(id)).length} / {ids.length}</small>
          </div>
          <div className="config-package-children" id={controlId} hidden={!open}>
            {tree || [...partitions].map(([label, entries]) => <div className="config-package-partition" key={label}>
              {label ? <label className="config-package-scope">
                <GroupCheck name={label} ids={entries.filter((item) => !item.error).map((item) => item.id)} chosen={choices} disabled={busy} onSelect={onSelect} />{label}
              </label> : null}
              {entries.map((item) => {
                const plan = planById.get(item.id)
                return <div className="config-package-item" key={item.id}>
                  <label className="config-package-choice">
                    <input aria-label={item.name} type="checkbox" checked={choices.has(item.id)} disabled={busy || !!item.error}
                      onChange={(event) => onSelect([item.id], event.target.checked)} />
                    <span>{item.name}
                      {item.detail && group.id !== 'texts' ? <small>{item.detail}</small> : null}
                      {item.kind === 'bindings' ? <small>{t("执行器绑定")}</small> : null}
                      {item.error || plan?.reason ? <small>{item.error || plan?.reason}</small> : null}
                    </span>
                  </label>
                  {plan && (plan.state === 'keep' || plan.state === 'replace') ? <select className="sel"
                    aria-label={t("{{0}} 的冲突处理", item.name)} disabled={busy} value={plan.state}
                    onChange={(event) => onReplace?.(item.id, event.target.value === 'replace')}>
                    <option value="keep">{t("保留现有")}</option><option value="replace">{t("使用导入版本")}</option>
                  </select> : plan ? <small>{plan.state === 'blocked' ? t("跳过") : t("新增")}</small> : null}
                  {item.password ? <label className="config-package-password">
                    <input type="checkbox" checked={passwords.has(item.id)} disabled={busy || !choices.has(item.id) || plan?.state === 'keep'}
                      onChange={(event) => onPassword(item.id, event.target.checked)} />
                    {onReplace ? t("同时导入 SSH 登录密码") : t("同时导出 SSH 登录密码")}
                  </label> : null}
                </div>
              })}
            </div>)}
            {!group.items.length && !tree ? <small>{t("没有可选条目")}</small> : null}
          </div>
        </section>
      })}
    </div>
  </>
}

function ResourceTreeBranch({ name, items, choices, busy, onSelect, onExpand, children }: {
  name: string; items: PackageItem[]; choices: Set<string>; busy: boolean; onSelect: (ids: string[], selected: boolean) => void
  onExpand?: () => void; children: ReactNode
}) {
  const [expanded, setExpanded] = useState(false)
  const content = useId()
  const ids = items.filter((item) => !item.error).map((item) => item.id)
  return <li className="config-package-tree-branch">
    <div className="config-package-tree-node">
      <button type="button" className="ib" disabled={busy} aria-expanded={expanded} aria-controls={content} aria-label={t("展开或收起 {{0}}", name)}
        onClick={() => { setExpanded(!expanded); if (!expanded) onExpand?.() }}><Icon name="chev" /></button>
      <label><GroupCheck name={name} ids={ids} chosen={choices} disabled={busy} onSelect={onSelect} />{name}</label>
      {ids.length ? <small>{ids.filter((id) => choices.has(id)).length} / {ids.length}</small> : null}
    </div>
    <ul id={content} hidden={!expanded}>{children}</ul>
  </li>
}

function ResourceExportTree({ kind, data, scope, choices, busy, onSelect, onScan }: {
  kind: PackageResourceKind; data: ConfigState; scope?: PackageScope; choices: Set<string>; busy: boolean
  onSelect: (ids: string[], selected: boolean) => void; onScan: (kind: PackageResourceKind, host: string) => Promise<PackageResourceBranch[]>
}) {
  const [hosts, setHosts] = useState(new Map<string, { loading?: boolean; branches?: PackageResourceBranch[]; error?: string }>())
  const update = (id: string, state: NonNullable<ReturnType<typeof hosts.get>>) => setHosts((current) => new Map(current).set(id, state))
  async function load(id: string) {
    const status = hosts.get(id)
    if (busy || status?.loading || status?.branches) return
    update(id, { loading: true })
    try { update(id, { branches: (await onScan(kind, id)).filter((branch) => branch.error || branch.items.length) }) }
    catch (error) { update(id, { error: message(error) }) }
  }
  return <ul className="config-package-resource-tree" aria-label={kind === 'skills' ? t("Skill 来源") : t("MCP 来源")}>
    {data.hosts.filter((host) => host.on && (!scope || host.id === scope.hostId)).map((host) => {
      const state = hosts.get(host.id)
      return <ResourceTreeBranch key={host.id} name={hostDisplayName(host)} items={state?.branches?.flatMap((branch) => branch.items) || []}
        choices={choices} busy={busy} onSelect={onSelect} onExpand={() => void load(host.id)}>
        {state?.loading ? <li role="status">{t("正在读取…")}</li> : null}
        {state?.error ? <li role="alert">{state.error} <button className="btn ghost settings-link" disabled={busy} onClick={() => void load(host.id)}>{t("重试")}</button></li> : null}
        {state?.branches?.length === 0 ? <li><small>{t("没有可选条目")}</small></li> : null}
        {state?.branches?.map((branch) => <ResourceTreeBranch key={branch.executorId}
          name={[...PRESETS, ...data.custom].find((agent) => agent.id === branch.executorId)?.name || branch.executorId}
          items={branch.items} choices={choices} busy={busy} onSelect={onSelect}>
          {branch.error ? <li role="alert">{branch.error}</li> : null}
          {branch.items.map((item) => <li className="config-package-tree-leaf" key={item.id}>
            <label className="config-package-choice"><input type="checkbox" checked={choices.has(item.id)} disabled={busy || !!item.error}
              onChange={(event) => onSelect([item.id], event.target.checked)} /><span>{item.name}{item.error ? <small>{item.error}</small> : null}</span></label>
          </li>)}
        </ResourceTreeBranch>)}
      </ResourceTreeBranch>
    })}
  </ul>
}

export function ConfigPackageDialog(props: DialogProps) {
  const { data, mode, scope, onClose, onApply } = props
  const [catalog, setCatalog] = useState<PackageCatalog>()
  const [items, setItems] = useState<PackageItem[]>([])
  const [choices, setChoices] = useState(new Set<string>())
  const [passwords, setPasswords] = useState(new Set<string>())
  const [replaces, setReplaces] = useState(new Set<string>())
  const [targets, setTargets] = useState<Record<string, string>>({})
  const [plan, setPlan] = useState<PackagePlan>()
  const [busy, setBusy] = useState(false)
  const [resourceScans, setResourceScans] = useState(0)
  const [planning, setPlanning] = useState(false)
  const [error, setError] = useState('')
  const [saved, setSaved] = useState('')
  const [result, setResult] = useState<PackageResult>()
  const [undone, setUndone] = useState(false)
  const [retry, setRetry] = useState(0)
  const [revision, setRevision] = useState(0)
  const current = useRef<{ catalog?: string; undo?: string }>({})
  const importMode = mode === 'import'
  const canPreview = !!catalog && importMode && !result
  const active = plan?.items.filter(actionable).length || 0
  const applied = result || saved || undone
  const selection = () => ({ ids: [...choices], passwords: [...passwords].filter((id) => choices.has(id)) })

  useEffect(() => () => {
    for (const id of [current.current.catalog, current.current.undo]) if (id) void window.awb.closeConfigPackage(id).catch(() => {})
  }, [])

  useEffect(() => {
    let stale = false
    const load = async () => {
      setBusy(true)
      let opened: PackageCatalog | null = null
      try {
        opened = importMode ? await window.awb.openConfigPackage(scope) : await window.awb.beginConfigExport(scope)
        if (stale || !opened) return
        if (current.current.catalog) void window.awb.closeConfigPackage(current.current.catalog).catch(() => {})
        current.current.catalog = opened.id
        setCatalog(opened)
        setItems(opened.items)
        setChoices(new Set(importMode ? opened.items.filter((item) => !item.error).map((item) => item.id) : []))
        setTargets(Object.fromEntries(opened.sources.map((source) => [source.id, source.suggestedTarget])))
      } catch (reason) { if (!stale) setError(message(reason)) }
      finally {
        if (stale && opened) void window.awb.closeConfigPackage(opened.id).catch(() => {})
        if (!stale) setBusy(false)
      }
    }
    void load()
    return () => { stale = true }
  }, [importMode, scope, retry])

  useEffect(() => {
    if (!catalog || !canPreview) return
    let stale = false
    const timer = window.setTimeout(() => {
      setPlanning(true)
      const options: PackageImportSelection = { ids: [...choices], passwords: [...passwords].filter((id) => choices.has(id)),
        targets, replace: [...replaces].filter((id) => choices.has(id)) }
      void window.awb.previewConfigPackage(catalog.id, options).then((next) => { if (!stale) setPlan(next) })
        .catch((reason) => { if (!stale) setError(message(reason)) })
        .finally(() => { if (!stale) setPlanning(false) })
    }, 120)
    return () => { stale = true; window.clearTimeout(timer) }
  }, [catalog, canPreview, choices, passwords, replaces, targets, revision])

  function invalidate() { setPlan(undefined); setError('') }
  function select(ids: string[], enabled: boolean) {
    invalidate()
    setChoices((current) => toggleSet(current, ids, enabled))
    if (!enabled) {
      setPasswords((current) => toggleSet(current, ids, false))
      setReplaces((current) => toggleSet(current, ids, false))
    }
  }
  async function scanResources(kind: PackageResourceKind, hostId: string) {
    if (!catalog) return []
    setResourceScans((count) => count + 1)
    try {
      const branches = await window.awb.scanConfigResourceTree(catalog.id, kind, hostId)
      const entries = branches.flatMap((branch) => branch.items)
      setItems((current) => [...current.filter((item) => item.kind !== kind || item.source !== hostId), ...entries])
      return branches
    } finally { setResourceScans((count) => count - 1) }
  }
  async function act() {
    if (busy || !catalog) return
    setBusy(true); setError('')
    try {
      if (importMode && plan) {
        const next = await window.awb.importConfigPackage(catalog.id, plan.id)
        current.current.undo = next.undo
        setResult(next)
        onApply(next.database)
      } else if (!importMode) {
        const filename = await window.awb.exportConfigPackage(catalog.id, selection())
        if (filename) setSaved(filename)
      }
    } catch (reason) {
      setError(message(reason))
      if (importMode) {
        setPlan(undefined)
        setRevision((value) => value + 1)
      }
    }
    finally { setBusy(false) }
  }
  async function undo() {
    if (!result?.undo || busy) return
    setBusy(true); setError('')
    try { onApply(await window.awb.undoConfigImport(result.undo)); setUndone(true) }
    catch (reason) { setError(message(reason)) }
    finally { setBusy(false) }
  }
  function reopen() {
    setCatalog(undefined); setItems([]); invalidate(); setPasswords(new Set()); setReplaces(new Set())
    setRetry((value) => value + 1)
  }

  const buttonLabel = importMode ? t("确认导入") : t("选择保存位置")
  const title = importMode ? (result ? t("导入结果") : catalog ? t("导入预览") : t("导入配置")) : (saved ? t("导出结果") : t("导出配置"))
  return <ResourceDialog className="settings-dialog settings-dialog-wide config-package-dialog" title={title} busy={busy} returnFocus={props.returnFocus} onClose={onClose} footer={<>
    {catalog && !applied ? <span className="config-package-summary resource-help" role="status">
      {importMode ? plan ? t("将应用 {{0}} 项 · 跳过 {{1}} 项", active, plan.items.length - active) : planning ? t("正在生成预览…") : null : t("已选 {{0}} 项", choices.size)}
      {passwords.size ? ' · ' + t("含 {{0}} 个 SSH 登录密码", passwords.size) : null}
    </span> : null}
    {applied ? <>
      {result?.undo && !undone ? <button className="btn" disabled={busy} onClick={() => void undo()}>{t("撤销本次导入")}</button> : null}
      <button className="btn pri" disabled={busy} onClick={onClose}>{t("完成")}</button>
    </> : <>
      <button className="btn ghost" disabled={busy} onClick={onClose}>{t("取消")}</button>
      {!catalog ? <button className="btn pri" disabled={busy} onClick={reopen}>{importMode ? t("选择配置包") : t("重试")}</button> :
        <button className="btn pri" disabled={busy || resourceScans > 0 || (importMode ? !plan || !active : !choices.size)} onClick={() => void act()}>{buttonLabel}</button>}
    </>}
  </>}>
    {undone ? <p role="status">{t("已撤销导入")}</p> : result ? <>
      <p role="status">{t("已应用 {{0}} 项 · 跳过 {{1}} 项", result.applied, result.skipped)}</p>
      {result.errors.map((item) => <p key={item.id} className="file-error" role="alert">{item.name} · {item.error}</p>)}
    </> : saved ? <p role="status">{t("已导出 {{0}}", saved)}</p> : catalog ? <>
      {importMode ? <div className="config-package-file">
        <Icon name="file" /><strong>{catalog.name}</strong>
        <button type="button" className="btn ghost settings-link" disabled={busy} onClick={reopen}>{t("重新选文件")}</button>
      </div> : null}
      {importMode && catalog.sources.filter((source) => items.some((item) => item.source === source.id)).map((source) =>
        <label key={source.id} className="config-package-mapping">
          <span>{t("{{0}} 的目标机器", source.name)}</span>
          <select className="sel" value={targets[source.id] || ''} disabled={busy} onChange={(event) => { invalidate(); setTargets({ ...targets, [source.id]: event.target.value }) }}>
            <option value="">{t("跳过未映射资源")}</option>
            {items.some((item) => item.kind === 'hosts' && item.id === 'hosts:' + source.id) ? <option value="$new">{t("从包中导入机器")}</option> : null}
            {data.hosts.map((host) => <option value={host.id} key={host.id}>{hostDisplayName(host)}</option>)}
          </select>
        </label>)}
      <PackagePicker data={data} items={items} catalog={catalog} scope={scope} choices={choices} passwords={passwords}
        busy={busy} plans={plan} onSelect={select} onPassword={(id, value) => { invalidate(); setPasswords((current) => toggleSet(current, [id], value)) }}
        onReplace={importMode ? (id, value) => { invalidate(); setReplaces((current) => toggleSet(current, [id], value)); if (!value) setPasswords((current) => toggleSet(current, [id], false)) } : undefined}
        resourceTree={importMode ? undefined : (kind) => <ResourceExportTree kind={kind} data={data} scope={scope} choices={choices} busy={busy} onSelect={select} onScan={scanResources} />} />
      {!importMode && passwords.size > 0 ? <p className="settings-warning resource-help">{t("勾选的 SSH 登录密码将以明文写入 ZIP。")}</p> : null}
      {!importMode ? <p className="resource-help">{t("私钥、证书、SSH Agent 凭证、MCP 请求头和已识别的密钥不随包导出。请检查自定义文本、命令和 MCP 配置。")}</p> : null}
    </> : <p className="resource-help" role="status">{busy ? t("正在读取…") : t("选择 Pello ZIP 配置包以预览")}</p>}
    {error ? <p className="file-error" role="alert">{error}</p> : null}
  </ResourceDialog>
}
