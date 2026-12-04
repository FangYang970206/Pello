import fs from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { t } from '../shared/i18n'
import type { TreeEntry } from '../shared/types'
import { inside, treePath, type Target } from './project-paths'
import { renameTreeEntry } from './project-tree'

/** Copy to a new name, publishing only after the entire copy has completed. */
export async function copyToNewFile(source: string, destination: string, validate?: () => void): Promise<void> {
  const temp = path.join(path.dirname(destination), `.awb-copy-${randomUUID()}.tmp`)
  let created = false
  try {
    const handle = await fs.open(temp, 'wx')
    created = true
    await handle.close()
    await fs.copyFile(source, temp)
    // A hard link publishes atomically and fails if the destination appeared meanwhile.
    validate?.()
    await fs.link(temp, destination)
  } finally {
    if (created) await fs.unlink(temp).catch(() => undefined)
  }
}

/** Copy a scoped local file or tree and refuse links and existing destinations. */
export async function copyLocalTreeEntry(sourceTarget: Target, entry: TreeEntry, destinationTarget: Target, parent: string, validate: () => void): Promise<void> {
  const root = await fs.realpath(sourceTarget.cwd)
  const source = path.resolve(root, entry.path)
  if (source === root || !inside(root, source)) throw new Error(t("文件选择无效"))
  const base = treePath(destinationTarget, parent).full
  const name = path.basename(source)
  const destination = path.join(base, name)
  const same = (left: string, right: string) => sourceTarget.platform === 'windows'
    ? path.toNamespacedPath(left).toLowerCase() === path.toNamespacedPath(right).toLowerCase()
    : left === right
  const insideSource = sourceTarget.platform === 'windows' ? inside(source.toLowerCase(), destination.toLowerCase()) : inside(source, destination)
  if (same(source, destination) || (entry.dir && insideSource)) throw new Error(t("不能复制到自身或子目录"))
  const checkSource = async (file: string) => {
    validate()
    const info = await fs.lstat(file)
    if (info.isSymbolicLink() || (!info.isDirectory() && !info.isFile()) || !same(await fs.realpath(file), file)) throw new Error(t("目标包含链接或不支持的文件类型"))
    return info
  }
  const info = await checkSource(source)
  if (info.isDirectory() !== entry.dir) throw new Error(t("文件类型已更改，请刷新目录"))
  const publish = () => {
    validate()
    if (!same(treePath(destinationTarget, parent).full, base)) throw new Error(t("目标目录已更改或包含链接"))
  }
  if (!entry.dir) { await copyToNewFile(source, destination, publish); return }

  const stage = await fs.mkdtemp(path.join(base, '.awb-copy-'))
  try {
    await fs.cp(source, stage, { recursive: true, filter: async (file) => { await checkSource(file); return true } })
    publish()
    await renameTreeEntry(destinationTarget, [parent, path.basename(stage)].filter(Boolean).join('/'), name, true)
  } finally {
    if (same(await fs.realpath(base).catch(() => ''), base)) await fs.rm(stage, { recursive: true, force: true })
  }
}
