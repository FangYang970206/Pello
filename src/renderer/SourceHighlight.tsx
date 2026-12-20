import { memo, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import hljs from 'highlight.js'

const aliases: Record<string, string> = { md: 'markdown', mdown: 'markdown', h: 'cpp', hpp: 'cpp', cc: 'cpp', cxx: 'cpp', cs: 'csharp', ps1: 'powershell', yml: 'yaml', vue: 'xml', svelte: 'xml', svg: 'xml', xsd: 'xml', xsl: 'xml', xhtml: 'xml', toml: 'ini', env: 'ini', conf: 'ini', sh: 'bash', zsh: 'bash', bashrc: 'bash', zshrc: 'bash', tsx: 'typescript', jsx: 'javascript', mjs: 'javascript', cjs: 'javascript', jsonc: 'json', json5: 'json' }
const filenames: Record<string, string> = { dockerfile: 'dockerfile', makefile: 'makefile', 'cmakelists.txt': 'cmake' }

function pathLanguage(path: string) {
  const name = path.split(/[\\/]/).pop()?.toLowerCase() || ''
  const ext = name.split('.').pop() || ''
  return filenames[name] || aliases[ext] || ext
}

function snippetLanguage(name: string, value: string): string {
  const fromName = pathLanguage(name)
  if (/\.(txt|text)$/i.test(name)) return ''
  if (/\.[\w+-]+$/.test(name) && hljs.getLanguage(fromName)) return fromName
  const interpreter = value.match(/^#![^\n]*?\b(python[\d.]*|bash|sh|zsh|pwsh|powershell|node|ruby|perl)\b/)?.[1]
  if (interpreter) {
    if (interpreter.startsWith('python')) return 'python'
    if (['bash', 'sh', 'zsh'].includes(interpreter)) return 'bash'
    if (interpreter === 'pwsh') return 'powershell'
    return interpreter === 'node' ? 'javascript' : interpreter
  }
  if (/^\s*[{[]/.test(value)) {
    try { JSON.parse(value); return 'json' } catch { /* Incomplete JSON or another language. */ }
  }
  if (/(?:^|\n)[ \t]*(?:(?:async\s+)?def\s+\w+\s*\(|from\s+[\w.]+\s+import\b|import\s+\w+[\w., ]*(?:\n|$)|print\s*\(|class\s+\w+(?:\([^\n]*\))?:)/.test(value)) return 'python'
  if (/(?:^|\n)[ \t]*(?:\$\w+\s*=|(?:Get|Set|Write|New|Remove|Test|Invoke|Select)-[A-Za-z]+\b)/.test(value)) return 'powershell'
  if (/(?:^|\n)[ \t]*(?:echo\s|printf\s|(?:export|source|cd|git|npm|pnpm|yarn|docker|kubectl|curl|ssh|ls|pwd|grep|find|sudo|chmod|mkdir|cat)\b(?:[ \t]+\S|(?=\r?\n|$))|(?:if|while)\s+(?:\[|\(\()|\w+=\S)/.test(value)) return 'bash'
  if (/(?:^|\n)[ \t]*(?:const\s+\w+\s*=|let\s+\w+\s*=|function\s+\w+\s*\(|console\.\w+\s*\(|export\s+(?:default|const|function)\b)/.test(value)) return 'javascript'
  if (/^\s*(?:<!doctype html\b|<\?xml\b|<[a-z][\w-]*(?:\s[^<>]*)?>[\s\S]*<\/)/i.test(value)) return 'xml'
  if (/^\s*(?:SELECT\b[\s\S]+\bFROM\b|(?:INSERT INTO|CREATE TABLE|UPDATE\s+\w+\s+SET)\b)/i.test(value)) return 'sql'
  return ''
}

type Scope = { scope?: string; children: (Scope | string)[] }
type Token = { from: number; to: number; classes: string[] }

// Keep multiline syntax state across the whole document. Only visible spans
// need DOM nodes; plain text on either side preserves offsets and scroll size.
function tokenOffsets(root: Scope, value: string) {
  const tokens: Token[] = []
  let offset = 0
  function visit(node: Scope, classes: string[]) {
    if (node.scope) {
      const [name, ...parts] = node.scope.split('.')
      const primary = name.startsWith('language:') ? name.replace(':', '-') : 'hljs-' + name
      classes = [...classes, [primary, ...parts.map((part, i) => part + '_'.repeat(i + 1))].join(' ')]
    }
    for (const child of node.children) {
      if (typeof child !== 'string') { visit(child, classes); continue }
      if (classes.length && child.length) tokens.push({ from: offset, to: offset + child.length, classes })
      offset += child.length
    }
  }
  visit(root, [])
  if (offset !== value.length) return
  const lines = [0]
  for (let i = value.indexOf('\n'); i >= 0; i = value.indexOf('\n', i + 1)) lines.push(i + 1)
  return { lines, tokens }
}

function WindowedCode({ value, lines, tokens }: { value: string; lines: number[]; tokens: Token[] }) {
  const code = useRef<HTMLElement>(null)
  const [range, setRange] = useState([0, 100])
  useLayoutEffect(() => {
    const view = code.current!.parentElement!
    const update = () => {
      if (!view.clientHeight) return
      const height = parseFloat(getComputedStyle(view).lineHeight)
      if (!(height > 0)) return
      const first = Math.floor(view.scrollTop / height), last = first + Math.ceil(view.clientHeight / height)
      setRange(previous => (previous[0] === 0 || first >= previous[0] + 8) && last <= previous[1] - 8
        ? previous : [Math.max(0, first - 36), last + 36])
    }
    update()
    const observer = new ResizeObserver(update)
    observer.observe(view)
    view.addEventListener('scroll', update)
    return () => { observer.disconnect(); view.removeEventListener('scroll', update) }
  }, [lines])
  const from = lines[range[0]] ?? 0, to = lines[range[1]] ?? value.length
  const nodes: ReactNode[] = []
  let offset = 0
  for (const token of tokens) {
    if (token.to <= from) continue
    if (token.from >= to) break
    if (token.from > offset) nodes.push(value.slice(offset, token.from))
    let node: ReactNode = value.slice(token.from, token.to)
    for (let i = token.classes.length - 1; i >= 0; i--) node = <span key={token.from} className={token.classes[i]}>{node}</span>
    nodes.push(node)
    offset = token.to
  }
  return <code ref={code}>{nodes}{value.slice(offset)}{value.endsWith('\n') ? '\n' : ''}</code>
}

/** Convert escaped highlighter output to span/text nodes, never document HTML. */
export const SourceHighlight = memo(function SourceHighlight({ value, path, snippetName, fixedRanges }: {
  value: string; path: string; snippetName?: string; fixedRanges?: boolean
}) {
  return useMemo(() => {
    const code = (nodes: ReactNode) => <code>{nodes}{value.endsWith('\n') ? '\n' : ''}</code>
    if (value.length > 300_000) return code(value)
    const language = snippetName === undefined ? pathLanguage(path) : snippetLanguage(snippetName, value)
    if (!language || !hljs.getLanguage(language)) return code(value)
    try {
      const result = hljs.highlight(value, { language, ignoreIllegals: true })
      // Search ranges reference text nodes and must remain stable when scrolling.
      // Fall back to escaped output if the installed emitter has no token tree.
      if (value.length > 20_000 && !fixedRanges) {
        const root = (result._emitter as { rootNode?: Scope })?.rootNode
        const model = root && tokenOffsets(root, value)
        if (model && model.lines.length > 200) return <WindowedCode value={value} {...model} />
      }
      const parsed = new DOMParser().parseFromString(result.value, 'text/html')
      const nodes = (parent: Node): ReactNode[] => Array.from(parent.childNodes, (node, index) => node instanceof Element && node.tagName === 'SPAN'
        ? <span key={index} className={node.className}>{nodes(node)}</span> : node.textContent)
      return code(nodes(parsed.body))
    } catch { return code(value) }
  }, [value, path, snippetName, fixedRanges])
})
