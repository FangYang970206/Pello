import mermaid from 'mermaid'

declare global { interface Window { renderMermaid: (source: string, id: string) => Promise<string> } }

mermaid.initialize({
  startOnLoad: false, securityLevel: 'strict', theme: 'base', suppressErrorRendering: true, maxTextSize: 100_000,
  themeVariables: {
    fontFamily: 'Segoe UI, Microsoft YaHei, sans-serif', background: '#f6f9fc',
    primaryColor: '#e0edff', primaryBorderColor: '#5984ba', primaryTextColor: '#183756',
    secondaryColor: '#d6f3eb', secondaryBorderColor: '#419888', secondaryTextColor: '#17463e',
    tertiaryColor: '#fff2d9', tertiaryBorderColor: '#c79544', tertiaryTextColor: '#543b16',
    lineColor: '#526985', edgeLabelBackground: '#f6f9fc', clusterBkg: '#edf5f7', clusterBorder: '#98b8c3'
  }
})

// Retry only plain rectangular flowchart labels. Preserve explicit shapes and quoted labels.
function quoteFlowLabels(source: string) {
  if (!/^\s*(?:graph|flowchart)\s/m.test(source)) return source
  return source.replace(/([\w-])\[([^[\]"\r\n]+)\]/g, (match, id, label: string) =>
    /^[(/\\]/.test(label) || !/[()]/.test(label) ? match : `${id}["${label}"]`)
}
async function renderImage(id: string, source: string) {
  const { svg } = await mermaid.render(id, source)
  // HTML labels can contain bare breaks, but image/svg+xml requires closed XML elements.
  return svg.replace(/<br\s*>/gi, '<br/>')
}

window.renderMermaid = async (source, id) => {
  try {
    try { return await renderImage(id, source) }
    catch (error) {
      const compatible = quoteFlowLabels(source)
      if (compatible === source) throw error
      document.body.replaceChildren()
      return await renderImage(id, compatible)
    }
  } finally { document.body.replaceChildren() }
}
