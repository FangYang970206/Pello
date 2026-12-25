import { useEffect, useMemo, useRef, useState } from 'react'
import { t } from '../shared/i18n'
import { DocumentSearch, useDocumentSearch } from './DocumentSearch'
import type { Sheet } from './sheet-worker'
import SheetWorker from './sheet-worker?worker'

type Props = { url?: string; text?: string; tsv?: boolean; onSource?: () => void; retry?: () => void }

export function SheetPreview({ url, text, tsv, onSource, retry }: Props) {
  const [sheets, setSheets] = useState<Sheet[]>()
  const [index, setIndex] = useState(0)
  const [error, setError] = useState<'limit' | 'format'>()
  useEffect(() => {
    const worker = new SheetWorker()
    const abort = new AbortController()
    setSheets(undefined); setError(undefined); setIndex(0)
    const stop = () => { clearTimeout(timer); worker.terminate(); abort.abort() }
    const fail = () => { if (!abort.signal.aborted) setError('format'); stop() }
    const timer = setTimeout(fail, 30000)
    worker.onerror = fail
    worker.onmessage = ({ data }) => {
      if (data.sheets) setSheets(data.sheets)
      else setError(data.limit ? 'limit' : 'format')
      stop()
    }
    if (url) {
      void fetch(url, { signal: abort.signal }).then(response => {
        if (!response.ok) throw new Error()
        return response.arrayBuffer()
      }).then(bytes => worker.postMessage({ bytes }, [bytes])).catch(fail)
    } else worker.postMessage({ text, tsv })
    return stop
  }, [url, text, tsv])
  const sheet = sheets?.[index]
  return <section className="sheet-preview" aria-label={t("表格预览")}>
    <div className="sheet-tools">
      {sheet && <span className="rmeta">{t("{{0}} 行 × {{1}} 列", sheet.rows.length, sheet.columns)}</span>}
      {onSource && <button className="btn sm ghost" onClick={onSource}>{t("源码模式")}</button>}
    </div>
    {error ? <div className="media-error" role="alert">
      <p>{error === 'limit' ? t("表格过大，无法预览") : t("无法读取表格，请检查文件格式或加密状态")}</p>
      {retry && <button className="btn" onClick={retry}>{t("重试")}</button>}
    </div> : sheet && (sheet.columns ? <Grid key={index} sheet={sheet} /> : <div className="media-error">{t("空工作表")}</div>)}
    {url && sheets && <div className="sheet-tabs" role="group" aria-label={t("工作表")}>
      {sheets.map(({ name }, i) => <button className="btn sm ghost" key={i} aria-pressed={index === i}
        onClick={() => setIndex(i)}>{name}</button>)}
    </div>}
  </section>
}

function columnName(index: number): string {
  return (index >= 26 ? columnName(Math.floor(index / 26) - 1) : '') + String.fromCharCode(65 + index % 26)
}

function Grid({ sheet: { rows, columns } }: { sheet: Sheet }) {
  const root = useRef<HTMLDivElement>(null)
  const [view, setView] = useState({ x: 0, y: 0, width: 0, height: 0 })
  const [cell, setCell] = useState<[number, number]>()
  const height = 30, gutter = rows.length > 99999 ? 76 : rows.length > 999 ? 60 : 44
  const width = Math.max(108, Math.min(160, Math.floor((view.width - gutter) / Math.min(columns, 2))))
  useEffect(() => {
    const node = root.current!
    const update = () => setView({ x: node.scrollLeft, y: node.scrollTop, width: node.clientWidth, height: node.clientHeight })
    const observer = new ResizeObserver(update)
    observer.observe(node)
    node.addEventListener('scroll', update)
    return () => { observer.disconnect(); node.removeEventListener('scroll', update) }
  }, [])
  const [searching, setSearching] = useState(false)
  const content = useMemo(() => searching ? rows.map(row => row.map(value => value.replace(/[\r\n\t]/g, ' ')).join('\t')).join('\n') : '', [rows, searching])
  const search = useDocumentSearch({ root, text: content, focus: () => root.current?.focus(), reveal(match) {
    if (!match || !root.current) return
    const prefix = content.slice(0, match.from)
    let row = 0
    for (let offset = prefix.indexOf('\n'); offset >= 0; offset = prefix.indexOf('\n', offset + 1)) row++
    const column = prefix.slice(prefix.lastIndexOf('\n') + 1).split('\t').length - 1
    setCell([row, column])
    root.current.scrollTo(Math.max(0, column * width - view.width / 3), Math.max(0, row * height - view.height / 3))
  } })
  useEffect(() => setSearching(search.open), [search.open])
  const first = Math.max(0, Math.floor(view.y / height) - 2)
  const left = Math.max(0, Math.floor(view.x / width) - 1)
  const visibleCols = Array.from({ length: Math.min(columns - left, Math.ceil(view.width / width) + 3) }, (_, i) => left + i)
  const visibleRows = Array.from({ length: Math.min(rows.length - first, Math.ceil(view.height / height) + 5) }, (_, i) => first + i)
  return <div className="editor-surface">
    <DocumentSearch search={search} />
    <div className="sheet-scroll" ref={root} tabIndex={0} role="table" aria-rowcount={rows.length + 1} aria-colcount={columns + 1}>
      <div style={{ width: columns * width + gutter, height: (rows.length + 1) * height }}>
        <div className="sheet-head" role="row" style={{ height }}>
          <span role="columnheader" style={{ width: gutter }} />
          {visibleCols.map(c => <span role="columnheader" key={c} style={{ left: gutter + c * width, width }}>{columnName(c)}</span>)}
        </div>
        {visibleRows.map(r => <div role="row" className="sheet-row" aria-rowindex={r + 2} key={r} style={{ top: (r + 1) * height, height }}>
          <span role="rowheader" style={{ width: gutter }}>{r + 1}</span>
          {visibleCols.map(c => <span role="cell" key={c} aria-colindex={c + 2} style={{ left: gutter + c * width, width }}
            className={cell?.[0] === r && cell[1] === c ? 'selected' : undefined}
            onClick={() => setCell([r, c])} title={rows[r]?.[c]}>{rows[r]?.[c]}</span>)}
        </div>)}
      </div>
    </div>
    {cell && <div className="sheet-value"><b>{columnName(cell[1])}{cell[0] + 1}</b><span>{rows[cell[0]]?.[cell[1]]}</span></div>}
  </div>
}
