import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { t } from '../shared/i18n'
import type { FileContent, ReplacementEvent, TerminalLibraryChange, TerminalLibraryEntry } from '../shared/types'
import { AUTO_SAVE_DELAY, documentKey, editableText, fileText, isDirty, recordChange, undoDocument, type DocumentDraft } from './documents'

export const SNIPPET_DOCUMENT_TARGET = '\0snippets'

type Drafts = Readonly<Record<string, DocumentDraft>>
type DocumentAddress = { target: string; path: string }
type OpenDocument = DocumentAddress & { load: boolean; compare: boolean }
type ActiveDocument = DocumentAddress & { id: string; poll: boolean }
type PendingAutosave = { draft: string; timer: ReturnType<typeof setTimeout> }
type DocumentScope = { projectId: string; path: string; directory?: boolean; caseInsensitive?: boolean }
type Replacement = { scopes: DocumentScope[]; waiting: boolean }

type DocumentOptions = {
  openDocuments: OpenDocument[]
  activeDocument?: ActiveDocument
  pauseAutosave: boolean
  snippets?: TerminalLibraryEntry[]
  updateSnippets: (change: TerminalLibraryChange) => Promise<TerminalLibraryEntry[]>
  canConfirmReplacement: () => boolean
  onConfirmReplacement: (event: ReplacementEvent, documents: DocumentDraft[], answer: (allow: boolean) => void) => void
  onReplacementFinished: (event: ReplacementEvent, scopes: DocumentScope[]) => void
  onFilesChanged: () => void
  toast: (message: string, error?: boolean) => void
}

function snippetContent(text: string): FileContent {
  return { text, binary: false, missing: false, version: null }
}

function containsPath(scope: DocumentScope, path: string): boolean {
  const root = scope.caseInsensitive ? scope.path.toLowerCase() : scope.path
  const candidate = scope.caseInsensitive ? path.toLowerCase() : path
  return candidate === root || (!!scope.directory && (!root || candidate.startsWith(root + '/')))
}

function overlaps(a: DocumentScope, b: DocumentScope): boolean {
  if (a.projectId !== b.projectId) return false
  const caseInsensitive = a.caseInsensitive || b.caseInsensitive
  return containsPath({ ...a, caseInsensitive }, b.path) || containsPath({ ...b, caseInsensitive }, a.path)
}

export function useDocumentLifecycle(options: DocumentOptions) {
  const [documents, setDocuments] = useState<Drafts>({})
  // Async completions and consecutive editor events use the latest draft before React renders it.
  const currentDocuments = useRef(documents)
  const latestOptions = useRef(options)
  useLayoutEffect(() => { latestOptions.current = options })

  const reads = useRef(new Map<string, Promise<FileContent>>())
  const saving = useRef(new Set<string>())
  const refreshing = useRef(new Map<string, symbol>())
  const autosaves = useRef(new Map<string, PendingAutosave>())
  const mutations = useRef(new Set<DocumentScope>())
  const replacements = useRef(new Map<string, Replacement>())
  const [loadRevision, setLoadRevision] = useState(0)

  function getDocuments(): Drafts { return currentDocuments.current }

  function updateDocuments(update: (current: Drafts) => Drafts) {
    const next = update(currentDocuments.current)
    currentDocuments.current = next
    setDocuments(next)
  }

  function putDocument(key: string, doc: DocumentDraft) {
    const next = isReplacing(doc.projectId, doc.path) ? { ...doc, replacing: true } : doc
    updateDocuments((current) => ({ ...current, [key]: next }))
  }

  function openSnippet(id: string, text: string) {
    const key = documentKey(SNIPPET_DOCUMENT_TARGET, id)
    if (!getDocuments()[key]) putDocument(key, { ...snippetContent(text), projectId: SNIPPET_DOCUMENT_TARGET, path: id, draft: editableText(text) })
  }

  function updateDraft(target: string, path: string, update: (doc: DocumentDraft) => DocumentDraft) {
    const key = documentKey(target, path)
    const doc = getDocuments()[key]
    if (!doc || doc.replacing) return
    const next = update(doc)
    if (next !== doc) putDocument(key, next)
  }

  function edit(target: string, path: string, draft: string, separateHistory = false) {
    updateDraft(target, path, (doc) => separateHistory && doc.draft !== draft
      ? { ...recordChange({ ...doc, editAt: 0 }, draft), editAt: 0 }
      : recordChange(doc, draft))
  }

  function undo(target: string, path: string, redo: boolean) {
    updateDraft(target, path, (doc) => undoDocument(doc, redo))
  }

  function compose(target: string, path: string, composing: boolean) {
    updateDraft(target, path, (doc) => doc.composing === composing ? doc : { ...doc, composing })
  }

  async function writeSnippet(path: string, doc: DocumentDraft): Promise<FileContent> {
    const entries = await latestOptions.current.updateSnippets({ action: 'edit', id: path, text: fileText(doc), expectedText: doc.text })
    const saved = entries.find((entry) => entry.id === path)
    if (saved?.kind !== 'text') throw new Error(t("常用文本条目已不存在"))
    return snippetContent(saved.text)
  }

  function isSaving(key: string): boolean { return saving.current.has(key) }

  function isReplacing(projectId: string, path: string): boolean {
    return [...replacements.current.values()].some(({ scopes }) =>
      scopes.some((scope) => projectId === scope.projectId && containsPath(scope, path)))
  }

  function isPathLocked(projectId: string, path: string): boolean {
    return isReplacing(projectId, path) || [...mutations.current].some((scope) => scope.projectId === projectId && containsPath(scope, path))
  }

  function documentsIn(scopes: DocumentScope[]) {
    return Object.values(getDocuments()).filter((doc) => scopes.some((scope) =>
      doc.projectId === scope.projectId && containsPath(scope, doc.path)))
  }

  function isScopeLocked(scope: DocumentScope): boolean {
    return [...mutations.current].some((item) => overlaps(item, scope)) ||
      [...replacements.current.values()].some(({ scopes }) => scopes.some((item) => overlaps(item, scope)))
  }

  async function withPathMutations<Result>(scopes: DocumentScope[], run: () => Promise<Result>): Promise<Result> {
    const affected = documentsIn(scopes)
    if (affected.some((doc) => isSaving(documentKey(doc.projectId, doc.path)))) throw new Error(t("文件正在保存，请稍候"))
    if (affected.some((doc) => doc.composing) || scopes.some(isScopeLocked)) throw new Error(t("文件操作正在进行"))
    for (const scope of scopes) mutations.current.add(scope)
    for (const doc of affected) cancelAutosave(documentKey(doc.projectId, doc.path))
    try { return await run() }
    finally {
      for (const scope of scopes) mutations.current.delete(scope)
      updateDocuments((current) => ({ ...current }))
    }
  }

  function withPathMutation<Result>(scope: DocumentScope, run: () => Promise<Result>): Promise<Result> {
    return withPathMutations([scope], run)
  }

  async function relocate(scope: DocumentScope, run: () => Promise<string | null>): Promise<string | null> {
    return withPathMutation(scope, async () => {
      const nextPath = await run()
      if (!nextPath || nextPath === scope.path) return null
      updateDocuments((current) => {
        const next = { ...current }
        const moving = documentsIn([scope])
        for (const doc of moving) delete next[documentKey(doc.projectId, doc.path)]
        for (const doc of moving) {
          const path = nextPath + doc.path.slice(scope.path.length)
          next[documentKey(doc.projectId, path)] = { ...doc, path, assetToken: undefined }
        }
        return next
      })
      return nextPath
    })
  }

  async function saveDocument(target: string, path: string, automatic = false): Promise<boolean> {
    const key = documentKey(target, path)
    const doc = getDocuments()[key]
    if (!doc || doc.binary || doc.tooBig || isSaving(key) || isPathLocked(target, path)) return false
    if (!isDirty(doc)) return true
    cancelAutosave(key)
    saving.current.add(key)
    putDocument(key, { ...doc, saving: true, error: undefined })
    try {
      const snippet = target === SNIPPET_DOCUMENT_TARGET
      const saved = snippet ? await writeSnippet(path, doc) : await window.awb.gitWrite(target, path, fileText(doc), doc.version)
      const latest = getDocuments()[key] || doc
      const draft = latest.draft === doc.draft ? editableText(saved.text) : latest.draft
      putDocument(key, { ...latest, ...saved, draft, assetToken: saved.assetToken, fileStamp: saved.fileStamp, saving: false, error: undefined })
      if (!snippet) latestOptions.current.onFilesChanged()
      latestOptions.current.toast(automatic ? t("已自动保存") : t("文件已保存"))
      return true
    } catch (error) {
      const message = error instanceof Error ? error.message : t("保存失败")
      putDocument(key, { ...(getDocuments()[key] || doc), saving: false, error: message })
      if (!automatic) latestOptions.current.toast(message, true)
      return false
    } finally { saving.current.delete(key) }
  }

  function cancelAutosave(key: string) {
    const pending = autosaves.current.get(key)
    if (!pending) return
    clearTimeout(pending.timer)
    autosaves.current.delete(key)
  }

  function canAutosave(doc: DocumentDraft | undefined): doc is DocumentDraft {
    return !!doc && !doc.saving && !doc.replacing && !doc.composing && !doc.error && !doc.binary && !doc.tooBig &&
      !latestOptions.current.pauseAutosave && !isPathLocked(doc.projectId, doc.path) && isDirty(doc)
  }

  useEffect(() => {
    const keys = new Set(options.openDocuments.map(({ target, path }) => documentKey(target, path)))
    for (const [key, pending] of autosaves.current) {
      const doc = getDocuments()[key]
      if (!keys.has(key) || !canAutosave(doc) || doc.draft !== pending.draft) cancelAutosave(key)
    }
    if (options.pauseAutosave) return
    for (const key of keys) {
      const doc = getDocuments()[key]
      if (!canAutosave(doc) || autosaves.current.has(key)) continue
      const timer = setTimeout(() => {
        if (autosaves.current.get(key) !== pending) return
        autosaves.current.delete(key)
        const latest = getDocuments()[key]
        if (canAutosave(latest) && latest.draft === pending.draft) void saveDocument(latest.projectId, latest.path, true)
      }, AUTO_SAVE_DELAY)
      const pending = { draft: doc.draft, timer }
      autosaves.current.set(key, pending)
    }
  }, [documents, options.openDocuments, options.pauseAutosave])

  useEffect(() => () => {
    for (const key of autosaves.current.keys()) cancelAutosave(key)
  }, [])

  async function refreshDocument(target: string, path: string, force: boolean) {
    const key = documentKey(target, path)
    const previous = getDocuments()[key]
    const blocked = () => isPathLocked(target, path)
    if (!previous || blocked() || isSaving(key) || previous.composing || (!force && (isDirty(previous) || refreshing.current.has(key)))) return
    if (target === SNIPPET_DOCUMENT_TARGET) {
      const entry = latestOptions.current.snippets?.find((item) => item.id === path)
      if (!force || entry?.kind !== 'text') return
      putDocument(key, { ...recordChange({ ...previous, editAt: 0 }, editableText(entry.text)), ...snippetContent(entry.text), error: undefined })
      return
    }
    const ticket = Symbol()
    refreshing.current.set(key, ticket)
    const isCurrent = () => refreshing.current.get(key) === ticket && getDocuments()[key] === previous && !blocked()
    try {
      const file = await window.awb.gitRefresh(target, path, force ? undefined : previous.fileStamp)
      if (!file || !isCurrent()) return
      if (!force && previous.version === file.version && previous.missing === file.missing && previous.tooBig === file.tooBig) {
        if (previous.fileStamp !== file.fileStamp) putDocument(key, { ...previous, fileStamp: file.fileStamp })
        return
      }
      const draft = editableText(file.text)
      putDocument(key, { ...recordChange({ ...previous, editAt: 0 }, draft), ...file, draft,
        assetToken: file.assetToken, fileStamp: file.fileStamp, tooBig: file.tooBig, error: undefined, replacementId: crypto.randomUUID() })
      if (force || latestOptions.current.openDocuments.some((open) => open.compare && open.target === target && open.path === path)) {
        latestOptions.current.onFilesChanged()
      }
    } catch (error) {
      if (force && isCurrent()) latestOptions.current.toast(error instanceof Error ? error.message : t("无法读取文件"), true)
    } finally {
      if (refreshing.current.get(key) === ticket) refreshing.current.delete(key)
    }
  }

  const active = options.activeDocument
  useEffect(() => {
    if (!active) return
    const check = () => { void refreshDocument(active.target, active.path, false) }
    check()
    window.addEventListener('focus', check)
    const timer = active.poll ? window.setInterval(() => { if (document.visibilityState === 'visible') check() }, 2000) : undefined
    return () => { window.removeEventListener('focus', check); window.clearInterval(timer) }
  }, [active?.id, active?.target, active?.path, active?.poll])

  const pathsToLoad = JSON.stringify(options.openDocuments.filter((open) => open.load).map(({ target, path }) => ({ target, path })))
  // Dispatch IPC before the first paint of a newly selected tab. The actual
  // read stays asynchronous and only the current document set can publish it.
  useLayoutEffect(() => {
    let cancelled = false
    for (const { target, path } of JSON.parse(pathsToLoad) as DocumentAddress[]) {
      const key = documentKey(target, path)
      if (isReplacing(target, path) || getDocuments()[key]) continue
      let request = reads.current.get(key)
      if (!request) {
        request = window.awb.gitRead(target, path).finally(() => reads.current.delete(key))
        reads.current.set(key, request)
      }
      void request.then((file) => {
        if (!cancelled && !isReplacing(target, path) && !getDocuments()[key]) {
          putDocument(key, { ...file, projectId: target, path, draft: editableText(file.text) })
        }
      }).catch((error) => { if (!cancelled) latestOptions.current.toast(error instanceof Error ? error.message : t("无法读取文件"), true) })
    }
    return () => { cancelled = true }
  }, [pathsToLoad, loadRevision])

  async function finishReplacement(event: ReplacementEvent, replacement: Replacement) {
    const { scopes } = replacement
    try {
      if (!event.success) return
      await Promise.all(documentsIn(scopes).map(async (previous) => {
        const key = documentKey(previous.projectId, previous.path)
        try {
          const file = await window.awb.gitRead(previous.projectId, previous.path)
          if (getDocuments()[key] !== previous) return
          const next = recordChange({ ...previous, editAt: 0 }, editableText(file.text))
          putDocument(key, { ...next, ...file, tooBig: file.tooBig, assetToken: file.assetToken, fileStamp: file.fileStamp,
            replacementId: event.id, saving: false, error: undefined })
        } catch (error) {
          const doc = getDocuments()[key]
          if (doc) putDocument(key, { ...doc, error: error instanceof Error ? error.message : t("覆盖后读取失败") })
        }
      }))
    } finally {
      replacements.current.delete(event.id)
      for (const doc of documentsIn(scopes)) putDocument(documentKey(doc.projectId, doc.path), { ...doc, replacing: false })
      setLoadRevision((revision) => revision + 1)
      latestOptions.current.onReplacementFinished(event, scopes)
      if (event.success) latestOptions.current.onFilesChanged()
    }
  }

  useEffect(() => window.awb.onReplacement((event) => {
    if (event.phase === 'finish') {
      const replacement = replacements.current.get(event.id)
      if (replacement) void finishReplacement(event, replacement)
      return
    }
    const scopes = (event.targets || [{ projectId: event.projectId, path: event.path }])
      .map((item) => ({ ...item, directory: event.directory, caseInsensitive: event.caseInsensitive }))
    const affected = documentsIn(scopes)
    const dirty = affected.filter(isDirty)
    if ([...replacements.current.values()].some((item) => item.waiting) ||
      (dirty.length && !latestOptions.current.canConfirmReplacement()) ||
      affected.some((doc) => doc.composing || isSaving(documentKey(doc.projectId, doc.path))) ||
      scopes.some(isScopeLocked)) {
      window.awb.replacementReady(event.id, false)
      return
    }
    const replacement: Replacement = { scopes, waiting: dirty.length > 0 }
    replacements.current.set(event.id, replacement)
    setLoadRevision((revision) => revision + 1)
    for (const doc of affected) {
      const key = documentKey(doc.projectId, doc.path)
      cancelAutosave(key)
      putDocument(key, doc)
    }
    if (!replacement.waiting) { window.awb.replacementReady(event.id, true); return }
    latestOptions.current.onConfirmReplacement(event, dirty, (allow) => {
      if (replacements.current.get(event.id) !== replacement || !replacement.waiting) return
      replacement.waiting = false
      window.awb.replacementReady(event.id, allow)
    })
  }), [])

  useEffect(() => { window.awb.setUnsavedChanges(Object.values(documents).some(isDirty)) }, [documents])
  useEffect(() => {
    const onUnload = (event: BeforeUnloadEvent) => {
      if (!Object.values(getDocuments()).some(isDirty)) return
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', onUnload)
    return () => window.removeEventListener('beforeunload', onUnload)
  }, [])

  return { documents, getDocuments, updateDocuments, putDocument, openSnippet, edit, undo, compose, saveDocument, refreshDocument,
    isSaving, cancelAutosave, isReplacing, isPathLocked, withPathMutation, withPathMutations, relocate }
}
