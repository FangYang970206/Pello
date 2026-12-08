import { t } from '../shared/i18n'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { promisify } from 'node:util'
import { psQuote } from './platform'
import { cleanRelative, validateEntryName, type Target } from './project-paths'
import { openRemoteStream } from './ssh'

// Versions exclude the top entry's name and ctime so a rename preserves the version.
// Every opened descriptor and directory enumeration is still checked for concurrent changes.
const LINUX_ENTRY = () => `def entry_version(parent, name):
    try: fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC | os.O_NONBLOCK, dir_fd=parent)
    except FileNotFoundError: return 'absent'
    try:
        before = os.fstat(fd)
        fields = lambda s: (s.st_dev, s.st_ino, s.st_mode, s.st_size, s.st_mtime_ns)
        digest = hashlib.sha256(repr(fields(before)).encode())
        if stat.S_ISDIR(before.st_mode):
            for child in sorted(os.listdir(fd)):
                version = entry_version(fd, child)
                if version == 'absent': raise ValueError(${JSON.stringify(t("目标目录正在更改"))})
                digest.update(os.fsencode(child)); digest.update(bytes([0])); digest.update(version.encode())
            kind = 'd'
        elif stat.S_ISREG(before.st_mode):
            while True:
                block = os.read(fd, 262144)
                if not block: break
                digest.update(block)
            kind = 'f'
        else: raise ValueError(${JSON.stringify(t("目标包含链接或不支持的文件类型"))})
        after = os.fstat(fd)
        if fields(before) != fields(after) or before.st_ctime_ns != after.st_ctime_ns: raise ValueError(${JSON.stringify(t("目标正在更改"))})
        return kind + ':' + digest.hexdigest()
    finally: os.close(fd)

def open_parent(root, relative):
    parts = relative.split('/')
    if not relative or any(p in ('', '.', '..') for p in parts): raise ValueError(${JSON.stringify(t("不能替换项目根目录"))})
    parent = os.open(root, os.O_RDONLY | os.O_DIRECTORY | os.O_CLOEXEC)
    try:
        for part in parts[:-1]:
            nxt = os.open(part, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC, dir_fd=parent)
            os.close(parent); parent = nxt
        return parent, parts[-1]
    except:
        os.close(parent); raise

def remove_entry(parent, name):
    info = os.stat(name, dir_fd=parent, follow_symlinks=False)
    if stat.S_ISDIR(info.st_mode):
        fd = os.open(name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC, dir_fd=parent)
        try:
            opened = os.fstat(fd)
            if (opened.st_dev, opened.st_ino) != (info.st_dev, info.st_ino): raise ValueError(${JSON.stringify(t("临时目录已更改"))})
            for child in os.listdir(fd): remove_entry(fd, child)
            current = os.stat(name, dir_fd=parent, follow_symlinks=False)
            if (current.st_dev, current.st_ino) != (opened.st_dev, opened.st_ino): raise ValueError(${JSON.stringify(t("临时目录已更改"))})
            os.rmdir(name, dir_fd=parent)
        finally: os.close(fd)
    else: os.unlink(name, dir_fd=parent)
`

const WINDOWS_ENTRY = () => `function Get-AwbEntryVersion([string]$name) {
  if(-not (Test-Path -LiteralPath $name)) { return 'absent' }
  $item=Get-Item -LiteralPath $name -Force -ErrorAction Stop
  if($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw ${psQuote(t("路径包含链接"))} }
  $before=([string]$item.CreationTimeUtc.Ticks)+':'+$item.LastWriteTimeUtc.Ticks+':'+[int]$item.Attributes
  $hash=[Security.Cryptography.SHA256]::Create()
  try {
    if($item.PSIsContainer) {
      $parts=New-Object 'System.Collections.Generic.List[string]'
      $parts.Add($before)
      foreach($child in (Get-ChildItem -LiteralPath $name -Force -ErrorAction Stop | Sort-Object Name)) {
        $version=Get-AwbEntryVersion $child.FullName
        if($version -eq 'absent') { throw ${psQuote(t("目标目录正在更改"))} }
        $parts.Add(([string]$child.Name.Length)+':'+$child.Name+':'+$version)
      }
      $bytes=[Text.Encoding]::UTF8.GetBytes(($parts -join ([char]0)))
      $digest=$hash.ComputeHash($bytes); $kind='d'
    } else {
      $stream=[IO.File]::Open($name,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read)
      try { $digest=$hash.ComputeHash($stream); $before+=':'+([string]$stream.Length) } finally { $stream.Dispose() }
      $kind='f'
    }
    $item.Refresh()
    $after=([string]$item.CreationTimeUtc.Ticks)+':'+$item.LastWriteTimeUtc.Ticks+':'+[int]$item.Attributes
    if(-not $item.PSIsContainer) { $after+=':'+([string]$item.Length) }
    if($before -ne $after) { throw ${psQuote(t("目标正在更改"))} }
    $metadata=[Text.Encoding]::UTF8.GetBytes($before+':'+[BitConverter]::ToString($digest))
    return $kind+':'+[BitConverter]::ToString($hash.ComputeHash($metadata)).Replace('-','').ToLowerInvariant()
  } finally { $hash.Dispose() }
}
function Move-AwbEntry([string]$from,[string]$to) {
  if((Get-Item -LiteralPath $from -Force -ErrorAction Stop).PSIsContainer) { [IO.Directory]::Move($from,$to) }
  else { [IO.File]::Move($from,$to) }
}
function Remove-AwbStage([string]$name) {
  if(-not (Test-Path -LiteralPath $name)) { return }
  $null=Get-AwbEntryVersion $name
  Remove-Item -LiteralPath $name -Force -Recurse -ErrorAction Stop
}`

function windowsParent(target: Target, relative: string): string {
  const parts = relative.split('/'); parts.pop()
  return `$parent=(Resolve-Path -LiteralPath ${psQuote(target.cwd)} -ErrorAction Stop).Path; ` + parts.map((part) => `$parent=Join-Path $parent ${psQuote(part)}; $item=Get-Item -LiteralPath $parent -Force -ErrorAction Stop; if(($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or -not $item.PSIsContainer) { throw ${psQuote(t("目标不是安全目录"))} }`).join('; ')
}

async function command(target: Target, args: string[], signal: AbortSignal, input?: string): Promise<string> {
  const scriptAt = target.platform === 'windows' ? args.indexOf('-Command') : -1
  const script = scriptAt >= 0 ? args[scriptAt + 1] : undefined
  // Keep the Windows command line short even for deep paths and recursive transaction scripts.
  const loader = "$ErrorActionPreference='Stop'; [Console]::InputEncoding=[Text.UTF8Encoding]::new($false); [Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); try { & ([ScriptBlock]::Create([Console]::In.ReadToEnd())) } catch { [Console]::Error.WriteLine($_.Exception.Message); exit 1 }"
  const launch = scriptAt >= 0 ? [...args.slice(0, scriptAt), '-Command', loader] : args
  if (!target.host || target.host.id === 'local') {
    const operation = promisify(execFile)(launch[0], launch.slice(1), { signal, windowsHide: true, maxBuffer: 16384 })
    operation.child.stdin?.end(script ?? input, 'utf8')
    return (await operation).stdout.trim()
  }
  const remote = await openRemoteStream(target.host, launch, signal)
  remote.stdin.end(script ?? input, 'utf8')
  let output = ''
  try {
    remote.stdout.setEncoding('utf8')
    await Promise.all([(async () => { for await (const chunk of remote.stdout) { output += chunk; if (output.length > 4096) throw new Error(t("远程响应无效")) } })(), remote.completion])
    return output.trim()
  } catch (error) { remote.close(); throw error }
}

export async function copyRemoteTreeEntry(target: Target, source: string, destination: string, directory: boolean, validate: () => void): Promise<void> {
  const stage = '.awb-upload-tree-' + randomUUID()
  const name = source.split('/').at(-1)!
  const signal = new AbortController().signal
  if (target.platform === 'windows') {
    const script = `$ErrorActionPreference='Stop'; ${WINDOWS_ENTRY()}; ${windowsParent(target, source)};
$from=Join-Path $parent ${psQuote(name)}; ${windowsParent(target, destination)};
$stage=Join-Path $parent ${psQuote(stage)}; $dest=Join-Path $parent ${psQuote(name)};
$version=Get-AwbEntryVersion $from
if(-not $version.StartsWith('${directory ? 'd' : 'f'}:')) { throw ${psQuote(t("文件类型已更改，请刷新目录"))} }
function Copy-AwbEntry([string]$from,[string]$to) {
  $item=Get-Item -LiteralPath $from -Force -ErrorAction Stop
  if($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw ${psQuote(t("路径包含链接"))} }
  if($item.PSIsContainer) {
    $null=New-Item -ItemType Directory -Path $to -ErrorAction Stop
    foreach($child in (Get-ChildItem -LiteralPath $from -Force -ErrorAction Stop)) { Copy-AwbEntry $child.FullName (Join-Path $to $child.Name) }
  } else { [IO.File]::Copy($from,$to,$false) }
}
$null=New-Item -ItemType Directory -Path $stage -ErrorAction Stop
$entry=Join-Path $stage 'entry'
try {
  Copy-AwbEntry $from $entry
  if((Get-AwbEntryVersion $from) -ne $version) { throw ${psQuote(t("源文件已更改"))} }
  $null=Get-AwbEntryVersion $entry
  Move-AwbEntry $entry $dest
} finally { Remove-AwbStage $stage }`
    validate()
    await command(target, ['powershell.exe', '-NoProfile', '-Command', script], signal)
    return
  }
  const script = `import ctypes, hashlib, json, os, shutil, stat, sys
${LINUX_ENTRY()}
root, source, destination, stage, kind = json.load(sys.stdin)
def copy_entry(source_fd, source_name, target_fd, target_name):
    with_fd = os.open(source_name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC, dir_fd=source_fd)
    try:
        info = os.fstat(with_fd)
        if stat.S_ISDIR(info.st_mode):
            os.mkdir(target_name, dir_fd=target_fd)
            child_fd = os.open(target_name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC, dir_fd=target_fd)
            try:
                for child in os.listdir(with_fd): copy_entry(with_fd, child, child_fd, child)
            finally: os.close(child_fd)
        elif stat.S_ISREG(info.st_mode):
            out = os.open(target_name, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, stat.S_IMODE(info.st_mode), dir_fd=target_fd)
            with os.fdopen(out, 'wb') as dest, os.fdopen(os.dup(with_fd), 'rb') as src:
                shutil.copyfileobj(src, dest)
        else: raise ValueError(${JSON.stringify(t("不支持此文件类型"))})
    finally: os.close(with_fd)
source_fd, name = open_parent(root, source)
try:
    target_fd, target_name = open_parent(root, destination)
    try:
        version = entry_version(source_fd, name)
        if not version.startswith(kind + ':'): raise ValueError(${JSON.stringify(t("文件类型已更改，请刷新目录"))})
        os.mkdir(stage, 0o700, dir_fd=target_fd)
        stage_fd = os.open(stage, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC, dir_fd=target_fd)
        try:
            copy_entry(source_fd, name, stage_fd, 'entry')
            if entry_version(source_fd, name) != version: raise ValueError(${JSON.stringify(t("源文件已更改"))})
            rename = getattr(ctypes.CDLL(None, use_errno=True), 'renameat2', None)
            if rename is None: raise ValueError(${JSON.stringify(t("系统不支持安全重命名"))})
            if rename(stage_fd, b'entry', target_fd, os.fsencode(target_name), 1) != 0:
                code = ctypes.get_errno(); raise OSError(code, os.strerror(code))
        finally:
            os.close(stage_fd)
            remove_entry(target_fd, stage)
    finally: os.close(target_fd)
finally: os.close(source_fd)
`
  validate()
  await command(target, ['python3', '-c', script], signal, JSON.stringify([target.cwd, source, destination, stage, directory ? 'd' : 'f']))
}

function publicationPath(target: Target, path: string): string {
  const relative = cleanRelative(path)
  if (!relative) throw new Error(t("不能替换项目根目录"))
  // The entry may not exist yet. The platform commands check each parent
  // without following links and access the leaf only from the checked parent.
  for (const name of relative.split('/')) validateEntryName(name, target.platform)
  return relative
}

/** Recursive version of a regular file or directory; refuses every linked descendant. */
export async function treeEntryVersion(target: Target, path: string, signal: AbortSignal): Promise<string> {
  const relative = publicationPath(target, path)
  const name = relative.split('/').at(-1)!
  const args = target.platform === 'windows'
    ? ['powershell.exe', '-NoProfile', '-OutputFormat', 'Text', '-Command', `$ErrorActionPreference='Stop'; [Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); ${WINDOWS_ENTRY()}; ${windowsParent(target, relative)}; Get-AwbEntryVersion (Join-Path $parent ${psQuote(name)})`]
    : ['python3', '-c', `import hashlib, os, shutil, stat, sys\n${LINUX_ENTRY()}\nparent, name = open_parent(sys.argv[1], sys.argv[2])\ntry: print(entry_version(parent, name))\nfinally: os.close(parent)`, target.cwd, relative]
  const version = await command(target, args, signal)
  if (!/^(absent|[df]:[a-f0-9]{64})$/.test(version)) throw new Error(t("远程版本响应无效"))
  return version
}

/** Replace a same-type entry by move, keeping a recoverable original through publication. */
export async function replaceTreeMove(target: Target, source: string, destination: string, fromVersion: string, toVersion: string): Promise<string | undefined> {
  const backup = `.awb-move-backup-${randomUUID()}`
  const changed = t("目标已更改，原对象已保留")
  const retained = t("替换失败，原对象保留于 ")
  const warning = t("AWB_WARNING:替换已完成，旧对象清理失败，保留于 ")
  let args: string[]
  if (target.platform === 'windows') {
    const script = `${WINDOWS_ENTRY()}; ${windowsParent(target, source)};
$source=Join-Path $parent ${psQuote(source.split('/').at(-1)!)}
${windowsParent(target, destination)};
$dest=Join-Path $parent ${psQuote(destination.split('/').at(-1)!)}; $backup=Join-Path $parent ${psQuote(backup)}
if ((Get-AwbEntryVersion $source) -ne ${psQuote(fromVersion)} -or (Get-AwbEntryVersion $dest) -ne ${psQuote(toVersion)}) { throw ${psQuote(changed)} }
Move-AwbEntry $dest $backup
try {
  if ((Get-AwbEntryVersion $backup) -ne ${psQuote(toVersion)} -or (Get-AwbEntryVersion $source) -ne ${psQuote(fromVersion)}) { throw ${psQuote(changed)} }
  Move-AwbEntry $source $dest
} catch {
  $reason=$_
  try { Move-AwbEntry $backup $dest } catch { throw (${psQuote(retained)}+$backup) }
  throw $reason
}
try { Remove-AwbStage $backup } catch { Write-Output (${psQuote(warning)}+$backup) }`
    args = ['powershell.exe', '-NoProfile', '-OutputFormat', 'Text', '-Command', script]
  } else {
    const script = `import ctypes, hashlib, os, stat, sys
${LINUX_ENTRY()}
root, source, dest, from_version, to_version = sys.argv[1:]
a, src = open_parent(root, source)
b, dst = open_parent(root, dest)
try:
    if entry_version(a, src) != from_version or entry_version(b, dst) != to_version: raise ValueError(${JSON.stringify(changed)})
    rename = getattr(ctypes.CDLL(None, use_errno=True), 'renameat2', None)
    if rename is None: raise ValueError(${JSON.stringify(t("系统不支持安全目录替换"))})
    rename.argtypes = (ctypes.c_int, ctypes.c_char_p, ctypes.c_int, ctypes.c_char_p, ctypes.c_uint)
    def exchange():
        if rename(a, os.fsencode(src), b, os.fsencode(dst), 2):
            code = ctypes.get_errno()
            raise OSError(code, os.strerror(code))
    exchange()
    try:
        if entry_version(a, src) != to_version or entry_version(b, dst) != from_version: raise ValueError(${JSON.stringify(changed)})
    except Exception:
        try:
            if entry_version(b, dst) != from_version: raise ValueError()
            exchange()
        except Exception:
            raise ValueError(${JSON.stringify(retained)} + os.path.join(root, source))
        raise
    try: remove_entry(a, src)
    except Exception: print(${JSON.stringify(warning)} + os.path.join(root, source))
finally:
    os.close(a)
    os.close(b)`
    args = ['python3', '-c', script, target.cwd, source, destination, fromVersion, toVersion]
  }
  const output = await command(target, args, new AbortController().signal)
  if (output.startsWith('AWB_WARNING:')) return output.slice('AWB_WARNING:'.length)
}

/** Publish a completed sibling stage. Linux exchanges atomically; Windows keeps a rollback backup. */
export async function publishRemoteStage(target: Target, path: string, stage: string, expected: string): Promise<string | undefined> {
  const relative = publicationPath(target, path)
  if (!/^\.awb-upload-tree-[a-f0-9-]{36}$/.test(stage)) throw new Error(t("替换路径无效"))
  const name = relative.split('/').at(-1)!
  const backup = stage.replace('tree-', 'backup-')
  let args: string[]
  if (target.platform === 'windows') {
    const script = `$ErrorActionPreference='Stop'; [Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); ${WINDOWS_ENTRY()}; ${windowsParent(target, relative)};
$dest=Join-Path $parent ${psQuote(name)}; $stage=Join-Path $parent ${psQuote(stage)}; $backup=Join-Path $parent ${psQuote(backup)}; $moved=$false; $published=$false
try {
  $null=Get-AwbEntryVersion $stage
  if((Get-AwbEntryVersion $dest) -ne ${psQuote(expected)}) { throw ${psQuote(t("目标已更改，原对象已保留"))} }
  if(${psQuote(expected)} -ne 'absent') {
    Move-AwbEntry $dest $backup; $moved=$true
    if((Get-AwbEntryVersion $backup) -ne ${psQuote(expected)}) { throw ${psQuote(t("目标已更改，原对象已保留"))} }
  }
  Move-AwbEntry $stage $dest; $published=$true
  if($moved) { try { Remove-AwbStage $backup; $moved=$false } catch { Write-Output (${psQuote(t("AWB_WARNING:替换已完成，旧对象清理失败，保留于 "))}+$backup) } }
} catch {
  $reason=$_
  if($moved -and -not $published) {
    try { Move-AwbEntry $backup $dest; $moved=$false }
    catch { throw (${psQuote(t("替换失败，原对象保留于 "))}+$backup) }
  }
  throw $reason
} finally {
  if(-not $published) { Remove-AwbStage $stage }
}`
    args = ['powershell.exe', '-NoProfile', '-OutputFormat', 'Text', '-Command', script]
  } else {
    const script = `import ctypes, hashlib, os, shutil, stat, sys
${LINUX_ENTRY()}
root, relative, stage, expected = sys.argv[1:]
parent, name = open_parent(root, relative)
old_in_stage = False
try:
    staged = entry_version(parent, stage)
    if staged == 'absent': raise ValueError(${JSON.stringify(t("临时上传不存在"))})
    if entry_version(parent, name) != expected: raise ValueError(${JSON.stringify(t("目标已更改，原对象已保留"))})
    libc = ctypes.CDLL(None, use_errno=True)
    rename = getattr(libc, 'renameat2', None)
    if rename is None: raise ValueError(${JSON.stringify(t("系统不支持安全目录替换"))})
    rename.argtypes = (ctypes.c_int, ctypes.c_char_p, ctypes.c_int, ctypes.c_char_p, ctypes.c_uint)
    def move(flags):
        if rename(parent, os.fsencode(stage), parent, os.fsencode(name), flags) != 0:
            code = ctypes.get_errno(); raise OSError(code, os.strerror(code))
    if expected == 'absent': move(1)
    else:
        move(2); old_in_stage = True
        try:
            if entry_version(parent, stage) != expected: raise ValueError(${JSON.stringify(t("目标已更改，原对象已保留"))})
        except Exception:
            try:
                if entry_version(parent, name) != staged: raise ValueError()
                move(2); old_in_stage = False
            except Exception:
                raise ValueError(${JSON.stringify(t("替换失败，原对象保留于 "))} + os.path.join(root, os.path.dirname(relative), stage))
            raise
        try:
            remove_entry(parent, stage); old_in_stage = False
        except Exception:
            print(${JSON.stringify(t("AWB_WARNING:替换已完成，旧对象清理失败，保留于 "))} + os.path.join(root, os.path.dirname(relative), stage))
finally:
    if not old_in_stage:
        try: remove_entry(parent, stage)
        except FileNotFoundError: pass
    os.close(parent)
`
    args = ['python3', '-c', script, target.cwd, relative, stage, expected]
  }
  // A cancellation may stop staging, but must not interrupt the short rename/rollback transaction.
  const output = await command(target, args, new AbortController().signal)
  if (output.startsWith('AWB_WARNING:')) return output.slice('AWB_WARNING:'.length)
}

export async function removeRemoteStage(target: Target, relative: string): Promise<void> {
  const stage = relative.split('/').at(-1)!
  if (!/^\.awb-upload-tree-[a-f0-9-]{36}$/.test(stage)) throw new Error(t("临时上传路径无效"))
  const signal = AbortSignal.timeout(15000)
  const args = target.platform === 'windows'
    ? ['powershell.exe', '-NoProfile', '-OutputFormat', 'Text', '-Command', `$ErrorActionPreference='Stop'; ${WINDOWS_ENTRY()}; for($attempt=0; $attempt -le 100; $attempt++) { try { ${windowsParent(target, relative)}; Remove-AwbStage (Join-Path $parent ${psQuote(stage)}); break } catch { if($attempt -eq 100) { throw }; Start-Sleep -Milliseconds 100 } }`]
    : ['python3', '-c', `import hashlib, os, shutil, stat, sys\n${LINUX_ENTRY()}\nparent, name = open_parent(sys.argv[1], sys.argv[2])\ntry:\n    try: remove_entry(parent, name)\n    except FileNotFoundError: pass\nfinally: os.close(parent)`, target.cwd, relative]
  await command(target, args, signal)
}
