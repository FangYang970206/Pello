import { createInterface } from 'node:readline'
import { deflateRawSync } from 'node:zlib'
import type { Host, TreeNode } from '../shared/types'
import { t } from '../shared/i18n'
import { openRemoteStream } from './ssh'

// The query and project path travel over stdin. Keeping it open lets the
// remote process observe cancellation even when it has no results to write.
const LINUX_SCAN = String.raw`import errno, json, os, sys, threading, time
c = json.loads(sys.stdin.buffer.readline())
def stop_on_disconnect():
    os.read(0, 1)
    os._exit(0)
threading.Thread(target=stop_on_disconnect, daemon=True, name='search-cancel').start()
ignored = set(c['ignored'])
batch = []
last_flush = time.monotonic()
def flush():
    global last_flush
    if batch:
        print(json.dumps(batch, ensure_ascii=True), flush=True)
        batch.clear()
        last_flush = time.monotonic()
def open_directory(directory, relative, parent=None):
    fd = os.open(directory, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=parent)
    try:
        return (fd, os.scandir(fd), relative)
    except BaseException:
        os.close(fd)
        raise
def close_directory(directory):
    fd, entries, _ = directory
    entries.close()
    os.close(fd)
# Open child directories relative to their pinned parent descriptor so a
# renamed path or newly inserted symlink cannot redirect the traversal.
stack = [open_directory(os.path.realpath(c['root']), '')]
try:
    while stack:
        fd, entries, relative = stack[-1]
        entry = next(entries, None)
        if entry is None:
            close_directory(stack.pop())
            continue
        rel = relative + '/' + entry.name if relative else entry.name
        if entry.is_dir(follow_symlinks=False):
            if not entry.name.startswith('.') and entry.name not in ignored:
                try:
                    stack.append(open_directory(entry.name, rel, fd))
                except OSError as error:
                    if error.errno not in (errno.ENOENT, errno.ENOTDIR, errno.ELOOP):
                        raise
        elif entry.is_file(follow_symlinks=False) and c['query'] in rel.lower():
            batch.append(rel)
        if batch and (len(batch) >= 128 or time.monotonic() - last_flush >= .04):
            flush()
    flush()
finally:
    while stack:
        close_directory(stack.pop())
`

const WINDOWS_SCAN = String.raw`$ErrorActionPreference='Stop'
$utf8=[Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding=$utf8
$inputReader=[IO.StreamReader]::new([Console]::OpenStandardInput(),$utf8)
$c=$inputReader.ReadLine() | ConvertFrom-Json
$disconnect=$inputReader.ReadAsync([char[]]::new(1),0,1)
$root=[IO.DirectoryInfo]::new((Resolve-Path -LiteralPath $c.root).ProviderPath)
$rootLinks=[Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
while ($root.Exists -and ($root.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
    # Resolve a link explicitly chosen as the root before walking its children.
    $destination=(Get-Item -LiteralPath $root.FullName -Force).Target
    if (-not $rootLinks.Add($root.FullName) -or -not $destination) { throw [IO.IOException]::new($root.FullName) }
    $root=[IO.DirectoryInfo]::new([IO.Path]::Combine($root.Parent.FullName,[string]$destination))
}
$ignored=[Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
foreach ($name in $c.ignored) { [void]$ignored.Add($name) }
$pending=[Collections.Generic.Stack[IO.DirectoryInfo]]::new()
$pending.Push($root)
$prefix=$root.FullName.TrimEnd('\')+'\'
$batch=[Collections.Generic.List[string]]::new()
$clock=[Diagnostics.Stopwatch]::StartNew()
$query=$c.query.Replace('ς','σ')
$dottedI='i'+[char]0x0307
function Flush-Matches {
    if ($batch.Count -eq 0) { return }
    [Console]::WriteLine((ConvertTo-Json -InputObject ($batch.ToArray()) -Compress))
    $batch.Clear()
    $clock.Restart()
}
while ($pending.Count -gt 0 -and -not $disconnect.IsCompleted) {
    $directory=$pending.Pop()
    # Recheck the queued directory and its parents before enumerating it.
    $ancestor=$directory
    $safe=$true
    do {
        $ancestor.Refresh()
        if (-not $ancestor.Exists -or ($ancestor.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
            if ($ancestor.FullName -eq $root.FullName) { throw [IO.IOException]::new($root.FullName) }
            $safe=$false
            break
        }
        if ($ancestor.FullName -eq $root.FullName) { break }
        $ancestor=$ancestor.Parent
    } while ($ancestor)
    if (-not $safe) { continue }
    foreach ($entry in $directory.EnumerateFileSystemInfos()) {
        if ($disconnect.IsCompleted) { exit 0 }
        if ($entry.Attributes -band [IO.FileAttributes]::ReparsePoint) { continue }
        if ($entry -is [IO.DirectoryInfo]) {
            if (-not $entry.Name.StartsWith('.') -and -not $ignored.Contains($entry.Name)) { $pending.Push($entry) }
        } else {
            $relative=$entry.FullName.Substring($prefix.Length).Replace('\','/')
            # Windows PowerShell uses .NET Framework casing. Match either sigma
            # here; the caller checks contextual casing before displaying it.
            $folded=$relative.Replace('İ',$dottedI).Replace('K','K').ToLowerInvariant().Replace('ς','σ')
            foreach ($pair in $c.supplementary) { $folded=$folded.Replace($pair.upper,$pair.lower) }
            if ($folded.Contains($query)) { $batch.Add($relative) }
        }
        if ($batch.Count -ge 128 -or ($batch.Count -and $clock.ElapsedMilliseconds -ge 40)) { Flush-Matches }
    }
}
Flush-Matches
`

// OpenSSH can launch through cmd.exe, which limits the full encoded command to 8191 characters.
const windowsPayload = deflateRawSync(WINDOWS_SCAN).toString('base64')
const WINDOWS_COMMAND = `$ErrorActionPreference='Stop'
$archive=[IO.MemoryStream]::new([Convert]::FromBase64String('${windowsPayload}'))
$stream=[IO.Compression.DeflateStream]::new($archive,[IO.Compression.CompressionMode]::Decompress)
$reader=[IO.StreamReader]::new($stream)
try { $program=$reader.ReadToEnd() } finally { $reader.Dispose() }
& ([scriptblock]::Create($program))
`

export async function* remoteFileNameSearch(host: Host, root: string, query: string, ignored: Set<string>, signal: AbortSignal): AsyncGenerator<TreeNode[]> {
  const args = host.platform === 'windows'
    ? ['powershell.exe', '-NoProfile', '-Command', WINDOWS_COMMAND]
    : ['python3', '-u', '-c', LINUX_SCAN]
  const stream = await openRemoteStream(host, args, signal)
  const completion = stream.completion.then(() => null, (error: unknown) => error)
  let inputError: Error | undefined
  stream.stdin.on('error', (error) => { inputError = error })
  const lines = createInterface({ input: stream.stdout, crlfDelay: Infinity })
  try {
    const supplementary = [...new Set(query)].filter((char) => char.length > 1 && char !== char.toUpperCase())
      .map((lower) => ({ lower, upper: lower.toUpperCase() }))
    stream.stdin.write(JSON.stringify({ root, query, ignored: [...ignored], supplementary }) + '\n')
    for await (const line of lines) {
      if (signal.aborted) return
      const paths: unknown = JSON.parse(line)
      if (!Array.isArray(paths) || paths.length > 128 || paths.some((file) => typeof file !== 'string' || file.includes('\0'))) throw new Error(t("搜索失败"))
      const items = paths
        .filter((file: string) => file.toLocaleLowerCase().includes(query))
        .map((file: string) => ({ name: file.slice(file.lastIndexOf('/') + 1), path: file, dir: false }))
      if (items.length) yield items
    }
    const error = await completion
    if (error || inputError) throw error || inputError
  } finally { lines.close(); stream.close() }
}
