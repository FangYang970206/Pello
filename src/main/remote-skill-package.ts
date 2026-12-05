import fs from 'node:fs'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { t } from '../shared/i18n'
import type { Host } from '../shared/types'
import { psQuote } from './platform'
import { SKILL_PACKAGE_BYTES, SKILL_PACKAGE_FILES, SKILL_TRANSFER_BYTES } from './skill-package'
import { openRemoteStream } from './ssh'

const pythonSetup = (error: string) => `import json, os, stat, sys, zipfile
q = json.loads(sys.stdin.readline())
limit, max_files = ${SKILL_PACKAGE_BYTES}, ${SKILL_PACKAGE_FILES}
def fail(): raise ValueError(${JSON.stringify(error)})
def directory(path):
    flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
    fd = os.open('/', flags)
    try:
        for part in path.split('/')[1:] if path != '/' else []:
            if not part or part in ('.', '..'): fail()
            child = os.open(part, flags, dir_fd=fd)
            os.close(fd)
            fd = child
        return fd
    except:
        os.close(fd)
        raise
def copy(src, dest, remaining):
    while True:
        data = src.read(min(262144, remaining + 1))
        if not data: return remaining
        remaining -= len(data)
        if remaining < 0: fail()
        dest.write(data)
`

const pythonPack = String.raw`
manifest = q['manifest']
if os.path.realpath(manifest) != q['real']: fail()
parent, filename = os.path.split(q['real'])
fd = directory(parent)
try:
    if not stat.S_ISREG(os.stat(filename, dir_fd=fd, follow_symlinks=False).st_mode): fail()
    remaining, count = limit, 0
    with zipfile.ZipFile(sys.stdout.buffer, 'w', zipfile.ZIP_DEFLATED, compresslevel=3) as archive:
        def raise_error(error): raise error
        for folder, children, files, directory_fd in os.fwalk('.', dir_fd=fd, onerror=raise_error):
            for child in children:
                if not stat.S_ISDIR(os.stat(child, dir_fd=directory_fd, follow_symlinks=False).st_mode): fail()
            for child in files:
                count += 1
                if count > max_files: fail()
                if chr(92) in child: fail()
                handle = os.open(child, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=directory_fd)
                with os.fdopen(handle, 'rb') as src:
                    info = os.fstat(src.fileno())
                    if not stat.S_ISREG(info.st_mode) or info.st_size > remaining: fail()
                    name = 'SKILL.md' if folder == '.' and child == filename == 'SKILL.md.awb-disabled' else child
                    rel = os.path.join(folder[2:], name)
                    with archive.open(rel, 'w') as dest: remaining = copy(src, dest, remaining)
finally:
    os.close(fd)
`

const pythonUnpack = String.raw`
fd = directory(q['stage'])
try:
    os.fchdir(fd)
    handle = os.open(q['archive'], os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=fd)
    with os.fdopen(handle, 'rb') as src:
        if not stat.S_ISREG(os.fstat(src.fileno()).st_mode): fail()
        with zipfile.ZipFile(src) as archive:
            entries = archive.infolist()
            if len(entries) > max_files: fail()
            remaining = limit
            for entry in entries:
                name = entry.filename
                if chr(92) in name or any(part in ('', '.', '..') for part in name.split('/')) or entry.file_size > remaining: fail()
                parts = name.split('/')
                parent = os.dup(fd)
                try:
                    for part in parts[:-1]:
                        try: os.mkdir(part, dir_fd=parent)
                        except FileExistsError: pass
                        child = os.open(part, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=parent)
                        os.close(parent)
                        parent = child
                    output = os.open(parts[-1], os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600, dir_fd=parent)
                    with os.fdopen(output, 'wb') as dest, archive.open(entry) as data:
                        remaining = copy(data, dest, remaining)
                finally:
                    os.close(parent)
    os.unlink(q['archive'], dir_fd=fd)
finally:
    os.close(fd)
`

const windowsSetup = (error: string) => String.raw`
$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
[Console]::InputEncoding=[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
$q=[Console]::ReadLine()|ConvertFrom-Json
Add-Type -AssemblyName System.IO.Compression,System.IO.Compression.FileSystem
$remaining=${SKILL_PACKAGE_BYTES};$max=${SKILL_PACKAGE_FILES}
function fail{throw ${psQuote(error)}}
function checked($p){
 $i=Get-Item -LiteralPath $p -Force -ErrorAction Stop
 if($i.Attributes -band 1024){fail};$i
}
function directory($p){
 while($p){$i=checked $p;if(!$i.PSIsContainer){fail};$p=$i.Parent.FullName}
}
function copyBytes($a,$b){
 while(($n=$a.Read($buf,0,$buf.Length))-gt 0){$script:remaining-=$n;if($script:remaining -lt 0){fail};$b.Write($buf,0,$n)}
}
$buf=New-Object byte[] 262144
`

const windowsPack = String.raw`
if($q.manifest -ine $q.real){fail}
$file=checked $q.real;if($file.PSIsContainer){fail};$root=$file.DirectoryName;directory $root
$dirs=[Collections.Generic.Stack[string]]::new();$dirs.Push($root);$count=0
$temp=Join-Path ([IO.Path]::GetTempPath()) ('.pello-skill-'+[Guid]::NewGuid()+'.zip')
$spool=[IO.FileStream]::new($temp,'CreateNew','ReadWrite','None',262144,'DeleteOnClose')
$separator=[IO.Path]::DirectorySeparatorChar
try{
 $zip=[IO.Compression.ZipArchive]::new($spool,[IO.Compression.ZipArchiveMode]::Create,$true)
 try{
  while($dirs.Count){
   foreach($child in Get-ChildItem -LiteralPath $dirs.Pop() -Force){
    if($child.Attributes -band 1024){fail}
    if($child.PSIsContainer){$dirs.Push($child.FullName);continue}
    if((++$count -gt $max) -or $child.Length -gt $remaining){fail}
    $name=$child.FullName.Substring($root.Length).TrimStart($separator).Replace($separator,[char]'/')
    if($child.FullName -ieq $file.FullName){$name='SKILL.md'}
    $inputFile=[IO.File]::OpenRead($child.FullName)
    try{$entry=$zip.CreateEntry($name,[IO.Compression.CompressionLevel]::Fastest).Open();try{copyBytes $inputFile $entry}finally{$entry.Dispose()}}finally{$inputFile.Dispose()}
   }
  }
 }finally{$zip.Dispose()}
 $spool.Position=0;$output=[Console]::OpenStandardOutput();$spool.CopyTo($output);$output.Flush()
}finally{$spool.Dispose()}
`

const windowsUnpack = String.raw`
$root=$q.stage;directory $root
$source=Join-Path $root $q.archive;$null=checked $source
$zip=[IO.Compression.ZipFile]::OpenRead($source)
try{
 if($zip.Entries.Count -gt $max){fail}
 foreach($entry in $zip.Entries){
  $parts=$entry.FullName.Split('/')
  if($entry.Length -gt $remaining -or ($parts|Where-Object {!$_ -or $_.Contains([string][char]92) -or $_.Contains(':') -or $_ -match '[. ]$'})){fail}
  $parent=$root
  for($i=0;$i -lt $parts.Length-1;$i++){
   $parent=Join-Path $parent $parts[$i]
   $null=[IO.Directory]::CreateDirectory($parent);$null=checked $parent
  }
  $dest=[IO.File]::Open((Join-Path $parent $parts[-1]),[IO.FileMode]::CreateNew)
  try{$entryStream=$entry.Open();try{copyBytes $entryStream $dest}finally{$entryStream.Dispose()}}finally{$dest.Dispose()}
 }
}finally{$zip.Dispose()}
[IO.File]::Delete($source)
`

export function remoteSkillPackageProgram(platform: Host['platform'], packing: boolean) {
  const error = packing ? t("无法打包 Skill，请检查目录链接及 100 MB、10000 个文件的上限") : t("无法解压 Skill 包")
  if (platform === 'windows') return ['powershell.exe', '-NoProfile', '-OutputFormat', 'Text', '-Command', windowsSetup(error) + (packing ? windowsPack : windowsUnpack)]
  const body = (packing ? pythonPack : pythonUnpack).trim().split('\n').map((line) => '    ' + line).join('\n')
  const script = pythonSetup(error) + `\ntry:\n${body}\nexcept Exception as error:\n    sys.exit(str(error))\n`
  return ['python3', '-c', script]
}

export async function downloadSkillPackage(host: Host, manifest: string, real: string, localFile: string) {
  const signal = AbortSignal.timeout(180000)
  const stream = await openRemoteStream(host, remoteSkillPackageProgram(host.platform, true), signal)
  let bytes = 0
  const meter = new Transform({ transform(chunk: Buffer, _encoding, callback) {
    bytes += chunk.length
    if (bytes > SKILL_TRANSFER_BYTES) callback(new Error(t("Skill 包超过 100 MB")))
    else callback(null, chunk)
  } })
  const writing = pipeline(stream.stdout, meter, fs.createWriteStream(localFile, { flags: 'wx' }), { signal })
  const sent = new Promise<void>((resolve, reject) => {
    stream.stdin.once('error', reject)
    stream.stdin.end(JSON.stringify({ manifest, real }) + '\n', resolve)
  })
  try { await Promise.all([sent, stream.completion, writing]) }
  catch (error) { stream.close(); await writing.catch(() => undefined); throw error }
}

export async function unpackSkillPackage(host: Host, stage: string, archive: string) {
  const stream = await openRemoteStream(host, remoteSkillPackageProgram(host.platform, false), AbortSignal.timeout(180000))
  stream.stdout.resume()
  const sent = new Promise<void>((resolve, reject) => {
    stream.stdin.once('error', reject)
    stream.stdin.end(JSON.stringify({ stage, archive }) + '\n', resolve)
  })
  try { await Promise.all([sent, stream.completion]) }
  catch (error) { stream.close(); throw error }
}
