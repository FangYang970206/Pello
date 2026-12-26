import * as RadioGroup from '@radix-ui/react-radio-group'
import { activateRadioOnEnter } from './radio-interaction'
import { t } from '../shared/i18n'
import type { FileDiff } from '../shared/types'
import { unifiedDiff } from './unified-diff'
import { UnifiedDiff } from './UnifiedDiff'
import { useMemo, useRef, useState, useEffect } from 'react'
import { SplitDiffEditor } from './SplitDiffEditor'
import { Icon } from './icons'
import { editableText, isDirty, type DocumentDraft } from './documents'
import type { DiffSummary } from './diff-detail'
import { useContentZoom } from './usePreviewWheel'
import { DocumentSearch, useDocumentSearch } from './DocumentSearch'
import type { SearchAdapter } from './search-types'

export function DiffPane({
  diff,
  mode,
  onMode,
  onDiscard,
  document,
  baseline,
  onBaseline,
  onBaselineHistory,
  onEdit,
  onSave,
  onCompose,
  onHistory,
  onReload,
}: {
  diff: FileDiff | null
  mode: 'unified' | 'split'
  onMode: (mode: 'unified' | 'split') => void
  onDiscard: () => void
  document: DocumentDraft | null
  baseline?: string
  onBaseline: (text: string) => void
  onBaselineHistory: (redo: boolean) => void
  onEdit: (text: string) => void
  onSave: () => void
  onCompose: (value: boolean) => void
  onHistory: (redo: boolean) => void
  onReload: () => void
}) {
  const { ref, zoom } = useContentZoom()
  const [side, setSide] = useState<'before' | 'after'>('after')
  const searchRef = useRef<SearchAdapter | null>(null)
  const navigateRef = useRef<((index: number) => void) | null>(null)
  const [summary, setSummary] = useState<DiffSummary>({ adds: 0, dels: 0, count: 0 })
  const [change, setChange] = useState(-1)
  const base = editableText(baseline ?? diff?.before ?? ''), work = document?.draft ?? editableText(diff?.after ?? '')
  const enabled = !!diff && !diff.binary && !diff.tooBig
  const search = useDocumentSearch({ root: ref, text: side === 'before' ? base : work, revision: `${mode}:${side}`,
    save: onSave,
    enabled,
    replace: document && !document.replacing ? side === 'before' ? onBaseline : onEdit : undefined,
    focus: () => searchRef.current?.focus(),
    reveal: (match, matches, active) => searchRef.current?.reveal(match, matches, active)
  })
  const data = useMemo(() => enabled && mode === 'unified' ? unifiedDiff(base, work) : null, [enabled, mode, base, work])
  const count = mode === 'split' ? (document && enabled ? summary.count : 0) : data?.starts.length ?? 0
  useEffect(() => setChange(-1), [base, work, diff?.path, mode])
  function navigate(direction: number) {
    if (!count) return
    const index = change < 0 ? (direction > 0 ? 0 : count - 1) : (change + direction + count) % count
    setChange(index)
    navigateRef.current?.(index)
  }
  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      const root = ref.current
      if (event.key !== 'F7' || event.isComposing || event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey ||
        !root?.getClientRects().length || root.closest('[inert],.pane:not(.focus)') || window.document.querySelector('dialog[open],[aria-modal=true]') ||
        (event.target instanceof Element && event.target.closest('.xterm,.settings,input,textarea'))) return
      event.preventDefault()
      event.stopPropagation()
      navigate(event.shiftKey ? -1 : 1)
    }
    window.addEventListener('keydown', keydown, true)
    return () => window.removeEventListener('keydown', keydown, true)
  })

  if (!diff) {
    return (
      <div className="empty">
        <div className="in">
          <h2>{t("正在读取差异…")}</h2>
        </div>
      </div>
    )
  }
  if (diff.binary || diff.tooBig) {
    return (
      <div className="empty">
        <div className="in">
          <h2>{diff.binary ? t("无法比较二进制文件") : t("比较基准或工作区文件超过 10 MB，无法逐行对比")}</h2>
          <p className="mono">{diff.path}</p>
        </div>
      </div>
    )
  }
  const { adds, dels } = data ?? summary
  const body = data
    ? <UnifiedDiff data={data} current={data.starts[change]} navigateRef={navigateRef} searchRef={searchRef} side={side} zoom={zoom} />
    : document ? <SplitDiffEditor path={diff.path} before={base} after={work} navigateRef={navigateRef} onSummary={setSummary} onBefore={onBaseline} onAfter={onEdit} onSave={onSave} onCompose={onCompose} onHistory={onHistory} onBeforeHistory={onBaselineHistory} searchRef={searchRef} searchSide={side} onSearchSide={setSide} /> : null
  return (
    <>
      <div className="diffbar">
        <span className={`st ${diff.st}`}>{diff.st}</span>
        <span className="path">{diff.path}</span>
        <span className="num">
          <span className="a">+{adds}</span>
          <span className="d">−{dels}</span>
        </span>
        <span className="grow" />
        {document && isDirty(document) ? <span className="muted">{t("未保存")}</span> : null}
        <div className="diff-nav">
          <button className="ib" aria-label={t("上一处变更")} title={`${t("上一处变更")} (Shift+F7)`} disabled={!count} onClick={() => navigate(-1)}><Icon name="up" /></button>
          <span aria-live="polite">{change + 1}/{count}</span>
          <button className="ib search-next" aria-label={t("下一处变更")} title={`${t("下一处变更")} (F7)`} disabled={!count} onClick={() => navigate(1)}><Icon name="up" /></button>
        </div>
        <div className="diff-actions">
          <button className="ib" aria-label={t("保存文件")} title={document?.saving ? t("保存中…") : t("保存文件")} aria-busy={document?.saving || undefined} disabled={!document || document.saving || document.replacing} onClick={onSave}><Icon name="save" /></button>
          <RadioGroup.Root className="diff-modes" aria-label={t("视图")} orientation="horizontal" value={mode} onValueChange={(value) => onMode(value as typeof mode)} onKeyDown={activateRadioOnEnter}>
            {([['unified', t("统一")], ['split', t("并排")]] as const).map(([id, label]) => (
              <RadioGroup.Item key={id} value={id} className={`ib${mode === id ? ' on' : ''}`} aria-label={label} title={label} data-a="dmode" data-id={id}>
                <Icon name={id === 'split' ? 'split' : 'unified'} />
              </RadioGroup.Item>
            ))}
          </RadioGroup.Root>
          <button className="ib" data-a="discard" aria-label={t("还原更改")} title={t("还原更改")} onClick={onDiscard}>
            <Icon name="revert" />
          </button>
        </div>
      </div>
      {document?.error ? <div className="file-error" role="alert">{document.error}<button className="btn sm" onClick={onReload}>{t("重新读取文件")}</button></div> : null}
      {mode === 'split' ? <div className="diff-headings"><span>{t("比较基准（可编辑）")}</span><span>{t("工作区")}</span></div> : null}
      <div className="editor-surface">
      <DocumentSearch search={search} scope={<label>{t("搜索范围")}<select className="tx" aria-label={t("搜索范围")} value={side} onChange={(event) => setSide(event.target.value as 'before' | 'after')}><option value="after">{t("工作区")}</option><option value="before">{t("比较基准（可编辑）")}</option></select></label>} />
      <div ref={ref} tabIndex={-1} style={{ '--content-zoom': zoom } as React.CSSProperties} className={`diff ${mode === 'unified' ? 'diff-unified' : ''}`}>{body}</div>
      </div>
    </>
  )
}
