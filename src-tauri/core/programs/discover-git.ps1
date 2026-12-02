$ErrorActionPreference='Stop'
[Console]::InputEncoding=[Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
$p=[Console]::In.ReadToEnd()|ConvertFrom-Json
$q=[Collections.Generic.Queue[string]]::new();$q.Enqueue($p.root);$roots=@();$errors=@()
while($q.Count){
 $folder=$q.Dequeue()
 try {
  $entries=@(Get-ChildItem -LiteralPath $folder -Force -ErrorAction Stop)
  if($entries.Name -contains '.git'){$roots+=$folder;continue}
  foreach($entry in $entries){if($entry.PSIsContainer -and -not ($entry.Attributes -band [IO.FileAttributes]::ReparsePoint) -and $entry.Name -notin $p.ignore){$q.Enqueue($entry.FullName)}}
 }catch{$errors+="$folder`: $($_.Exception.Message)"}
}
@{roots=@($roots|Sort-Object);errors=@($errors)}|ConvertTo-Json -Compress
