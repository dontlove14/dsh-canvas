// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import * as React from 'react'
import * as JSX from 'react/jsx-runtime'
import * as ReactDom from 'react-dom'
import { createRoot } from 'react-dom/client'
import * as Store from '@deepseek-ai/dsh-client-store'
import * as Cordis from '@deepseek-ai/cordis'
import * as Slots from '@deepseek-ai/dsh-client-ui-slots'
import { z } from 'zod'
import { canvasProgressDefinition, CanvasProgress, installAgentProgress } from '../src/client/agentProgress'
import { canvasDispatchDefinition } from '../src/client/collaborationView'
import { canvasAudioDefinition } from '../src/client/chatAudio'

afterEach(() => { document.body.replaceChildren(); vi.unstubAllGlobals() })
function native() {
  const peers: Record<string, unknown> = { react: React, 'react/jsx-runtime': JSX, 'react-dom': ReactDom,
    '@deepseek-ai/dsh-client-store': Store, '@deepseek-ai/cordis': Cordis, '@deepseek-ai/dsh-client-ui-slots': Slots,
    '@deepseek-ai/dsh-client-ui-primitives': new Proxy({}, { get: () => () => null }), '@tanstack/react-virtual': {}, zod: { z } }
  const evaluate = (name: string, expose = '') => {
    const source = readFileSync(resolve(`node_modules/@deepseek-ai/${name}/lib/client.js`), 'utf8').replace('exports.apply = apply;', `${expose}exports.apply = apply;`)
    let loaded: any
    const previous = (window as any).__ModuleLoader__
    ;(window as any).__ModuleLoader__ = { load: ({ factory }: any) => { loaded = factory((name: string) => {
      if (!(name in peers)) throw new Error(`Unexpected native peer ${name}`)
      return peers[name]
    }) } }
    try { new Function('window', source)(window) }
    finally { if (previous === undefined) delete (window as any).__ModuleLoader__; else (window as any).__ModuleLoader__ = previous }
    return loaded
  }
  const conversation = evaluate('dsh-client-ui-conversation')
  const chat = evaluate('dsh-client-ui-chat', 'exports.chatViewDefinition=chatViewDefinition;exports.processGroupDefinition=processGroupDefinition;exports.toolDefinition=toolDefinition;exports.turnProcessDefinition=turnProcessDefinition;exports.assistantDefinition=assistantDefinition;')
  return { conversation, chat }
}
function entry(seq: number, type: string, data: any) { return { type: 'event', event: { type, seq, time: seq + 1, data, ...(type === 'tool/result' ? { surfaceOp: 'append' } : {}) } } }
it('renders a native visible row immediately on call, keeps the ordinary tool and updates without waiting for an assistant reply', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const { conversation, chat } = native()
  const definitions = [canvasProgressDefinition, chat.toolDefinition, chat.turnProcessDefinition]
  const assembler = new conversation.ConversationNodeAssembler({ entries: () => definitions, fallbackEntry: () => undefined },
    { entries: () => [chat.chatViewDefinition] }, { entries: () => [chat.processGroupDefinition], forTarget: () => chat.processGroupDefinition })
  assembler.replaceWindow([entry(0, 'turn/start', { turn: 1 }), entry(1, 'step/start', { turn: 1, step: 1 })], false)
  assembler.activateTarget('chat')
  const call = entry(2, 'tool/call', { turn: 1, step: 1, callId: 'call', name: 'canvas_open', arguments: JSON.stringify({ note: '我先准备产品广告画布。' }) })
  expect(assembler.append(call)).toBe('immediate')
  assembler.flush()
  const snapshot = assembler.snapshot('chat')
  let node = [...snapshot.nodes.values()].find((n: any) => n.kind === 'canvas-progress') as any
  expect(node).toMatchObject({ visibility: 'visible', groupTree: 'turn', data: { phase: 'running', text: '我先准备产品广告画布。' } })
  expect([...snapshot.nodes.values()].some((n: any) => n.kind === 'tool-call')).toBe(true)
  const root = createRoot(document.body.appendChild(document.createElement('div')))
  try {
    await React.act(() => root.render(<CanvasProgress node={node} />))
    expect(document.querySelector('[data-dc-agent-progress="running"]')?.textContent).toBe('我先准备产品广告画布。')
    assembler.append(entry(3, 'tool/result', { turn: 1, step: 1, message: { id: 'result', role: 'tool', source: { kind: 'tool', callId: 'call' }, toolCallId: 'call', content: [{ type: 'text', text: '{"folderCreated":true}' }] } }))
    assembler.flush()
    node = [...assembler.snapshot('chat').nodes.values()].find((n: any) => n.kind === 'canvas-progress')
    expect(node.data).toMatchObject({ phase: 'submitted', outcome: expect.stringContaining('先创建「Agent 创作」') })
    await React.act(() => root.render(<CanvasProgress node={node} />))
    expect(document.body.textContent).toContain('归档项目')
    const groups = assembler.grouped('chat')
    // The custom node is a direct row, never a member hidden inside the native process group.
    expect(groups.entries).toContainEqual({ kind: 'node', key: node.key })
    for (const entry of groups.entries) if (entry.kind === 'group') {
      expect(groups.groupSource(entry.key).getSnapshot().members.some((member: any) => member.key === node.key)).toBe(false)
    }
    definitions.splice(0, 1); assembler.rebuildRegistry(); assembler.flush()
    expect([...assembler.snapshot('chat').nodes.values()].some((n: any) => n.kind === 'canvas-progress')).toBe(false)
    expect([...assembler.snapshot('chat').nodes.values()].some((n: any) => n.kind === 'tool-call')).toBe(true)
  } finally { await React.act(() => root.unmount()) }
})
it('does not claim unrelated tool calls and restores registration through owned disposal', () => {
  expect(canvasProgressDefinition.match(entry(0, 'tool/call', { name: 'bash', callId: 'other' }).event as any)).toBeNull()
  const effect = vi.fn(), register = vi.fn(() => () => {}), slot = vi.fn()
  installAgentProgress({ inject: (_names: unknown, run: (ctx: any) => void) => run({ effect, uiConversation: { events: { register } },
    slots: { inject: (_name: string, run: () => void) => run(), register: slot } }) } as any)
  expect(effect).toHaveBeenCalledTimes(1)
  effect.mock.calls[0][0]()
  expect(register).toHaveBeenCalledWith(canvasProgressDefinition)
  expect(slot).toHaveBeenCalledWith({ name: 'conversation.chat.node', key: 'canvas-progress' }, CanvasProgress)
})
it('restores the actual audio receipt as a direct chat row outside the folded tool process', () => {
  const { conversation, chat } = native()
  const definitions = [canvasAudioDefinition, chat.toolDefinition, chat.turnProcessDefinition]
  const assembler = new conversation.ConversationNodeAssembler({ entries: () => definitions, fallbackEntry: () => undefined },
    { entries: () => [chat.chatViewDefinition] }, { entries: () => [chat.processGroupDefinition], forTarget: () => chat.processGroupDefinition })
  const audio = { canvasId: crypto.randomUUID(), taskId: crypto.randomUUID(), title: '音色试听' }
  assembler.replaceWindow([entry(0, 'turn/start', { turn: 1 }), entry(1, 'step/start', { turn: 1, step: 1 }),
    entry(2, 'tool/call', { turn: 1, step: 1, callId: 'audio', name: 'canvas_show_audio', arguments: '{}' }),
    entry(3, 'tool/result', { turn: 1, step: 1, message: { id: 'audio-result', role: 'tool', source: { kind: 'tool', callId: 'audio' },
      toolCallId: 'audio', content: [{ type: 'text', text: JSON.stringify({ audio }) }] } })], false)
  assembler.activateTarget('chat'); assembler.flush()
  const card = [...assembler.snapshot('chat').nodes.values()].find((node: any) => node.kind === 'canvas-audio') as any
  expect(card.data).toEqual(audio)
  expect(assembler.grouped('chat').entries).toContainEqual({ kind: 'node', key: card.key })
})
it('publishes specialist and executor dispatch cards immediately outside native folded process and retains tool rows', () => {
  const { conversation, chat } = native()
  const definitions = [canvasProgressDefinition, canvasDispatchDefinition, chat.toolDefinition, chat.turnProcessDefinition]
  const assembler = new conversation.ConversationNodeAssembler({ entries: () => definitions, fallbackEntry: () => undefined },
    { entries: () => [chat.chatViewDefinition] }, { entries: () => [chat.processGroupDefinition], forTarget: () => chat.processGroupDefinition })
  assembler.replaceWindow([entry(0, 'turn/start', { turn: 1 }), entry(1, 'step/start', { turn: 1, step: 1 })], false)
  assembler.activateTarget('chat')
  for (const [index, name] of ['canvas_specialist', 'canvas_execute'].entries()) {
    const callId = `dispatch-${index}`
    expect(assembler.append(entry(index + 2, 'tool/call', { turn: 1, step: 1, callId, name,
      arguments: JSON.stringify({ operationId: `task-${index}`, role: 'story', task: '授权任务' }) }))).toBe('immediate')
  }
  assembler.flush()
  const nodes = [...assembler.snapshot('chat').nodes.values()] as any[]
  const cards = nodes.filter((n) => n.kind === 'canvas-dispatch')
  expect(cards).toHaveLength(2)
  expect(cards.map((n) => n.data.role)).toEqual(['story', 'executor'])
  expect(nodes.filter((n) => n.kind === 'canvas-progress')).toHaveLength(0)
  expect(nodes.filter((n) => n.kind === 'tool-call')).toHaveLength(2)
  for (const node of cards) expect(assembler.grouped('chat').entries).toContainEqual({ kind: 'node', key: node.key })
  assembler.append(entry(5, 'tool/result', { turn: 1, step: 1, message: { id: 'r', role: 'tool', toolCallId: 'dispatch-1',
    source: { kind: 'tool', callId: 'dispatch-1' }, content: [{ type: 'text', text: '{"completed":false}' }] } }))
  assembler.flush()
  expect([...assembler.snapshot('chat').nodes.values()].find((n: any) => n.kind === 'canvas-dispatch' && n.data.role === 'executor')).toMatchObject({ data: { phase: 'blocked' }, anchorSeq: 3 })
})
it('keeps each delegation between its surrounding main messages live and after a historical rebuild', () => {
  const { conversation, chat } = native()
  const definitions = [canvasDispatchDefinition, chat.assistantDefinition, chat.toolDefinition, chat.turnProcessDefinition]
  const assembler = new conversation.ConversationNodeAssembler({ entries: () => definitions, fallbackEntry: () => undefined },
    { entries: () => [chat.chatViewDefinition] }, { entries: () => [chat.processGroupDefinition], forTarget: () => chat.processGroupDefinition })
  const chunk = (seq: number, step: number, text: string) => ({
    type: 'transient', event: { type: 'assistant/live-chunk', seq, time: seq, data: { turn: 1, step, chunk: { type: 'text-delta', index: 0, text } } },
  })
  const events = [entry(0, 'turn/start', { turn: 1 }), entry(1, 'step/start', { turn: 1, step: 1 }),
    chunk(2, 1, '先请编剧'), entry(3, 'tool/call', { turn: 1, step: 1, callId: 'story', name: 'canvas_specialist', arguments: '{"operationId":"story-task","role":"story"}' }),
    entry(4, 'tool/result', { turn: 1, step: 1, message: { role: 'tool', toolCallId: 'story', source: { kind: 'tool', callId: 'story' },
      content: [{ type: 'text', text: '{"artifactId":"artifact","file":{"relativePath":"saved.md"}}' }] } }),
    entry(5, 'step/start', { turn: 1, step: 2 }), chunk(6, 2, '接着请画布执行'),
    entry(7, 'tool/call', { turn: 1, step: 2, callId: 'parallel', name: 'canvas_execute_parallel', arguments: '{"operationId":"parallel-task","tasks":[]}' }),
    entry(8, 'tool/result', { turn: 1, step: 2, message: { role: 'tool', toolCallId: 'parallel', source: { kind: 'tool', callId: 'parallel' },
      content: [{ type: 'text', text: '{"completed":true}' }] } }),
    entry(9, 'step/start', { turn: 1, step: 3 }), chunk(10, 3, '准备好了')]
  assembler.replaceWindow([], false); assembler.activateTarget('chat')
  const order = () => {
    const nodes = assembler.snapshot('chat').nodes
    return assembler.grouped('chat').entries.filter((row: any) => row.kind === 'node').map((row: any) => nodes.get(row.key))
      .filter((node: any) => ['assistant-step', 'canvas-dispatch'].includes(node.kind))
      .map((node: any) => [node.kind, node.anchorSeq])
  }
  for (const event of events.slice(0, 4)) { assembler.append(event); assembler.flush() }
  expect(order()).toEqual([['assistant-step', 2], ['canvas-dispatch', 3]])
  for (const event of events.slice(4)) { assembler.append(event); assembler.flush() }
  const expected = [['assistant-step', 2], ['canvas-dispatch', 3], ['assistant-step', 6], ['canvas-dispatch', 7], ['assistant-step', 10]]
  expect(order()).toEqual(expected)
  const history = events.map((value) => value.type === 'transient' ? {
    type: 'event', event: { type: 'assistant/message', seq: value.event.seq, time: value.event.time, surfaceOp: 'append',
      data: { turn: 1, step: (value.event.data as any).step, message: { id: `message-${value.event.seq}`, role: 'assistant',
        content: [{ type: 'text', text: (value.event.data as any).chunk.text }] } } },
  } : value)
  assembler.replaceWindow(history, false); assembler.flush()
  expect(order()).toEqual(expected)
  const capsules = [...assembler.snapshot('chat').nodes.values()].filter((node: any) => node.kind === 'canvas-dispatch') as any[]
  expect(capsules.map((node) => node.data.phase)).toEqual(['returned', 'returned'])
})
