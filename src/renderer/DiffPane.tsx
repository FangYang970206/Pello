import * as RadioGroup from '@radix-ui/react-radio-group'
import { activateRadioOnEnter } from './radio-interaction'
import { t } from '../shared/i18n'
import type { FileDiff } from '../shared/types'
import { lcs, lineStats, segments, splitLines, type Seg, type SideRow } from '../shared/diff'
import { useMemo, useRef, useState, useEffect } from 'react'
import { SplitDiffEditor } from './SplitDiffEditor'
import { Icon } from './icons'
import { editableText, isDirty, type DocumentDraft } from './documents'
import type { DiffSummary } from './diff-detail'
import { useContentZoom } from './usePreviewWheel'
import { DocumentSearch, useDocumentSearch } from './DocumentSearch'
import type { SearchAdapter } from './search-types'
import { clearSearchHighlights, domText, setSearchHighlights } from './document-search'

function Rich({ text, peers }: { text: string; peers?: string[] }) {
  const segs: Seg[] = segments(text, peers)
  return (
    <>
      {segs.map((seg, i) =>
        seg.mark ? (
          <mark key={i}>{seg.text}</mark>
        ) : seg.kw ? (
          <span className="kw" key={i}>
            {seg.text}
          </span>
        ) : (
          <span key={i}>{seg.text}</span>
        )
      )}
    </>
  )
}

function Line({ row, beforeStart, afterStart, current }: { row: SideRow; beforeStart?: number; afterStart?: number; current: boolean }) {
  if (row.kind === 'pad') {
    return (
      <div className="cl pad">
        <span className="ln" />
        <span />
        <span> </span>
      </div>
    )
  }
  const sign = row.kind === 'add' ? '+' : row.kind === 'del' ? '−' : ''
  return (
    <div className={`cl ${row.kind}${current ? ' current-change' : ''}`}>
      <span className="ln">{row.n ?? ''}</span>
      <span className="sg">{sign}</span>
      <span className="diff-line-text" data-before-start={beforeStart} data-after-start={afterStart}>
        <Rich text={row.text || ''} peers={row.kind ? row.peers : undefined} />
      </span>
    </div>
  )
}

interface DiffData {
  before: string[]
  after: string[]
  rows: ReturnType<typeof lcs>
  adds: number
  dels: number
  deleted: string[]
  added: string[]
  starts: number[]
}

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
  const search = useDocumentSearch({ root: ref, text: side === 'before' ? base : work, revision: `${mode}:${side}`,
    save: onSave,
    enabled: !!diff && !diff.binary && !diff.tooBig,
    replace: document && !document.replacing ? side === 'before' ? onBaseline : onEdit : undefined,
    focus: () => { if (mode === 'split') searchRef.current?.focus(); else ref.current?.focus() },
    reveal: (match, matches, active) => {
      if (mode === 'split') { searchRef.current?.reveal(match, matches, active); return }
      clearSearchHighlights(ref.current)
      const ranges: Range[] = [], current: Range[] = []
      for (const node of ref.current?.querySelectorAll<HTMLElement>(`.diff-line-text[data-${side}-start]`) || []) {
        const start = Number(node.dataset[side === 'before' ? 'beforeStart' : 'afterStart']), end = start + (node.textContent?.length || 0)
        const map = domText(node)
        const local = matches.filter((item) => item.from < end && item.to > start)
        for (const item of local) {
          const range = map.range({ from: Math.max(0, item.from - start), to: Math.min(end, item.to) - start })
          if (range && ranges.length < 2000) ranges.push(range)
          if (range && item === match) { current.push(range); node.scrollIntoView({ block: 'nearest', inline: 'nearest' }) }
        }
      }
      if (ref.current) setSearchHighlights(ref.current, ranges, current)
    }
  })
  useEffect(() => { const root = ref.current; return () => clearSearchHighlights(root) }, [])
  const computed: DiffData | null = useMemo(() => {
    if (!diff || diff.binary || diff.tooBig) return null
    if (mode === 'split') return { before: [], after: [], rows: [], adds: 0, dels: 0, deleted: [], added: [], starts: [] }
    const before = splitLines(base)
    const after = splitLines(work)
    const rows = lcs(before, after)
    const [adds, dels] = lineStats(rows)
    const deleted = rows.filter((row) => row[0] === 'del').map((row) => row[1])
    const added = rows.filter((row) => row[0] === 'add').map((row) => row[1])
    const starts = rows.flatMap(([kind], i) => kind && !rows[i - 1]?.[0] ? [i] : [])
    return { before, after, rows, adds, dels, deleted, added, starts }
  }, [diff, work, base, mode])
  const count = mode === 'split' ? (document && computed ? summary.count : 0) : computed?.starts.length ?? 0
  useEffect(() => setChange(-1), [base, work, diff?.path, mode])
  function navigate(direction: number) {
    if (!count) return
    const index = change < 0 ? (direction > 0 ? 0 : count - 1) : (change + direction + count) % count
    setChange(index)
    if (mode === 'split') navigateRef.current?.(index)
    else if (computed && ref.current) {
      ref.current.focus({ preventScroll: true })
      ref.current.querySelectorAll('.cl')[computed.starts[index]]?.scrollIntoView({ block: 'center', inline: 'start' })
    }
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
          <h2>{diff.binary ? t("无法比较二进制文件") : t("文件较大，已跳过逐行对比")}</h2>
          <p className="mono">{diff.path}</p>
        </div>
      </div>
    )
  }
  const data = computed
  if (!data) return null
  const { before, after, rows, deleted, added } = data
  const { adds, dels } = mode === 'split' ? summary : data
  let body
  if (mode === 'unified') {
    let delIndex = 0
    let addIndex = 0
    const offsets = (lines: string[]) => { let offset = 0; return lines.map((line) => { const start = offset; offset += line.length + 1; return start }) }
    const beforeOffsets = offsets(before), afterOffsets = offsets(after)
    body = (
      <>
        <div className="hunk">
          @@ -1,{before.length} +1,{after.length} @@
        </div>
        {rows.map((row, index) => {
          const peers = row[0] === 'add'
            ? deleted.slice(Math.max(0, delIndex - 8), delIndex + 8)
            : row[0] === 'del'
              ? added.slice(Math.max(0, addIndex - 8), addIndex + 8)
              : undefined
          if (row[0] === 'del') delIndex++
          if (row[0] === 'add') addIndex++
          return (
            <Line
              key={index}
              current={index === data.starts[change]}
              beforeStart={row[0] !== 'add' ? beforeOffsets[row[2]!] : undefined}
              afterStart={row[0] !== 'del' ? afterOffsets[row[3]!] : undefined}
              row={{
                kind: row[0] || '',
                text: row[1],
                n: (row[0] === 'del' ? row[2] : row[3])! + 1,
                peers
              }}
            />
          )
        })}
      </>
    )
  } else {
    body = (
      document ? <SplitDiffEditor path={diff.path} before={base} after={work} navigateRef={navigateRef} onSummary={setSummary} onBefore={onBaseline} onAfter={onEdit} onSave={onSave} onCompose={onCompose} onHistory={onHistory} onBeforeHistory={onBaselineHistory} searchRef={searchRef} searchSide={side} onSearchSide={setSide} /> : null
    )
  }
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
