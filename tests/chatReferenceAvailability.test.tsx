// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, useSyncExternalStore } from 'react'
import { createRoot } from 'react-dom/client'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { ChatReferenceAvailability } from '../src/client/chatReferenceAvailability'
import { installChatReferencePlaceholder } from '../src/client/chatReferencePlaceholder'
import type { OperatorSession } from '../src/shared/canvasApi/contracts'
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const cleanup: Array<() => void> = []
afterEach(() => { for (const off of cleanup.splice(0).reverse()) off(); vi.useRealTimers(); vi.restoreAllMocks() })
const mounted = (presetName = 'customer'): OperatorSession => ({ eligible: true, presetName, approvals: [],
  activeOperationCanvasId: null, activeCanvasId: null, activity: { queued: 0, executing: 0, committing: 0, lastRequestId: null } })
const flush = async () => { await Promise.resolve(); await Promise.resolve() }
function fixture() {
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
  const operatorSession = vi.fn(async () => mounted()), store = new ChatReferenceAvailability({ operatorSession })
  cleanup.push(() => store.dispose())
  return { operatorSession, store }
}
describe('Shared # capability availability', () => {
  it('shares one mount probe between the menu and native composer hint, restoring the original hint on preset switch', async () => {
    const { operatorSession, store } = fixture()
    const preset = createSnapshotStore<string>('customer'), t = (key: string) => key === 'placeholder.default' ? '输入消息, @ 引用' : key
    const Original = (props: any) => <span>{props.t('placeholder.default')}</span>
    const entry: any = { component: Original, children: { 'conversation.input.model': {}, 'conversation.input.attachments': {} } }
    cleanup.push(installChatReferencePlaceholder({ entries: () => [entry], onMutate: () => () => {} } as any, store))
    const container = document.createElement('div'), root = createRoot(container)
    cleanup.push(() => act(() => root.unmount()))
    const offMenu = store.subscribe('s', 'customer', () => {})
    cleanup.push(offMenu)
    const props = { sessionId: 's', t, useProjection: (_key: string, selector: (value: string) => unknown) =>
      selector(useSyncExternalStore(preset.subscribe, preset.getSnapshot, preset.getSnapshot)) }
    await act(async () => { root.render(<entry.component {...props} />); await flush() })
    expect(operatorSession).toHaveBeenCalledTimes(1)
    expect(store.available('s', 'customer')).toBe(true)
    expect(container.textContent).toBe('输入消息, @ 引用, # 画布资源引用')
    act(() => preset.set('standard'))
    expect(container.textContent).toBe('输入消息, @ 引用')
    await act(async () => { await flush() })
    expect(store.available('s', 'standard')).toBe(false)
    act(() => preset.set('canvas-creator'))
    expect(container.textContent).toContain('# 画布资源引用')
    await act(async () => { root.render(<entry.component {...props} disabled />) })
    expect(container.textContent).toBe('输入消息, @ 引用')
  })
  it('discards a late eligible response after switching preset and keeps same-name sessions isolated', async () => {
    const { operatorSession, store } = fixture()
    let finish!: (value: OperatorSession) => void
    operatorSession.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve }))
    const off = store.subscribe('old', 'customer', () => {})
    off()
    const next = store.subscribe('new', 'customer', () => {})
    cleanup.push(next)
    await flush()
    finish(mounted()); await flush()
    expect(store.available('old', 'customer')).toBe(false)
    expect(store.available('new', 'customer')).toBe(true)
    expect(store.available('new', 'standard')).toBe(false)
  })
  it('clears capability after unmount, reset and disposal and stops polling without observers', async () => {
    vi.useFakeTimers()
    const { operatorSession, store } = fixture(), changed = vi.fn()
    const off = store.subscribe('s', 'customer', changed)
    await flush()
    expect(store.available('s', 'customer')).toBe(true)
    operatorSession.mockResolvedValue({ ...mounted(), eligible: false })
    await vi.advanceTimersByTimeAsync(1000)
    expect(store.available('s', 'customer')).toBe(false)
    operatorSession.mockResolvedValue(mounted())
    store.reset(); await flush()
    expect(store.available('s', 'customer')).toBe(true)
    off()
    const count = operatorSession.mock.calls.length
    await vi.advanceTimersByTimeAsync(5000)
    expect(operatorSession).toHaveBeenCalledTimes(count)
    expect(store.available('s', 'customer')).toBe(false)
    store.dispose()
    expect(store.available('s', 'canvas-creator')).toBe(false)
  })
})
