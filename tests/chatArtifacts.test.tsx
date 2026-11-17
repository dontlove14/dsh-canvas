// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { CanvasApi, ApiError } from '../src/client/api'
import { ChatArtifactCard, canvasArtifactDefinition } from '../src/client/chatArtifacts'
import type { StageCard } from '../src/shared/creativeStage'

const roots: Root[] = []
afterEach(() => { act(() => roots.splice(0).forEach((root) => root.unmount())); document.body.replaceChildren(); vi.restoreAllMocks(); vi.unstubAllGlobals() })
const card: StageCard = { stageId: crypto.randomUUID(), rootId: 'session-root', operationId: crypto.randomUUID(), title: '剧本',
  status: 'awaiting-user', items: [{ id: 'actual-artifact', operationId: '', title: '实际剧本文档', version: 2, relativePath: '创作/剧本.md', bytes: 1234, nodeIds: [] }],
  next: null, total: 1 }
const node = { data: { operationId: card.operationId, returned: true } } as any
async function mount(api: CanvasApi, open = vi.fn()) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const container = document.body.appendChild(document.createElement('div')), root = createRoot(container); roots.push(root)
  await act(async () => root.render(<ChatArtifactCard node={node} sessionId={'session-root' as any} api={api} open={open} />))
  return { root, container, open }
}
it('anchors success and partial-error cards at the original producer and ignores model paths in results', () => {
  const start = { event: { seq: 42, type: 'tool/call', data: { name: 'canvas_specialist', callId: 'producer', arguments: JSON.stringify({ operationId: card.operationId, path: '/fake' }) } } } as any
  const state = canvasArtifactDefinition.start({} as any, start)!
  expect(state).toEqual({ operationId: card.operationId, returned: false })
  const updated = canvasArtifactDefinition.update({ state } as any, { event: { type: 'tool/result', data: { message: { isError: true, content: [{ type: 'text', text: '{"path":"/fake"}' }] } } } } as any)!
  expect(updated).toEqual({ operationId: card.operationId, returned: true })
  const view = canvasArtifactDefinition.buildViewNode({ state: updated, start: { ...start, location: 'same-position' }, key: 'key', id: 'producer' } as any)
  expect(view).toMatchObject({ anchorSeq: 42, location: 'same-position', data: updated })
})
it('opens only the verified original file after a click without writing, approving or generating', async () => {
  const api = new CanvasApi(), read = vi.spyOn(api, 'stageCard').mockResolvedValue(card)
  const target = vi.spyOn(api, 'stageOpen').mockResolvedValue({ address: 'dsh-resource://file/session/session-root//actual.md' })
  const generate = vi.spyOn(api, 'generate'), save = vi.spyOn(api, 'save')
  const f = await mount(api)
  expect(f.container.textContent).toContain('实际剧本文档')
  expect(target).not.toHaveBeenCalled(); expect(f.open).not.toHaveBeenCalled()
  await act(async () => f.container.querySelector<HTMLButtonElement>('.dc-chat-artifact-file')!.click())
  expect(target).toHaveBeenCalledWith('session-root', card.operationId, 'actual-artifact', expect.any(AbortSignal))
  expect(f.open).toHaveBeenCalledWith('session-root', { address: 'dsh-resource://file/session/session-root//actual.md' })
  expect(read).toHaveBeenCalledTimes(1); expect(generate).not.toHaveBeenCalled(); expect(save).not.toHaveBeenCalled()
})
it('drops a late open after changing sessions and leaves old histories without fabricated cards', async () => {
  const api = new CanvasApi()
  vi.spyOn(api, 'stageCard').mockResolvedValue(card)
  let resolve!: (value: { address: string }) => void
  const target = vi.spyOn(api, 'stageOpen').mockImplementation(() => new Promise((done) => { resolve = done }))
  const f = await mount(api)
  act(() => f.container.querySelector<HTMLButtonElement>('.dc-chat-artifact-file')!.click())
  await act(async () => f.root.render(<ChatArtifactCard node={node} sessionId={'other' as any} api={api} open={f.open} />))
  await act(async () => resolve({ address: 'dsh-resource://file/session/session-root//late.md' }))
  expect(target.mock.calls[0][3].aborted).toBe(true); expect(f.open).not.toHaveBeenCalled()
  vi.spyOn(api, 'stageCard').mockRejectedValue(new ApiError('无旧阶段记录', 'CREATIVE_STAGE_NOT_FOUND', 404))
  const history = await mount(api)
  expect(history.container.textContent).toBe('')
})
