// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { CollaborationClient } from '../src/client/collaboration'
import { CollaborationPanel, DispatchCard, installCollaborationDispatch } from '../src/client/collaborationView'
import { dispatchState } from '../src/client/DispatchCapsule'
import type { AgentSpaceResources } from '../src/client/agentSpaceResources'
import { readFileSync } from 'node:fs'
import type { CollaborationTask } from '../src/shared/collaboration'

vi.mock('thinking-orbs', () => ({ ThinkingOrb: (props: any) => <span data-orb={props.state} data-paused={String(props.paused)} /> }))
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); document.body.replaceChildren() })
it('keeps native collaboration capsules registered while omitting the suspended office overlay', () => {
  const slots: string[] = [], definitions: unknown[] = []
  const scope = { effect: (fn: () => unknown) => fn(),
    uiConversation: { events: { register: (definition: unknown) => { definitions.push(definition); return () => {} } } },
    slots: { inject: (name: string, fn: () => unknown) => { slots.push(name); fn() }, register: () => () => {} } }
  installCollaborationDispatch({ inject: (_names: string[], fn: (scope: any) => void) => fn(scope) } as any,
    { client: {} as CollaborationClient }, () => null)
  expect(slots).toEqual(['conversation.chat.node'])
  expect(definitions).toHaveLength(1)
})
function task(id = 'task'): CollaborationTask {
  return { id, rootId: 'session', projectId: 'project', childId: 'child', parentCallId: 'call', role: 'story', title: '分集任务', task: '授权章节任务',
    createdAt: 1, updatedAt: 1, revision: 1, state: 'running', main: 'pending', sourceRefs: [], inputRefs: [], nodeIds: [],
    artifactRefs: [], commandCount: 0, receiptIds: [], eventCount: 1, droppedEvents: 0 }
}
function page(tasks: CollaborationTask[] = [task()], revision = 1) {
  return { tasks, revision, total: tasks.length, next: null,
    active: tasks.filter((entry) => entry.state === 'dispatched' || entry.state === 'running').length }
}
class Stream {
  static all: Stream[] = []
  onmessage?: (event: { data: string }) => void
  onerror?: () => void
  close = vi.fn()
  constructor(readonly url: string) { Stream.all.push(this) }
  send(value: unknown) { this.onmessage?.({ data: JSON.stringify(value) }) }
}
function setup(fetcher: typeof fetch) {
  Stream.all = []
  vi.stubGlobal('EventSource', Stream); vi.stubGlobal('fetch', fetcher)
  return new CollaborationClient({ url: (path, params) => `/api/${path}?${new URLSearchParams(params)}` })
}
it('shares one root stream, rejects stale HTTP and closes after final observer leaves', async () => {
  let resolve!: (response: Response) => void
  const fetcher = vi.fn(() => new Promise<Response>((r) => { resolve = r }))
  const client = setup(fetcher), first = client.subscribe('session', () => {}), second = client.subscribe('session', () => {})
  expect(Stream.all).toHaveLength(1)
  Stream.all[0].send(page([{ ...task(), revision: 4, state: 'completed' }], 4))
  resolve(new Response(JSON.stringify(page())))
  await Promise.resolve(); await Promise.resolve()
  expect(client.snapshot('session').tasks[0].state).toBe('completed')
  first(); expect(Stream.all[0].close).not.toHaveBeenCalled()
  second(); expect(Stream.all[0].close).toHaveBeenCalledOnce()
  Stream.all[0].send(page([{ ...task(), state: 'blocked' }], 5))
  expect(client.snapshot('session').tasks[0].state).toBe('completed')
})
it('isolates a session switch and connection reset from late stream responses', async () => {
  const client = setup(vi.fn(async () => new Response(JSON.stringify(page([])))))
  const off = client.subscribe('old', () => {}); off()
  const next = client.subscribe('new', () => {})
  Stream.all[0].send(page())
  expect(client.snapshot('new').tasks).toEqual([])
  Stream.all[1].send(page([task('new')], 8)); client.reset()
  Stream.all[1].send(page([task('stale')], 9))
  expect(client.snapshot('new').tasks).toEqual([])
  Stream.all.at(-1)!.send(page([task('fresh')], 1))
  expect(client.snapshot('new').tasks[0].id).toBe('fresh')
  next(); client.close()
})
it('loads detail only after expansion and preserves reading position during live updates', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const fetcher = vi.fn(async (input: any) => Response.json(String(input).includes('detail') ?
    { task: task(), events: [{ seq: 1, time: 1, actor: 'main', kind: 'dispatch', text: '派发任务' }], next: null } : page()))
  const client = setup(fetcher), root = createRoot(document.body.appendChild(document.createElement('div')))
  try {
    await act(async () => root.render(<CollaborationPanel client={client} sessionId="session" />))
    expect(fetcher.mock.calls.some(([url]) => String(url).includes('detail'))).toBe(false)
    await act(async () => (document.querySelector('.dc-collaboration-toggle') as HTMLElement).click())
    await act(async () => { await new Promise((r) => setTimeout(r, 250)) })
    expect(document.body.textContent).toContain('派发任务')
    const scroll = document.querySelector('.dc-collaboration-history')!
    scroll.scrollTop = 55
    await act(async () => Stream.all[0].send(page([{ ...task(), revision: 2, progress: '继续阅读' }], 2)))
    expect(scroll.scrollTop).toBe(55)
    await act(async () => root.render(<CollaborationPanel client={client} sessionId="session" active={false} />))
    expect(Stream.all[0].close).toHaveBeenCalledOnce()
  } finally { await act(async () => root.unmount()); client.close() }
})
it('retains active metadata outside the newest history page and shares subscriptions', async () => {
  const client = setup(vi.fn(async () => Response.json(page([]))))
  const first = client.subscribe('session', () => {}), second = client.subscribe('session', () => {})
  Stream.all[0].send({ ...page([{ ...task(), state: 'completed' }], 2), active: 1, total: 31, next: 30,
    activeTasks: [{ ...task('older-active'), childId: 'older-child', createdAt: 0 }] })
  expect(client.snapshot('session').tasks.some((entry) => entry.id === 'older-active')).toBe(true)
  expect(client.snapshot('session').next).toBe(30)
  first(); expect(Stream.all[0].close).not.toHaveBeenCalled()
  second(); client.close()
})
it('renders a noninteractive role capsule, loops the delivered working clip and updates in place', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue()
  const pause = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
  const fetcher = vi.fn(async () => Response.json(page()))
  const client = setup(fetcher), root = createRoot(document.body.appendChild(document.createElement('div')))
  const resources = {
    manifest: JSON.parse(readFileSync('src/client/assets/agent_team/motions/manifest.json', 'utf8')),
    subscribe: () => () => {}, getSnapshot: () => ({ status: 'ready', percent: 100 }), url: (file: string) => `blob:approved/${file}`,
  } as unknown as AgentSpaceResources
  const node = { data: { id: 'task', callId: 'call', role: 'story', title: '分集', phase: 'running' } } as any
  try {
    await act(async () => root.render(<DispatchCard client={client} sessionId="session" node={node} resources={resources} />))
    expect(fetcher.mock.calls.filter(([url]) => String(url).includes('detail'))).toHaveLength(0)
    const capsule = document.querySelector('.dc-dispatch-capsule') as HTMLElement
    const video = capsule.querySelector('video')!
    expect(capsule.textContent).toBe('编剧')
    expect(capsule.querySelector('[data-orb="weaving"]')).not.toBeNull()
    expect(video.src).toContain('S09-writer-work-front.webm')
    expect(video.loop && video.muted && video.playsInline).toBe(true)
    expect(video.playbackRate).toBe(1.8)
    expect(play).toHaveBeenCalled()
    expect(capsule.querySelector('button, a, [role="button"], [tabindex="0"]')).toBeNull()
    await act(async () => capsule.click())
    expect(client.view('session').expanded).toBe(false)
    expect(document.querySelector('.dc-collaboration-detail')).toBeNull()
    const plays = play.mock.calls.length
    await act(async () => Stream.all[0].send(page([{ ...task(), state: 'completed', revision: 2 }], 2)))
    await act(async () => root.render(<DispatchCard client={client} sessionId="session" resources={resources}
      node={{ ...node, data: { ...node.data, phase: 'returned' } }} />))
    expect(document.querySelector('.dc-dispatch-capsule')).toBe(capsule)
    expect(capsule.dataset.dcDispatch).toBe('completed')
    expect(capsule.getAttribute('aria-label')).toBe('编剧：已完成')
    expect(capsule.querySelector('video')).toBe(video)
    expect(play).toHaveBeenCalledTimes(plays)
    expect(capsule.querySelector('[data-orb]')).toBeNull()
    expect(capsule.querySelector('svg circle')?.getAttribute('fill')).toBe('#2d9157')
    await act(async () => { Object.defineProperty(document, 'hidden', { configurable: true, value: true }); document.dispatchEvent(new Event('visibilitychange')) })
    expect(pause).toHaveBeenCalled()
    Object.defineProperty(document, 'hidden', { configurable: true, value: false })
    expect(fetcher.mock.calls.some(([url]) => String(url).includes('detail'))).toBe(false)
    expect(Stream.all[0].close).not.toHaveBeenCalled()
  } finally { await act(async () => root.unmount()); client.close() }
})
it('does not confuse a completed parallel member, blocked result or unknown result with whole-call completion', () => {
  const dispatch = { id: 'parent', callId: 'call', role: 'executor', title: '', phase: 'running' } as const
  expect(dispatchState(dispatch, [{ ...task(), state: 'completed' }, task('still-running')])).toBe('running')
  expect(dispatchState(dispatch, [{ ...task(), state: 'completed' }])).toBe('running')
  expect(dispatchState({ ...dispatch, id: 'task' }, [{ ...task(), state: 'completed' }])).toBe('completed')
  expect(dispatchState({ ...dispatch, phase: 'returned' }, [task()])).toBe('completed')
  expect(dispatchState({ ...dispatch, phase: 'blocked' }, [{ ...task(), state: 'completed' }])).toBe('blocked')
  expect(dispatchState({ ...dispatch, phase: 'interrupted' }, [])).toBe('interrupted')
  expect(dispatchState({ ...dispatch, phase: 'unknown' }, [])).toBe('unknown')
})
