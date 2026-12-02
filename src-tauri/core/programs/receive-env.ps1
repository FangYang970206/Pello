
[Console]::Write(([char]27).ToString()+"]777;awb;environment"+([char]7))
$pelloEnv = ''
while ($true) {
  $secure = Read-Host -AsSecureString
  $pointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
  try { $line = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer) }
  finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer) }
  if ($null -eq $line) { exit 1 }
  if ($line -eq '.') { break }
  $pelloEnv += $line
}

foreach ($entry in [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($pelloEnv)).Split([char]0)) {
  $pos = $entry.IndexOf('=')
  if ($pos -gt 0) {
    $key = $entry.Substring(0,$pos)

    [Environment]::SetEnvironmentVariable($key,$entry.Substring($pos+1),'Process')
  }
}
Remove-Variable pelloEnv,line,entry,pos,key -ErrorAction SilentlyContinue

[Console]::Write(([char]27).ToString()+"]777;awb;environment-applied"+([char]7))
