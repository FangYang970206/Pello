import { TableNodeView } from '@milkdown/kit/component/table-block'
import { tableSchema } from '@milkdown/kit/preset/gfm'
import { $view } from '@milkdown/kit/utils'
import type { NodeViewConstructor } from '@milkdown/kit/prose/view'

/** Keep every cell in the document. Mount the interactive controls only as
 * tables approach the viewport, preserving ProseMirror's original tbody. */
export function deferredTableControls() {
  return $view(tableSchema.node, (ctx): NodeViewConstructor => {
    const pending = new Map<Element, () => void>()
    const observer = new IntersectionObserver(entries => {
      for (const entry of entries) if (entry.isIntersecting) pending.get(entry.target)?.()
    }, { rootMargin: '600px' })
    return (node, view, getPos) => {
      const dom = document.createElement('div')
      dom.className = 'markdown-table'
      dom.style.setProperty('--table-rows', String(node.childCount))
      const placeholder = document.createElement('div')
      placeholder.className = 'milkdown-table-block'
      const wrapper = document.createElement('div')
      wrapper.className = 'table-wrapper'
      const table = document.createElement('table')
      table.className = 'children'
      const contentDOM = table.createTBody()
      contentDOM.className = 'content-dom'
      contentDOM.dataset.contentDom = 'true'
      wrapper.append(table)
      placeholder.append(wrapper)
      dom.append(placeholder)
      let controls: TableNodeView | undefined
      function stop() {
        pending.delete(dom)
        observer.unobserve(dom)
      }
      function mount() {
        if (controls || !dom.isConnected) return
        stop()
        controls = new TableNodeView(ctx, node, view, getPos)
        controls.contentDOM.replaceWith(contentDOM)
        controls.contentDOM = contentDOM
        dom.replaceChildren(controls.dom)
      }
      pending.set(dom, mount)
      observer.observe(dom)
      return {
        dom, contentDOM,
        update(next) {
          if (next.type !== node.type) return false
          if (controls && !controls.update(next)) return false
          if (node.childCount !== next.childCount) dom.style.setProperty('--table-rows', String(next.childCount))
          node = next
          return true
        },
        stopEvent(event) {
          if (event.type === 'pointerdown') mount()
          return controls?.stopEvent(event) ?? false
        },
        ignoreMutation(mutation) {
          return controls?.ignoreMutation(mutation) ?? (mutation.type !== 'selection' && !contentDOM.contains(mutation.target))
        },
        destroy() { stop(); controls?.destroy() }
      }
    }
  })
}
