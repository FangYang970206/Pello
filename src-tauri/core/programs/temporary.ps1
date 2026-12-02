$ErrorActionPreference='Stop'
[Console]::InputEncoding=[Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
$p=[Console]::In.ReadToEnd() | ConvertFrom-Json
$base=[IO.Directory]::CreateDirectory($p.root).FullName
if (-not [IO.Directory]::Exists($base)) { throw $p.folderError }
$directory=$base
if ($p.id) {
 $directory=[IO.Path]::Combine($base,$p.id)
 # New-Item without Force refuses an existing UUID directory.
 $null=New-Item -ItemType Directory -Path $directory
 try {
  $utf8=[Text.UTF8Encoding]::new($false)
  [IO.File]::WriteAllText([IO.Path]::Combine($directory,'AGENTS.md'),$p.instructions.Replace('{{DIRECTORY}}',$directory),$utf8)
  [IO.File]::WriteAllText([IO.Path]::Combine($directory,'CLAUDE.md'),"@AGENTS.md
",$utf8)
 } catch {
  [IO.Directory]::Delete($directory,$true)
  throw
 }
}
ConvertTo-Json -InputObject $directory -Compress
