import { unzipSync } from 'fflate'

// Inspect the ZIP directory without inflating entries. Reject oversized packages
// and unrelated archives before passing them to the format-specific parser.
export function checkOfficePackage(data: Uint8Array, part: string) {
  let count = 0, size = 0, found = false
  unzipSync(data, { filter(entry) {
    if (++count > 10000 || (size += entry.originalSize) > 96_000_000) throw new Error('limit')
    if (entry.name === part) found = true
    return false
  } })
  if (!found) throw new Error('format')
}
