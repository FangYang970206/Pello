export {}

// Only a physical Ctrl + right click inside the already focused field can
// replace the selection. Never handle editor or xterm helper textareas.
let pasteTarget: HTMLInputElement | HTMLTextAreaElement | null = null
document.addEventListener('mousedown', event => {
  pasteTarget = null
  const field = event.target
  if (!event.isTrusted || event.button !== 2 || !event.ctrlKey || event.altKey || event.shiftKey || event.metaKey) return
  if (field !== document.activeElement || !(field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement)) return
  if (field.readOnly || field.disabled || (field instanceof HTMLInputElement
    ? !['text', 'search', 'url', 'email', 'tel', 'password', 'number'].includes(field.type)
    : !field.matches('textarea.tx'))) return
  pasteTarget = field
  event.preventDefault()
}, true)
document.addEventListener('contextmenu', event => {
  const field = pasteTarget
  pasteTarget = null
  if (!field || field !== event.target || !event.isTrusted || !event.ctrlKey || event.button !== 2) return
  event.preventDefault()
  event.stopPropagation()
  const { selectionStart, selectionEnd, value } = field
  void navigator.clipboard.readText().then(text => {
    if (!text || !document.hasFocus() || field !== document.activeElement || field.readOnly || field.disabled ||
        field.value !== value || field.selectionStart !== selectionStart || field.selectionEnd !== selectionEnd) return
    // insertText participates in native undo and dispatches input to React.
    document.execCommand('insertText', false, text)
  }).catch(() => { /* Clipboard unavailable. Keep the selection unchanged. */ })
}, true)
