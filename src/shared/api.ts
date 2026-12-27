import type {
  Database,
  DirListing,
  Executor,
  ExecutorTemplate,
  ResourceScope,
  TemplateBinding,
  FileDiff,
  FileContent,
  GitFile,
  GitPanel,
  Host,
  HostTest,
  PathCheck,
  ResourceTarget,
  ResourcePage,
  ResourceResult,
  ResourceItem,
  ResourceDetail,
  Project,
  PtyCreateRequest,
  PtyEvent,
  SavedTerm,
  Settings,
  ShellKind,
  LocalShell,
  TestExecRequest,
  TreeNode,
  TransferSnapshot,
  TerminalLibraryEntry,
  TerminalLibraryChange,
  TerminalLibraryMenuAction,
  TerminalContext,
  ReplacementEvent,
  WorkSession
} from './types'

import type { PackageCatalog, PackageDatabase, PackageImportSelection, PackagePlan, PackageResourceBranch, PackageResourceKind, PackageResult, PackageScope, PackageSelection } from './config-package'

export type PaneLayoutOptions = { horizontal: boolean; vertical: boolean; merge: boolean }
export type PaneMenuOptions = PaneLayoutOptions & { terminal: boolean; reconnect?: boolean; closeFiles?: boolean; closeTerminals?: boolean }
export type MenuPoint = { x: number; y: number }
export type TreeTextCopyFormat = 'name' | 'reference'

export interface WorkbenchApi {
  openHomepage(): Promise<void>
  appUpdateState(): Promise<import('./types').AppUpdateState>
  checkAppUpdate(): Promise<import('./types').AppUpdateState>
  downloadAppUpdate(): Promise<import('./types').AppUpdateState>
  installAppUpdate(): Promise<boolean>
  onAppUpdate(cb: (state: import('./types').AppUpdateState) => void): () => void
  getState(): Promise<{ db: Database; installed: Record<string, boolean> }>
  updateTerminalLibrary(change: TerminalLibraryChange): Promise<TerminalLibraryEntry[]>
  terminalLibraryMenu(kind: 'root' | TerminalLibraryEntry['kind'], x: number, y: number): Promise<TerminalLibraryMenuAction | null>
  localShells(): Promise<LocalShell[]>
  saveSettings(settings: Settings): Promise<Database>
  saveProjects(projects: Project[]): Promise<Database>
  saveCustom(custom: Executor[], bindings?: TemplateBinding[]): Promise<Database>
  saveHosts(hosts: Host[]): Promise<Database>
  saveTemplate(template: ExecutorTemplate): Promise<Database>
  bindTemplate(scope: ResourceScope, templateId: string): Promise<Database>
  deleteTemplate(id: string): Promise<Database>
  beginConfigExport(scope?: PackageScope): Promise<PackageCatalog>
  scanConfigResourceTree(id: string, kind: PackageResourceKind, hostId: string): Promise<PackageResourceBranch[]>
  exportConfigPackage(id: string, selection: PackageSelection): Promise<string | null>
  openConfigPackage(scope?: PackageScope): Promise<PackageCatalog | null>
  previewConfigPackage(id: string, options: PackageImportSelection): Promise<PackagePlan>
  importConfigPackage(id: string, planId: string): Promise<PackageResult>
  undoConfigImport(id: string): Promise<PackageDatabase>
  closeConfigPackage(id: string): Promise<void>
  resourceTargets(hostId?: string): Promise<ResourceTarget[]>
  resourceList(kind: 'mcp' | 'skills', agent: ResourceScope | string, page: number, query: string): Promise<ResourcePage>
  resourceToggle(kind: 'mcp' | 'skills', agent: ResourceScope | string, item: ResourceItem, enabled: boolean): Promise<void>
  resourceDetail(kind: 'mcp' | 'skills', agent: ResourceScope | string, item: ResourceItem): Promise<ResourceDetail>
  openSkillFolder(agent: ResourceScope | string, item: ResourceItem): Promise<void>
  deleteSkill(agent: ResourceScope | string, item: ResourceItem): Promise<void>
  addMcp(name: string, config: Record<string, unknown>, agents: (ResourceScope | string)[]): Promise<ResourceResult[]>
  scanResources(kind: 'mcp' | 'skills', source: string, hostId?: string): Promise<import('./types').ResourceSourceItem[]>
  scanAgentResources(kind: 'mcp' | 'skills', source: ResourceScope | string): Promise<import('./types').ResourceSourceItem[]>
  importAgentResources(kind: 'mcp' | 'skills', source: ResourceScope | string, targets: ResourceScope[], ids: string[]): Promise<ResourceResult[]>
  importMcpConfig(source: string, agents: (ResourceScope | string)[], ids: string[], hostId?: string): Promise<ResourceResult[]>
  importSkills(source: string, agents: (ResourceScope | string)[], names?: string[]): Promise<ResourceResult[]>
  openSkillRecommendation(id: string): Promise<void>
  pickResource(kind: 'folder' | 'zip' | 'config' | 'file'): Promise<string | null>
  browseResources(hostId: string, input: string, files: boolean): Promise<DirListing>
  saveSessions(projectId: string, terms: SavedTerm[], activeId?: string | null, groups?: WorkSession[], selected?: string): Promise<Database>
  saveBranch(projectId: string, branch: string): Promise<Database>
  setUnsavedChanges(dirty: boolean): void
  pickDirectory(): Promise<string | null>
  temporaryDirectory(hostId?: string): Promise<string | null>
  configureTemporaryDirectory(root: string, hostId?: string): Promise<string>
  createTemporarySession(root?: string, hostId?: string, directoryName?: string): Promise<{ database: Database; projectId: string }>
  checkPath(hostId: string, input: string): Promise<PathCheck>
  listDir(hostId: string, input: string): Promise<DirListing>
  gitStatus(projectId: string, rescan?: boolean): Promise<GitPanel & { untracked: Record<string, boolean> }>
  gitDiff(projectId: string, rel: string, untracked: boolean): Promise<FileDiff>
  gitDiscard(projectId: string, rel: string, untracked: boolean): Promise<boolean>
  gitIgnore(projectId: string, path: string, directory: boolean, repository: string): Promise<void>
  gitTree(projectId: string, rel?: string): Promise<TreeNode[]>
  treeIgnoreGet(projectId: string): Promise<string[]>
  treeIgnoreSet(projectId: string, rules: string[]): Promise<void>
  treeCreate(projectId: string, parent: string, name: string, directory: boolean): Promise<string>
  treeRename(projectId: string, rel: string, name: string, directory: boolean): Promise<string>
  treeMove(projectId: string, rel: string, parent: string, directory: boolean): Promise<string | null>
  treeTrash(projectId: string, rel: string, directory: boolean): Promise<void>
  treeTrashMany(projectId: string, entries: import('./types').TreeEntry[]): Promise<{ path: string; error?: string }[]>
  treeCopy(projectId: string, entries: import('./types').TreeEntry[]): Promise<void>
  treeCopyText(projectId: string, paths: string[], format: TreeTextCopyFormat): Promise<void>
  treePaste(projectId: string, parent: string): Promise<{ path: string; error: string }[]>
  transferPick(projectId: string, parent: string, kind: 'files' | 'directory'): Promise<string | null>
  droppedFilePath(file: File): string
  transferDrop(projectId: string, parent: string, sources: string[]): Promise<string>
  transferCancel(id: string): Promise<void>
  transferDownload(projectId: string, rel: string, directory?: boolean): Promise<string | null>
  transferDownloadMany(projectId: string, entries: import('./types').TreeEntry[]): Promise<string | null>
  transferDecide(id: string, choice: 'skip' | 'keep' | 'cancel' | 'merge' | 'overwrite', applyToBatch?: boolean): Promise<void>
  onReplacement(cb: (event: ReplacementEvent) => void): () => void
  replacementReady(id: string, allow: boolean): void
  transferRetry(id: string): Promise<string>
  transferKeepBoth(id: string): Promise<string>
  transferDismiss(id: string): Promise<void>
  onTransfer(cb: (snapshot: TransferSnapshot) => void): () => void
  treeSearchStart(projectId: string, id: string, query: string): Promise<void>
  treeSearchNext(id: string): Promise<{ items: TreeNode[]; done: boolean }>
  treeSearchCancel(id: string): Promise<void>
  contentSearchStart(projectId: string, id: string, query: string, sensitive: boolean, regex?: boolean, whole?: boolean): Promise<void>
  contentSearchNext(id: string): Promise<import('./types').ContentSearchBatch>
  contentSearchCancel(id: string): Promise<void>
  gitRefresh(projectId: string, rel: string, stamp?: string): Promise<FileContent | null>
  gitRead(projectId: string, rel: string): Promise<FileContent>
  gitWrite(projectId: string, rel: string, text: string, version: string | null): Promise<FileContent>
  previewUrl(projectId: string, rel: string, draft?: string, assetToken?: string): Promise<string>
  renderMermaid(source: string): Promise<string>
  cancelDiagrams(): Promise<void>
  openHtmlPreview(projectId: string, rel: string): Promise<string>
  treeMenu(projectId: string, rel: string, directory: boolean, point?: MenuPoint, options?: { multiple?: boolean; paste?: boolean }): Promise<string | null>
  sidebarMenu(projectId: string, kind: 'project' | 'session' | 'terminal', x: number, y: number): Promise<string | null>
  treeAction(projectId: string, rel: string, directory: boolean, action: string): Promise<void>
  treeReference(projectId: string, rel: string, kind: string, shell: ShellKind): Promise<string>
  terminalFile(projectId: string, input: string): Promise<string>
  documentMenu(options: { markdown: boolean; visual: boolean; undo: boolean; redo: boolean; editable: boolean; json?: boolean; layout?: PaneLayoutOptions }, point?: MenuPoint): Promise<string | null>
  documentLink(projectId: string, source: string, href: string): Promise<{ path: string; anchor?: string } | null>
  paneMenu(options: PaneMenuOptions, point?: MenuPoint): Promise<string | null>
  onPreviewCommand(cb: (url: string, command: 'source' | 'reload') => void): () => void
  terminalVisibility(background: string[], focused?: string): void
  onSleepSnapshot(cb: (id: string, token: string) => void): () => void
  sleepSnapshot(token: string, text: string | null): void
  ptyCreate(req: PtyCreateRequest): Promise<{ id: string; state: string; exitCode: number | null; startedAt: number | null; inputReady: boolean; disconnected: boolean; context: TerminalContext | null; shell: ShellKind; kind: string; agentKind?: string | null; agentSessionId?: string | null }>
  ptyWrite(id: string, data: string, binary?: boolean): void
  ptyShiftEnter(id: string): void
  ptyResize(id: string, cols: number, rows: number): void
  ptyInterrupt(id: string): Promise<'hint' | 'exit' | 'signal'>
  ptyKill(id: string): Promise<void>
  ptyRestart(id: string): Promise<void>
  ptyClose(id: string): Promise<void>
  terminalHistory(id: string): Promise<string>
  exportTerminalHistory(id: string): Promise<void>
  saveTerminalHistory(id: string, text: string): void
  onFlushTerminalHistory(cb: () => Promise<void>): () => void
  onPty(cb: (event: PtyEvent) => void): () => void
  onAgentNotice(cb: (id: string, activate: boolean) => void): () => void
  testExec(req: TestExecRequest): Promise<{ text: string; code: number | null; running?: boolean }>
  testHost(host: Host): Promise<HostTest>
  winMin(): Promise<void>
  winMax(): Promise<void>
  winClose(): Promise<void>
  onCloseTab(cb: () => void): () => void
  winResize(width: number, height: number): Promise<void>
  shot(name: string): Promise<boolean>
  meta(): Promise<{ capture: boolean; platform: string; shots: boolean; version: string; author: string; homepage: string }>
}

export type { GitFile }
