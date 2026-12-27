import * as RadioGroup from '@radix-ui/react-radio-group'
import { SettingsSwitch } from './SettingsSwitch'
import { MenuItem, MenuSurface } from './MenuSurface'
import { t } from '../shared/i18n'
import { useId, useState, type ReactNode } from 'react'
import { useAnchoredMenu } from './useAnchoredMenu'
import type { Database, Executor, Host, Project, Settings, SettingsSection, ShellKind } from '../shared/types'
import { FileSearchSettings } from './FileSearchSettings'
import { PRESETS, hostDisplayName, preferredAgent, shellLabel } from '../shared/types'
import { useLocalShells } from './useLocalShells'
import { ResourceSettings } from './ResourceSettings'
import { ExecutorSettings } from './ExecutorSettings'
import { AppUpdate } from './AppUpdate'
import { ConfigPackageDialog } from './ConfigPackageDialog'
import type { PackageDatabase } from '../shared/config-package'
import { AboutView } from './AboutView'
import { CODE_FONTS, UI_FONTS } from '../shared/fonts'
import { THEMES } from '../shared/themes'
import { Icon, type IconName } from './icons'
import { activateRadioOnEnter } from './radio-interaction'

const SECTIONS: { id: SettingsSection; label: string; icon: IconName }[] = [
  { id: 'general', get label() { return t("通用") }, icon: 'sliders' },
  { id: 'look', get label() { return t("外观") }, icon: 'palette' },
  { id: 'agents', get label() { return t("执行器") }, icon: 'cpu' },
  { id: 'hosts', get label() { return t("远程机器") }, icon: 'server' },
  { id: 'mcp', label: 'MCP', icon: 'puzzle' },
  { id: 'skills', label: 'Skill', icon: 'file' },
  { id: 'keys', get label() { return t("快捷键") }, icon: 'key' },
  { id: 'about', get label() { return t("关于") }, icon: 'info' }
]

function Row({ title, desc, control, lead }: { title: ReactNode; desc?: ReactNode; control?: ReactNode; lead?: ReactNode }) {
  return (
    <div className="srow">
      {lead}
      <div className="lt">
        <b>{title}</b>
        {desc ? <small>{desc}</small> : null}
      </div>
      {control}
    </div>
  )
}

function AgentMemoryHelp({ text }: { text: string }) {
  const id = useId()
  const [dismissed, setDismissed] = useState(false)
  return <>
    <button type="button" className="agent-memory-help" aria-label={t("内存管理说明")} aria-describedby={id}
      data-dismissed={dismissed} onMouseEnter={() => setDismissed(false)} onFocus={() => setDismissed(false)} onClick={() => setDismissed(false)}
      onKeyDown={event => {
        if (event.key !== 'Escape' || dismissed) return
        event.preventDefault()
        setDismissed(true)
      }}>
      <Icon name="help" />
    </button>
    <span id={id} className="agent-memory-tooltip" role="tooltip">{text}</span>
  </>
}

function AgentMemorySettings({ settings, save }: { settings: Settings; save: (next: Settings, options?: { inlineError: boolean }) => Promise<boolean> }) {
  const config = settings.agentMemory
  const [error, setError] = useState('')
  const sleepTitle = t("自动休眠空闲 Agent")
  const limitsHelp = config.minutes === null && config.limit === null
    ? t("两项均不限，当前不会自动休眠")
    : t("留空表示不限。达到时长或数量超限时，优先休眠最久未使用的 Agent。")
  async function change(values: Partial<typeof config>) {
    const ok = await save({ ...settings, agentMemory: { ...config, ...values } }, { inlineError: true })
    setError(ok ? '' : t("无法保存内存管理设置"))
    return ok
  }
  function numberRow(field: 'minutes' | 'limit', title: string, min: number) {
    return <Row title={title} control={<input key={String(config[field])} className="tx agent-memory-number" data-k={field} aria-label={title}
      type="text" inputMode="numeric" defaultValue={config[field] ?? ''} placeholder={t("不限")}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing) return
        if (event.key === 'Escape') event.currentTarget.value = String(config[field] ?? '')
        if (event.key === 'Enter' || event.key === 'Escape') event.currentTarget.blur()
      }}
      onBlur={event => {
        const input = event.currentTarget
        const text = input.value.trim()
        const value = text === '' ? null : Number(text)
        if (value !== null && (!/^\d+$/.test(text) || !Number.isSafeInteger(value) || value < min)) {
          input.value = String(config[field] ?? '')
          setError(t("请输入不小于 {{0}} 的整数，或留空表示不限", min))
          return
        }
        input.value = String(value ?? '')
        setError('')
        if (value !== config[field]) void change({ [field]: value }).then(ok => {
          if (!ok) input.value = String(config[field] ?? '')
        })
      }} />} />
  }
  return <div className="group">
    <h2>{t("Agent 内存管理")}</h2>
    <div className="card">
      <Row title={<>{sleepTitle}{config.enabled && <AgentMemoryHelp text={limitsHelp} />}</>} desc={t("只休眠可安全恢复的后台 Agent，按 Enter 继续原对话")}
        control={<SettingsSwitch checked={config.enabled} data-a="swset" data-k="agentMemory" aria-label={sleepTitle} onCheckedChange={enabled => void change({ enabled })} />} />
      {config.enabled && <>
        {numberRow('minutes', t("后台空闲时长（分钟）"), 1)}
        {numberRow('limit', t("每台机器最多保留的后台空闲 Agent 数"), 0)}
      </>}
      {error && <div className="srow" role="alert">{error}</div>}
    </div>
  </div>
}

function ShortcutSettings() {
  const [query, setQuery] = useState('')
  const groups: { title: string; entries: [string, string][] }[] = [
    { title: t("工作台"), entries: [
      [t("新建项目"), 'Ctrl N'],
      [t("新建终端"), 'Ctrl T'],
      [t("关闭标签"), 'Ctrl W'],
      [t("切换文件面板"), 'Ctrl B'],
      [t("搜索文件"), 'Ctrl E'],
      [t("搜索内容"), 'Ctrl Shift F'],
      [t("输入框直接粘贴"), t("Ctrl 右键")],
      [t("终端直接粘贴"), t("Ctrl 右键")],
      [t("打开终端中的文件"), t("Ctrl 左键")],
      [t("打开设置"), 'Ctrl ,'],
    ] },
    { title: t("终端"), entries: [
      [t("终端搜索"), 'Ctrl F'],
      [t("终端复制 / 粘贴"), 'Ctrl C / Ctrl V'],
      [t("中断前台进程"), 'Ctrl C'],
      [t("终端程序鼠标操作"), 'Alt'],
    ] },
    { title: t("编辑与预览"), entries: [
      [t("保存当前文件"), 'Ctrl S'],
      [t("撤销文件编辑"), 'Ctrl Z'],
      [t("重做文件编辑"), 'Ctrl Shift Z'],
      [t("文件 / Diff / 媒体缩放"), `Ctrl ${t("滚轮")}`],
      [t("Markdown 正文缩窄 / 加宽 / 全宽"), 'Ctrl Alt ← / → / 0'],
      [t("Markdown 图片预览缩放"), `Ctrl ${t("滚轮")} / + / -`],
      [t("PDF 上一页"), 'PageUp'],
      [t("PDF 下一页"), 'PageDown'],
      [t("幻灯片上一页 / 下一页"), 'PageUp / PageDown'],
      [t("PDF 滚动 / 边缘翻页"), t("滚轮")],
    ] },
    { title: t("查找与替换"), entries: [
      [t("文件 / Diff 查找"), 'Ctrl F'],
      [t("文件 / Diff 替换"), 'Ctrl H'],
      [t("下一个匹配（查找框内）"), 'Enter'],
      [t("上一个匹配（查找框内）"), 'Shift Enter'],
      [t("下一个匹配"), 'F3'],
      [t("上一个匹配"), 'Shift F3'],
      [t("下一处变更"), 'F7'],
      [t("上一处变更"), 'Shift F7'],
      [t("关闭搜索"), 'Esc'],
    ] },
  ]
  const search = query.toLowerCase().trim().replaceAll(/\s*\+\s*|\s+/g, ' ')
  const matched = groups.map(({ title, entries }) => ({ title, entries: entries.filter(([label, keys]) =>
    [label, keys, title].some((value) => value.toLowerCase().includes(search))) })).filter(({ entries }) => entries.length)
  const searchLabel = t("搜索快捷键")
  return <>
    <div className="settings-icon-field shortcut-search"><Icon name="search" /><input className="tx" type="search" aria-label={searchLabel} placeholder={searchLabel} value={query} onChange={(event) => setQuery(event.target.value)} /></div>
    {matched.length ? <div className="shortcut-groups">
      {matched.map(({ title, entries }) => <section className="group" key={title}>
        <h2>{title}</h2>
        <dl className="card">
          {entries.map(([label, keys]) => <div className="shortcut-row" key={label}>
            <dt>{label}</dt><dd className="keys">{keys.split(' / ').map((combo, index) => <span className="key-alternative" key={combo}>
              {index > 0 ? <span className="key-separator">/</span> : null}
              {combo.split(' ').map((key) => <kbd key={key}>{key}</kbd>)}
            </span>)}</dd>
          </div>)}
        </dl>
      </section>)}
    </div> : <p className="settings-empty" role="status">{t("没有匹配的结果")}</p>}
  </>
}

export function SettingsView({
  section,
  settings,
  custom,
  hosts,
  templates,
  templateBindings,
  onDatabase,
  onPackageData,
  projects,
  installed,
  onSection,
  onBack,
  onSettings,
  onEditExec,
  onNewExec,
  onEditHost,
  onRemoveHost,
  onNewHost,
  onInstall,
  onLocalHost
}: {
  section: SettingsSection
  settings: Settings
  custom: Executor[]
  hosts: Host[]
  templates: Database['templates']
  templateBindings: Database['templateBindings']
  onDatabase: (next: Database) => void
  onPackageData: (next: PackageDatabase) => void
  projects: Project[]
  installed: Record<string, boolean>
  onSection: (id: SettingsSection) => void
  onBack: () => void
  onSettings: (next: Settings, options?: { inlineError: boolean }) => Promise<boolean>
  onEditExec: (id: string, hostId: string) => void
  onNewExec: (hostId: string) => void
  onEditHost: (id: string) => void
  onRemoveHost: (id: string) => void
  onNewHost: () => void
  onInstall: (name: string, cmd: string) => void
  onLocalHost: () => void
}) {
  const title = SECTIONS.find((item) => item.id === section)?.label || ''
  const resourcePage = ['agents', 'hosts', 'mcp', 'skills'].includes(section)
  const { shells, loading: shellsLoading, error: shellsError, refresh: refreshShells } = useLocalShells(section === 'general')
  const shellValue: ShellKind = settings.defShell
  const agentChoices = [
    ...PRESETS.map((item) => ({ id: item.id, name: item.name, installed: !!installed[item.cmd] })),
    ...custom.map((item) => ({ id: item.id, name: item.name, installed: true })),
    { id: 'shell', name: t("仅 Shell"), installed: true }
  ]
  const agentValue = preferredAgent(settings.defAgent, agentChoices)
  const agentLabel = agentChoices.find((item) => item.id === agentValue)?.name || t("仅 Shell")
  const [agentOpen, setAgentOpen] = useState(false)
  const [selectedHost, setSelectedHost] = useState('local')
  const [templateId, setTemplateId] = useState<string>()
  const [bindingFocus, setBindingFocus] = useState<string>()
  const [packageMode, setPackageMode] = useState<'import' | 'export'>()
  const hostId = hosts.some((host) => host.id === selectedHost) ? selectedHost : 'local'
  const resourceState = { hosts, custom, templates, templateBindings }
  const agentMenu = useAnchoredMenu(agentOpen, () => setAgentOpen(false))
  let body: ReactNode = null
  if (section === 'general') {
    body = (
      <>
        <div className="group">
          <h2>{t("语言")}</h2>
          <div className="card"><Row title={t("应用语言")} desc={t("立即生效，重启后保留")} control={<select className="sel" aria-label={t("应用语言")} data-set="language" value={settings.language || 'zh-CN'} onChange={(event) => onSettings({ ...settings, language: event.target.value === 'en' ? 'en' : 'zh-CN' })}><option value="zh-CN">{t("简体中文")}</option><option value="en">English</option></select>} /></div>
        </div>
        <AppUpdate settings={settings} onSettings={onSettings} />
        <div className="group">
          <h2>{t("终端")}</h2>
          <div className="card">
            <Row
              title={t("默认 Shell")}
              desc={<>{shellsLoading ? t("正在检测本机 Shell…") : shellsError || t("新建终端时预选")} <button className="btn sm ghost" type="button" disabled={shellsLoading} onClick={refreshShells}>{t("重新检测")}</button></>}
              control={
                <select
                  className="sel"
                  aria-label={t("默认 Shell")}
                  value={shellValue}
                  disabled={shellsLoading || !shells.length}
                  data-set="defShell"
                  onChange={(e) => {
                    const next = shells.find((item) => item.id === e.target.value)?.id
                    if (next) onSettings({ ...settings, defShell: next })
                  }}
                >
                  {!shells.some((item) => item.id === shellValue) ? <option value={shellValue} disabled>{shellLabel(shellValue)}{t('（')}{shellsLoading ? t("检测中") : t("未检测到")}{t('）')}</option> : null}
                  {shells.map((item) => (
                    <option key={item.id} value={item.id} title={item.path}>
                      {item.label}
                    </option>
                  ))}
                </select>
              }
            />
            <Row
              title={t("结束进程前确认")}
              desc={t("防止误杀正在运行的 Agent")}
              control={<SettingsSwitch checked={settings.confirmKill} aria-label={t("结束进程前确认")} data-a="swset" data-k="confirmKill" onCheckedChange={(confirmKill) => void onSettings({ ...settings, confirmKill })} />}
            />
            <Row
              title={t("启动时恢复终端")}
              desc={t("重新打开项目时按原命令启动")}
              control={<SettingsSwitch checked={settings.restore} aria-label={t("启动时恢复终端")} data-a="swset" data-k="restore" onCheckedChange={(restore) => void onSettings({ ...settings, restore })} />}
            />
          </div>
        </div>
        <AgentMemorySettings settings={settings} save={onSettings} />
        <FileSearchSettings projects={projects} />
        <div className="group">
          <h2>{t("项目")}</h2>
          <div className="card">
            <Row
              title={t("新项目的默认 Agent")}
              desc={t("可在每个项目中单独修改")}
              control={
                <div className="agentpick">
                  <button type="button" className="sel" aria-label={t("默认 Agent")} aria-haspopup="listbox" aria-expanded={agentOpen} data-set="defAgent" onClick={() => setAgentOpen((open) => !open)}
                    onKeyDown={(event) => { if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); setAgentOpen(true) } }}>
                    {agentLabel}
                  </button>
                  {agentOpen ? (
                    <MenuSurface ref={agentMenu} className="selmenu" role="listbox" label={t("默认 Agent")}>
                      {agentChoices.map((item) => {
                        const off = !item.installed
                        return (
                          <MenuItem
                            type="button"
                            key={item.id}
                            role="option"
                            className={item.id === agentValue ? 'on' : ''}
                            aria-selected={item.id === agentValue}
                            aria-disabled={off || undefined}
                            disabled={off}
                            data-set-opt={item.id}
                            onClick={() => {
                              if (off) return
                              onSettings({ ...settings, defAgent: item.id })
                              setAgentOpen(false)
                            }}
                          >
                            {item.name}
                            {off ? t("（未找到命令）") : ''}
                          </MenuItem>
                        )
                      })}
                    </MenuSurface>
                  ) : null}
                </div>
              }
            />
          </div>
        </div>
        <div className="group">
          <h2>{t("导入与导出")}</h2>
          <div className="card"><Row title={t("Pello 配置包")} desc={t("选择要备份或迁移的配置、Skill 和 MCP。")}
            control={<div className="settings-actions config-package-actions">
              <button className="btn" onClick={() => setPackageMode('import')}>{t("导入配置")}</button>
              <button className="btn" onClick={() => setPackageMode('export')}>{t("导出配置")}</button>
            </div>} /></div>
        </div>
        {packageMode ? <ConfigPackageDialog mode={packageMode} data={resourceState} onApply={onPackageData} onClose={() => setPackageMode(undefined)} /> : null}
      </>
    )
  }
  if (section === 'look') {
    body = (
      <>
        <div className="group">
          <h2>{t("主题")}</h2>
          <div className="card">
            <RadioGroup.Root className="themes" aria-label={t("主题")} value={settings.theme} onKeyDown={activateRadioOnEnter}
              onValueChange={(theme) => void onSettings({ ...settings, theme: theme as Settings['theme'] })}>
              {THEMES.map(({ id, name: label, colors }) => (
                  <RadioGroup.Item key={id} className="th" value={id} data-a="theme" data-id={id}>
                    <div className="pv" style={{ background: colors.panel }} aria-hidden="true">
                      <div style={{ background: colors.side }} />
                      <div style={{ padding: 8 }}>
                        <div style={{ height: 4, width: '60%', borderRadius: 2, background: colors.muted }} />
                        <div style={{ height: 4, width: '40%', borderRadius: 2, marginTop: 6, background: colors.accent }} />
                      </div>
                    </div>
                    <span className="theme-name">{label}<RadioGroup.Indicator><Icon name="check" className="s" /></RadioGroup.Indicator></span>
                  </RadioGroup.Item>
              ))}
            </RadioGroup.Root>
          </div>
        </div>
        <div className="group">
          <h2>{t("终端字体")}</h2>
          <div className="card">
            <Row title={t("字体")} control={<select className="sel" aria-label={t("终端字体")} value={settings.fontFamily || 'Cascadia Mono'} onChange={(event) => onSettings({ ...settings, fontFamily: event.target.value })}>{CODE_FONTS.map((family) => <option key={family}>{family}</option>)}</select>} />
            <Row
              title={t("字号")}
              control={
                <select className="sel" aria-label={t("字号")} value={String(settings.fontSize)} onChange={(e) => onSettings({ ...settings, fontSize: Number(e.target.value) })}>
                  {Array.from({ length: 15 }, (_, index) => index + 10).map((size) => (
                    <option key={size} value={size}>
                      {size}
                    </option>
                  ))}
                </select>
              }
            />
          </div>
        </div>
        <div className="group"><h2>{t("布局")}</h2><div className="card">
          <Row title={t("工作布局")} control={<select className="sel" aria-label={t("工作布局")} value={settings.layout || 'focus'} onChange={(event) => onSettings({ ...settings, layout: event.target.value as Settings['layout'] })}>
            <option value="balanced">{t("均衡布局")}</option><option value="focus">{t("终端专注")}</option><option value="review">{t("跨仓库审阅")}</option></select>} />
          <Row title={t("文件与变更面板位置")} control={<select className="sel" aria-label={t("文件与变更面板位置")} value={settings.panelSide || 'right'} onChange={(event) => onSettings({ ...settings, panelSide: event.target.value as Settings['panelSide'] })}><option value="right">{t("右侧")}</option><option value="left">{t("左侧")}</option></select>} />
          <Row title={t("界面密度")} control={<select className="sel" aria-label={t("界面密度")} value={settings.density || 'comfortable'} onChange={(event) => onSettings({ ...settings, density: event.target.value as Settings['density'] })}><option value="comfortable">{t("舒适")}</option><option value="compact">{t("紧凑")}</option></select>} />
        </div></div>
        <div className="group"><h2>{t("界面与编辑器")}</h2><div className="card">
          <Row title={t("界面字体")} control={<select className="sel" aria-label={t("界面字体")} value={settings.uiFontFamily || 'Geist'} onChange={(event) => onSettings({ ...settings, uiFontFamily: event.target.value })}>{UI_FONTS.map((family) => <option key={family}>{family}</option>)}</select>} />
          <Row title={t("界面字号")} control={<select className="sel" aria-label={t("界面字号")} value={settings.uiFontSize || 13} onChange={(event) => onSettings({ ...settings, uiFontSize: Number(event.target.value) })}>{[12, 13, 14, 15, 16].map((size) => <option key={size}>{size}</option>)}</select>} />
          <Row title={t("源码字号")} control={<select className="sel" aria-label={t("源码字号")} value={settings.editorFontSize || 14} onChange={(event) => onSettings({ ...settings, editorFontSize: Number(event.target.value) })}>{Array.from({ length: 15 }, (_, index) => index + 10).map((size) => <option key={size}>{size}</option>)}</select>} />
        </div></div>
      </>
    )
  }
  if (section === 'agents') body = <ExecutorSettings state={resourceState} hostId={hostId} onHost={setSelectedHost}
    onDatabase={onDatabase} installed={installed} onInstall={onInstall} onEditExec={onEditExec} onNewExec={onNewExec} templateId={templateId} bindingFocus={bindingFocus} />
  if (section === 'hosts') {
    body = (
      <div className="card">
        {hosts.map((host) => {
          const local = host.id === 'local'
          return <div className="srow" key={host.id}>
            <button className="settings-host-entry lt" data-a={local ? 'local-host' : 'host'} data-id={host.id}
              onClick={() => (local ? onLocalHost() : onEditHost(host.id))}>
              <span className="settings-item-icon host"><Icon name={local ? 'laptop' : 'server'} /></span>
              <span><b>{hostDisplayName(host)}</b><small>{host.os}{local ? '' : ' · SSH'}</small></span>
            </button>
            <span className={`settings-host-status${host.on ? ' connected' : ''}`}>
              {host.on ? <Icon name="check" className="s" /> : null}{host.on ? t("已连接") : t("未连接")}
            </span>
            {!local ? <button className="btn" onClick={() => onRemoveHost(host.id)}>{t("移除")}</button> : null}
          </div>
        })}
      </div>
    )
  }
  if (section === 'mcp' || section === 'skills') body = <ResourceSettings key={section} kind={section} state={resourceState} hostId={hostId}
    onHost={setSelectedHost} onPackageData={onPackageData} onManageTemplate={(agent, id) => { setTemplateId(id); setBindingFocus(id ? undefined : agent); onSection('agents') }} />
  if (section === 'keys') body = <ShortcutSettings />
  if (section === 'about') body = <AboutView />
  return (
    <section className="settings">
      <nav className="snav" aria-label={t("设置分区")}>
        <button className="back" data-a="back" aria-label={t("返回")} onClick={onBack}>
          <Icon name="back" />
          {t("设置")}
        </button>
        {SECTIONS.map((item) => (
          <button key={item.id} className={`navb ${section === item.id ? 'on' : ''}`} data-a="sec" data-id={item.id} aria-current={section === item.id ? 'page' : undefined} onClick={() => {
            setTemplateId(undefined); setBindingFocus(undefined); onSection(item.id)
          }}>
            <Icon name={item.icon} />
            {item.label}
          </button>
        ))}
      </nav>
      <div className={`scontent${resourcePage ? ' settings-resource-page' : ''}`}>
        <div className="scol">
          {section !== 'about' ? <header className="settings-page-heading">
            <h1>{title}</h1>
            {section === 'hosts' ? <button type="button" className="btn pri" data-a="host" onClick={onNewHost}>{t("添加机器")}</button> : null}
          </header> : null}
          {body}
        </div>
      </div>
    </section>
  )
}
