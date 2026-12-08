import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

const root = process.cwd()
const readmes = ['README.md', 'README.en.md']
for (const [index, file] of readmes.entries()) {
  const readme = fs.readFileSync(file, 'utf8')
  assert.ok(readme.includes(`](${readmes[1 - index]})`), `${file}: missing language switch`)
}

function anchors(text) {
  const seen = new Map(), result = new Set()
  for (const match of text.matchAll(/^#{1,6}\s+(.+)$/gm)) {
    const base = match[1].toLowerCase().replace(/<[^>]*>/g, '').replace(/[^\p{L}\p{N}\p{M}_\-\s]/gu, '').replace(/ /g, '-')
    const count = seen.get(base) || 0; seen.set(base, count + 1); result.add(base + (count ? `-${count}` : ''))
  }
  for (const match of text.matchAll(/<a id="([^"]+)"/g)) result.add(match[1])
  return result
}
const files = [...readmes, 'CHANGELOG.md']
let links = 0
for (const file of files) {
  const text = fs.readFileSync(file, 'utf8')
  assert.ok(!text.includes('\ufffd'), `${file}: invalid UTF-8 replacement character`)
  const markdownLinks = text.matchAll(/!?\[[^\]]*\]\(([^)\n]+)\)/g)
  const imageSources = text.matchAll(/<(?:img|source)\b[^>]*\bsrc(?:set)?="([^"]+)"/g)
  for (const match of [...markdownLinks, ...imageSources]) {
    let target = match[1]
    const rawPrefix = 'https://raw.githubusercontent.com/FangYang970206/Pello/main/'
    const repoPrefix = 'https://github.com/FangYang970206/Pello/blob/main/'
    if (target.startsWith(rawPrefix)) target = path.join(root, target.slice(rawPrefix.length))
    else if (target.startsWith(repoPrefix)) target = path.join(root, target.slice(repoPrefix.length))
    else if (/^(https?:|mailto:)/.test(target)) continue
    else target = path.resolve(path.dirname(path.join(root, file)), target)
    const [pathname, fragment] = target.split('#')
    const resolved = fs.existsSync(pathname) ? pathname : pathname + '.md'
    assert.ok(fs.existsSync(resolved), `${file}: broken link ${match[1]}`)
    if (fragment && resolved.endsWith('.md')) assert.ok(anchors(fs.readFileSync(resolved, 'utf8')).has(decodeURIComponent(fragment)), `${file}: missing anchor ${match[1]}`)
    links++
  }
}
console.log(`PASS ${files.length} Markdown documents, ${links} local links and image paths`)
