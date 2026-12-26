import fs from 'node:fs'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { isUtf8 } from 'node:buffer'
import { t } from '../shared/i18n'
import { isDelimited, isPlayable, mediaKind } from '../shared/media'
import { MAX_DOCUMENT_BYTES, type FileContent } from '../shared/types'
import { bashQuote, joinPath, psQuote } from './platform'
import { cleanRelative, localPath, run, validateEntryName, type Target } from './project-paths'
import { readRemoteBytes, readRemoteEntry } from './remote-read'
import { stageAsset } from './asset-snapshots'

function looksBinary(buf: Buffer): boolean {
  const n = Math.min(buf.length, 8000)
  for (let i = 0; i < n; i++) if (buf[i] === 0) return true
  return false
}

const versionOf = (buffer: Buffer) => createHash('sha256').update(buffer).digest('hex')
const missingFile = (): FileContent => ({ text: '', binary: false, missing: true, version: null })
function decodeFile(buf: Buffer): FileContent {
  const binary = looksBinary(buf) || !isUtf8(buf)
  return { text: binary ? '' : buf.toString('utf8'), binary, missing: false, version: versionOf(buf) }
}

const stampOf = (value: fs.BigIntStats) => `${value.dev}:${value.ino}:${value.size}:${value.mtimeNs}:${value.ctimeNs}`

// Keep non-UTF-8 spreadsheets read-only. Saving a decoded draft through the
// UTF-8 editor would change the original encoding.
function delimitedPreview(bytes: Buffer) {
  const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le' :
    bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : 'gb18030'
  try {
    const text = new TextDecoder(encoding, { fatal: true }).decode(bytes)
    return text.includes('\0') ? '' : text
  } catch { return '' }
}

async function withLocalFile<T>(cwd: string, rel: string, read: (handle: fs.promises.FileHandle, stat: fs.BigIntStats, stamp: string) => Promise<T>) {
  const abs = localPath(cwd, rel)
  const handle = await fs.promises.open(abs, fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK || 0) | (fs.constants.O_NOFOLLOW || 0))
  try {
    const stat = await handle.stat({ bigint: true })
    if (!stat.isFile()) throw new Error(t("不是安全的普通文件"))
    return await read(handle, stat, stampOf(stat))
  } finally { await handle.close() }
}

export function withLocalPlayback<T>(target: Target, rel: string, read: (handle: fs.promises.FileHandle, size: number, version: string) => Promise<T>) {
  if ((target.host && target.host.id !== 'local') || !isPlayable(rel)) throw new Error(t("非法文件路径"))
  return withLocalFile(target.cwd, rel, (handle, stat, stamp) =>
    read(handle, Number(stat.size), versionOf(Buffer.from(stamp))))
}

async function readLocalBytes(cwd: string, rel: string, limit: number, knownStamp?: string) {
  return withLocalFile(cwd, rel, async (handle, stat, stamp) => {
    if (stamp === knownStamp) return { stamp, unchanged: true }
    if (stat.size > limit) return { stamp, tooBig: true }
    const bytes = Buffer.alloc(Number(stat.size))
    let offset = 0
    while (offset < bytes.length) {
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset)
      if (!bytesRead) break
      offset += bytesRead
    }
    if (offset !== bytes.length || stampOf(await handle.stat({ bigint: true })) !== stamp) throw new Error(t("读取版本期间文件已更改"))
    return { stamp, bytes }
  })
}

const oversizedFile = (): FileContent => ({ text: '', binary: false, missing: false, version: null, tooBig: true })

async function readLocal(cwd: string, rel: string): Promise<FileContent> {
  try {
    const result = await readLocalBytes(cwd, rel, MAX_DOCUMENT_BYTES)
    return result.bytes ? decodeFile(result.bytes) : oversizedFile()
  } catch { return missingFile() }
}

async function readRemote(target: Target, rel: string): Promise<FileContent> {
  rel = cleanRelative(rel)
  try {
    return decodeFile(await readRemoteBytes(target, rel, MAX_DOCUMENT_BYTES))
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT') return missingFile()
    if (code === 'EFBIG') return oversizedFile()
    throw error
  }
}

export function readDiffFile(target: Target, rel: string): Promise<FileContent> {
  return !target.host || target.host.id === 'local' ? readLocal(target.cwd, rel) : readRemote(target, rel)
}

export function readFile(target: Target, rel: string): Promise<FileContent>
export function readFile(target: Target, rel: string, stamp: string | undefined): Promise<FileContent | null>
export async function readFile(target: Target, rel: string, stamp?: string): Promise<FileContent | null> {
  rel = cleanRelative(rel)
  const media = mediaKind(rel)
  const limit = media ? 12_000_000 : MAX_DOCUMENT_BYTES
  try {
    if (isPlayable(rel) && (!target.host || target.host.id === 'local')) {
      return await withLocalPlayback(target, rel, async (_, __, version) => stamp === version ? null :
        { text: '', binary: true, missing: false, version, fileStamp: version })
    }
    const result = !target.host || target.host.id === 'local'
      ? await readLocalBytes(target.cwd, rel, limit, stamp)
      : await readRemoteEntry(target, rel, limit, stamp)
    if (result.unchanged) return null
    if (!result.bytes || result.tooBig) return { ...oversizedFile(), fileStamp: result.stamp }
    const bytes = result.bytes
    if (media) return { text: '', binary: true, missing: false, version: versionOf(bytes), fileStamp: result.stamp, assetToken: stageAsset(target, rel, bytes) }
    const file = decodeFile(bytes)
    if (file.binary && isDelimited(rel)) file.text = delimitedPreview(bytes)
    return { ...file, fileStamp: result.stamp, assetToken: /\.(html?|md|markdown|mdown)$/i.test(rel) ? stageAsset(target, rel, bytes) : undefined }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return missingFile()
    throw error
  }
}

/** Read preview assets through the same project boundary as the editor. */
export async function readAsset(target: Target, rel: string): Promise<Buffer> {
  rel = cleanRelative(rel)
  if (!rel) throw new Error(t("文件路径不能为空"))
  if (!target.host || target.host.id === 'local') {
    const result = await readLocalBytes(target.cwd, rel, 12_000_000)
    if (!result.bytes) throw new Error(t("预览资源超过 12 MB"))
    return result.bytes
  }
  try { return await readRemoteBytes(target, rel) }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EFBIG') throw new Error(t('预览资源超过 12 MB'), { cause: error })
    throw error
  }
}

async function createMissingFile(target: Target, rel: string, bytes: Buffer): Promise<FileContent> {
  const parts = rel.split('/'), name = parts.pop()!, parent = parts.join('/')
  validateEntryName(name, target.platform)
  if (!target.host || target.host.id === 'local') {
    const base = localPath(target.cwd, parent), destination = path.join(base, name)
    const temporary = path.join(base, `.awb-${randomUUID()}.tmp`)
    try {
      fs.writeFileSync(temporary, bytes, { flag: 'wx' })
      // Publish only if the missing destination is still absent. rename() can
      // replace another writer's newly created file on POSIX, link() cannot.
      fs.linkSync(temporary, destination)
    } finally { if (fs.existsSync(temporary)) fs.unlinkSync(temporary) }
    return decodeFile(bytes)
  }
  if (target.platform === 'windows') {
    const command = `$ErrorActionPreference='Stop'
$root=(Resolve-Path -LiteralPath ${psQuote(target.cwd)} -ErrorAction Stop).Path
$parent=$root
${parts.map((part) => `$parent=Join-Path $parent ${psQuote(part)}; $item=Get-Item -LiteralPath $parent -Force -ErrorAction Stop; if (-not $item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw ${psQuote(t("不支持链接目录"))} }`).join('\n')}
$dest=Join-Path $parent ${psQuote(name)}
$temp=Join-Path $parent ('.awb-'+[Guid]::NewGuid().ToString('N')+'.tmp')
try { [IO.File]::WriteAllBytes($temp,[Convert]::FromBase64String([Console]::In.ReadToEnd())); [IO.File]::Move($temp,$dest) }
finally { if (Test-Path -LiteralPath $temp) { Remove-Item -LiteralPath $temp -Force } }`
    await run(target, command, bytes.toString('base64'))
  } else {
    const program = `import os,sys,uuid,base64
root,parent,name=sys.argv[1:]
fd=os.open(os.path.realpath(root),os.O_RDONLY|os.O_DIRECTORY)
temp='.awb-'+uuid.uuid4().hex+'.tmp'
try:
 for part in filter(None,parent.split('/')):
  child=os.open(part,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW,dir_fd=fd)
  os.close(fd); fd=child
 out=os.open(temp,os.O_WRONLY|os.O_CREAT|os.O_EXCL,0o600,dir_fd=fd)
 with os.fdopen(out,'wb') as stream: stream.write(base64.b64decode(sys.stdin.buffer.read()))
 os.link(temp,name,src_dir_fd=fd,dst_dir_fd=fd,follow_symlinks=False)
finally:
 try: os.unlink(temp,dir_fd=fd)
 except FileNotFoundError: pass
 os.close(fd)
`
    await run(target, `python3 -c ${bashQuote(program)} ${bashQuote(target.cwd)} ${bashQuote(parent)} ${bashQuote(name)}`, bytes.toString('base64'))
  }
  return decodeFile(bytes)
}

export async function writeFile(target: Target, rel: string, text: string, version: string | null): Promise<FileContent> {
  rel = cleanRelative(rel)
  if (!rel || (version !== null && !/^[a-f0-9]{64}$/.test(version))) throw new Error(t("请先读取文件再保存"))
  const bytes = Buffer.from(text, 'utf8')
  if (bytes.length > MAX_DOCUMENT_BYTES) throw new Error(t("文件超过 10 MB，无法在内置编辑器中保存"))
  if (version === null) return createMissingFile(target, rel, bytes)
  const conflict = () => new Error(t("文件已被其他程序修改，请重新读取后合并更改"))
  if (!target.host || target.host.id === 'local') {
    const abs = localPath(target.cwd, rel)
    const { bytes: current } = await readLocalBytes(target.cwd, rel, MAX_DOCUMENT_BYTES)
    if (!current || versionOf(current) !== version) throw conflict()
    if (looksBinary(current) || !isUtf8(current)) throw new Error(t("只能编辑 UTF-8 文本文件"))
    const temp = `${abs}.awb-${randomUUID()}.tmp`
    try {
      await fs.promises.writeFile(temp, bytes, { flag: 'wx', mode: (await fs.promises.stat(abs)).mode })
      const { bytes: latest } = await readLocalBytes(target.cwd, rel, MAX_DOCUMENT_BYTES)
      if (!latest || localPath(target.cwd, rel) !== abs || versionOf(latest) !== version) throw conflict()
      await fs.promises.rename(temp, abs)
    } finally {
      await fs.promises.unlink(temp).catch((error: NodeJS.ErrnoException) => { if (error.code !== 'ENOENT') throw error })
    }
    return decodeFile(bytes)
  }
  const before = await readFile(target, rel)
  if (before.missing) throw new Error(t("文件不存在"))
  if (before.version !== version) throw conflict()
  if (before.binary) throw new Error(t("只能编辑 UTF-8 文本文件"))
  const abs = joinPath(target.platform, target.cwd, rel)
  let command: string
  if (target.platform === 'windows') {
    command = `$ErrorActionPreference='Stop'
$root=[IO.Path]::GetFullPath(${psQuote(target.cwd)}).TrimEnd('\\')+'\\'
$file=[IO.Path]::GetFullPath(${psQuote(abs)})
if (-not $file.StartsWith($root,[StringComparison]::OrdinalIgnoreCase)) { throw 'AWB_UNSAFE_PATH' }
$walk=$root
foreach ($part in $file.Substring($root.Length).Split('\\')) {
  $walk=Join-Path $walk $part
  if ((Get-Item -LiteralPath $walk -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'AWB_UNSAFE_PATH' }
}
function FileHash { ([BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash([IO.File]::ReadAllBytes($file)))).Replace('-','').ToLowerInvariant() }
if ((FileHash) -ne '${version}') { throw 'AWB_CONFLICT' }
$payload=[Convert]::FromBase64String([Console]::In.ReadToEnd())
$temp=$file+'.awb-'+[Guid]::NewGuid().ToString('N')+'.tmp'
try {
  [IO.File]::WriteAllBytes($temp,$payload)
  if ((FileHash) -ne '${version}') { throw 'AWB_CONFLICT' }
  [IO.File]::Replace($temp,$file,[NullString]::Value)
} finally { if (Test-Path -LiteralPath $temp) { Remove-Item -LiteralPath $temp -Force } }
'saved'`
  } else {
    command = `set -e
root=$(cd -P -- ${bashQuote(target.cwd)} && pwd)
file=${bashQuote(abs)}
[ ! -L "$file" ] || { echo AWB_UNSAFE_PATH >&2; exit 1; }
parent=$(cd -P -- "$(dirname -- "$file")" && pwd)
root=\${root%/}
case "$parent/" in "$root/"*) ;; *) echo AWB_UNSAFE_PATH >&2; exit 1;; esac
file="$parent/$(basename -- "$file")"
file_hash() { (sha256sum < "$file" 2>/dev/null || shasum -a 256 < "$file") | cut -d ' ' -f 1; }
[ "$(file_hash)" = '${version}' ] || { echo AWB_CONFLICT >&2; exit 1; }
temp=$(mktemp "$parent/.awb-XXXXXX")
trap 'rm -f -- "$temp"' EXIT
cp -p -- "$file" "$temp"
base64 -d > "$temp"
[ "$(file_hash)" = '${version}' ] || { echo AWB_CONFLICT >&2; exit 1; }
mv -f -- "$temp" "$file"
printf saved`
  }
  try { await run(target, command, bytes.toString('base64')) } catch (error) {
    const detail = String((error as { stderr?: string }).stderr || error)
    if (detail.includes('AWB_CONFLICT')) throw conflict()
    if (detail.includes('AWB_UNSAFE_PATH')) throw new Error(t("无法保存项目目录外的文件或符号链接"), { cause: error })
    throw error
  }
  return decodeFile(bytes)
}
