import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { zip } from 'fflate'

export const SKILL_PACKAGE_BYTES = 100 * 1024 * 1024
export const SKILL_PACKAGE_FILES = 10000
export const SKILL_PUBLICATION_DIR = /^\.awb-upload-(tree|backup)-[a-f0-9-]{36}$/
// Internal ZIPs can be slightly larger than their contents due to headers and compression overhead.
export const SKILL_TRANSFER_BYTES = 110 * 1024 * 1024

export async function withSkillWorkspace<T>(operation: (directory: string) => Promise<T>): Promise<T> {
  const root = path.resolve(os.tmpdir())
  const directory = await fs.mkdtemp(path.join(root, 'pello-skill-'))
  try { return await operation(directory) }
  finally { if (path.dirname(directory) === root) await fs.rm(directory, { recursive: true, force: true }) }
}

/** Compress a private staging directory that has already passed Skill import validation. */
export async function packStagedSkill(folder: string, destination: string, portable = false) {
  const entries: Record<string, Uint8Array> = Object.create(null)
  async function add(directory: string, prefix = '') {
    for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
      if (portable && /^(?:\.ssh|\.aws|\.gnupg|\.npmrc|\.netrc|\.git-credentials|\.env(?:\.(?!example$|sample$|template$).+)?|id_(?:rsa|dsa|ecdsa|ed25519)(?:\.pub)?|authorized_keys)$|\.(?:pfx|p12|ppk|key|pem|crt|cer)$/i.test(entry.name)) continue
      const file = path.join(directory, entry.name), relative = prefix + entry.name
      if (entry.isDirectory()) await add(file, relative + '/')
      else {
        const content = await fs.readFile(file)
        if (!portable || !/-----BEGIN [A-Z ]*(?:PRIVATE KEY|CERTIFICATE)-----/.test(content.subarray(0, 8192).toString('utf8'))) entries[relative] = content
      }
    }
  }
  await add(folder)
  const archive = await new Promise<Uint8Array>((resolve, reject) => {
    zip(entries, { level: 3 }, (error, result) => error ? reject(error) : resolve(result))
  })
  await fs.writeFile(destination, archive, { flag: 'wx' })
}
