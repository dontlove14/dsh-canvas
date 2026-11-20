import { randomUUID } from 'node:crypto'
import { readFile, writeFile, rename } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { UserMessage } from '@deepseek-ai/dsh-llm'
import { StageItemSchema, StageGoalSchema, StageBindingSchema, StageBoundarySchema,
  type StageGoal, type StageBinding, type StageBoundary, type StageItem, type StageCard, STAGE_TOOLS } from '../../shared/creativeStage'
import { CanvasError } from '../store'
import { hash } from '../persistence/database'

const OperationSchema = z.object({ id: z.string(), inputHash: z.string(), succeeded: z.boolean().default(false), finished: z.boolean().optional() })
const StageSchema = z.object({
  id: z.string().uuid(), rootId: z.string(), kind: z.string(), title: z.string(),
  status: z.enum(['working', 'awaiting-user', 'continued', 'revise', 'stopped']),
  operations: z.array(OperationSchema), items: z.array(StageItemSchema), finishedSeq: z.number().default(-1),
  yielded: z.boolean().default(false),
  recoveryBarrier: z.boolean().default(false),
  inputMessageIds: z.array(z.string()).optional(),
  reply: z.object({ messageId: z.string(), action: z.enum(['continue', 'revise', 'stop']), artifactIds: z.array(z.string()) }).optional(),
  revisionOf: z.string().optional(), revisionTargets: z.array(StageItemSchema).optional(),
  plan: StageGoalSchema.optional(), bindings: z.array(StageBindingSchema).optional(),
  boundary: StageBoundarySchema.optional(),
})
type Stage = z.infer<typeof StageSchema>
const StateSchema = z.object({ version: z.literal(1), stages: z.array(StageSchema) })
export function eventSeq(agent: Agent) {
  return agent.session.snapshotEvents().reduce((max, event, index) => Math.max(max, Number.isFinite(event.seq) ? event.seq : index), -1)
}
export function latestStageUser(agent: Agent) {
  return agent.session.snapshotEvents().flatMap((event, index) => event.type === 'user/message' && event.data.source.kind === 'user'
    ? [{ id: event.data.id, seq: Number.isFinite(event.seq) ? event.seq : index,
      text: event.data.content.filter((part) => part.type === 'text').map((part) => part.text).join('\n') }] : []).at(-1)
}
const readOnly = new Set(['canvas_inspect', 'canvas_method', 'canvas_skill', 'canvas_skill_resource', 'canvas_view_image', 'canvas_task',
  'creative_project', 'creative_source_index', 'creative_artifact_read', 'creative_handoff_read', 'canvas_read_reference',
  'canvas_show_audio', 'canvas_task_diagnose', 'creative_stage_reply', 'creative_artifact_decide', 'canvas_handoff_generation', 'canvas_stage'])

/** Independent sidecar: user checkpoints do not migrate artifact approval, graph or task identity. */
export class CreativeStages {
  private state: z.infer<typeof StateSchema> = { version: 1, stages: [] }
  private saving: Promise<void> = Promise.resolve()
  private active = new Map<string, number>()
  private yielding = new Set<string>()
  private turnInputs = new Map<string, string[]>()
  private path: string
  constructor(dataDir: string) { this.path = join(dataDir, 'creative-stages.json') }
  async init() {
    try { this.state = StateSchema.parse(JSON.parse(await readFile(this.path, 'utf8'))) }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new CanvasError('阶段检查点无法读取，请恢复备份', 503, 'CREATIVE_STAGE_INVALID') }
    for (const stage of this.state.stages) {
      if (stage.status === 'working' || stage.status === 'awaiting-user' && !stage.yielded) {
        stage.status = 'awaiting-user'; stage.recoveryBarrier = true
      }
      if (stage.status === 'awaiting-user') stage.yielded = true
    }
    await this.persist()
  }
  current(rootId: string) { return structuredClone(this.state.stages.filter((s) => s.rootId === rootId).at(-1)) }
  private currentLive(rootId: string) { return this.state.stages.filter((s) => s.rootId === rootId).at(-1) }
  /** A native user turn ends the previous reply boundary; wording is understood by the Agent. */
  async resumeTurn(agent: Agent, messages: UserMessage[]) {
    const ids = messages.filter((message) => message.source.kind === 'user').map((message) => String(message.id))
    this.turnInputs.set(agent.id, ids)
    const stage = this.currentLive(agent.id)
    if (!stage || !ids.length || stage.status === 'working' || this.active.get(stage.id) ||
      stage.status === 'continued' || stage.inputMessageIds && ids.every((id) => stage.inputMessageIds!.includes(id))) return
    // Old checkpoints did not record turn inputs. Do not impose another confirmation on their next turn.
    stage.status = 'continued'
    stage.recoveryBarrier = false
    stage.inputMessageIds = [...new Set([...(stage.inputMessageIds ?? []), ...ids])]
    await this.persist()
  }
  blocked(rootId: string, name: string) {
    const stage = this.currentLive(rootId)
    if (!stage || stage.status === 'continued' || stage.status === 'revise' ||
      stage.status === 'working' || readOnly.has(name)) return
    return '本阶段已结束。请展示实际成果并final结束本轮回复；下一条用户消息按正常对话处理，无需调用阶段确认工具。'
  }
  begin(rootId: string, name: string, args: Record<string, any>, callId: string, seq = -1, inputMessageIds: string[] = []) {
    if (!STAGE_TOOLS.includes(name)) return
    const operationId = args.operationId ?? callId, inputHash = hash({ name, args })
    const replay = this.state.stages.find((s) => s.rootId === rootId &&
      s.operations.some((o) => o.id === operationId && o.inputHash === inputHash && (o.finished || o.succeeded || s.status !== 'working')))
    if (replay) return { stageId: replay.id, operationId, replay: true }
    if (this.state.stages.some((s) => s.rootId === rootId && s.operations.some((o) => o.id === operationId)))
      throw new CanvasError('原批次已记录，请只读核对；修改须使用新的操作 ID', 409, 'CREATIVE_STAGE_OPERATION')
    const kind = name === 'canvas_specialist' ? args.role : name.startsWith('canvas_execute') ? 'executor' : 'document'
    let stage = this.currentLive(rootId)
    if (stage && ['awaiting-user', 'stopped'].includes(stage.status))
      throw new CanvasError(this.blocked(rootId, name)!, 409, 'CREATIVE_STAGE_AWAITING_USER')
    // Roles and batches are implementation units, not user review boundaries (ADR-0122).
    if (stage?.status === 'continued' && stage.plan && stage.boundary?.outcome !== 'completed') {
      stage.status = 'working'; stage.yielded = false
    }
    if (!stage || stage.status !== 'working') {
      if (this.state.stages.length >= 10000) throw new CanvasError('阶段记录容量已满', 409, 'CREATIVE_STAGE_FULL')
      stage = { id: randomUUID(), rootId, kind, title: args.document?.title ?? args.draft?.title ?? args.title ?? args.task?.slice(0, 100) ?? '阶段成果',
        status: 'working', operations: [], items: [], finishedSeq: seq, yielded: false, recoveryBarrier: false,
        inputMessageIds: [...new Set([...(this.turnInputs.get(rootId) ?? []), ...inputMessageIds])] }
      this.state.stages.push(stage)
    }
    stage.operations.push({ id: operationId, inputHash, succeeded: false })
    this.active.set(stage.id, (this.active.get(stage.id) ?? 0) + 1)
    return { stageId: stage.id, operationId, replay: false,
      ...(name === 'canvas_review_plan' && !stage.plan ? { reviewBoundary: true } : {}) }
  }
  async yieldRoot(agent: Agent) {
    const stage = this.currentLive(agent.id)
    if (!stage || stage.yielded || !['working', 'awaiting-user'].includes(stage.status)) return
    if (this.active.get(stage.id)) { this.yielding.add(stage.id); return }
    stage.yielded = true
    stage.finishedSeq = Math.max(stage.finishedSeq, eventSeq(agent))
    // Planned stages need explicit evidence-backed closure. A premature final does not complete the goal.
    if (!stage.plan && stage.status === 'working') stage.status = 'awaiting-user'
    await this.persist()
  }
  add(stageId: string, items: StageItem[]) {
    const stage = this.state.stages.find((s) => s.id === stageId)!
    for (const input of items) {
      const item = StageItemSchema.parse(input), existing = stage.items.find((i) => i.id === item.id)
      if (existing && hash(existing) !== hash(item)) throw new CanvasError('阶段成果身份已改变', 409, 'CREATIVE_STAGE_STALE')
      if (!existing) stage.items.push(item)
    }
  }
  async finish(ticket: { stageId: string; operationId: string; replay: boolean; reviewBoundary?: boolean }, seq: number, succeeded: boolean) {
    if (ticket.replay) return
    const stage = this.state.stages.find((s) => s.id === ticket.stageId)!
    const operation = stage.operations.find((o) => o.id === ticket.operationId)!
    operation.succeeded = succeeded; operation.finished = true
    const count = Math.max(0, (this.active.get(stage.id) ?? 1) - 1)
    this.active.set(stage.id, count)
    stage.finishedSeq = Math.max(stage.finishedSeq, seq)
    if (!count) {
      if (!stage.plan && !succeeded && !stage.items.length && !stage.operations.some((o) => o.succeeded)) {
        // The execution ledger retains failed batch identities; an empty stage is no reply boundary.
        this.state.stages = this.state.stages.filter((s) => s.id !== stage.id)
        this.active.delete(stage.id); this.yielding.delete(stage.id)
      } else if (ticket.reviewBoundary && succeeded) {
        stage.status = 'awaiting-user'
        stage.yielded = this.yielding.delete(stage.id)
      } else if (this.yielding.delete(stage.id)) {
        stage.yielded = true
        if (!stage.plan) stage.status = 'awaiting-user'
      }
    }
    await this.persist()
  }
  /** Main declares a whole user goal once; saved partial work cannot silently shrink that goal. */
  async startGoal(rootId: string, input: StageGoal, inputMessageIds: string[] = []) {
    const plan = StageGoalSchema.parse(input)
    if (new Set(plan.deliverables.map((d) => d.id)).size !== plan.deliverables.length)
      throw new CanvasError('阶段交付项目 ID 不得重复', 409, 'CREATIVE_STAGE_GOAL')
    const replay = this.state.stages.find((s) => s.rootId === rootId && s.plan?.operationId === plan.operationId)
    if (replay) {
      if (hash(replay.plan) !== hash(plan)) throw new CanvasError('原阶段目标已记录，不得缩减或替换', 409, 'CREATIVE_STAGE_GOAL')
      return this.progress(rootId, replay.id)
    }
    let stage = this.currentLive(rootId)
    if (stage && ['awaiting-user', 'stopped'].includes(stage.status))
      throw new CanvasError(this.blocked(rootId, 'canvas_specialist')!, 409, 'CREATIVE_STAGE_AWAITING_USER')
    if (stage?.status === 'working' && (stage.plan || this.active.get(stage.id)))
      throw new CanvasError('本阶段目标仍在执行，不能替换目标或提前进入下一阶段', 409, 'CREATIVE_STAGE_WORKING')
    if (!stage || stage.status !== 'working') {
      if (this.state.stages.length >= 10000) throw new CanvasError('阶段记录容量已满', 409, 'CREATIVE_STAGE_FULL')
      stage = { id: randomUUID(), rootId, kind: plan.kind, title: plan.title, status: 'working',
        operations: [], items: [], finishedSeq: -1, yielded: false, recoveryBarrier: false,
        inputMessageIds: [...new Set([...(this.turnInputs.get(rootId) ?? []), ...inputMessageIds])] }
      this.state.stages.push(stage)
    }
    stage.plan = plan; stage.bindings = []; stage.title = plan.title; stage.kind = plan.kind
    await this.persist()
    return this.progress(rootId, stage.id)
  }
  private goalStage(rootId: string, stageId: string) {
    const stage = this.currentLive(rootId)
    if (!stage || stage.id !== stageId || !stage.plan)
      throw new CanvasError('阶段目标不属于本会话当前范围', 403, 'CREATIVE_STAGE_SCOPE')
    return stage
  }
  private missing(stage: Stage) {
    return (stage.plan?.deliverables ?? []).filter((d) => {
      const binding = stage.bindings?.find((b) => b.deliverableId === d.id)
      const items = stage.items.filter((i) => binding?.itemIds.includes(i.id))
      const count = d.kind === 'document' ? items.filter((i) => i.file).length
        : new Set(items.flatMap((i) => i.nodeIds)).size
      return count < d.count
    }).map((d) => d.id)
  }
  progress(rootId: string, stageId?: string) {
    const stage = stageId ? this.state.stages.find((s) => s.rootId === rootId && s.id === stageId) : this.currentLive(rootId)
    if (!stage) return { stage: null }
    return { stageId: stage.id, status: stage.status, plan: stage.plan,
      bindings: stage.bindings ?? [], remaining: this.missing(stage), active: this.active.get(stage.id) ?? 0,
      boundary: stage.boundary, items: stage.items.slice(-100).map(({ file, ...i }) => ({ ...i, hasFile: !!file })) }
  }
  async record(rootId: string, stageId: string, bindings: StageBinding[]) {
    const stage = this.goalStage(rootId, stageId)
    if (!['working', 'continued'].includes(stage.status))
      throw new CanvasError('阶段已交付，不能补写进度', 409, 'CREATIVE_STAGE_AWAITING_USER')
    const next = structuredClone(stage.bindings ?? [])
    for (const input of bindings) {
      const binding = StageBindingSchema.parse(input), target = stage.plan!.deliverables.find((d) => d.id === binding.deliverableId)
      if (!target || binding.itemIds.some((id) => !stage.items.some((i) => i.id === id &&
        (target.kind === 'document' ? !!i.file : !!i.nodeIds.length))))
        throw new CanvasError('进度必须引用本阶段对应类型的真实成果', 409, 'CREATIVE_STAGE_EVIDENCE')
      if (next.some((b) => b.deliverableId !== binding.deliverableId && b.itemIds.some((id) => binding.itemIds.includes(id))))
        throw new CanvasError('同一成果不能重复计入不同交付项目', 409, 'CREATIVE_STAGE_EVIDENCE')
      const existing = next.find((b) => b.deliverableId === binding.deliverableId)
      if (existing) existing.itemIds = [...new Set([...existing.itemIds, ...binding.itemIds])]
      else next.push({ ...binding, itemIds: [...new Set(binding.itemIds)] })
    }
    const nodes = new Set<string>()
    for (const binding of next) {
      const target = stage.plan!.deliverables.find((d) => d.id === binding.deliverableId)!
      if (target.kind !== 'nodes') continue
      const ids = new Set(stage.items.filter((i) => binding.itemIds.includes(i.id)).flatMap((i) => i.nodeIds))
      for (const id of ids) {
        if (nodes.has(id)) throw new CanvasError('同一节点不能重复计入不同交付项目', 409, 'CREATIVE_STAGE_EVIDENCE')
        nodes.add(id)
      }
    }
    stage.bindings = next
    await this.persist()
    return this.progress(rootId, stageId)
  }
  evidence(rootId: string, stageId: string) {
    const stage = this.goalStage(rootId, stageId)
    const ids = new Set(stage.bindings?.flatMap((b) => b.itemIds))
    return structuredClone(stage.items.filter((i) => ids.has(i.id)))
  }
  async close(rootId: string, stageId: string, outcome: StageBoundary['outcome'], reason: string, seq: number) {
    const stage = this.goalStage(rootId, stageId)
    if (!['working', 'continued'].includes(stage.status)) {
      if (stage.boundary?.outcome === outcome && stage.boundary.reason === reason) return this.progress(rootId, stageId)
      throw new CanvasError('阶段已结束，请读取原交付', 409, 'CREATIVE_STAGE_AWAITING_USER')
    }
    if (this.active.get(stageId)) throw new CanvasError('本阶段仍有实际运行任务，不能提前交付', 409, 'CREATIVE_STAGE_WORKING')
    const remaining = this.missing(stage)
    if (outcome === 'completed' && remaining.length)
      throw new CanvasError('阶段必交项目尚未齐全，继续处理缺口', 409, 'CREATIVE_STAGE_INCOMPLETE')
    stage.boundary = StageBoundarySchema.parse({ outcome, reason, remaining, seq })
    stage.status = 'awaiting-user'; stage.finishedSeq = seq; stage.yielded = false
    await this.persist()
    return this.progress(rootId, stageId)
  }
  assertHandoff(rootId: string, nodeIds: string[]) {
    const stage = this.currentLive(rootId)
    if (!stage?.plan) return
    if (this.active.get(stage.id) || this.missing(stage).length)
      throw new CanvasError('本阶段尚未全部准备完成，先补齐再交还生成', 409, 'CREATIVE_STAGE_INCOMPLETE')
    const expected = this.evidence(rootId, stage.id).flatMap((i) => i.nodeIds)
    if (expected.some((id) => !nodeIds.includes(id)))
      throw new CanvasError('生成交接遗漏本阶段已准备节点', 409, 'CREATIVE_STAGE_INCOMPLETE')
  }
  async handoff(rootId: string, nodeIds: string[], seq: number) {
    this.assertHandoff(rootId, nodeIds)
    const stage = this.currentLive(rootId)
    if (!stage) return
    stage.boundary = { outcome: 'needs-user', reason: '本批节点已准备，等待用户检查并点击生成', remaining: [], seq }
    stage.status = 'awaiting-user'; stage.finishedSeq = seq; stage.yielded = false
    await this.persist()
  }
  /** Compatibility only: old calls neither grant authority nor change a reply boundary. */
  async reply(agent: Agent, _stageId: string, _messageId: string, _action: 'continue' | 'revise' | 'stop', _artifactIds: string[]) {
    return this.current(agent.id)
  }
  card(rootId: string, operationId: string, cursor = 0): StageCard {
    const stage = this.state.stages.find((s) => s.rootId === rootId && s.operations.some((o) => o.id === operationId))
    if (!stage) throw new CanvasError('本会话没有该阶段成果', 404, 'CREATIVE_STAGE_NOT_FOUND')
    const items = stage.items.filter((i) => i.operationId === operationId)
    return { stageId: stage.id, rootId, operationId, status: stage.status, title: stage.title,
      items: items.slice(cursor, cursor + 20).map(({ file, ...i }) => ({ ...i, ...(file ? { relativePath: file.relativePath, bytes: file.bytes } : {}) })),
      next: cursor + 20 < items.length ? cursor + 20 : null, total: items.length,
      ...(stage.boundary ? { boundary: stage.boundary } : {}) }
  }
  item(rootId: string, operationId: string, id: string) {
    const stage = this.state.stages.find((s) => s.rootId === rootId && s.operations.some((o) => o.id === operationId))
    const item = stage?.items.find((i) => i.id === id && i.operationId === operationId)
    if (!item) throw new CanvasError('成果不属于当前会话的该批次', 403, 'CREATIVE_STAGE_SCOPE')
    return structuredClone(item)
  }
  persist() {
    const content = JSON.stringify(this.state)
    const work = this.saving.then(async () => {
      const temp = `${this.path}.${randomUUID()}.tmp`
      await writeFile(temp, content, { mode: 0o600 }); await rename(temp, this.path)
    })
    this.saving = work.catch(() => {}); return work
  }
}
