import { deflateRawSync } from 'node:zlib'

// OpenSSH can launch through cmd.exe, which limits the full encoded command to 8191 characters.
export function compressedPowerShell(script: string): string {
  const windowsPayload = deflateRawSync(script).toString('base64')
  return `$ErrorActionPreference='Stop'
$archive=[IO.MemoryStream]::new([Convert]::FromBase64String('${windowsPayload}'))
$stream=[IO.Compression.DeflateStream]::new($archive,[IO.Compression.CompressionMode]::Decompress)
$reader=[IO.StreamReader]::new($stream)
try { $program=$reader.ReadToEnd() } finally { $reader.Dispose() }
& ([scriptblock]::Create($program))
`
}
