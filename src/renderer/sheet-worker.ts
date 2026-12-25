import Papa from 'papaparse'
import { read, utils } from '@e965/xlsx'
import { checkOfficePackage } from './office-package'

export type Sheet = { name: string; rows: string[][]; columns: number }
export type SheetInput = { text: string; tsv: boolean } | { bytes: ArrayBuffer }

function parse(input: SheetInput): Sheet[] {
  let cells = 0
  const check = (count: number) => {
    cells += count
    if (cells > 1_000_000) throw new Error('limit')
  }
  if ('text' in input) {
    const rows: string[][] = []
    let columns = 0
    const text = input.text.replace(/^\uFEFF/, '').replace(/(?:\r\n|\n|\r)$/, '')
    Papa.parse<string[]>(text, {
      delimiter: input.tsv ? '\t' : '', delimitersToGuess: [',', ';', '\t'],
      step({ data, errors }) {
        if (errors.some(error => error.type === 'Quotes')) throw new Error('format')
        check(data.length)
        columns = Math.max(columns, data.length)
        rows.push(data)
      }
    })
    return [{ name: '', rows, columns }]
  }
  const data = new Uint8Array(input.bytes)
  checkOfficePackage(data, 'xl/workbook.xml')
  const book = read(data, { dense: true, nodim: true, cellHTML: false, cellText: true })
  if (!book.SheetNames.length) throw new Error('format')
  return book.SheetNames.map(name => {
    const sheet = book.Sheets[name]
    const rows: string[][] = []
    let columns = 0
    for (const [r, line] of (sheet['!data'] || []).entries()) {
      if (!line) continue
      if (r >= 1048576 || line.length > 16384) throw new Error('limit')
      check(line.length)
      columns = Math.max(columns, line.length)
      rows[r] = line.map(cell => cell.v == null && cell.f ? '=' + cell.f : utils.format_cell(cell))
    }
    return { name, rows, columns }
  })
}

self.onmessage = (event: MessageEvent<SheetInput>) => {
  try { self.postMessage({ sheets: parse(event.data) }) }
  catch (error) { self.postMessage({ limit: error instanceof Error && error.message === 'limit' }) }
}
