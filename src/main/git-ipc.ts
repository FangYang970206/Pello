import { ipcMain } from 'electron'
import { t } from '../shared/i18n'
import type { FilePublication } from './file-publication'
import { applyGitIgnore, gitDiff, gitDiscard, gitStatus, prepareGitIgnore } from './git'
import { invalidatePreview } from './preview'
import type { ProjectTargets } from './project-target'
import { mutate } from './store'

export function registerGitIpc(projectTargets: ProjectTargets, filePublication: FilePublication): void {
  ipcMain.handle('git:status', async (_e, projectId: string, rescan?: boolean) => {
    const captured = projectTargets.resolve(projectId)
    const { project, target, terminal } = captured
    const panel = await gitStatus(target, rescan === true)
    projectTargets.assertCurrent(captured)
    if (panel.isRepo && panel.branch && panel.branch !== project.branch && !terminal) {
      mutate((draft) => {
        const item = draft.projects.find((p) => p.id === projectId)
        if (item) item.branch = panel.branch
      })
    }
    return { isRepo: panel.isRepo, branch: panel.branch, files: panel.files, repositories: panel.repositories, errors: panel.errors, untracked: panel.flags }
  })
  ipcMain.handle('git:diff', (_e, projectId: string, rel: string, untracked: boolean) =>
    projectTargets.read(projectId, ({ target }) => gitDiff(target, rel, !!untracked)))
  ipcMain.handle('git:discard', async (_e, projectId: string, rel: string, untracked: boolean) => {
    const { target } = projectTargets.resolve(projectId)
    await gitDiscard(target, rel, !!untracked)
    invalidatePreview(projectId, rel)
    return true
  })
  ipcMain.handle('git:ignore', async (_e, projectId: string, entry: string, directory: boolean, repository: string) => {
    if (typeof entry !== 'string' || typeof directory !== 'boolean' || typeof repository !== 'string') throw new Error(t("无法将此路径加入 .gitignore"))
    const captured = projectTargets.resolve(projectId)
    const rule = await prepareGitIgnore(captured.target, entry, directory, repository)
    await filePublication.write(captured, rule.path, true, () => applyGitIgnore(captured.target, rule))
  })
}
