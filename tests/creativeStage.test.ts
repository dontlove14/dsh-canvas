import { afterEach, expect, it } from 'vitest'
import { mkdtemp, rm, stat, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { CreativeStages } from '../src/host/agent/stages'

const dirs: string[] = []
afterEach(async () => { await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))) })
async function fixture() {
  const dir = await mkdtemp(join(tmpdir(), 'canvas-stage-')); dirs.push(dir)
  const store = new CreativeStages(dir); await store.init()
  const events: any[] = [{ seq: 1, type: 'user/message', data: { id: 'original', source: { kind: 'user' }, content: [{ type: 'text', text: '继续' }] } }]
  const agent = { id: 'session-root', session: { snapshotEvents: () => events } } as unknown as Agent
  const start = (role = 'story', id = randomUUID()) => store.begin(agent.id, 'canvas_specialist',
    { operationId: id, role, task: '独立任务' }, id, 1, [events.at(-1).data.id])!
  const user = (text: string, id = randomUUID(), kind = 'user') => {
    const message: any = { id, role: 'user', source: { kind }, content: [{ type: 'text', text }] }
    events.push({ seq: events.length + 1, type: 'user/message', data: message }); return message
  }
  return { dir, store, events, agent, start, user }
}
it('finishes admitted peers and keeps the same-turn boundary despite obsolete confirmation calls', async () => {
  const f = await fixture(), a = f.start(), b = f.start()
  expect(a.stageId).toBe(b.stageId)
  expect(() => f.start('assets')).toThrow('上一阶段仍在工作')
  f.store.add(a.stageId, [{ id: 'saved-story', operationId: a.operationId, title: '剧本', version: 1, nodeIds: [] }])
  await f.store.finish(a, 1, true)
  expect(() => f.start()).toThrow('本阶段已有产物')
  await f.store.reply(f.agent, 'obsolete-stage', 'made-up-message', 'continue', [])
  expect(() => f.start()).toThrow('本阶段已有产物')
  await f.store.finish(b, 2, true); await f.store.yieldRoot(f.agent)
  expect(f.store.blocked(f.agent.id, 'ask_user_question')).toBeTruthy()
  expect(f.store.blocked(f.agent.id, 'creative_artifact_read')).toBeUndefined()
  await f.store.resumeTurn(f.agent, [f.events[0].data])
  expect(() => f.start('assets')).toThrow('本阶段已结束')
  await f.store.resumeTurn(f.agent, [f.user('改吧，继续')])
  expect(f.start('assets').stageId).not.toBe(a.stageId)
})
it.each(['改吧，继续', '如果没问题就继续', '年轻微胖那个角色改一下', '确认，但是先别继续', '不要继续', '"继续"', '还没看', '这是啥意思？'])(
  'accepts a native next turn without interpreting consent or migrating approval: %s', async (text) => {
    const f = await fixture(), a = f.start()
    f.store.add(a.stageId, [{ id: 'saved', operationId: a.operationId, title: '剧本', version: 2, nodeIds: [] }])
    await f.store.finish(a, 1, true); await f.store.yieldRoot(f.agent)
    await f.store.resumeTurn(f.agent, [f.user(text)])
    expect(f.store.blocked(f.agent.id, 'canvas_specialist')).toBeUndefined()
    expect(f.store.card(f.agent.id, a.operationId).items[0]).not.toHaveProperty('approved')
    const b = f.start('assets')
    await f.store.finish(b, 2, true)
    expect(() => f.start('story')).toThrow('本阶段已结束')
  })
it('does not advance from runtime messages, previews, replayed inputs or repeated error replies', async () => {
  const f = await fixture(), a = f.start()
  f.store.add(a.stageId, [{ id: 'saved', operationId: a.operationId, title: '剧本', version: 1, nodeIds: [] }])
  await f.store.finish(a, 1, true); await f.store.yieldRoot(f.agent)
  const finishedSeq = f.store.current(f.agent.id)!.finishedSeq
  f.store.item(f.agent.id, a.operationId, 'saved'); f.store.card(f.agent.id, a.operationId)
  await f.store.resumeTurn(f.agent, [f.user('继续', 'fake', 'canvas-agent')])
  await f.store.reply(f.agent, a.stageId, 'fake', 'revise', ['wrong-artifact'])
  await f.store.yieldRoot(f.agent)
  expect(f.store.current(f.agent.id)).toMatchObject({ status: 'awaiting-user', finishedSeq })
  await f.store.resumeTurn(f.agent, [f.user('修改', 'new-user')])
  const b = f.start()
  await f.store.finish(b, 2, true); await f.store.yieldRoot(f.agent)
  await f.store.resumeTurn(f.agent, [f.events.at(-1).data])
  expect(f.store.current(f.agent.id)!.status).toBe('awaiting-user')
})
it('resumes old checkpoints on the next native turn without a new sequence or confirmation barrier', async () => {
  const f = await fixture(), a = f.start()
  f.store.add(a.stageId, [{ id: 'saved', operationId: a.operationId, title: '剧本', version: 2, nodeIds: [] }])
  await f.store.finish(a, 9999, false)
  const path = join(f.dir, 'creative-stages.json'), state = JSON.parse(await readFile(path, 'utf8'))
  delete state.stages[0].inputMessageIds
  state.stages[0].status = 'revise'
  state.stages[0].revisionTargets = state.stages[0].items
  await writeFile(path, JSON.stringify(state), { mode: 0o600 })
  const restored = new CreativeStages(f.dir); await restored.init()
  await restored.resumeTurn(f.agent, [f.user('改吧，继续')])
  expect(restored.blocked(f.agent.id, 'canvas_execute')).toBeUndefined()
  expect(restored.begin(f.agent.id, 'canvas_specialist', { role: 'assets', task: '按新意见修改', operationId: randomUUID() }, 'call')).toBeDefined()
  expect(restored.card(f.agent.id, a.operationId).items[0]).toMatchObject({ id: 'saved', version: 2 })
  expect((await stat(path)).mode & 0o777).toBe(0o600)
})
it('keeps recorded turn inputs across restart without changing partial output identity', async () => {
  const f = await fixture(), a = f.start()
  f.store.add(a.stageId, [{ id: 'partial', operationId: a.operationId, title: '剧本', version: 3, nodeIds: [] }])
  await f.store.persist()
  const restored = new CreativeStages(f.dir); await restored.init()
  await restored.resumeTurn(f.agent, [f.events[0].data])
  expect(restored.current(f.agent.id)!.status).toBe('awaiting-user')
  await restored.resumeTurn(f.agent, [f.user('继续处理剩余范围')])
  expect(restored.current(f.agent.id)!.status).toBe('continued')
  expect(restored.card(f.agent.id, a.operationId).items).toMatchObject([{ id: 'partial', version: 3 }])
})
it('preserves exact successful operation replay and scopes card pages by root/operation', async () => {
  const f = await fixture(), a = f.start()
  f.store.add(a.stageId, Array.from({ length: 25 }, (_, i) => ({ id: `artifact-${i}`, operationId: a.operationId, title: `剧本${i}`, version: 1, nodeIds: [] })))
  await f.store.finish(a, 1, true)
  expect(f.start('story', a.operationId)).toEqual({ ...a, replay: true })
  expect(f.store.card(f.agent.id, a.operationId)).toMatchObject({ next: 20, total: 25 })
  expect(f.store.card(f.agent.id, a.operationId, 20).items).toHaveLength(5)
  expect(() => f.store.item('other', a.operationId, 'artifact-1')).toThrow('不属于')
  expect(() => f.store.item(f.agent.id, 'wrong-operation', 'artifact-1')).toThrow('不属于')
})
