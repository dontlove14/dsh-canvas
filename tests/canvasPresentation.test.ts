// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CanvasPresentationClient, installCanvasPresentation } from '../src/client/presentation'
import type { PresentationIntent } from '../src/shared/presentation'

afterEach(() => { sessionStorage.clear(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals() })
const intent = (id = 'one', fields = {}): PresentationIntent => ({ id, sessionId: 'session', canvasId: 'canvas', epoch: 1,
  action: 'create', graphRevision: 1, nodeIds: ['node'], createdAt: id === 'one' ? 1 : 2, ...fields })
describe('Independent canvas window coordinator', () => {
  it('reports loaded owner selections promptly and flushes the report before sending a reference', async () => {
    const client = new CanvasPresentationClient(), presence = vi.fn(async () => ({ ok: true }))
    const api = { presence, presentation: vi.fn(async () => ({ intent: null })) }
    const dispose = installCanvasPresentation(api as any, client, { session: () => 'session', subscribe: () => () => {}, open: vi.fn() })
    const prepare = vi.fn(async () => {})
    client.seat('view', { sessionId: 'session', canvasId: 'canvas', visible: true, loaded: false, prepare })
    await Promise.resolve()
    expect(presence.mock.calls.at(-1)?.[3]).toMatchObject({ canvasId: null })
    const close = client.seat('view', { sessionId: 'session', canvasId: 'canvas', visible: true, loaded: true, prepare })
    await client.prepareReference('canvas', new AbortController().signal)
    const report = presence.mock.calls.at(-1)?.[3]
    expect(report).toMatchObject({ canvasId: 'canvas', selectionId: expect.any(String), sequence: expect.any(Number) })
    await client.prepareReference('canvas', new AbortController().signal)
    expect(presence.mock.calls.at(-1)?.[3].selectionId).toBe(report.selectionId)
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
    document.dispatchEvent(new Event('visibilitychange')); await Promise.resolve()
    expect(presence.mock.calls.at(-1)?.[3]).toMatchObject({ canvasId: null, selectionId: report.selectionId })
    hidden.mockReturnValue(false)
    document.dispatchEvent(new Event('visibilitychange')); await Promise.resolve()
    expect(presence.mock.calls.at(-1)?.[3]).toMatchObject({ canvasId: 'canvas', selectionId: report.selectionId })
    close(); await Promise.resolve()
    expect(presence.mock.calls.at(-1)?.[3]).toMatchObject({ canvasId: null })
    dispose()
  })
  it('keeps external canvas activity independent of customer running, submitted messages and idle resume', async () => {
    vi.useFakeTimers()
    const client = new CanvasPresentationClient(), resume = vi.fn(async () => {}), prepare = vi.fn(async () => {})
    const conversation: any = { sessionId: 'session', running: true, pendingSubmissions: [], removed: false, openState: 'open', promptError: null }
    client.observeConversation(conversation, true)
    client.manualSeatFor('seat', { control: { canvasId: 'canvas', sessionId: 'session', mode: 'manual', epoch: 1, updatedAt: 1 },
      active: true, resume, report: vi.fn() })
    client.seat('view', { sessionId: 'session', canvasId: 'canvas', visible: true, loaded: true, prepare })
    client.receive({ intent: intent(), running: false, driver: 'host-operation' })
    expect(client.getRunningSnapshot()).toBe(false); expect(client.following()).toBe(false)
    client.receive({ intent: intent(), running: true, driver: 'host-operation' })
    client.pause(true)
    client.observeConversation({ ...conversation, pendingSubmissions: [{ requestId: 'new' }] })
    await client.prepareMessage('session')
    await vi.advanceTimersByTimeAsync(11000)
    expect(client.following()).toBe(false); expect(resume).not.toHaveBeenCalled(); expect(prepare).toHaveBeenCalledTimes(1)
    client.observeConversation({ ...conversation, running: false })
    expect(client.getRunningSnapshot()).toBe(true)
    client.receive({ intent: null, running: false, driver: 'host-operation' })
    expect(client.getRunningSnapshot()).toBe(false)
  })
  it('defers read navigation until a visible seat and never navigates after revoke during preparation', async () => {
    const client = new CanvasPresentationClient(), open = vi.fn(), navigation = { id: 'request', sessionId: 'session', canvasId: 'canvas' }
    client.receive({ intent: null, driver: 'host-operation', navigation })
    await client.navigate('session', open)
    expect(open).not.toHaveBeenCalled()
    const prepare = vi.fn(async () => {})
    client.seat('view', { sessionId: 'session', canvasId: 'old', visible: true, loaded: true, prepare })
    await client.navigate('session', open); await client.navigate('session', open)
    expect(open).toHaveBeenCalledTimes(1); expect(client.following()).toBe(false)
    let finish!: () => void
    client.seat('view', { sessionId: 'session', canvasId: 'old', visible: true, loaded: true,
      prepare: () => new Promise<void>((resolve) => { finish = resolve }) })
    client.receive({ intent: null, driver: 'host-operation', navigation: { ...navigation, id: 'second' } })
    const work = client.navigate('session', open)
    client.receive({ intent: null, driver: 'host-operation' }); finish(); await work
    expect(open).toHaveBeenCalledTimes(1)
  })
  it('flushes a referenced hidden or global canvas draft without navigation or delegation and checks cancellation', async () => {
    const client = new CanvasPresentationClient(), prepare = vi.fn(async () => {}), other = vi.fn(async () => {}), navigate = vi.fn()
    client.seat('hidden', { canvasId: 'referenced', sessionId: 'session', visible: false, loaded: true, prepare, navigate })
    client.seat('global', { canvasId: 'other', visible: true, loaded: true, prepare: other, navigate })
    await client.prepareReference('referenced', new AbortController().signal)
    expect(prepare).toHaveBeenCalledTimes(1); expect(other).not.toHaveBeenCalled(); expect(navigate).not.toHaveBeenCalled()
    expect(client.currentCanvas('session')).toBe('other')
    prepare.mockRejectedValueOnce(new Error('保存冲突'))
    await expect(client.prepareReference('referenced', new AbortController().signal)).rejects.toThrow('保存冲突')
    const abort = new AbortController()
    prepare.mockImplementationOnce(async () => { abort.abort() })
    await expect(client.prepareReference('referenced', abort.signal)).rejects.toThrow()
  })
  it('reports the actual visible editor, releases closed seats and ignores streaming intent/hidden sessions', () => {
    const client = new CanvasPresentationClient(), listener = vi.fn(), prepare = async () => {}
    client.subscribeViews(listener)
    const global = client.seat('main', { canvasId: 'main-canvas', visible: true, loaded: true, prepare })
    const hidden = client.seat('hidden', { sessionId: 'session', canvasId: 'old', visible: false, loaded: true, prepare })
    expect(client.currentCanvas('session')).toBe('main-canvas')
    const current = client.seat('right', { sessionId: 'session', canvasId: 'new', visible: true, loaded: false, prepare })
    expect(client.currentCanvas('session')).toBe('new')
    const count = listener.mock.calls.length
    client.receive({ intent: intent() })
    client.seat('right', { sessionId: 'session', canvasId: 'new', visible: true, loaded: true, prepare })
    expect(listener).toHaveBeenCalledTimes(count + 1)
    current() // Cleanup of an older registration must not erase the current seat.
    expect(client.currentCanvas('session')).toBe('new')
    const list = client.seat('right', { sessionId: 'session', visible: true, loaded: false, prepare })
    expect(client.currentCanvas('session')).toBeNull()
    list(); expect(client.currentCanvas('session')).toBe('main-canvas')
    hidden(); global(); expect(client.currentCanvas('session')).toBeNull()
  })
  it('delivers native running/idle changes for the same intent and keeps highlight activity separate from paused follow', () => {
    const client = new CanvasPresentationClient(), listener = vi.fn()
    client.subscribe(listener)
    const value = intent()
    client.receive({ intent: value, running: true })
    expect(client.getRunningSnapshot()).toBe(true)
    client.pause()
    expect(client.following()).toBe(false)
    expect(client.getRunningSnapshot()).toBe(true)
    const count = listener.mock.calls.length
    client.receive({ intent: value, running: false })
    expect(listener).toHaveBeenCalledTimes(count + 1)
    expect(client.getRunningSnapshot()).toBe(false)
    client.receive({ intent: value, running: false })
    expect(listener).toHaveBeenCalledTimes(count + 1)
    client.receive({ intent: intent('two'), running: true })
    client.receive({ intent: value, running: false })
    expect(client.getRunningSnapshot()).toBe(true)
    client.clear()
    expect(client.getRunningSnapshot()).toBe(false)
  })
  it('retries a silently ignored open and confirms only an actually loaded target seat', async () => {
    const client = new CanvasPresentationClient(), open = vi.fn()
    client.receive({ intent: intent() })
    await client.navigate('session', open, 1000); await client.navigate('session', open, 1900)
    expect(open).toHaveBeenCalledTimes(2)
    const dispose = client.seat('view', { sessionId: 'session', canvasId: 'canvas', visible: true, loaded: true, prepare: async () => {} })
    await client.navigate('session', open, 2800)
    expect(open).toHaveBeenCalledTimes(2)
    dispose()
    await client.navigate('session', open, 3700)
    expect(client.following()).toBe(false)
    client.resume(); await client.navigate('session', open, 4600)
    expect(open).toHaveBeenCalledTimes(3)
  })
  it('protects unsaved drafts and drops navigation after session switch, takeover or disposal during a flush', async () => {
    for (const cancel of ['switch', 'takeover', 'dispose', 'hidden']) {
      const client = new CanvasPresentationClient(), open = vi.fn(), navigate = vi.fn()
      let finish!: () => void
      client.receive({ intent: intent() })
      client.seat('view', { sessionId: 'session', canvasId: 'old', visible: true, loaded: true, navigate,
        prepare: () => new Promise<void>((resolve) => { finish = resolve }) })
      let current = true
      const pending = client.navigate('session', open, 1000, () => current)
      if (cancel === 'dispose') client.clear()
      else if (cancel === 'hidden') current = false
      else client.receive({ intent: null })
      finish(); await pending
      expect(open).not.toHaveBeenCalled(); expect(navigate).not.toHaveBeenCalled()
    }
  })
  it('does not replay stale events, remembers paused follow state on refresh and resumes only latest input', async () => {
    const client = new CanvasPresentationClient(), open = vi.fn()
    client.receive({ intent: intent() }); client.pause(); client.receive({ intent: intent('two') })
    client.receive({ intent: intent() })
    expect(client.getSnapshot()?.id).toBe('two')
    const refreshed = new CanvasPresentationClient(); refreshed.receive({ intent: intent('two') })
    await refreshed.navigate('session', open, 1000)
    expect(open).not.toHaveBeenCalled()
    refreshed.resume(); await refreshed.navigate('session', open, 2000)
    expect(open).toHaveBeenCalledWith('canvas')
  })
  it('operates without any model picker or mounted canvas and suppresses wrong-session API completions', async () => {
    vi.useFakeTimers()
    const client = new CanvasPresentationClient(), open = vi.fn(), listeners = new Set<() => void>()
    let current: string | undefined = 'session', finish!: (value: any) => void
    const api = { presence: vi.fn(async () => {}), presentation: vi.fn(() => new Promise((resolve) => { finish = resolve })) }
    const dispose = installCanvasPresentation(api as any, client, { session: () => current,
      subscribe: (listener) => { listeners.add(listener); return () => { listeners.delete(listener) } }, open })
    expect(api.presentation).toHaveBeenCalledWith('session')
    current = 'other'; for (const listener of listeners) listener()
    finish({ intent: intent() }); await Promise.resolve(); await vi.advanceTimersByTimeAsync(1000)
    expect(open).not.toHaveBeenCalled(); expect(client.getSnapshot()).toBeNull()
    dispose(); expect(listeners.size).toBe(0)
  })
  it('keeps automatic focus paused across reordered creation/navigation schedules (seed 89)', async () => {
    let seed = 89
    const random = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32 }
    for (let round = 0; round < 64; round++) {
      sessionStorage.clear()
      const client = new CanvasPresentationClient(), open = vi.fn()
      client.receive({ intent: intent() }); client.pause()
      for (let step = 0; step < 12; step++) {
        if (random() < .5) client.receive({ intent: intent(`step-${step}`, { createdAt: step + 3 }) })
        else await client.navigate(random() < .5 ? 'other' : 'session', open, step * 1000 + 1000)
      }
      expect(open).not.toHaveBeenCalled()
    }
  })
})
