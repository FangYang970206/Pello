import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { segments, type Seg, type SideRow } from '../shared/diff'
import type { TextMatch } from '../shared/search'
import { clearSearchHighlights, domText, revealSearchRect, setSearchHighlights } from './document-search'
import type { SearchAdapter } from './search-types'
import type { unifiedDiff } from './unified-diff'

function Rich({ text, peers }: { text: string; peers?: string[] }) {
  // Keep minified files readable without allocating a DOM span per token.
  if (text.length > 16_384) return text
  if (peers?.some(line => line.length > 16_384)) peers = undefined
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

export function UnifiedDiff({ data, current, side, navigateRef, searchRef, zoom }: {
  data: ReturnType<typeof unifiedDiff>; current?: number; side: 'before' | 'after'; zoom: number
  navigateRef: { current: ((index: number) => void) | null }
  searchRef: { current: SearchAdapter | null }
}) {
  const rows = useRef<HTMLDivElement>(null)
  const [viewport, setViewport] = useState({ start: 0, end: 100, height: 0 })
  const [hits, setHits] = useState<{ match: TextMatch | null; matches: TextMatch[] }>({ match: null, matches: [] })
  const pending = useRef(false)
  const virtual = data.length > 3000
  const start = virtual ? Math.min(viewport.start, Math.max(0, data.length - 1)) : 0
  const end = virtual ? Math.min(data.length, viewport.end) : data.length
  useEffect(() => {
    const list = rows.current!, root = list.parentElement!
    // Use the same measured height for scroll offsets and spacers. A tiny
    // rounding difference between CSS lh and actual rows compounds at zoom.
    const height = list.querySelector('.cl')?.getBoundingClientRect().height || parseFloat(getComputedStyle(list).lineHeight)
    const top = () => root.getBoundingClientRect().top - list.getBoundingClientRect().top
    const update = () => {
      if (!virtual) return
      const first = Math.floor(top() / height)
      const start = Math.max(0, first - 12), end = first + Math.ceil(root.clientHeight / height) + 12
      setViewport(old => old.start === start && old.end === end && old.height === height ? old : { start, end, height })
    }
    const center = (index: number) => {
      root.scrollTop += (index + 0.5) * height - top() - root.clientHeight / 2
      update()
    }
    navigateRef.current = index => {
      root.focus({ preventScroll: true })
      root.scrollLeft = 0
      center(data.starts[index])
    }
    searchRef.current = {
      focus: () => root.focus(),
      reveal: (match, matches) => {
        pending.current = !!match
        if (match && virtual) center(data.searchRow(side, match.from))
        setHits({ match, matches })
      }
    }
    update()
    const observer = new ResizeObserver(update)
    if (virtual) { observer.observe(root); root.addEventListener('scroll', update, { passive: true }) }
    return () => {
      observer.disconnect()
      root.removeEventListener('scroll', update)
      navigateRef.current = null
      searchRef.current = null
    }
  }, [data, side, zoom, virtual, navigateRef, searchRef])

  useLayoutEffect(() => {
    const list = rows.current!, root = list.parentElement!
    const ranges: Range[] = [], active: Range[] = []
    const { matches, match } = hits
    if (matches.length) for (const node of list.querySelectorAll<HTMLElement>(`.diff-line-text[data-${side}-start]`)) {
      const from = Number(node.dataset[side === 'before' ? 'beforeStart' : 'afterStart'])
      const to = from + (node.textContent?.length || 0)
      let low = 0, high = matches.length
      while (low < high) {
        const mid = (low + high) >>> 1
        if (matches[mid].to <= from) low = mid + 1
        else high = mid
      }
      if (!matches[low] || matches[low].from >= to) continue
      const map = domText(node)
      for (let i = low; i < matches.length && matches[i].from < to; i++) {
        const item = matches[i]
        if (ranges.length >= 2000 && item !== match) continue
        const range = map.range({ from: Math.max(0, item.from - from), to: Math.min(to, item.to) - from })
        if (range) (item === match ? active : ranges).push(range)
      }
    }
    setSearchHighlights(root, ranges, active)
    if (pending.current && active.length) {
      pending.current = false
      revealSearchRect(root, active[0].getBoundingClientRect())
    }
    return () => clearSearchHighlights(root)
  }, [hits, data, start, end, side, zoom])

  return <>
    <div className="hunk">@@ -1,{data.before} +1,{data.after} @@</div>
    <div ref={rows} style={virtual ? { paddingTop: start * viewport.height, paddingBottom: (data.length - end) * viewport.height } : undefined}>
      {Array.from({ length: end - start }, (_, offset) => {
        const index = start + offset
        return <Line key={index} current={index === current} {...data.rowAt(index)} />
      })}
    </div>
  </>
}
