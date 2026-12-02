$ErrorActionPreference='Stop'
[Console]::InputEncoding=[Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
$p=[Console]::In.ReadToEnd() | ConvertFrom-Json
$root=(Resolve-Path -LiteralPath $p.root).Path.TrimEnd('\')
$full=[IO.Path]::GetFullPath([IO.Path]::Combine($root,$p.relative))
if (-not $full.StartsWith($root+'\',[StringComparison]::OrdinalIgnoreCase)) { throw $p.error }
$parent=[IO.Path]::GetDirectoryName($full)
while (-not [IO.Directory]::Exists($parent) -and $parent -ne $root) { $parent=[IO.Path]::GetDirectoryName($parent) }
$walk=$root
if ($parent -ne $root) {
 foreach ($part in $parent.Substring($root.Length+1).Split('\')) {
  $walk=[IO.Path]::Combine($walk,$part)
  if ((Get-Item -LiteralPath $walk -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw $p.error }
 }
}
@{root=$root;parent=$parent} | ConvertTo-Json -Compress
