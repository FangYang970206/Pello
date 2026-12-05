import { t } from '../shared/i18n'
import { useState } from 'react'
import type { ResourceSourceItem } from '../shared/types'

export function ResourceImportPreview({ items, selected, onChange, disabled, namesOnly = false }: {
  items: ResourceSourceItem[]; selected: string[]; onChange: (ids: string[]) => void; disabled: boolean; namesOnly?: boolean
}) {
  const [query, setQuery] = useState('')
  const available = items.filter((item) => !item.error)
  const allSelected = available.length > 0 && selected.length === available.length
  const visible = items.filter((item) => (namesOnly ? item.name : `${item.name} ${item.path}`).toLocaleLowerCase().includes(query.toLocaleLowerCase()))
  return <div className="resource-import-preview">
    <div className="resource-actions"><b>{t('发现 {{0}} 项 · 已选择 {{1}} 项', items.length, selected.length)}</b><span className="grow" />
      <button type="button" className="btn sm" disabled={disabled || !available.length} onClick={() => onChange(allSelected ? [] : available.map((item) => item.id))}>{allSelected ? t("取消全选") : t("全选")}</button>
    </div>
    <input className="tx" type="search" aria-label={t("搜索待导入资源")} placeholder={namesOnly ? t("搜索 Skill 名称") : t("搜索名称或来源目录")} value={query} disabled={disabled} onChange={(event) => setQuery(event.target.value)} />
    <div className="resource-import-list">
      {visible.map((item) => <div key={item.id} className="resource-import-item">
        <label>
          <input type="checkbox" checked={selected.includes(item.id)} disabled={disabled || !!item.error} onChange={(event) => onChange(event.target.checked ? [...selected, item.id] : selected.filter((id) => id !== item.id))} />
          <span><b>{item.name}</b>{namesOnly ? null : <>
            {item.description ? <small>{item.description}</small> : null}
            {item.enabled === false ? <small>{t("源配置已停用，导入时保留")}</small> : null}
            <small className="mono">{item.path}</small>
          </>}</span>
        </label>
        {item.error ? <details onToggle={(event) => {
          if (event.currentTarget.open) event.currentTarget.lastElementChild?.scrollIntoView({ block: 'nearest' })
        }}><summary className="bad">{t("查看错误原因")}</summary><small className="bad">{item.error}</small></details> : null}
      </div>)}
      {!visible.length ? <p className="resource-help">{t("没有匹配的资源")}</p> : null}
    </div>
  </div>
}
