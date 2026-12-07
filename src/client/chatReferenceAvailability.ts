import { CANVAS_PRESET } from '../shared/agent'
import type { CanvasApi } from './api'

type Entry = { sessionId: string; preset: string; value: string; listeners: Set<() => void>;
  abort?: AbortController; timer?: ReturnType<typeof setTimeout> }
/** The menu and composer share one live mount probe, isolated by session and preset. */
export class ChatReferenceAvailability {
  private entries = new Map<string, Entry>()
  private closed = false
  constructor(private api: Pick<CanvasApi, 'operatorSession'>) {
    document.addEventListener('visibilitychange', this.reset)
  }
  private key(sessionId: string, preset: string) { return JSON.stringify([sessionId, preset]) }
  snapshot = (sessionId: string | undefined, preset: unknown) =>
    this.closed ? '' : preset === CANVAS_PRESET ? 'native' : sessionId && typeof preset === 'string' ? this.entries.get(this.key(sessionId, preset))?.value ?? '' : ''
  available = (sessionId: string | undefined, preset: unknown) => !!this.snapshot(sessionId, preset)
  subscribe = (sessionId: string | undefined, preset: unknown, listener: () => void) => {
    if (this.closed || !sessionId || typeof preset !== 'string' || !preset || preset === CANVAS_PRESET) return () => {}
    const key = this.key(sessionId, preset)
    let entry = this.entries.get(key)
    if (!entry) {
      entry = { sessionId, preset, value: '', listeners: new Set() }
      this.entries.set(key, entry)
    }
    entry.listeners.add(listener)
    if (!entry.abort && !entry.timer) void this.probe(entry)
    return () => {
      entry.listeners.delete(listener)
      if (entry.listeners.size) return
      entry.abort?.abort(); clearTimeout(entry.timer)
      if (this.entries.get(key) === entry) this.entries.delete(key)
    }
  }
  private publish(entry: Entry, value: string) {
    if (entry.value === value) return
    entry.value = value
    for (const listener of entry.listeners) listener()
  }
  private async probe(entry: Entry) {
    if (this.closed || document.hidden || !entry.listeners.size) return
    const abort = new AbortController()
    entry.abort = abort
    try {
      const result = await this.api.operatorSession(entry.sessionId, AbortSignal.any([abort.signal, AbortSignal.timeout(5000)]))
      if (!abort.signal.aborted && this.entries.get(this.key(entry.sessionId, entry.preset)) === entry)
        this.publish(entry, result.eligible && result.presetName === entry.preset ? JSON.stringify(result.approvals) || '[]' : '')
    } catch {
      if (!abort.signal.aborted) this.publish(entry, '')
    } finally {
      if (entry.abort === abort) {
        entry.abort = undefined
        if (!this.closed && entry.listeners.size && !document.hidden)
          entry.timer = setTimeout(() => { entry.timer = undefined; void this.probe(entry) }, 1000)
      }
    }
  }
  reset = () => {
    for (const entry of this.entries.values()) {
      entry.abort?.abort(); entry.abort = undefined; clearTimeout(entry.timer); entry.timer = undefined
      this.publish(entry, '')
      void this.probe(entry)
    }
  }
  dispose() {
    this.closed = true
    document.removeEventListener('visibilitychange', this.reset)
    this.reset(); this.entries.clear()
  }
}
