import { useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { createPortal, flushSync } from 'react-dom'
import { t } from '../shared/i18n'
import { Icon } from './icons'
import { isZoomWheel, usePreviewWheel } from './usePreviewWheel'

export type MarkdownImage = {
  opener: HTMLImageElement
  src: string
  alt: string
  fitWidth: number
  aspectRatio: number
  diagram: boolean
}

export function MarkdownImagePreview({ image, onClose }: { image: MarkdownImage; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null)
  const pressedBlank = useRef(false)
  const [scale, setScale] = useState(1)
  const zoom = (direction: number) => setScale((value) => Math.max(.25, Math.min(4, value + direction * .125)))
  const zoomAt = (direction: number, x: number, y: number) => {
    const img = ref.current?.querySelector('img')
    const viewport = img?.parentElement
    if (!img || !viewport) return
    const before = img.getBoundingClientRect()
    if (!before.width || !before.height) return
    flushSync(() => zoom(direction))
    const after = img.getBoundingClientRect()
    viewport.scrollBy(after.left - x + (x - before.left) * after.width / before.width,
      after.top - y + (y - before.top) * after.height / before.height)
  }
  useLayoutEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    return () => {
      dialog.close()
      if (image.opener.isConnected) image.opener.focus({ preventScroll: true })
    }
  }, [image.opener])
  usePreviewWheel(ref, (event) => {
    if (!isZoomWheel(event)) return
    event.preventDefault()
    event.stopPropagation()
    zoomAt(event.deltaY < 0 ? 1 : -1, event.clientX, event.clientY)
  })

  return createPortal(<dialog ref={ref} className="markdown-image-preview" aria-label={t("图片预览")}
    onCancel={(event) => { event.preventDefault(); event.stopPropagation(); onClose() }}
    onContextMenu={(event) => event.stopPropagation()}
    onKeyDown={(event) => {
      event.stopPropagation()
      if (event.ctrlKey || event.metaKey || event.altKey || (event.key !== '+' && event.key !== '-')) return
      event.preventDefault()
      zoom(event.key === '+' ? 1 : -1)
    }}
    onPointerDown={(event) => {
      event.stopPropagation()
      pressedBlank.current = event.button === 0 && !(event.target as Element).closest('img, button')
    }}
    onClick={(event) => {
      event.stopPropagation()
      if (event.ctrlKey && event.target instanceof HTMLImageElement) zoomAt(event.shiftKey ? -1 : 1, event.clientX, event.clientY)
      if (pressedBlank.current && !(event.target as Element).closest('img, button')) onClose()
      pressedBlank.current = false
    }}>
    <button className="ib markdown-image-close" aria-label={t("关闭")} title={t("关闭")} onClick={onClose}><Icon name="x" /></button>
    <div className="markdown-image-viewport" tabIndex={0} role="region" aria-label={t("图片预览")}>
      <img src={image.src} alt={image.alt} data-diagram={image.diagram} draggable={false} referrerPolicy="no-referrer" style={{
        '--image-width': `${image.fitWidth}px`, '--image-ratio': image.aspectRatio, '--image-scale': scale
      } as CSSProperties} />
    </div>
  </dialog>, document.body)
}
