import { parseForESLint, type AST } from 'toml-eslint-parser'
import { parse, stringify } from 'smol-toml'

const keyOf = (key: AST.TOMLKey) => key.keys.map((part) => part.type === 'TOMLBare' ? part.name : part.value)

/** Replace or remove an entry while retaining text outside its TOML keys and tables. */
export function writeTomlEntry(text: string, table: string, name: string, value?: Record<string, unknown>): string {
  const bom = text.startsWith('\ufeff') ? '\ufeff' : ''
  const source = text.slice(bom.length)
  const eol = source.includes('\r\n') ? '\r\n' : '\n'
  const edits: [start: number, end: number][] = []
  const isEntry = (keys: (string | number)[]) => keys[0] === table && keys[1] === name
  const replaceInline = (node: AST.TOMLContentNode, config: Record<string, unknown>) => {
    // An object in a nested array uses the serializer's inline-table syntax.
    const inline = stringify({ value: [[config]] })
    return bom + source.slice(0, node.range[0]) + inline.slice(inline.indexOf('{'), inline.lastIndexOf('}') + 1) + source.slice(node.range[1])
  }
  for (const node of parseForESLint(source).ast.body[0].body) {
    if (node.type === 'TOMLKeyValue') {
      const keys = keyOf(node.key)
      if (keys.length === 1 && keys[0] === table && node.value.type === 'TOMLInlineTable') {
        const entry = node.value.body.find((item) => item.key.keys.length === 1 && keyOf(item.key)[0] === name)
        if (entry && value) return replaceInline(entry.value, value)
        const entries = { ...parse(source)[table] as Record<string, unknown> }
        if (value) return replaceInline(node.value, { ...entries, [name]: value })
        delete entries[name]
        return replaceInline(node.value, entries)
      }
      if (!isEntry(keys)) continue
      if (keys.length === 2 && value) return replaceInline(node.value, value)
      edits.push(node.range)
    } else if (isEntry(node.resolvedKey)) {
      // The table node spans its body; remove the header and each field separately
      // so surrounding comments retain their original position.
      const close = node.kind === 'array' ? ']]' : ']'
      edits.push([node.range[0], source.indexOf(close, node.key.range[1]) + close.length])
      for (const field of node.body) edits.push(field.range)
    } else {
      for (const field of node.body) {
        if (isEntry([...node.resolvedKey, ...keyOf(field.key)])) edits.push(field.range)
      }
    }
  }
  let next = source
  for (const [start, end] of edits.sort((a, b) => b[0] - a[0])) {
    const lineStart = source.lastIndexOf('\n', start - 1) + 1
    const newline = source.indexOf('\n', end)
    const lineEnd = newline < 0 ? source.length : newline
    const wholeLine = !source.slice(lineStart, start).trim() && !source.slice(end, lineEnd).trim()
    next = wholeLine ? next.slice(0, lineStart) + next.slice(newline < 0 ? lineEnd : newline + 1) : next.slice(0, start) + next.slice(end)
  }
  if (!value) return bom + next
  return bom + next + (next && !next.endsWith('\n') ? eol : '') + stringify({ [table]: { [name]: value } }).replaceAll('\n', eol)
}

/** Edit only the requested value, preserving unrelated TOML and comments. */
export function setTomlValue(text: string, keys: (string | number)[], value: boolean): string {
  const ast = parseForESLint(text).ast
  const same = (a: (string | number)[], b: (string | number)[]) => JSON.stringify(a) === JSON.stringify(b)
  let found: AST.TOMLContentNode | undefined
  let parent: AST.TOMLInlineTable | AST.TOMLTable | undefined
  const walk = (node: AST.TOMLContentNode, prefix: (string | number)[]) => {
    if (same(prefix, keys)) found = node
    if (node.type === 'TOMLInlineTable') {
      if (same(prefix, keys.slice(0, -1))) parent = node
      for (const item of node.body) walk(item.value, [...prefix, ...keyOf(item.key)])
    } else if (node.type === 'TOMLArray') node.elements.forEach((child, index) => walk(child, [...prefix, index]))
  }
  for (const item of ast.body[0].body) {
    if (item.type === 'TOMLTable') {
      if (same(item.resolvedKey, keys.slice(0, -1))) parent = item
      for (const field of item.body) walk(field.value, [...item.resolvedKey, ...keyOf(field.key)])
    } else walk(item.value, keyOf(item.key))
  }
  let next: string
  if (found) next = text.slice(0, found.range[0]) + String(value) + text.slice(found.range[1])
  else if (parent?.type === 'TOMLInlineTable') {
    const position = parent.range[1] - 1
    next = text.slice(0, position) + `${parent.body.length ? ', ' : ''}${JSON.stringify(keys.at(-1))} = ${value}` + text.slice(position)
  } else if (parent) {
    const newline = text.indexOf('\n', parent.key.range[1]), position = newline < 0 ? text.length : newline
    next = text.slice(0, position) + `\n${JSON.stringify(keys.at(-1))} = ${value}` + text.slice(position)
  } else next = `${text}\n[${keys.slice(0, -1).map((key) => JSON.stringify(key)).join('.')} ]\n${JSON.stringify(keys.at(-1))} = ${value}\n`
  parse(next.replace(/^\ufeff/, ''))
  return next
}
