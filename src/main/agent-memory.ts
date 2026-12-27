import type { AgentMemorySettings } from '../shared/types'

type Signal = { state: 'working' | 'waiting' | 'clear'; reason?: string; completed?: boolean; protocol?: string }

// This is deliberately independent of inputReady and the completion notification state machine.
export class AgentActivity {
  idleSince?: number
  private blocked = false
  private draft = false
  private submitted = false
  revision = 0

  input(submit: boolean) {
    this.revision++
    this.idleSince = undefined
    this.draft = true
    this.submitted = submit
  }

  update(report: Signal, now = performance.now()) {
    const trusted = report.protocol !== 'progress'
    if (report.reason === 'blocked' || report.reason === 'error') this.blocked = true
    if (trusted && report.state === 'working') {
      this.blocked = false
      if (this.submitted) this.draft = false
      this.submitted = false
    }
    if (trusted && report.completed && !this.blocked && !this.draft) {
      if (this.idleSince !== undefined) return
      this.idleSince = now
    } else this.idleSince = undefined
    this.revision++
  }
}

export interface MemoryAgent {
  id: string
  hostId: string
  activity: AgentActivity
  eligible(): boolean
  sleep(valid: () => boolean): Promise<boolean>
}

type Entry = { agent: MemoryAgent; used: number; hidden?: number; retry: number }
export function memoryPlan(entries: Entry[], config: AgentMemorySettings, now: number, enabledAt: number) {
  const hosts = new Map<string, Entry[]>()
  let next = Infinity
  const targets: Entry[] = []
  if (!config.enabled) return { targets, next }
  for (const item of entries) {
    const { agent, hidden, retry } = item
    if (hidden === undefined || agent.activity.idleSince === undefined || !agent.eligible()) continue
    if (retry > now) { next = Math.min(next, retry); continue }
    const group = hosts.get(agent.hostId) || []
    group.push(item)
    hosts.set(agent.hostId, group)
  }
  for (const group of hosts.values()) {
    group.sort((a, b) => a.used - b.used)
    const remaining = []
    for (const item of group) {
      const due = config.minutes === null ? Infinity : Math.max(enabledAt, item.hidden!, item.agent.activity.idleSince!) + config.minutes * 60000
      if (due <= now) targets.push(item)
      else { next = Math.min(next, due); remaining.push(item) }
    }
    if (config.limit !== null) targets.push(...remaining.slice(0, Math.max(0, remaining.length - config.limit)))
  }
  return { targets, next }
}

export class AgentMemory {
  private entries = new Map<string, Entry>()
  private config?: AgentMemorySettings
  private enabledAt = 0
  private sequence = 0
  private revision = 0
  private timer?: ReturnType<typeof setTimeout>
  private busy = false
  private background = new Set<string>()

  configure(config: AgentMemorySettings) {
    if (this.config?.enabled === config.enabled && this.config.minutes === config.minutes && this.config.limit === config.limit) return
    if (!this.config?.enabled) this.enabledAt = performance.now()
    this.config = config
    this.revision++
    this.schedule()
  }

  add(agent: MemoryAgent) {
    this.entries.set(agent.id, { agent, hidden: this.background.has(agent.id) ? performance.now() : undefined, retry: 0, used: ++this.sequence })
    this.schedule()
  }

  remove(agent: MemoryAgent) {
    if (this.entries.get(agent.id)?.agent === agent) this.entries.delete(agent.id)
    this.schedule()
  }

  visibility(background: string[], focused?: string) {
    this.background = new Set(background)
    for (const [id, item] of this.entries) {
      if (this.background.has(id)) item.hidden ??= performance.now()
      else {
        if (item.hidden !== undefined || id === focused) item.used = ++this.sequence
        item.hidden = undefined
        item.retry = 0
      }
    }
    this.schedule()
  }

  changed(agent: MemoryAgent, input = false) {
    const entry = this.entries.get(agent.id)
    if (!entry || entry.agent !== agent) return
    if (input) entry.used = ++this.sequence
    entry.retry = 0
    this.schedule()
  }

  private plan() {
    return memoryPlan([...this.entries.values()], this.config!, performance.now(), this.enabledAt)
  }

  private schedule() {
    clearTimeout(this.timer)
    if (this.busy || !this.config?.enabled) return
    const { targets, next } = this.plan()
    if (!targets.length && !Number.isFinite(next)) return
    this.timer = setTimeout(() => void this.run(), targets.length ? 0 : Math.min(2147483647, Math.ceil(next - performance.now())))
  }

  private async run() {
    const item = this.plan().targets[0]
    if (!item) { this.schedule(); return }
    const revision = this.revision, state = item.agent.activity.revision, hidden = item.hidden
    const valid = () => revision === this.revision && state === item.agent.activity.revision && hidden === item.hidden && this.plan().targets[0] === item
    this.busy = true
    try {
      if (!await item.agent.sleep(valid) && valid()) item.retry = performance.now() + 60000
    } catch (error) {
      item.retry = performance.now() + 60000
      console.error('Agent sleep failed', error)
    } finally { this.busy = false; this.schedule() }
  }
}

export const agentMemory = new AgentMemory()
