import { afterEach, expect, it } from 'vitest'
import { mkdtemp, rm, stat, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { CreativeStages } from '../src/host/agent/stages'
import { StageControlSchema, type StageGoal } from '../src/shared/creativeStage'

const dirs: string[] = []
afterEach(async () => { await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))) })
async function fixture() {
  const dir = await mkdtemp(join(tmpdir(), 'canvas-stage-')); dirs.push(dir)
  const store = new CreativeStages(dir); await store.init()
  const events: any[] = [{ seq: 1, type: 'user/message', data: { id: 'original', source: { kind: 'user' }, content: [{ type: 'text', text: '继续' }] } }]
  const agent = { id: 'session-root', session: { snapshotEvents: () => events } } as unknown as Agent
  const start = (role = 'story', id = randomUUID()) => store.begin(agent.id, 'canvas_specialist',
    { operationId: id, role, task: '阶段内任务' }, id, 1, [events.at(-1).data.id])!
  const user = (text: string, id = randomUUID(), kind = 'user') => {
    const message: any = { id, role: 'user', source: { kind }, content: [{ type: 'text', text }] }
    events.push({ seq: events.length + 1, type: 'user/message', data: message }); return message
  }
  const plan: StageGoal = { operationId: randomUUID(), title: '全部资产规划', goal: '完成约定的八份场景规划',
    kind: 'planning', deliverables: [{ id: 'scenes', title: '八份场景', kind: 'document', count: 8 }] }
  const saved = (ticket: ReturnType<typeof start>, id: string) => store.add(ticket.stageId, [{ id, operationId: ticket.operationId,
    title: id, version: 1, nodeIds: [], file: { path: join(dir, `${id}.md`), relativePath: `${id}.md`, bytes: 1, sha256: 'a'.repeat(64) } }])
  return { dir, store, events, agent, start, user, plan, saved }
}
it('keeps eight planning documents in one goal across batches, role changes and partial results', async () => {
  const f = await fixture(), goal = await f.store.startGoal(f.agent.id, f.plan, ['original'])
  let ids: string[] = []
  for (const [batch, count] of [2, 3, 3].entries()) {
    const a = f.start(batch === 1 ? 'review' : 'assets')
    expect(a.stageId).toBe(goal.stageId)
    const added = Array.from({ length: count }, (_, i) => `scene-${ids.length + i}`)
    for (const id of added) f.saved(a, id)
    ids = [...ids, ...added]
    await f.store.finish(a, batch + 1, batch !== 1)
    expect(f.store.current(f.agent.id)!.status).toBe('working')
    expect(f.store.blocked(f.agent.id, 'canvas_select_model')).toBeUndefined()
    await f.store.record(f.agent.id, goal.stageId!, [{ deliverableId: 'scenes', itemIds: added }])
    if (batch < 2) await expect(f.store.close(f.agent.id, goal.stageId!, 'completed', '全部完成', 10)).rejects.toMatchObject({ code: 'CREATIVE_STAGE_INCOMPLETE' })
  }
  await f.store.close(f.agent.id, goal.stageId!, 'completed', '八份全部完成', 10)
  expect(f.store.current(f.agent.id)).toMatchObject({ status: 'awaiting-user', boundary: { outcome: 'completed', remaining: [] } })
  expect(() => f.start()).toThrow('本阶段已结束')
  expect(f.store.blocked(f.agent.id, 'ask_user_question')).toBeTruthy()
  expect(f.store.blocked(f.agent.id, 'creative_artifact_read')).toBeUndefined()
  await f.store.reply(f.agent, goal.stageId!, 'fake', 'continue', [])
  expect(() => f.start()).toThrow('本阶段已结束')
  await f.store.resumeTurn(f.agent, [f.events[0].data])
  expect(() => f.start()).toThrow('本阶段已结束')
  await f.store.resumeTurn(f.agent, [f.user('改吧，继续')])
  const next = await f.store.startGoal(f.agent.id, { ...f.plan, operationId: randomUUID(), kind: 'preparation' })
  expect(next.stageId).not.toBe(goal.stageId)
})
it('does not allow active peers, invented evidence, duplicate output or shrinking a started goal to mark completion', async () => {
  const f = await fixture(), goal = await f.store.startGoal(f.agent.id, { ...f.plan,
    deliverables: [{ id: 'one', title: '一份', kind: 'document', count: 1 }, { id: 'two', title: '另一份', kind: 'document', count: 1 }] })
  const a = f.start(), b = f.start('review')
  f.saved(a, 'real')
  await f.store.record(f.agent.id, goal.stageId!, [{ deliverableId: 'one', itemIds: ['real'] }])
  await expect(f.store.record(f.agent.id, goal.stageId!, [{ deliverableId: 'two', itemIds: ['real'] }])).rejects.toMatchObject({ code: 'CREATIVE_STAGE_EVIDENCE' })
  await expect(f.store.record(f.agent.id, goal.stageId!, [{ deliverableId: 'two', itemIds: ['invented'] }])).rejects.toMatchObject({ code: 'CREATIVE_STAGE_EVIDENCE' })
  await expect(f.store.startGoal(f.agent.id, { ...f.plan, deliverables: [{ id: 'one', title: '一份', kind: 'document', count: 1 }] })).rejects.toMatchObject({ code: 'CREATIVE_STAGE_GOAL' })
  await expect(f.store.close(f.agent.id, goal.stageId!, 'blocked', '等待实际任务', 3)).rejects.toMatchObject({ code: 'CREATIVE_STAGE_WORKING' })
  await f.store.finish(a, 1, true); await f.store.finish(b, 2, false)
  await f.store.close(f.agent.id, goal.stageId!, 'blocked', '资料暂不可用', 3)
  expect(f.store.current(f.agent.id)!.boundary).toMatchObject({ outcome: 'blocked', remaining: ['two'] })
  expect(f.store.card(f.agent.id, a.operationId).items).toHaveLength(1)
})
it('collects both halves of eight nodes before generation handoff and rejects overlapping node receipts', async () => {
  const f = await fixture(), goal = await f.store.startGoal(f.agent.id, { ...f.plan, kind: 'preparation',
    deliverables: [{ id: 'nodes', title: '八个节点', kind: 'nodes', count: 8 }] })
  const all: string[] = []
  for (let batch = 0; batch < 2; batch++) {
    const a = f.store.begin(f.agent.id, 'canvas_execute', { operationId: randomUUID(), task: '四个节点' }, randomUUID())!
    const ids = Array.from({ length: 4 }, (_, i) => `node-${batch * 4 + i}`); all.push(...ids)
    f.store.add(a.stageId, [{ id: a.operationId, operationId: a.operationId, title: '节点', version: 1, canvasId: 'canvas', nodeIds: ids }])
    await f.store.finish(a, batch + 1, true)
    await f.store.record(f.agent.id, goal.stageId!, [{ deliverableId: 'nodes', itemIds: [a.operationId] }])
    if (!batch) expect(() => f.store.assertHandoff(f.agent.id, ids)).toThrow('尚未全部')
  }
  expect(() => f.store.assertHandoff(f.agent.id, all.slice(0, 4))).toThrow('遗漏')
  await f.store.handoff(f.agent.id, all, 3)
  expect(f.store.current(f.agent.id)!.boundary).toMatchObject({ outcome: 'needs-user', remaining: [] })
  await f.store.resumeTurn(f.agent, [f.user('我看了，继续')])
  const next = await f.store.startGoal(f.agent.id, { ...f.plan, operationId: randomUUID(),
    deliverables: [{ id: 'a', title: 'A', kind: 'nodes', count: 1 }, { id: 'b', title: 'B', kind: 'nodes', count: 1 }] })
  const a = f.start()
  f.store.add(a.stageId, ['x', 'y'].map((id) => ({ id, operationId: a.operationId, title: id, version: 1, nodeIds: ['same-node'] })))
  await f.store.record(f.agent.id, next.stageId!, [{ deliverableId: 'a', itemIds: ['x'] }])
  await expect(f.store.record(f.agent.id, next.stageId!, [{ deliverableId: 'b', itemIds: ['y'] }])).rejects.toMatchObject({ code: 'CREATIVE_STAGE_EVIDENCE' })
})
it.each(['改吧，继续', '确认，但是先别继续', '不要继续', '还没看', '这是啥意思？'])(
  'resumes native feedback without consent matching or automatic approval: %s', async (text) => {
    const f = await fixture(), a = f.start()
    f.saved(a, 'saved')
    await f.store.finish(a, 1, true); await f.store.yieldRoot(f.agent)
    await f.store.resumeTurn(f.agent, [f.user(text)])
    expect(f.store.blocked(f.agent.id, 'canvas_specialist')).toBeUndefined()
    expect(f.store.card(f.agent.id, a.operationId).items[0]).not.toHaveProperty('approved')
  })
it('keeps unfinished goals across premature final, runtime messages and restart without resuming work', async () => {
  const f = await fixture(), goal = await f.store.startGoal(f.agent.id, f.plan, ['original']), a = f.start()
  f.saved(a, 'partial'); await f.store.finish(a, 1, true)
  await f.store.record(f.agent.id, goal.stageId!, [{ deliverableId: 'scenes', itemIds: ['partial'] }])
  await f.store.yieldRoot(f.agent)
  expect(f.store.current(f.agent.id)).toMatchObject({ status: 'working' })
  await f.store.resumeTurn(f.agent, [f.user('运行时', 'runtime', 'canvas-agent')])
  expect(f.store.current(f.agent.id)!.status).toBe('working')
  const restored = new CreativeStages(f.dir); await restored.init()
  expect(restored.current(f.agent.id)).toMatchObject({ status: 'awaiting-user', recoveryBarrier: true })
  await restored.resumeTurn(f.agent, [f.events[0].data])
  expect(restored.current(f.agent.id)!.status).toBe('awaiting-user')
  await restored.resumeTurn(f.agent, [f.user('继续完成剩余')])
  const resumed = restored.begin(f.agent.id, 'canvas_specialist', { operationId: randomUUID(), role: 'assets', task: '只补缺口' }, 'call')!
  expect(resumed.stageId).toBe(goal.stageId)
  expect(restored.progress(f.agent.id)).toMatchObject({ remaining: ['scenes'] })
  expect(restored.card(f.agent.id, a.operationId).items).toMatchObject([{ id: 'partial', version: 1 }])
})
it('retains legacy checkpoints and exact successful operation replay with scoped original card pages', async () => {
  const f = await fixture(), a = f.start()
  f.store.add(a.stageId, Array.from({ length: 25 }, (_, i) => ({ id: `artifact-${i}`, operationId: a.operationId, title: `剧本${i}`, version: 1, nodeIds: [] })))
  await f.store.finish(a, 1, true); await f.store.yieldRoot(f.agent)
  expect(f.start('story', a.operationId)).toEqual({ ...a, replay: true })
  expect(f.store.card(f.agent.id, a.operationId)).toMatchObject({ next: 20, total: 25 })
  expect(f.store.card(f.agent.id, a.operationId, 20).items).toHaveLength(5)
  expect(() => f.store.item('other', a.operationId, 'artifact-1')).toThrow('不属于')
  const path = join(f.dir, 'creative-stages.json'), state = JSON.parse(await readFile(path, 'utf8'))
  delete state.stages[0].inputMessageIds
  state.stages[0].status = 'revise'; state.stages[0].revisionTargets = state.stages[0].items
  await writeFile(path, JSON.stringify(state), { mode: 0o600 })
  const restored = new CreativeStages(f.dir); await restored.init()
  await restored.resumeTurn(f.agent, [f.user('改吧，继续')])
  expect(restored.blocked(f.agent.id, 'canvas_execute')).toBeUndefined()
  expect((await stat(path)).mode & 0o777).toBe(0o600)
})
it('keeps an explicit standalone review boundary and rejects invalid action fields without a root union', async () => {
  const f = await fixture(), a = f.store.begin(f.agent.id, 'canvas_review_plan', { title: '独立方案' }, 'review')!
  f.saved(a, 'plan'); await f.store.finish(a, 1, true)
  expect(f.store.blocked(f.agent.id, 'canvas_specialist')).toBeTruthy()
  expect(StageControlSchema.safeParse({ action: 'inspect', outcome: 'completed' }).success).toBe(false)
  expect(StageControlSchema.safeParse({ action: 'finish', stageId: randomUUID(), outcome: 'completed' }).success).toBe(false)
  expect(StageControlSchema.safeParse({ action: 'record', stageId: randomUUID(), bindings: [] }).success).toBe(false)
  expect(StageControlSchema.safeParse({ action: 'inspect' }).success).toBe(true)
})
