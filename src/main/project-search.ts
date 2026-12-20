import fs from 'node:fs'
import path from 'node:path'
import { ipcMain } from 'electron'
import { t } from '../shared/i18n'
import type { ContentSearchBatch, TreeNode } from '../shared/types'
import { ContentSearch } from './content-search'
import { localFileNameCandidates } from './git'
import { cleanRelative, inside, type Target } from './project-paths'
import { fileTree } from './project-tree'
import type { ProjectTarget, ProjectTargets } from './project-target'
import { remoteFileNameSearch } from './remote-filename-search'

type NameBatch = { items: TreeNode[]; done: boolean }
type Search<Batch> = { next(): Promise<Batch>; cancel(): void }
type SearchTask<Batch> = { target: ProjectTarget; search: Search<Batch> }

class ProjectSearches<Batch extends NameBatch | ContentSearchBatch> {
  private readonly tasks = new Map<string, SearchTask<Batch>>()

  constructor(private readonly targets: ProjectTargets, private readonly empty: Batch) {}

  start(id: string, target: ProjectTarget, create: () => Search<Batch>): void {
    for (const [key, task] of this.tasks) {
      if (key === id || task.target.project.id === target.project.id) this.cancel(key)
    }
    this.tasks.set(id, { target, search: create() })
  }

  cancel(id: string): void {
    this.tasks.get(id)?.search.cancel()
    this.tasks.delete(id)
  }

  cancelAll(): void {
    for (const id of this.tasks.keys()) this.cancel(id)
  }

  async next(id: string): Promise<Batch> {
    const task = this.tasks.get(id)
    if (!task) return this.empty
    try {
      this.targets.assertCurrent(task.target)
      const batch = await task.search.next()
      if (this.tasks.get(id) !== task) return { ...batch, items: [], done: true }
      this.targets.assertCurrent(task.target)
      if (batch.done) this.tasks.delete(id)
      return batch
    } catch (error) {
      if (this.tasks.get(id) !== task) return this.empty
      this.cancel(id)
      throw error
    }
  }
}

function searchNames(resolution: ProjectTarget, query: string, ignored: Set<string>): Search<NameBatch> {
  const { target, host } = resolution
  const controller = new AbortController()
  const { signal } = controller
  if (target.host) {
    const batches = remoteFileNameSearch(host, target.cwd, query, ignored, signal)
    return {
      cancel() { controller.abort(); void batches.return(undefined).catch(() => {}) },
      async next() {
        const batch = await batches.next()
        return batch.done ? { items: [], done: true } : { items: batch.value, done: false }
      },
    }
  }

  const candidates = localFileNameCandidates(target, query, ignored, signal)
  const pending = ['']
  return {
    cancel() { controller.abort() },
    async next() {
      const paths = await candidates
      return paths === null ? walkTreeBatch(target, pending, query, ignored, signal) : indexedNameBatch(target, paths, signal)
    },
  }
}

function indexedNameBatch(target: Target, paths: string[], signal: AbortSignal): NameBatch {
  const root = fs.realpathSync.native(target.cwd)
  const items: TreeNode[] = []
  const start = performance.now()
  while (paths.length && items.length < 256 && !signal.aborted) {
    if (performance.now() - start >= 10) break
    const rel = paths.pop()!
    try {
      if (cleanRelative(rel) !== rel || (target.platform === 'windows' && rel.includes(':'))) continue
      const expected = path.resolve(root, rel)
      if (inside(root, expected) && fs.realpathSync.native(expected) === expected && fs.lstatSync(expected).isFile()) items.push({ name: path.basename(rel), path: rel, dir: false })
    } catch { /* An index entry may have been removed or replaced by a link. */ }
  }
  return { items, done: signal.aborted || !paths.length }
}

async function walkTreeBatch(target: Target, pending: string[], query: string, ignored: Set<string>, signal: AbortSignal): Promise<NameBatch> {
  const items: TreeNode[] = []
  const started = Date.now()
  for (let count = 0; count < 256 && pending.length && !signal.aborted && Date.now() - started < 25 && items.length < 256; count++) {
    const nodes = await fileTree(target, pending.pop()!, ignored, false)
    if (signal.aborted) break
    for (const node of nodes) {
      if (node.dir) { if (!node.name.startsWith('.')) pending.push(node.path) }
      else if (node.path.toLocaleLowerCase().includes(query)) items.push(node)
    }
  }
  return { items, done: signal.aborted || !pending.length }
}

export class ProjectSearch {
  private readonly names: ProjectSearches<NameBatch>
  private readonly content: ProjectSearches<ContentSearchBatch>

  constructor(private readonly targets: ProjectTargets, private readonly ignored: (projectId: string) => Set<string>) {
    this.names = new ProjectSearches(targets, { items: [], done: true })
    this.content = new ProjectSearches(targets, { items: [], done: true, limited: false, skipped: 0, errors: 0 })
  }

  registerIpc(): void {
    ipcMain.handle('tree:search-start', (_event, projectId: string, id: string, query: string) => this.startNames(projectId, id, query))
    ipcMain.handle('tree:search-next', (_event, id: string) => this.names.next(id))
    ipcMain.handle('tree:search-cancel', (_event, id: string) => this.names.cancel(id))
    ipcMain.handle('content:search-start', (_event, projectId: string, id: string, query: string, sensitive: boolean, regex = false, whole = false) =>
      this.startContent(projectId, id, query, sensitive, regex, whole))
    ipcMain.handle('content:search-next', (_event, id: string) => this.content.next(id))
    ipcMain.handle('content:search-cancel', (_event, id: string) => this.content.cancel(id))
  }

  startNames(projectId: string, id: string, query: string): void {
    const target = this.targets.resolve(projectId)
    if (typeof id !== 'string' || !/^[\w-]{1,100}$/.test(id) || typeof query !== 'string' || !query.trim() || query.length > 500) throw new Error(t("搜索参数无效"))
    const normalized = query.trim().toLocaleLowerCase()
    this.names.start(id, target, () => searchNames(target, normalized, this.ignored(projectId)))
  }

  startContent(projectId: string, id: string, query: string, sensitive: boolean, regex: boolean, whole: boolean): void {
    const target = this.targets.resolve(projectId)
    if (typeof id !== 'string' || !/^[\w-]{1,100}$/.test(id)) throw new Error(t("搜索参数无效"))
    this.content.start(id, target, () => new ContentSearch(target.target, query, sensitive, this.ignored(projectId), regex, whole))
  }

  cancelAll(): void {
    this.names.cancelAll()
    this.content.cancelAll()
  }
}
