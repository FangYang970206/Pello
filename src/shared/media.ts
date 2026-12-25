/** Binary previews. Delimited text keeps its editable document and draft. */
export function mediaKind(path: string) {
  if (/\.pdf$/i.test(path)) return 'pdf'
  if (/\.xlsx$/i.test(path)) return 'sheet'
  if (/\.(pptx|ppsx)$/i.test(path)) return 'slides'
  if (/\.(mp4|m4v|webm|mov|ogv)$/i.test(path)) return 'video'
  if (/\.(mp3|wav|m4a|ogg|opus|flac)$/i.test(path)) return 'audio'
  return /\.(png|jpe?g|gif|webp|bmp|svg|ico|avif)$/i.test(path) ? 'image' : null
}

export function isPlayable(path: string) {
  const kind = mediaKind(path)
  return kind === 'video' || kind === 'audio'
}

export function isDelimited(path: string) {
  return /\.(csv|tsv)$/i.test(path)
}
