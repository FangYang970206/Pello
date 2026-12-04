import { useMemo, type ReactNode } from 'react'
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

/** Convert escaped highlighter output to span/text nodes, never document HTML. */
export function SourceHighlight({ value, path, snippetName }: { value: string; path: string; snippetName?: string }) {
  const tokens = useMemo(() => {
    if (value.length > 300_000) return value
    const language = snippetName === undefined ? pathLanguage(path) : snippetLanguage(snippetName, value)
    if (!language || !hljs.getLanguage(language)) return value
    try {
      const parsed = new DOMParser().parseFromString(hljs.highlight(value, { language, ignoreIllegals: true }).value, 'text/html')
      const nodes = (parent: Node): ReactNode[] => Array.from(parent.childNodes, (node, index) => node instanceof Element && node.tagName === 'SPAN'
        ? <span key={index} className={node.className}>{nodes(node)}</span> : node.textContent)
      return nodes(parsed.body)
    } catch { return value }
  }, [value, path, snippetName])
  return <code>{tokens}{value.endsWith('\n') ? '\n' : ''}</code>
}
