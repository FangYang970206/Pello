import { dropTerm } from './terms'

const closing = new Set<string>()
const pending = new Map<string, Promise<void>>()

export function isClosingTerminal(id: string): boolean { return closing.has(id) }

export function openTerminalRecord(id: string): void { closing.delete(id) }

export async function closeWorkspaceTerminals(ids: string[]): Promise<void> {
  const operations = ids.map((id) => {
    closing.add(id)
    let result = pending.get(id)
    if (!result) {
      result = window.awb.ptyClose(id).finally(() => pending.delete(id))
      pending.set(id, result)
    }
    return result
  })
  // Keep the session and its tabs available for retry until every cleanup reports back.
  const failed = (await Promise.allSettled(operations)).find((result) => result.status === 'rejected')
  if (failed) {
    for (const id of ids) closing.delete(id)
    throw failed.reason
  }
  for (const id of ids) dropTerm(id)
}
