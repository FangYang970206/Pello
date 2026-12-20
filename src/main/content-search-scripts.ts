// The remote worker reads JSON from stdin and returns only matches as JSONL.
// No user query, file contents or ignore rules are interpolated into shell code.
export const CONTENT_SEARCH_LINUX = `import os, sys, json, re, stat, signal, time
from concurrent.futures import ThreadPoolExecutor
c = json.load(sys.stdin)
root = os.path.realpath(c['root'])
source = c['query'] if c.get('regex') else re.escape(c['query'])
if c.get('whole'): source = r'(?<!\\w)(?:' + source + r')(?!\\w)'
try: pattern = re.compile(source, 0 if c['sensitive'] else re.IGNORECASE)
except re.error:
    print(json.dumps({'error': 'invalid'}), flush=True); sys.exit(0)
def timeout(signum, frame): raise TimeoutError()
signal.signal(signal.SIGALRM, timeout)
ignored = set(c['ignored'])
remaining = 2000
last = time.monotonic()
def emit(value):
    global last
    # Keep pulls responsive during a long miss without sending one packet per file.
    if value or time.monotonic() - last >= .05:
        print(json.dumps(value, ensure_ascii=True), flush=True)
        last = time.monotonic()
def read_file(directory, name):
    # Pin each component to its open parent; queued names cannot redirect the walk.
    try:
        fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=directory)
        try:
            info = os.fstat(fd)
            if not stat.S_ISREG(info.st_mode): return None, {}
            if info.st_size > 2000000: return None, {'skipped': 1}
            # Avoid constructing a buffered reader (and another stat + EOF
            # probe) per small file. A partial read still has to be completed.
            raw = os.read(fd, info.st_size + 1)
            if len(raw) != info.st_size:
                chunks = [raw]
                length = len(raw)
                while length <= 2000000:
                    chunk = os.read(fd, 2000001 - length)
                    if not chunk: break
                    chunks.append(chunk)
                    length += len(chunk)
                raw = b''.join(chunks)
        finally: os.close(fd)
        if len(raw) > 2000000 or b'\\0' in raw: return None, {'skipped': 1}
        return raw.decode('utf-8'), None
    except UnicodeDecodeError: return None, {'skipped': 1}
    except OSError: return None, {'errors': 1}
def batches(entries):
    # Do not cross directories or reorder matches. Finish each batch before
    # closing the directory descriptor, including at the result limit.
    files = []
    for entry in entries:
        if entry.is_symlink(): continue
        folder = entry.is_dir(follow_symlinks=False)
        if not folder and entry.is_file(follow_symlinks=False):
            files.append(entry)
        if files and (folder or len(files) == 8):
            yield files
            files = []
        if folder: yield [entry]
    if files: yield files
def scan(directory, relative):
    global remaining
    try:
        entries = sorted(os.scandir(directory), key=lambda e: e.name)
    except OSError:
        if not relative: raise
        emit({'errors': 1}); return
    emit({})
    for batch in batches(entries):
        if remaining <= 0: return
        first = batch[0]
        if first.is_dir(follow_symlinks=False):
            if first.name.startswith('.') or first.name in ignored: continue
            rel = relative + '/' + first.name if relative else first.name
            try:
                child = os.open(first.name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=directory)
                try: scan(child, rel)
                finally: os.close(child)
            except OSError: emit({'errors': 1})
            continue
        results = list(pool.map(lambda entry: read_file(directory, entry.name), batch))
        for entry, (text, status) in zip(batch, results):
            if remaining <= 0: return
            if status is not None:
                emit(status); continue
            rel = relative + '/' + entry.name if relative else entry.name
            if not c.get('regex') and not pattern.search(text):
                emit({}); continue
            matches = []
            try:
                if c.get('regex'): signal.setitimer(signal.ITIMER_REAL, 0.5)
                for number, line in enumerate(text.split('\\n'), 1):
                    if line.endswith('\\r'): line = line[:-1]
                    for m in pattern.finditer(line):
                        matches.append({'line': number, 'column': len(line[:m.start()].encode('utf-16-le')) // 2 + 1,
                            'before': line[max(0, m.start()-80):m.start()], 'match': m.group(), 'after': line[m.end():m.end()+160].rstrip('\\r')})
                        remaining -= 1
                        if remaining <= 0: break
                    if remaining <= 0: break
            except TimeoutError:
                emit({'error': 'timeout'}); sys.exit(0)
            finally:
                if c.get('regex'): signal.setitimer(signal.ITIMER_REAL, 0)
            emit({'file': {'path': rel, 'matches': matches}} if matches else {})
root_fd = os.open(root, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
try:
    with ThreadPoolExecutor(max_workers=8) as pool: scan(root_fd, '')
finally: os.close(root_fd)
if remaining <= 0: emit({'limited': True})
`

export const CONTENT_SEARCH_WINDOWS = `$ErrorActionPreference='Stop'
[Console]::InputEncoding=[Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
$c=[Console]::In.ReadToEnd() | ConvertFrom-Json
$root=(Resolve-Path -LiteralPath $c.root).Path.TrimEnd('\\')
$options=[Text.RegularExpressions.RegexOptions]::CultureInvariant
if (-not $c.sensitive) { $options=$options -bor [Text.RegularExpressions.RegexOptions]::IgnoreCase }
$source=if ($c.regex) { $c.query } else { [regex]::Escape($c.query) }
if ($c.whole) { $source='(?<![\\p{L}\\p{N}_])(?:'+$source+')(?![\\p{L}\\p{N}_])' }
try { $pattern=[regex]::new($source,$options,[TimeSpan]::FromMilliseconds(500)) }
catch { [Console]::WriteLine('{"error":"invalid"}'); exit 0 }
$decoder=[Text.UTF8Encoding]::new($false,$true)
$script:remaining=2000
$raw=[byte[]]::new(2000001)
$clock=[Diagnostics.Stopwatch]::StartNew()
function Emit($value) { $clock.Restart(); [Console]::WriteLine(($value | ConvertTo-Json -Depth 8 -Compress)) }
function Scan($directory,$relative) {
    try { $entries=@([IO.DirectoryInfo]::new($directory).EnumerateFileSystemInfos() | Sort-Object Name) }
    catch { if (-not $relative) { throw }; Emit @{errors=1}; return }
    if ($clock.ElapsedMilliseconds -ge 50) { Emit @{} }
    foreach ($entry in $entries) {
        if ($script:remaining -le 0) { return }
        if ($entry.Attributes -band [IO.FileAttributes]::ReparsePoint) { continue }
        $rel=if ($relative) { $relative+'/'+$entry.Name } else { $entry.Name }
        if ($entry -is [IO.DirectoryInfo]) {
            if (-not $entry.Name.StartsWith('.') -and $entry.Name -cnotin $c.ignored) { Scan $entry.FullName $rel }
            continue
        }
        try {
            $walk=$root
            $safe=$true
            foreach ($part in $rel.Split('/')) {
                $walk=[IO.Path]::Combine($walk,$part)
                if ([IO.File]::GetAttributes($walk) -band [IO.FileAttributes]::ReparsePoint) { $safe=$false; break }
            }
            if (-not $safe) { continue }
            if ($entry.Length -gt 2000000) { Emit @{skipped=1}; continue }
            $stream=[IO.File]::OpenRead($entry.FullName)
            try {
                $length=0
                while ($length -lt $raw.Length) {
                    $read=$stream.Read($raw,$length,$raw.Length-$length)
                    if (-not $read) { break }; $length+=$read
                }
            } finally { $stream.Dispose() }
            if ($length -gt 2000000 -or [Array]::IndexOf($raw,[byte]0,0,$length) -ge 0) { Emit @{skipped=1}; continue }
            try { $text=$decoder.GetString($raw,0,$length) } catch { Emit @{skipped=1}; continue }
            if ($clock.ElapsedMilliseconds -ge 50) { Emit @{} }
            $matches=[Collections.Generic.List[object]]::new()
            if (-not $c.regex) {
                # Literal matches never cross a line break. Count LF only in
                # the gaps and preserve .NET's UTF-16 offsets and casing.
                $number=1
                $start=0
                $end=-1
                foreach ($m in $pattern.Matches($text)) {
                    if ($m.Index -gt $end) {
                        $next=$text.LastIndexOf([char]10,$m.Index)+1
                        $gap=$text.Substring($start,$next-$start)
                        $number+=$gap.Length-$gap.Replace([string][char]10,'').Length
                        $start=$next
                        $end=$text.IndexOf([char]10,$m.Index)
                        if ($end -lt 0) { $end=$text.Length }
                    }
                    $left=[Math]::Max($start,$m.Index-80)
                    $right=$m.Index+$m.Length
                    $matches.Add(@{line=$number;column=$m.Index-$start+1;before=$text.Substring($left,$m.Index-$left);match=$m.Value;after=$text.Substring($right,[Math]::Min(160,$end-$right)).TrimEnd([char]13)})
                    $script:remaining--
                    if ($script:remaining -le 0) { break }
                }
            } else {
                $number=0
                foreach ($line in $text.Split([char]10)) {
                    $line=$line.TrimEnd([char]13)
                    $number++
                    foreach ($m in $pattern.Matches($line)) {
                        $start=[Math]::Max(0,$m.Index-80)
                        $end=$m.Index+$m.Length
                        $matches.Add(@{line=$number;column=$m.Index+1;before=$line.Substring($start,$m.Index-$start);match=$m.Value;after=$line.Substring($end,[Math]::Min(160,$line.Length-$end)).TrimEnd([char]13)})
                        $script:remaining--
                        if ($script:remaining -le 0) { break }
                    }
                    if ($script:remaining -le 0) { break }
                }
            }
            if ($matches.Count) { Emit @{file=@{path=$rel;matches=@($matches.ToArray())}} }
        } catch {
            if ($_.Exception.GetBaseException() -is [Text.RegularExpressions.RegexMatchTimeoutException]) { Emit @{error='timeout'}; return }
            Emit @{errors=1}
        }
    }
}
Scan $root ''
if ($script:remaining -le 0) { Emit @{limited=$true} }
`
