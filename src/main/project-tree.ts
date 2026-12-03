import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { t } from '../shared/i18n'
import type { DirListing, TreeNode } from '../shared/types'
import { bashQuote, joinPath, parentPath, psQuote } from './platform'
import { cleanRelative, localPath, run, validateEntryName, type Target } from './project-paths'
import { LINUX_CREATE_SCRIPT, LINUX_RENAME_SCRIPT } from './linux-rename'

export const TREE_DEFAULT_IGNORE = ['.git', 'node_modules', 'dist', 'out', '.next', '__pycache__', '.cache']
const IGNORE = new Set(TREE_DEFAULT_IGNORE)

function sortNodes(nodes: TreeNode[]): TreeNode[] {
  nodes.sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name))
  for (const n of nodes) if (n.children) sortNodes(n.children)
  return nodes
}

/** Create a single child without replacing an existing file or directory. */
export async function createTreeEntry(target: Target, parent: string, name: string, directory: boolean): Promise<string> {
  parent = cleanRelative(parent)
  validateEntryName(name, target.platform)
  const rel = parent ? `${parent}/${name}` : name
  if (!target.host || target.host.id === 'local') {
    const base = localPath(target.cwd, parent)
    if (!fs.statSync(base).isDirectory()) throw new Error(t("目标不是目录"))
    const destination = path.join(base, name)
    if (directory) fs.mkdirSync(destination)
    else fs.closeSync(fs.openSync(destination, 'wx'))
    return rel
  }
  const abs = joinPath(target.platform, target.cwd, rel)
  const parentAbs = parent ? joinPath(target.platform, target.cwd, parent) : target.cwd
  if (target.platform === 'windows') {
    const command = `$root=(Resolve-Path -LiteralPath ${psQuote(target.cwd)} -ErrorAction Stop).Path.TrimEnd('\\'); $parent=[IO.Path]::GetFullPath(${psQuote(parentAbs)}).TrimEnd('\\'); if ($parent -ne $root -and -not $parent.StartsWith($root+'\\',[StringComparison]::OrdinalIgnoreCase)) { throw ${psQuote(t("非法路径"))} }; $walk=$root; if ($parent -ne $root) { foreach ($part in $parent.Substring($root.Length+1).Split('\\')) { $walk=Join-Path $walk $part; if ((Get-Item -LiteralPath $walk -Force -ErrorAction Stop).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw ${psQuote(t("不支持链接目录"))} } } }; $dest=${psQuote(abs)}; ${directory ? 'New-Item -ItemType Directory -Path $dest -ErrorAction Stop | Out-Null' : '$f=[IO.File]::Open($dest,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None); $f.Dispose()'}`
    await run(target, command)
  } else {
    const command = `python3 -c ${bashQuote(LINUX_CREATE_SCRIPT)} ${bashQuote(target.cwd)} ${bashQuote(parent)} ${bashQuote(name)} ${directory ? '1' : '0'}`
    await run(target, command)
  }
  return rel
}

/** Rename without replacing an existing destination. */
export async function renameTreeEntry(target: Target, rel: string, name: string, directory: boolean): Promise<string> {
  const clean = cleanRelative(rel)
  return (await relocateTreeEntry(target, clean, clean.split('/').slice(0, -1).join('/'), name, directory, false)).path
}

export async function moveTreeEntry(target: Target, rel: string, destinationParent: string, directory: boolean) {
  const clean = cleanRelative(rel)
  return relocateTreeEntry(target, clean, destinationParent, clean.split('/').pop() || '', directory, true)
}

async function relocateTreeEntry(target: Target, rel: string, destinationParent: string, name: string, directory: boolean, detectConflict: boolean) {
  rel = cleanRelative(rel)
  if (!rel) throw new Error(t("不能重命名项目根目录"))
  destinationParent = cleanRelative(destinationParent)
  validateEntryName(name, target.platform)
  const parts = rel.split('/')
  const oldName = parts.pop()!
  const nextRel = [destinationParent, name].filter(Boolean).join('/')
  const comparable = (value: string) => target.platform === 'windows' ? value.toLowerCase() : value
  if (directory && (comparable(destinationParent) === comparable(rel) || comparable(destinationParent).startsWith(`${comparable(rel)}/`))) throw new Error(t("不能移入自身或子目录"))
  if (comparable(rel).startsWith(`${comparable(nextRel)}/`)) throw new Error(t("不能覆盖包含来源的目录"))
  if (rel === nextRel) return { path: rel, conflict: false }
  if (target.platform === 'linux') {
    const output = await run(target, `python3 -c ${bashQuote(LINUX_RENAME_SCRIPT())} ${bashQuote(target.cwd)} ${bashQuote(rel)} ${bashQuote(name)} ${directory ? '1' : '0'} ${bashQuote(destinationParent)}${detectConflict ? ' conflict' : ''}`)
    return { path: nextRel, conflict: output.trim() === 'PELLO_MOVE_CONFLICT' }
  }
  const walk = [...parts, oldName].map((part) => `$walk=Join-Path $walk ${psQuote(part)}; $item=Get-Item -LiteralPath $walk -Force -ErrorAction Stop; if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw ${psQuote(t("不支持通过符号链接重命名"))} }`).join('; ')
  const targetWalk = destinationParent ? destinationParent.split('/').map((part) => `$parent=Join-Path $parent ${psQuote(part)}; $parentItem=Get-Item -LiteralPath $parent -Force -ErrorAction Stop; if (($parentItem.Attributes -band [IO.FileAttributes]::ReparsePoint) -or -not $parentItem.PSIsContainer) { throw ${psQuote(t("目标不是安全目录"))} }`).join('; ') : ''
  const move = directory ? '[IO.Directory]::Move' : '[IO.File]::Move'
  const temporary = `.awb-rename-${randomUUID()}`
  const moveAcross = detectConflict
    ? `try { ${move}($walk,$dest) } catch { if (Test-Path -LiteralPath $dest) { 'PELLO_MOVE_CONFLICT' } else { throw } }`
    : `${move}($walk,$dest)`
  const command = `$ErrorActionPreference='Stop'; $root=(Resolve-Path -LiteralPath ${psQuote(target.cwd)} -ErrorAction Stop).Path; $walk=$root; ${walk}; if ($item.PSIsContainer -ne $${directory ? 'true' : 'false'}) { throw ${psQuote(t("文件类型已更改"))} }; $parent=$root; ${targetWalk ? `${targetWalk}; ` : ''}$dest=Join-Path $parent ${psQuote(name)}; if ([String]::Equals($walk,$dest,[StringComparison]::OrdinalIgnoreCase)) { $temp=Join-Path $parent ${psQuote(temporary)}; ${move}($walk,$temp); try { ${move}($temp,$dest) } catch { try { ${move}($temp,$walk) } catch { throw (${psQuote(t("重命名失败，原对象保留于 "))}+$temp) }; throw } } else { ${moveAcross} }`
  const output = await run(target, command)
  return { path: nextRel, conflict: output.trim() === 'PELLO_MOVE_CONFLICT' }
}

/** Permanently remove a remote descendant after checking every path component. */
export async function removeRemoteEntry(target: Target, rel: string, directory: boolean): Promise<void> {
  if (!target.host || target.host.id === 'local') throw new Error(t("此操作仅适用于远程项目"))
  rel = cleanRelative(rel)
  if (!rel) throw new Error(t("不能删除项目根目录"))
  const parts = rel.split('/')
  if (target.platform === 'windows') {
    if (parts.some((part) => part.includes(':'))) throw new Error(t("非法文件路径"))
    const walk = parts.map((part) => `$walk=Join-Path $walk ${psQuote(part)}; $item=Get-Item -LiteralPath $walk -Force -ErrorAction Stop; if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw ${psQuote(t("不支持删除符号链接"))} }`).join('; ')
    const command = `$ErrorActionPreference='Stop'; $walk=(Resolve-Path -LiteralPath ${psQuote(target.cwd)} -ErrorAction Stop).Path; ${walk}; if ($item.PSIsContainer -ne $${directory ? 'true' : 'false'}) { throw ${psQuote(t("文件类型已更改"))} }; ${directory ? `Get-ChildItem -LiteralPath $walk -Force -Recurse | ForEach-Object { if ($_.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw ${psQuote(t("目录包含符号链接"))} } }; Remove-Item -LiteralPath $walk -Recurse -Force -ErrorAction Stop` : 'Remove-Item -LiteralPath $walk -Force -ErrorAction Stop'}`
    await run(target, command)
  } else {
    const walk = parts.map((part) => `p="$p"/${bashQuote(part)}; [ ! -L "$p" ] || { echo ${bashQuote(t("不支持删除符号链接"))} >&2; exit 1; }`).join('; ')
    const command = `p=$(cd -P -- ${bashQuote(target.cwd)} && pwd) || exit 1; ${walk}; ${directory ? '[ -d "$p" ]' : '[ -f "$p" ]'} || { echo ${bashQuote(t("文件类型已更改"))} >&2; exit 1; }; ${directory ? 'rm -rf -- "$p"' : 'rm -f -- "$p"'}`
    await run(target, command)
  }
}

/** List one level on demand. Directory depth no longer truncates the tree. */
export async function fileTree(target: Target, rel = '', ignored: ReadonlySet<string> = IGNORE, sorted = true): Promise<TreeNode[]> {
  rel = cleanRelative(rel)
  let entries: { name: string; dir: boolean }[]
  if (!target.host || target.host.id === 'local') {
    entries = (await fs.promises.readdir(localPath(target.cwd, rel), { withFileTypes: true }))
      .filter((entry) => entry.isDirectory() || entry.isFile())
      .map((entry) => ({ name: entry.name, dir: entry.isDirectory() }))
  } else {
    const abs = rel ? joinPath(target.platform, target.cwd, rel) : target.cwd
    const q = target.platform === 'windows' ? psQuote(abs) : bashQuote(abs)
    if (target.platform === 'windows') {
      const text = await run(target, `[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); @(Get-ChildItem -LiteralPath ${q} -Force -ErrorAction Stop | Where-Object { -not ($_.Attributes -band [IO.FileAttributes]::ReparsePoint) } | ForEach-Object { @{ name=$_.Name; dir=$_.PSIsContainer } }) | ConvertTo-Json -Compress`)
      const parsed = JSON.parse(text.trim() || '[]')
      entries = Array.isArray(parsed) ? parsed : [parsed]
    } else {
      const text = await run(target, `for f in ${q}/* ${q}/.[!.]* ${q}/..?*; do [ -L "$f" ] && continue; [ -e "$f" ] || continue; if [ -d "$f" ]; then printf 'd%s\\0' "\${f##*/}"; elif [ -f "$f" ]; then printf 'f%s\\0' "\${f##*/}"; fi; done`)
      entries = text.split('\0').filter(Boolean).map((entry) => ({ name: entry.slice(1), dir: entry[0] === 'd' }))
    }
  }
  const nodes = entries.filter((entry) => !entry.dir || !ignored.has(entry.name)).map((entry) => ({
    name: entry.name, dir: entry.dir, path: rel ? `${rel}/${entry.name}` : entry.name
  }))
  return sorted ? sortNodes(nodes) : nodes
}

export async function listDir(target: Target, input: string): Promise<DirListing> {
  let current = input.trim()
  if (!current) {
    if (!target.host || target.host.id === 'local') current = os.homedir()
    else {
      try {
        const cmd = target.platform === 'windows' ? '[Environment]::GetFolderPath("UserProfile")' : 'printf %s "$HOME"'
        current = (await run({ ...target, cwd: '/' }, cmd)).trim() || '/'
      } catch {
        current = target.platform === 'windows' ? 'C:\\' : '/'
      }
    }
  }
  const dirs: { name: string; path: string }[] = []
  try {
    if (!target.host || target.host.id === 'local') {
      for (const ent of fs.readdirSync(current, { withFileTypes: true })) {
        if (!ent.isDirectory() || IGNORE.has(ent.name)) continue
        dirs.push({ name: ent.name, path: path.join(current, ent.name) })
      }
    } else {
      const q = target.platform === 'windows' ? psQuote(current) : bashQuote(current)
      const cmd =
        target.platform === 'windows'
          ? `$ErrorActionPreference='Stop'; [Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); $dir=Get-Item -LiteralPath ${q} -Force; if (-not $dir.PSIsContainer) { throw ${psQuote(t("目录不存在"))} }; @{ path=$dir.FullName; dirs=@(Get-ChildItem -LiteralPath $dir.FullName -Directory -Force -ErrorAction Stop | ForEach-Object { $_.Name }) } | ConvertTo-Json -Compress`
          : `cd -P -- ${q} || exit 1; printf '%s\\0' "$PWD"; for dir in ./* ./.[!.]* ./..?*; do [ -d "$dir" ] || continue; printf '%s\\0' "\${dir#./}"; done`
      const text = await run(target, cmd)
      let names: string[]
      if (target.platform === 'windows') { const parsed = JSON.parse(text) as { path: string; dirs: string[] }; current = parsed.path; names = parsed.dirs }
      else { const parts = text.split('\0'); current = parts.shift() || current; names = parts.filter(Boolean) }
      for (const name of names) {
        if (IGNORE.has(name)) continue
        dirs.push({ name, path: joinPath(target.platform, current, name) })
      }
    }
  } catch (err) {
    return { path: current, parent: parentPath(target.platform, current), dirs: [], error: err instanceof Error ? err.message : String(err) }
  }
  dirs.sort((a, b) => a.name.localeCompare(b.name))
  return { path: current, parent: parentPath(target.platform, current), dirs }
}
