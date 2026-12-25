import { useEffect, useState } from 'react'
import { t } from '../shared/i18n'
import { Icon } from './icons'

export function AgentNotices({ label, onSelect, blocked }: {
  label: (id: string) => string | undefined
  onSelect: (id: string) => void
  blocked: boolean
}) {
  const [queue, setQueue] = useState<string[]>([])
  const dismiss = (id: string) => setQueue(items => items.filter(item => item !== id))
  const open = (id: string) => { dismiss(id); onSelect(id) }
  useEffect(() => window.awb.onAgentNotice((id, activate) => {
    if (activate && !blocked && label(id)) open(id)
    else setQueue(items => [...items.filter(item => item !== id), id])
  }))
  const id = queue[0], name = id && label(id)
  useEffect(() => {
    if (!id || blocked) return
    const timer = setTimeout(() => dismiss(id), name ? 8000 : 0)
    return () => clearTimeout(timer)
  }, [id, name, blocked])
  return <div className="agent-notices" aria-live="polite">
    {name && !blocked ? <div className="toast">
      <button className="notice-open" onClick={() => open(id)}>
        {t("Agent 本轮已完成")}
        <span title={name}>{name}</span>
        <strong>{t("查看会话")}</strong>
      </button>
      <button className="ib" aria-label={t("关闭")} onClick={() => dismiss(id)}><Icon name="x" /></button>
    </div> : null}
  </div>
}
