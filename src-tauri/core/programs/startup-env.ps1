
if ($env:PELLO_STARTUP_ENV) {
  $pelloEnv = $env:PELLO_STARTUP_ENV
  Remove-Item Env:PELLO_STARTUP_ENV

foreach ($entry in [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($pelloEnv)).Split([char]0)) {
  $pos = $entry.IndexOf('=')
  if ($pos -gt 0) {
    $key = $entry.Substring(0,$pos)

    [Environment]::SetEnvironmentVariable($key,$entry.Substring($pos+1),'Process')
  }
}
Remove-Variable pelloEnv,line,entry,pos,key -ErrorAction SilentlyContinue

}
