import { useEffect, useRef, useState } from 'react'
import { t } from '../shared/i18n'
import { mediaKind } from '../shared/media'
import { SheetPreview } from './SheetPreview'
import { Icon } from './icons'
import { isZoomWheel, usePreviewWheel } from './usePreviewWheel'
import { DocumentSearch, useDocumentSearch } from './DocumentSearch'

export default function MediaPreview({ projectId, path, version, assetToken, tooBig, onReload }: {
  projectId: string; path: string; version: string | null; assetToken?: string; tooBig?: boolean; onReload: () => void
}) {
  const [source, setSource] = useState<{ url?: string; error?: string }>({})
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    if (tooBig) return
    let stopped = false
    void window.awb.previewUrl(projectId, path, undefined, attempt ? undefined : assetToken).then((url) => { if (!stopped) setSource({ url }) })
      .catch((error) => { if (!stopped) setSource({ error: String(error) }) })
    return () => { stopped = true }
  }, [projectId, path, version, assetToken, attempt, tooBig])
  const retry = () => { setSource({}); setAttempt((value) => value + 1) }
  const error = tooBig ? t("预览资源超过 12 MB") : source.error
  const kind = mediaKind(path)
  const label = kind === 'pdf' ? t("PDF 预览") : kind === 'slides' ? t("幻灯片预览") : kind === 'sheet' ? t("表格预览") :
    kind === 'video' ? t("视频预览") : kind === 'audio' ? t("音频预览") : t("图片预览")
  const key = `${version}:${attempt}`
  const failed = () => setSource({ error: t("媒体编码不受支持或文件已损坏") })
  return <section className="media-preview" aria-label={label}>
    {error ? <PreviewError error={error} retry={tooBig ? onReload : retry} /> : !source.url ? null :
      kind === 'pdf' || kind === 'slides' ? <PagedPreview key={key} url={source.url} slides={kind === 'slides'} retry={retry} /> :
      kind === 'sheet' ? <SheetPreview key={key} url={source.url} retry={retry} /> :
      kind === 'video' ? <video key={key} controls playsInline preload="metadata" aria-label={label} src={source.url} onError={failed} /> :
      kind === 'audio' ? <audio key={key} controls preload="metadata" aria-label={label} src={source.url} onError={failed} /> :
      <ImagePreview key={key} url={source.url} path={path} retry={retry} />}
  </section>
}

function PreviewError({ error, retry }: { error: string; retry: () => void }) {
  return <div className="media-error" role="alert"><p>{t("无法预览此文件")}</p><p className="rmeta">{error}</p><button className="btn" onClick={retry}>{t("重试")}</button></div>
}

function ZoomControls({ zoom, scale, setZoom }: { zoom: number | null; scale: number; setZoom: (value: number | null) => void }) {
  return <div className="media-zoom">
    <button className="ib" title={t("缩小")} aria-label={t("缩小")} disabled={zoom !== null && zoom <= .25} onClick={() => setZoom(Math.max(.25, scale - .25))}><Icon name="minus" /></button>
    <span className="media-scale">{Math.round(scale * 100)}%</span>
    <button className="ib" title={t("放大")} aria-label={t("放大")} disabled={zoom !== null && zoom >= 4} onClick={() => setZoom(Math.min(4, scale + .25))}><Icon name="plus" /></button>
    <button className="btn sm ghost" onClick={() => setZoom(null)}>{t("适应窗口")}</button>
    <button className="btn sm ghost" onClick={() => setZoom(1)}>{t("实际大小")}</button>
  </div>
}

function ImagePreview({ url, path, retry }: { url: string; path: string; retry: () => void }) {
  const [zoom, setZoom] = useState<number | null>(null)
  const [size, setSize] = useState<{ width: number; height: number } | null>(null)
  const [error, setError] = useState(false)
  const viewport = useRef<HTMLDivElement>(null)
  const [bounds, setBounds] = useState({ width: 0, height: 0 })
  useEffect(() => {
    if (!viewport.current) return
    const observer = new ResizeObserver(([entry]) => setBounds({ width: entry.contentRect.width, height: entry.contentRect.height }))
    observer.observe(viewport.current)
    return () => observer.disconnect()
  }, [])
  const scale = zoom ?? (size ? Math.min(1, bounds.width / size.width, bounds.height / size.height) : 1)
  usePreviewWheel(viewport, (event) => {
    if (!isZoomWheel(event) || !size) return
    event.preventDefault(); event.stopPropagation()
    setZoom((value) => Math.max(.25, Math.min(4, (value ?? scale) + (event.deltaY < 0 ? .1 : -.1))))
  })
  return error ? <PreviewError error={t("图片格式不受支持或文件已损坏")} retry={retry} /> : <>
    <div className="media-toolbar" role="toolbar" aria-label={t("图片预览")}><ZoomControls zoom={zoom} scale={scale} setZoom={setZoom} />
      <span className="grow" /><span className="rmeta">{size ? `${size.width} × ${size.height}` : ''}</span>
    </div>
    <div ref={viewport} className={`media-viewport image-viewport${zoom === null ? ' fit' : ''}`} tabIndex={0} aria-label={t("图片预览")}>
      <img src={url} alt={path.split(/[\\/]/).pop() || path} draggable={false}
        style={zoom !== null && size ? { width: size.width * zoom, height: size.height * zoom } : undefined}
        onLoad={(event) => setSize({ width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight })} onError={() => setError(true)} />
    </div>
  </>
}

type PdfSearchItem = { from: number; to: number; left: number; top: number; width: number; height: number }
type PdfSearchPage = { page: number; from: number; to: number; items: PdfSearchItem[] }

function PagedPreview({ url, retry, slides }: { url: string; retry: () => void; slides: boolean }) {
  const [deck, setDeck] = useState<import('pptx-wasm').Presentation>()
  const [assets, setAssets] = useState(0)
  const [pdf, setPdf] = useState<import('pdfjs-dist').PDFDocumentProxy | null>(null)
  const [error, setError] = useState('')
  const count = deck?.slideCount || pdf?.numPages || 0
  const [page, setPage] = useState(1), [input, setInput] = useState('1')
  const [zoom, setZoom] = useState<number | null>(null)
  const [scale, setScale] = useState(1)
  const [bounds, setBounds] = useState({ width: 0, height: 0 })
  const [rendered, setRendered] = useState(false)
  const canvas = useRef<HTMLCanvasElement>(null), viewport = useRef<HTMLDivElement>(null)
  const gesture = useRef({ delta: 0, time: 0, flipped: 0, direction: 0 })
  const pageEntry = useRef<'top' | 'bottom' | null>(null)
  const [searchText, setSearchText] = useState({ text: '', pages: [] as PdfSearchPage[] })
  const [searchError, setSearchError] = useState('')
  const search = useDocumentSearch({ root: viewport, text: searchText.text,
    focus: () => viewport.current?.focus(),
    reveal: (match) => {
      if (!match) return
      const target = searchText.pages.find((item) => item.from <= match.from && item.to >= match.to)
      if (target && target.page !== page) go(target.page)
    }
  })
  useEffect(() => {
    if ((!pdf && !deck) || !search.open || searchText.pages.length) return
    let stopped = false
    void (async () => {
      let text = ''
      const pages: PdfSearchPage[] = []
      for (let number = 1; number <= count; number++) {
        if (stopped) return
        if (deck) {
          const from = text.length
          const items = deck.textLayer(number - 1, { dpr: 1 }).map(run => {
            const start = text.length
            text += run.text
            return { from: start, to: text.length, left: run.x, top: run.y - run.size, width: run.width, height: run.size }
          })
          pages.push({ page: number, from, to: text.length, items }); text += '\n\f\n'
          continue
        }
        const current = await pdf!.getPage(number), content = await current.getTextContent()
        if (stopped) return
        const from = text.length, items: PdfSearchItem[] = [], view = current.getViewport({ scale: 1 })
        for (const item of content.items) {
          if (!('str' in item)) continue
          const start = text.length
          text += item.str
          const [x1, y1] = view.convertToViewportPoint(item.transform[4], item.transform[5])
          const [x2, y2] = view.convertToViewportPoint(item.transform[4] + item.width, item.transform[5] + item.height)
          items.push({ from: start, to: text.length, left: Math.min(x1, x2), top: Math.min(y1, y2), width: Math.abs(x2 - x1), height: Math.abs(y2 - y1) })
          if (item.hasEOL) text += '\n'
        }
        pages.push({ page: number, from, to: text.length, items }); text += '\n\f\n'
      }
      if (!stopped) { setSearchText({ text, pages }); setSearchError('') }
    })().catch((reason) => { if (!stopped) setSearchError(String(reason)) })
    return () => { stopped = true }
  }, [pdf, count, deck, search.open, searchText.pages.length])
  const currentMatch = search.open ? search.matches[search.active] : undefined
  const searchRects = search.open ? (searchText.pages.find((item) => item.page === page)?.items || []).flatMap((item) => search.matches.filter((match) => match.from < item.to && match.to > item.from).map((match) => {
    const length = Math.max(1, item.to - item.from), from = Math.max(match.from, item.from), to = Math.min(match.to, item.to)
    return { left: (item.left + (from - item.from) / length * item.width) * scale, top: item.top * scale,
      width: Math.max(2, (to - from) / length * item.width * scale), height: Math.max(2, item.height * scale), active: match === currentMatch }
  })) : []
  useEffect(() => {
    if (!rendered || !viewport.current) return
    const active = viewport.current.querySelector<HTMLElement>('.pdf-search-hit.search-active')
    if (active) viewport.current.scrollTop = Math.max(0, active.offsetTop + active.parentElement!.offsetTop - viewport.current.clientHeight / 3)
  }, [rendered, currentMatch, page, scale])
  useEffect(() => {
    if (slides) {
      const controller = new AbortController()
      const { signal } = controller
      let dispose: (() => void) | undefined
      void (async () => {
        const [{ Presentation }, { default: wasm }, { checkOfficePackage }, response] = await Promise.all([
          import('pptx-wasm'), import('pptx-wasm/wasm?url'), import('./office-package'), fetch(url, { signal })
        ])
        if (!response.ok) throw new Error()
        const bytes = new Uint8Array(await response.arrayBuffer())
        checkOfficePackage(bytes, 'ppt/presentation.xml')
        const doc = await Presentation.open(bytes, { wasm, signal, useEmbeddedFonts: false })
        if (signal.aborted || !doc.slideCount) { doc.destroy(); throw new Error() }
        const unsubscribe = doc.onAssetsReady(() => setAssets(value => value + 1))
        dispose = () => { unsubscribe(); doc.destroy() }
        setDeck(doc)
      })().catch(() => { if (!signal.aborted) setError(t("无法读取幻灯片，请检查文件大小、格式或加密状态")) })
      return () => { controller.abort(); dispose?.() }
    }
    let stopped = false, task: import('pdfjs-dist').PDFDocumentLoadingTask | undefined
    void (async () => {
      const { getDocument, GlobalWorkerOptions } = await import('pdfjs-dist/legacy/build/pdf.mjs')
      const { default: worker } = await import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url')
      if (stopped) return
      GlobalWorkerOptions.workerSrc = worker
      // The project asset server checks the real project boundary. PDF scripts,
      // attachments and external links never execute inside the workbench.
      const assets = new URL('./pdfjs/', window.location.href).href
      task = getDocument({ url, useSystemFonts: true, cMapUrl: assets + 'cmaps/', cMapPacked: true,
        standardFontDataUrl: assets + 'standard_fonts/', wasmUrl: assets + 'wasm/', iccUrl: assets + 'iccs/' })
      const doc = await task.promise
      if (!stopped) setPdf(doc)
    })().catch((reason) => { if (!stopped) setError(String(reason)) })
    return () => { stopped = true; void task?.destroy().catch(() => {}) }
  }, [url, slides])
  useEffect(() => {
    if (!viewport.current) return
    const observer = new ResizeObserver(([entry]) => setBounds({ width: entry.contentRect.width, height: entry.contentRect.height }))
    observer.observe(viewport.current)
    return () => observer.disconnect()
  }, [pdf])
  useEffect(() => {
    if ((!pdf && !deck) || !canvas.current || !bounds.width || !bounds.height) return
    let stopped = false, task: import('pdfjs-dist').RenderTask | undefined
    setRendered(false)
    void (async () => {
      const current = await pdf?.getPage(page)
      if (stopped) return
      const base = deck?.slideSize || current!.getViewport({ scale: 1 })
      const scale = zoom ?? Math.max(.1, Math.min(bounds.width / base.width, bounds.height / base.height))
      setScale(scale)
      const view = { width: base.width * scale, height: base.height * scale }
      // Bound backing-store memory even for large pages and high DPI displays.
      const ratio = Math.min(devicePixelRatio || 1, 2, 8192 / Math.max(view.width, view.height), Math.sqrt(16_000_000 / (view.width * view.height)))
      const target = canvas.current!
      target.width = Math.ceil(view.width * ratio); target.height = Math.ceil(view.height * ratio)
      target.style.width = `${view.width}px`; target.style.height = `${view.height}px`
      if (deck) {
        await deck.render(page - 1, target, { ...view, dpr: ratio })
        if (!stopped) setRendered(true)
        return
      }
      task = current!.render({ canvas: target, viewport: current!.getViewport({ scale }), transform: [ratio, 0, 0, ratio, 0, 0] })
      await task.promise
      if (!stopped) setRendered(true)
    })().catch((reason) => { if (!stopped) setError(String(reason)) })
    return () => { stopped = true; task?.cancel() }
  }, [pdf, deck, assets, page, zoom, bounds])
  const go = (value: number, fromBottom = false) => {
    const next = Math.max(1, Math.min(count || 1, Number.isFinite(value) ? Math.trunc(value) : page))
    if (next !== page) {
      setRendered(false)
      if (viewport.current) viewport.current.scrollTop = fromBottom ? viewport.current.scrollHeight : 0
      pageEntry.current = fromBottom ? 'bottom' : 'top'
    }
    setPage(next); setInput(String(next))
  }
  useEffect(() => {
    if (!rendered || !viewport.current || !pageEntry.current) return
    viewport.current.scrollTop = pageEntry.current === 'bottom' ? viewport.current.scrollHeight : 0
    pageEntry.current = null
  }, [rendered])
  usePreviewWheel(viewport, (event) => {
    if (isZoomWheel(event)) {
      event.preventDefault(); event.stopPropagation()
      setZoom((value) => Math.max(.25, Math.min(4, (value ?? scale) + (event.deltaY < 0 ? .1 : -.1))))
      gesture.current.delta = 0
      return
    }
    if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || !event.deltaY || Math.abs(event.deltaX) > Math.abs(event.deltaY)) return
    const target = event.currentTarget as HTMLDivElement
    const direction = Math.sign(event.deltaY)
    const atEdge = direction > 0 ? target.scrollTop + target.clientHeight >= target.scrollHeight - 1 : target.scrollTop <= 1
    if (!atEdge) { gesture.current.delta = 0; return }
    event.preventDefault(); event.stopPropagation()
    if (!count || !rendered) return
    const now = performance.now(), state = gesture.current
    if (now - state.time > 180 || direction !== state.direction) state.delta = 0
    state.delta += event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? target.clientHeight : 1)
    const reversed = direction !== state.direction
    state.time = now; state.direction = direction
    if (Math.abs(state.delta) < 60 || (!reversed && now - state.flipped < 180)) return
    state.delta = 0; state.flipped = now
    go(page + direction, direction < 0)
  })
  return error ? <PreviewError error={error} retry={retry} /> : <>
    <div className="media-toolbar" role="toolbar" aria-label={slides ? t("幻灯片预览") : t("PDF 预览")}>
      <div className="media-paging">
      <button className="ib" title={t("上一页")} aria-label={t("上一页")} disabled={page <= 1} onClick={() => go(page - 1)}><Icon name="back" /></button>
      <input className="tx media-page-input" aria-label={slides ? t("幻灯片页码") : t("PDF 页码")} type="number" min={1} max={count || 1} value={input} disabled={!count}
        onChange={(event) => setInput(event.target.value)} onBlur={() => go(Number(input))} onKeyDown={(event) => { if (event.key === 'Enter') go(Number(input)) }} />
      <span className="media-page-count">/ {count || '–'}</span>
      <button className="ib" title={t("下一页")} aria-label={t("下一页")} disabled={!count || page >= count} onClick={() => go(page + 1)}><Icon name="chev" /></button>
      </div>
      <span className="media-toolbar-divider" /><ZoomControls zoom={zoom} scale={scale} setZoom={setZoom} />
    </div>
    <div className="editor-surface">
    <DocumentSearch search={search} />
    {search.open && searchError ? <p className="file-error" role="alert">{searchError}</p> : null}
    <div className="media-viewport" ref={viewport} tabIndex={0} aria-label={slides ? t("幻灯片预览") : t("PDF 页面")} onKeyDown={(event) => {
      if (event.key === 'PageDown' || event.key === 'PageUp') { event.preventDefault(); go(page + (event.key === 'PageDown' ? 1 : -1)) }
    }}>
      <div className="pdf-page-wrap">
      <canvas key={slides ? page : undefined} ref={canvas} className="pdf-page" data-page={page} data-rendered={rendered} style={{ visibility: rendered ? 'visible' : 'hidden' }} role="img" aria-label={t("第 {{0}} 页，共 {{1}} 页", page, count)} />
      {rendered ? searchRects.map((rect, index) => <span key={index} className={`pdf-search-hit${rect.active ? ' search-active' : ''}`} style={{ left: rect.left, top: rect.top, width: rect.width, height: rect.height }} />) : null}
      </div>
    </div>
    </div>
  </>
}
