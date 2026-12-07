import { Service, type Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-user-questions'
import { scopeChainOf, scopeOf, type ScopeKey } from '@deepseek-ai/dsh-scope'
import type { ToolRunContext, ToolDefinition } from '@deepseek-ai/dsh-tools'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { version } from '../../../package.json'
import { API_SCHEMAS, API_TOOLS, API_LIMITS, PUBLIC_COMMANDS, PUBLIC_PERMISSIONS, SESSION_STATE_SEMANTICS, OperatorControlSchema, type PublicCommand, type OperatorSession } from '../../shared/canvasApi/contracts'
import { CANVAS_PRESET, INTERNAL_CANVAS_PRESETS, type CanvasControl } from '../../shared/agent'
import { hash } from '../persistence/database'
import { CanvasError } from '../store'
import type { CanvasAgentCoordinator } from '../agent/coordinator'
import { executionResources, resourceFingerprint, type Resources } from '../agent/executionScheduler'
import { prepareCanvasNode, nodeMutation, commitCanvasNode, type NodeCommand } from './kernel'
import { OperatorReceipts, type Receipt } from './receipts'
import { OperatorSnapshots, type SnapshotScope } from './snapshots'
import type { PresenceSchema } from '../../shared/presentation'

declare module '@deepseek-ai/cordis' { interface Context { canvasOperators: CanvasOperators } }
export interface OperatorMount {
  id: string; scope: ScopeKey; catalog: boolean; active: boolean
  tools: Map<string, ToolDefinition>; skill: { name: string; version: string; sha256: string }
}
export interface OperatorActor { agent: Agent; sessionId: string; mount: OperatorMount; presetId: string; callId: ToolRunContext['callId']; signal: AbortSignal }
type Approval = OperatorSession['approvals'][number] & { mountId: string; suspendedTurn?: string }
type OpenedView = { sessionId: string; actor: OperatorActor; canvasId: string | null; selectionId: string; sequence: number;
  expires: number; name?: string; blocked: boolean }
type Work = { actor: OperatorActor; receipt: Receipt; abort: AbortController; done: Promise<void>; finish: () => void;
  phase: 'queued' | 'executing' | 'committing'; control: CanvasControl; approvalVersion: number; fingerprints: Map<string, string>; assetHashes: Map<string, string> }
function fail(code: string, message: string, status = 409): never { throw new CanvasError(message, status, code) }
const terminal = (item: Receipt['items'][number]) => ['committed', 'no-change'].includes(item.status)
const commandId = (input: unknown) => {
  const h = hash(input).slice(0, 32)
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20)}`
}
/** Trusted native adapter identity, finite read grants and exact deterministic canvas work. */
export class CanvasOperators extends Service {
  readonly receipts: OperatorReceipts
  readonly snapshots: OperatorSnapshots
  readonly contractFingerprint = hash({ schemas: Object.fromEntries(Object.entries(API_SCHEMAS).map(([key, value]) => [key, z.toJSONSchema(value)])),
    permissions: PUBLIC_PERMISSIONS, limits: API_LIMITS, sessionStateSemantics: SESSION_STATE_SEMANTICS })
  private mounts = new Map<ScopeKey, OperatorMount>()
  private actors = new Map<string, OperatorActor>()
  private approvals = new Map<string, Map<string, Approval>>()
  private work = new Map<string, Work>()
  private pending = new Map<string, { abort: AbortController; requestId: string }>()
  private turns = new WeakMap<Agent, string>()
  private ownerCalls = new Map<string, { inputHash: string; done: Promise<unknown> }>()
  private openedViews = new Map<string, OpenedView>()
  closed = false
  constructor(ctx: Context, readonly coordinator: CanvasAgentCoordinator) {
    super(ctx, 'canvasOperators')
    this.receipts = new OperatorReceipts(coordinator.canvas)
    this.snapshots = new OperatorSnapshots(coordinator.canvas)
    coordinator.operators = this
    ctx.effect(() => ctx.root.on('agent/disposed', ({ agent }) => { this.invalidate(agent.id) }))
    ctx.effect(() => ctx.root.on('agent-preset/selected', (id) => { this.invalidate(id) }))
    ctx.effect(() => ctx.root.on('agent/status', ({ agent }) => {
      if (agent.status !== 'running') for (const run of this.work.values()) if (run.actor.agent === agent) run.abort.abort()
    }))
  }
  async init() {
    await this.receipts.init()
    for (const control of this.coordinator.ledger.controls()) if (this.receipts.unresolved(control.canvasId)) this.coordinator.holdOutcome(control.canvasId)
  }
  mount(scope: ScopeKey, catalog: boolean, skill: OperatorMount['skill']) {
    if (this.mounts.has(scope)) fail('ACTOR_UNTRUSTED', '同一作用域不能重复挂载画布能力', 403)
    const mount: OperatorMount = { id: randomUUID(), scope, catalog, skill, active: true, tools: new Map() }
    this.mounts.set(scope, mount); return mount
  }
  unmount(mount: OperatorMount) {
    mount.active = false; this.mounts.delete(mount.scope)
    for (const actor of [...this.actors.values()]) if (actor.mount === mount) this.invalidate(actor.sessionId)
  }
  userTurn(agent: Agent, messages: Array<{ id: string; source: { kind: string } }>) {
    const user = [...messages].reverse().find((message) => message.source.kind === 'user')
    if (user) this.turns.set(agent, user.id)
  }
  private turn(agent: Agent) {
    const event = [...agent.session.snapshotEvents()].reverse().find((event) => event.type === 'user/message' && event.data.source.kind === 'user')
    return this.turns.get(agent) ?? (event?.type === 'user/message' ? event.data.id : undefined)
  }
  actor(exec: ToolRunContext, mount: OperatorMount, tool: string): OperatorActor {
    const agent = exec.agent
    if (this.closed || !agent || !mount.active || !scopeChainOf(scopeOf(agent.ctx)).includes(mount.scope) ||
      this.ctx.agents.get(agent.id) !== agent || !this.ctx.agents.roots().includes(agent) ||
      agent.ctx.tools.get(tool, scopeOf(agent.ctx)) !== mount.tools.get(tool))
      fail('ACTOR_UNTRUSTED', '调用者未持有当前局部画布能力', 403)
    const presetId = this.ctx.agentPresets.composedPreset(agent.ctx)
    if (!presetId || presetId === CANVAS_PRESET || INTERNAL_CANVAS_PRESETS.includes(presetId)) fail('ACTOR_UNTRUSTED', '此接口仅供已挂载的客户根预设', 403)
    const previous = this.actors.get(agent.id)
    if (previous && (previous.agent !== agent || previous.mount !== mount || previous.presetId !== presetId)) this.invalidate(agent.id)
    const actor: OperatorActor = { agent, sessionId: agent.id, mount, presetId, callId: exec.callId, signal: exec.signal }
    this.actors.set(agent.id, actor); return actor
  }
  private valid(actor: OperatorActor) {
    if (this.closed || !actor.mount.active || this.actors.get(actor.sessionId)?.agent !== actor.agent ||
      this.actors.get(actor.sessionId)?.mount !== actor.mount ||
      this.ctx.agents.get(actor.agent.id) !== actor.agent ||
      this.ctx.agentPresets.composedPreset(actor.agent.ctx) !== actor.presetId ||
      !scopeChainOf(scopeOf(actor.agent.ctx)).includes(actor.mount.scope)) fail('ACTOR_UNTRUSTED', '画布挂载身份已失效', 403)
  }
  private ownerActor(sessionId: string) {
    const agent = this.ctx.agents.get(sessionId as SessionId)
    const existing = this.actors.get(sessionId)
    if (existing) { this.valid(existing); return existing }
    const mount = scopeChainOf(agent && scopeOf(agent.ctx)).map((scope) => this.mounts.get(scope)).find((mount) => mount?.active)
    if (!agent || !mount || !this.ctx.agents.roots().includes(agent)) return fail('ACTOR_UNTRUSTED', '当前会话尚未挂载画布能力', 403)
    return this.actor({ agent, signal: new AbortController().signal, callId: `owner:${randomUUID()}` } as ToolRunContext, mount, API_TOOLS[0])
  }
  /** Only the authenticated owner UI reports an opened editor; tool inputs never create read grants. */
  async reportOpened(input: z.infer<typeof PresenceSchema>) {
    if (!input.openedCanvas) return
    const previous = this.openedViews.get(input.viewId), opened = input.openedCanvas
    if (previous && opened.sequence <= previous.sequence) return
    if (!previous && this.openedViews.size >= 2048) fail('STATE_FULL', '画布窗口数量已满', 429)
    let actor: OperatorActor
    try { actor = this.ownerActor(input.sessionId) } catch { return }
    const view: OpenedView = { sessionId: input.sessionId, actor, canvasId: input.visible ? opened.canvasId : null,
      selectionId: opened.selectionId, sequence: opened.sequence,
      expires: previous?.canvasId === opened.canvasId && previous.selectionId === opened.selectionId && previous.sessionId === input.sessionId ? previous.expires : 0,
      name: previous?.name,
      blocked: previous?.selectionId === opened.selectionId && previous.sessionId === input.sessionId ? previous.blocked : false }
    this.openedViews.set(input.viewId, view)
    if (!view.canvasId) return
    await this.canvas(view.canvasId)
    const row = (await this.coordinator.canvas.store.catalog()).canvases.find((row) => row.id === view.canvasId)
    if (this.openedViews.get(input.viewId) !== view || !row) return
    this.valid(actor)
    if (!this.effectiveApprovals(actor).some((approval) => approval.canvasId === view.canvasId) &&
      this.effectiveApprovals(actor).length >= API_LIMITS.approvalsPerSession) fail('STATE_FULL', '本会话画布授权数量已满', 429)
    view.name = row.name; view.expires = Date.now() + 5000
  }
  private opened(actor: OperatorActor) {
    return [...this.openedViews.values()].filter((view) => view.sessionId === actor.sessionId && view.actor.agent === actor.agent &&
      view.actor.mount === actor.mount && view.canvasId && view.expires > Date.now()).sort((a, b) => b.expires - a.expires)
  }
  private effectiveApprovals(actor: OperatorActor): Approval[] {
    const approvals = new Map([...this.approvals.get(actor.sessionId)?.values() ?? []]
      .filter((approval) => approval.mountId === actor.mount.id).map((approval) => [approval.canvasId, approval]))
    for (const view of this.opened(actor)) if (!view.blocked && !approvals.has(view.canvasId!))
      approvals.set(view.canvasId!, { canvasId: view.canvasId!, mountId: actor.mount.id, read: 'granted', edit: 'not-granted', authorityVersion: 0 })
    return [...approvals.values()]
  }
  private readAccessId(actor: OperatorActor, canvasId: string) {
    if (this.approvals.get(actor.sessionId)?.get(canvasId)?.mountId === actor.mount.id) return undefined
    return this.opened(actor).find((view) => view.canvasId === canvasId && !view.blocked)?.selectionId
  }
  /** Composer references use the same real mount and read approvals as API inspection. */
  referenceAccess(sessionId: string) {
    const actor = this.ownerActor(sessionId)
    if (!this.ctx.agents.roots().includes(actor.agent) ||
      API_TOOLS.some((tool) => actor.agent.ctx.tools.get(tool, scopeOf(actor.agent.ctx)) !== actor.mount.tools.get(tool)))
      fail('ACTOR_UNTRUSTED', '当前会话画布工具挂载已变化', 403)
    const approvals = this.effectiveApprovals(actor)
      .filter((approval) => approval.mountId === actor.mount.id && approval.read === 'granted')
      .sort((a, b) => a.canvasId.localeCompare(b.canvasId))
    return { agent: actor.agent, readableCanvasIds: approvals.map((approval) => approval.canvasId),
      fingerprint: hash({ mountId: actor.mount.id, presetId: actor.presetId, approvals,
        opened: approvals.map((approval) => this.readAccessId(actor, approval.canvasId)) }) }
  }
  private async canvas(canvasId: string) {
    if (!await this.coordinator.canvas.store.db.get('SELECT id FROM canvases WHERE id=? AND owner_id=? AND deleted_at IS NULL',
      [canvasId, this.coordinator.canvas.store.owner])) fail('REFERENCE_INVALID', '画布不存在或不可访问', 404)
  }
  private approval(actor: OperatorActor, canvasId: string, edit = false) {
    this.valid(actor)
    const approval = this.effectiveApprovals(actor).find((approval) => approval.canvasId === canvasId)
    if (!approval || approval.mountId !== actor.mount.id || approval.read !== 'granted') fail('ACCESS_REQUIRED', '请先申请该画布访问', 403)
    if (edit && approval.edit !== 'granted') fail(approval.edit === 'suspended' ? 'CONTROL_REVOKED' : 'ACCESS_REQUIRED', '画布草稿编辑尚未授权', 403)
    return approval
  }
  private scope(actor: OperatorActor, canvasId: string): SnapshotScope {
    const approval = this.approval(actor, canvasId)
    return { sessionId: actor.sessionId, mountId: actor.mount.id, canvasId, authorityVersion: approval.authorityVersion,
      epoch: this.coordinator.control(canvasId).epoch, ...(this.readAccessId(actor, canvasId) ? { readAccessId: this.readAccessId(actor, canvasId) } : {}) }
  }
  session(sessionId: string): OperatorSession {
    let actor: OperatorActor
    try { actor = this.ownerActor(sessionId) } catch { return { eligible: false, approvals: [], activeOperationCanvasId: null, activeCanvasId: null, activity: { queued: 0, executing: 0, committing: 0, lastRequestId: null } } }
    const runs = [...this.work.values()].filter((run) => run.actor.sessionId === sessionId)
    const activeOperationCanvasId = runs[0]?.control.canvasId ?? null
    return { eligible: true, presetName: actor.presetId,
      openedCanvas: this.opened(actor)[0] ? { canvasId: this.opened(actor)[0].canvasId!, name: this.opened(actor)[0].name! } : null,
      approvals: this.effectiveApprovals(actor)
        .map(({ canvasId, read, edit, authorityVersion }) => ({ canvasId, read, edit, authorityVersion })),
      activeOperationCanvasId, activeCanvasId: activeOperationCanvasId,
      activity: { queued: runs.filter((run) => run.phase === 'queued').length, executing: runs.filter((run) => run.phase === 'executing').length,
        committing: runs.filter((run) => run.phase === 'committing').length, lastRequestId: runs.at(-1)?.receipt.requestId ?? null } }
  }
  isExternal(sessionId: string) {
    const actor = this.actors.get(sessionId)
    if (!actor) return false
    try { this.valid(actor); return true } catch { return false }
  }
  running(sessionId: string) { return [...this.work.values()].some((run) => run.actor.sessionId === sessionId) }
  unresolved(canvasId: string) { return this.receipts.unresolved(canvasId) }
  private approve(actor: OperatorActor, canvasId: string, mode: 'read' | 'edit') {
    this.valid(actor)
    const approvals = this.approvals.get(actor.sessionId) ?? new Map<string, Approval>()
    if (!approvals.has(canvasId) && approvals.size >= API_LIMITS.approvalsPerSession) fail('STATE_FULL', '本会话画布授权数量已满', 429)
    const previous = approvals.get(canvasId)
    const approval: Approval = { canvasId, mountId: actor.mount.id, read: 'granted',
      edit: mode === 'edit' ? 'granted' : previous?.edit ?? 'not-granted', authorityVersion: (previous?.authorityVersion ?? 0) + 1 }
    approvals.set(canvasId, approval); this.approvals.set(actor.sessionId, approvals)
    this.snapshots.clear(actor.sessionId, canvasId)
    return { canvasId, read: approval.read, edit: approval.edit, authorityVersion: approval.authorityVersion }
  }
  /** Called synchronously by the original takeover before any awaited cancellation or SQL drain. */
  suspend(canvasId: string, sessionId?: string | null) {
    for (const [id, approvals] of this.approvals) {
      if (sessionId && sessionId !== id) continue
      const approval = approvals.get(canvasId)
      if (approval && approval.edit === 'granted') {
        approval.edit = 'suspended'; approval.authorityVersion++
        const actor = this.actors.get(id); approval.suspendedTurn = actor && this.turn(actor.agent)
        this.snapshots.clear(id, canvasId)
        this.coordinator.presentation.clearRead(id)
      }
      for (const run of this.work.values()) if (run.actor.sessionId === id && run.control.canvasId === canvasId) run.abort.abort()
      this.pending.get(id)?.abort.abort()
    }
  }
  invalidate(sessionId: string) {
    const actor = this.actors.get(sessionId)
    for (const run of this.work.values()) if (run.actor.sessionId === sessionId) run.abort.abort()
    this.pending.get(sessionId)?.abort.abort()
    this.approvals.delete(sessionId); this.snapshots.clear(sessionId); this.actors.delete(sessionId)
    for (const view of this.openedViews.values()) if (view.sessionId === sessionId) { view.expires = 0; view.blocked = true }
    this.coordinator.presentation.clearRead(sessionId)
    if (actor) for (const control of this.coordinator.ledger.controls()) if (control.sessionId === sessionId && control.mode === 'agent')
      void this.coordinator.takeover(control.canvasId, '画布能力挂载已失效').catch(() => {})
  }
  async owner(input: z.infer<typeof OperatorControlSchema>) {
    const key = `owner:${input.requestId}`, inputHash = hash(input), saved = this.receipts.action(key, inputHash)
    if (saved) return saved.value
    const pending = this.ownerCalls.get(key)
    if (pending) { if (pending.inputHash !== inputHash) fail('REQUEST_REUSED', '请求ID已绑定其他输入'); return pending.done }
    const work = (async () => {
      await this.canvas(input.canvasId)
      const actor = input.sessionId ? this.ownerActor(input.sessionId) : undefined
      let value: unknown
      if (input.action === 'approve') value = await this.coordinator.serial(async () => {
        this.valid(actor!)
        if (this.coordinator.control(input.canvasId).epoch !== input.expectedEpoch || this.coordinator.canvas.store.state(input.canvasId).graphRevision !== input.revision)
          fail('GRAPH_CONFLICT', '请重新载入当前画布后授权')
        if (this.coordinator.isSettling(input.canvasId)) fail('COMMIT_OUTCOME_UNKNOWN', '画布正在结算接管')
        return this.approve(actor!, input.canvasId, input.mode!)
      })
      else if (input.action === 'takeover') {
        if (this.coordinator.control(input.canvasId).epoch !== input.expectedEpoch) fail('CONTROL_REVOKED', '控制版本已变化')
        value = { control: await this.coordinator.takeover(input.canvasId), revision: this.coordinator.canvas.store.state(input.canvasId).graphRevision }
      } else {
        const approval = this.effectiveApprovals(actor!).find((approval) => approval.canvasId === input.canvasId)
        if (!approval || approval.authorityVersion !== input.authorityVersion) fail('CONTROL_REVOKED', '授权版本已变化')
        for (const view of this.openedViews.values()) if (view.sessionId === actor!.sessionId && view.canvasId === input.canvasId) view.blocked = true
        approval.read = 'revoked'; approval.edit = 'revoked'; approval.authorityVersion++
        this.snapshots.clear(actor!.sessionId, input.canvasId)
        this.coordinator.presentation.clearRead(actor!.sessionId)
        for (const run of this.work.values()) if (run.actor.sessionId === actor!.sessionId && run.control.canvasId === input.canvasId) run.abort.abort()
        this.pending.get(actor!.sessionId)?.abort.abort()
        const control = this.coordinator.control(input.canvasId)
        if (control.mode === 'agent' && control.sessionId === actor!.sessionId) await this.coordinator.takeover(input.canvasId, '画布访问已撤销')
        value = this.session(actor!.sessionId)
      }
      this.receipts.remember(key, inputHash, value); await this.receipts.persist(); return value
    })()
    this.ownerCalls.set(key, { inputHash, done: work })
    try { return await work } finally { this.ownerCalls.delete(key) }
  }
  private async access(actor: OperatorActor, input: z.infer<typeof API_SCHEMAS.canvas_api_access>) {
    const key = `access:${this.receipts.key(actor.sessionId, input.requestId)}`, inputHash = hash(input)
    const saved = this.receipts.action(key, inputHash)
    if (saved) return saved.value
    const pending = this.ownerCalls.get(key)
    if (pending) { if (pending.inputHash !== inputHash) fail('REQUEST_REUSED', '请求ID已绑定其他输入'); return pending.done }
    const done = this.requestAccess(actor, input, key, inputHash)
    this.ownerCalls.set(key, { inputHash, done })
    try { return await done } finally { this.ownerCalls.delete(key) }
  }
  private async requestAccess(actor: OperatorActor, input: z.infer<typeof API_SCHEMAS.canvas_api_access>, key: string, inputHash: string) {
    await this.canvas(input.canvasId); this.valid(actor); actor.signal.throwIfAborted()
    const previous = this.effectiveApprovals(actor).find((approval) => approval.canvasId === input.canvasId)
    const openedAccess = this.readAccessId(actor, input.canvasId)
    if (previous?.read === 'granted' && (input.mode === 'read' || previous.edit === 'granted')) {
      const value = this.approveResult(previous)
      this.receipts.remember(key, inputHash, value); await this.receipts.persist(); return value
    }
    if (input.mode === 'edit' && previous?.edit === 'suspended' && previous.suspendedTurn === this.turn(actor.agent))
      fail('CONTROL_REVOKED', '人工接管后需新用户轮次或主动点击交给Agent')
    if (this.pending.has(actor.sessionId)) fail('ACCESS_REQUEST_PENDING', '本会话已有待答画布授权问题')
    const control = this.coordinator.control(input.canvasId), before = previous?.authorityVersion ?? 0, abort = new AbortController()
    const signal = AbortSignal.any([actor.signal, abort.signal, AbortSignal.timeout(300000)])
    this.pending.set(actor.sessionId, { abort, requestId: input.requestId })
    try {
      const row = (await this.coordinator.canvas.store.catalog()).canvases.find((row) => row.id === input.canvasId)!
      const result = await actor.agent.ctx.userQuestions.ask({ agent: actor.agent, signal, wait: { callId: actor.callId },
        questions: [{ id: 'canvas-api-access', header: '画布授权', question: `允许「${actor.presetId}」访问「${row.name}」吗？${input.mode === 'edit' ? '读取画布、创建生成草稿、修改标题/位置与未选模型草稿提示词和引用' : '只读取画布摘要和指定内容'}。仅当前会话有效，可随时接管或撤销。`,
          ...(input.reason ? { detail: input.reason } : {}), multiSelect: false,
          options: [{ label: '允许', description: '仅批准上述画布范围' }, { label: '拒绝', description: '不授予此次画布权限' }] }] })
      signal.throwIfAborted(); this.valid(actor); await this.canvas(input.canvasId); signal.throwIfAborted()
      if (this.coordinator.control(input.canvasId).epoch !== control.epoch || (this.approvals.get(actor.sessionId)?.get(input.canvasId)?.authorityVersion ?? 0) !== before ||
        openedAccess && this.readAccessId(actor, input.canvasId) !== openedAccess)
        fail('CONTROL_REVOKED', '待答期间权限或控制状态已变化')
      const answer = result.answers[0]
      const approved = result.answers.length === 1 && answer.id === 'canvas-api-access' && !answer.custom?.trim() && answer.selected.length === 1 && answer.selected[0] === '允许'
      const value = approved ? this.approve(actor, input.canvasId, input.mode) : { approved: false, code: 'ACCESS_DECLINED' }
      this.receipts.remember(key, inputHash, value); await this.receipts.persist(); return value
    } catch (error) {
      if (signal.aborted) { const value = { approved: false, code: abort.signal.aborted ? 'CONTROL_REVOKED' : 'ACCESS_REQUEST_EXPIRED' };
        this.receipts.remember(key, inputHash, value); await this.receipts.persist(); return value }
      throw error
    } finally { if (this.pending.get(actor.sessionId)?.abort === abort) this.pending.delete(actor.sessionId) }
  }
  private approveResult({ canvasId, read, edit, authorityVersion }: Approval) { return { canvasId, read, edit, authorityVersion } }
  private async preflight(actor: OperatorActor, input: z.infer<typeof API_SCHEMAS.canvas_api_execute>) {
    this.valid(actor); actor.signal.throwIfAborted(); this.approval(actor, input.canvasId, true); await this.canvas(input.canvasId)
    const snapshot = this.snapshots.get(input.snapshotId, this.scope(actor, input.canvasId))
    if (snapshot.revision !== input.baseRevision || snapshot.epoch !== input.expectedEpoch) fail('GRAPH_CONFLICT', '读取版本与执行版本不一致')
    if (this.coordinator.isSettling(input.canvasId)) fail('COMMIT_OUTCOME_UNKNOWN', '画布正在结算接管')
    const state = structuredClone(this.coordinator.canvas.store.state(input.canvasId)), ids = new Set<string>()
    for (const [index, command] of input.commands.entries()) {
      try {
        const args = command.input
        if (ids.has(args.operationId) || this.receipts.usedOperation(args.operationId) || state.graph.edges.some((edge) => edge.id === args.operationId) ||
          state.assets.some((asset) => asset.id === args.operationId) || state.tasks.some((task) => task.id === args.operationId) ||
          await this.coordinator.canvas.store.db.get('SELECT mutation_id FROM canvas_mutations WHERE mutation_id=?', [args.operationId]))
          fail('REQUEST_REUSED', 'operationId已使用')
        if (command.tool === 'canvas_create_node' && state.graph.nodes.some((node) => node.id === args.operationId)) fail('REQUEST_REUSED', '节点ID已使用')
        if (command.tool === 'canvas_update_node') {
          const node = state.graph.nodes.find((node) => node.id === command.input.nodeId)
          if (!node || (!snapshot.nodes.has(node.id) && !ids.has(node.id))) fail('REFERENCE_INVALID', '修改目标未在快照中完整读取')
          if (command.input.patch.prompt !== undefined && !ids.has(node.id) && !snapshot.promptRead.has(node.id)) fail('REFERENCE_INVALID', '需完整读取原提示词正文')
          if ((command.input.patch.prompt !== undefined || command.input.references !== undefined) &&
            (node.modelId || (node.params && node.kind !== 'tts-generation') || !['image-generation', 'video-generation', 'tts-generation'].includes(node.kind) ||
              this.coordinator.scenes.hasIntent(input.canvasId, node.id) || state.tasks.some((task) => task.nodeId === node.id) ||
              node.kind === 'tts-generation' && !!(node.params as { reference_text?: string; reference_id?: string } | null)?.reference_text ||
              node.kind === 'tts-generation' && !!(node.params as { reference_id?: string } | null)?.reference_id))
            fail('COMMAND_NOT_SUPPORTED', '正式节点只允许标题和位置编辑', 403)
        }
        for (const ref of args.references ?? []) {
          if (!snapshot.nodes.has(ref.source) || !snapshot.assets.has(ref.assetId)) fail('REFERENCE_INVALID', '参考节点和素材必须在同一快照中读取')
          const locator = await this.coordinator.canvas.store.locator(input.canvasId, ref.assetId)
          if (snapshot.assetHashes.get(ref.assetId) !== locator.sha256 || !await this.coordinator.canvas.store.publishedAsset(input.canvasId, ref.assetId))
            fail('REFERENCE_INVALID', '参考文件已变化或不可用')
        }
        const native = { ...command, input: { ...args, revision: input.baseRevision } } as NodeCommand
        if (native.input.references?.length && (native.tool === 'canvas_create_node' ? native.input.kind : state.graph.nodes.find((node) => node.id === native.input.nodeId)?.kind) === 'tts-generation')
          fail('COMMAND_NOT_SUPPORTED', '语音参考与原文准备尚未对外开放', 403)
        const position = command.tool === 'canvas_create_node' ? command.input.position ?? (await this.coordinator.presentation.position(
          this.coordinator.control(input.canvasId), state.graph, command.input.kind, { group: command.input.kind === 'video-generation' ? 'shots' : command.input.kind === 'tts-generation' ? 'audio' : 'assets' }, actor.signal, false)).position : undefined
        const edit = prepareCanvasNode(state, native, this.coordinator.canvas.store.listModels(), (ref) => commandId({ operationId: args.operationId, reference: ref }), position)
        state.graph.nodes = state.graph.nodes.filter((node) => node.id !== edit.node.id).concat(edit.node); state.graph.edges.push(...edit.edges)
        ids.add(args.operationId)
      } catch (error) { if (error instanceof CanvasError) Object.assign(error, { commandIndex: index }); throw error }
    }
    this.snapshots.get(input.snapshotId, this.scope(actor, input.canvasId)); actor.signal.throwIfAborted()
    const original = this.coordinator.canvas.store.state(input.canvasId)
    for (const [key, fingerprint] of snapshot.fingerprints) if (resourceFingerprint(key, original.graph, original.assets) !== fingerprint)
      fail('RESOURCE_CONFLICT', '已读取节点或素材发生变化')
    return snapshot
  }
  private page(receipt: Receipt, cursor?: string, limit = 50) {
    const offset = cursor ? this.receiptPages.get(cursor) : undefined
    if (cursor && (!offset || offset.key !== this.receipts.key(receipt.sessionId, receipt.requestId))) fail('SNAPSHOT_EXPIRED', '回执游标已失效')
    const start = offset?.offset ?? 0, items = []
    for (const raw of receipt.items.slice(start, start + limit)) {
      const { mutationHash, actualRevision, ...item } = raw
      if (Buffer.byteLength(JSON.stringify([...items, item])) > 6500) break
      items.push(item)
    }
    let next: string | null = null
    if (start + items.length < receipt.items.length) {
      next = randomUUID(); this.receiptPages.set(next, { key: this.receipts.key(receipt.sessionId, receipt.requestId), offset: start + items.length })
      if (this.receiptPages.size > 4096) this.receiptPages.delete(this.receiptPages.keys().next().value!)
    }
    const { commands, sessionId, ...metadata } = receipt
    return { ...metadata, items, total: receipt.items.length, next }
  }
  private receiptPages = new Map<string, { key: string; offset: number }>()
  private async once(key: string, inputHash: string, operation: () => Promise<unknown>) {
    const saved = this.receipts.action(key, inputHash)
    if (saved) return saved.value
    const previous = this.ownerCalls.get(key)
    if (previous) { if (previous.inputHash !== inputHash) fail('REQUEST_REUSED', '请求ID已绑定其他输入'); return previous.done }
    const done = (async () => {
      const value = await operation()
      this.receipts.remember(key, inputHash, value); await this.receipts.persist(); return value
    })()
    this.ownerCalls.set(key, { inputHash, done })
    try { return await done } finally { this.ownerCalls.delete(key) }
  }
  private async execute(actor: OperatorActor, input: z.infer<typeof API_SCHEMAS.canvas_api_execute>) {
    const { action, ...intent } = input, inputHash = hash({ apiVersion: '1.0', ...intent }), key = this.receipts.key(actor.sessionId, input.requestId)
    if (action === 'commit') {
      const saved = this.receipts.get(actor.sessionId, input.requestId)
      if (saved) {
        if (saved.inputHash !== inputHash) fail('REQUEST_REUSED', '请求ID已绑定其他输入')
        await this.work.get(key)?.done; return this.page(saved)
      }
    }
    await this.preflight(actor, input)
    if (action === 'preflight') return { notStarted: true, valid: true, commands: input.commands.length }
    if ([...this.work.values()].some((run) => run.actor.sessionId === actor.sessionId && run.control.canvasId !== input.canvasId))
      fail('CANVAS_BUSY', '旧画布工作尚未结算，请先查询或取消原请求')
    if ([...this.work.values()].filter((run) => run.actor.sessionId === actor.sessionId).length >= 16) fail('LIMIT_EXCEEDED', '本会话画布排队额度已满', 429)
    let run!: Work
    await this.coordinator.serial(async () => {
      const saved = this.receipts.get(actor.sessionId, input.requestId)
      if (saved) { if (saved.inputHash !== inputHash) fail('REQUEST_REUSED', '请求ID已绑定其他输入'); return }
      const snapshot = await this.preflight(actor, input)
      const old = this.coordinator.control(input.canvasId)
      if (old.mode === 'agent' && old.sessionId !== actor.sessionId) fail('CANVAS_BUSY', '画布正由另一会话操作')
      const control: CanvasControl = old.mode === 'agent' ? old : { ...old, mode: 'agent', sessionId: actor.sessionId, epoch: old.epoch + 1, updatedAt: Date.now() }
      const receipt: Receipt = { requestId: input.requestId, sessionId: actor.sessionId, canvasId: input.canvasId, inputHash,
        status: 'queued', completed: false, admittedEpoch: control.epoch, baseRevision: input.baseRevision, finalRevision: null,
        commands: structuredClone(input.commands), items: input.commands.map((command) => ({ operationId: command.input.operationId, tool: command.tool,
          status: 'queued', nodeIds: [command.tool === 'canvas_create_node' ? command.input.operationId : command.input.nodeId], assetIds: [] })),
        presentation: { status: 'deferred' } }
      const abort = new AbortController()
      const resources = executionResources(this.nativeCommands(input.commands, input.baseRevision), this.coordinator.canvas.store.state(input.canvasId).graph)
      const state = this.coordinator.canvas.store.state(input.canvasId)
      let finish!: () => void
      const done = new Promise<void>((resolve) => { finish = resolve })
      run = { actor, receipt, control, abort, phase: 'queued', done, finish,
        approvalVersion: this.approval(actor, input.canvasId, true).authorityVersion, assetHashes: new Map(snapshot.assetHashes),
        fingerprints: new Map([...new Set([...resources.read, ...resources.write])].map((key) => [key, resourceFingerprint(key, state.graph, state.assets)])) }
      this.receipts.add(receipt); this.work.set(key, run); this.coordinator.ledger.setControl(control)
      try {
        await this.receipts.persist(); actor.signal.throwIfAborted()
        if (this.approval(actor, input.canvasId, true).authorityVersion !== run.approvalVersion) fail('CONTROL_REVOKED', '接纳期间授权已变化')
        if (this.coordinator.control(input.canvasId).epoch !== control.epoch) fail('CONTROL_REVOKED', '接纳期间控制已变化')
        await this.coordinator.ledger.persist()
      } catch (error) {
        abort.abort(); receipt.items.forEach((item) => { item.status = 'cancelled' }); this.receipts.settle(receipt)
        this.work.delete(key)
        if (this.coordinator.control(input.canvasId).epoch === control.epoch) this.coordinator.ledger.setControl({ ...control, mode: 'manual', epoch: control.epoch + 1, updatedAt: Date.now() })
        receipt.items.forEach((item) => { item.code = error instanceof CanvasError ? error.code : 'RECEIPT_SAVE_FAILED' })
        await this.receipts.persist().catch(() => { this.receipts.disabled = true })
        await this.coordinator.ledger.persist().catch(() => {})
        run.finish(); this.coordinator.presentation.changed()
      }
      this.coordinator.presentation.changed()
    })
    if (!run) { await this.work.get(key)?.done; return this.page(this.receipts.get(actor.sessionId, input.requestId)!) }
    if (!this.work.has(key)) return this.page(run.receipt)
    const signal = AbortSignal.any([actor.signal, run.abort.signal])
    const guard = () => {
      signal.throwIfAborted(); this.valid(actor)
      if (this.approval(actor, input.canvasId, true).authorityVersion !== run.approvalVersion || this.coordinator.control(input.canvasId).epoch !== run.control.epoch ||
        this.coordinator.control(input.canvasId).mode !== 'agent' || this.coordinator.isSettling(input.canvasId)) fail('CONTROL_REVOKED', '本批画布写授权已撤销')
      const state = this.coordinator.canvas.store.state(input.canvasId)
      for (const [key, value] of run.fingerprints) if (resourceFingerprint(key, state.graph, state.assets) !== value) fail('RESOURCE_CONFLICT', '本批相关节点或素材已变化')
    }
    await this.run(run, input.executionMode, guard, signal)
    return this.page(run.receipt)
  }
  private nativeCommands(commands: PublicCommand[], revision: number) {
    return commands.map((command) => ({ ...command, input: { ...command.input, revision } } as NodeCommand))
  }
  private async checkFiles(run: Work) {
    for (const [id, sha256] of run.assetHashes) {
      const locator = await this.coordinator.canvas.store.locator(run.control.canvasId, id)
      if (locator.sha256 !== sha256 || !await this.coordinator.canvas.store.publishedAsset(run.control.canvasId, id))
        fail('RESOURCE_CONFLICT', '已授权参考原文件发生变化')
    }
  }
  private async run(run: Work, mode: 'auto' | 'serial', guard: () => void, signal: AbortSignal) {
    const { receipt, actor, control } = run, key = this.receipts.key(actor.sessionId, receipt.requestId)
    try {
      guard()
      // Open intent makes the actual admitted work discoverable before the first write.
      await this.coordinator.presentation.publish(control, `${receipt.requestId}:start`, 'open', receipt.baseRevision, []).catch(() => { receipt.presentation.status = 'failed' })
      const independent = mode === 'auto' && receipt.commands.every((command) => command.tool === 'canvas_create_node')
      const count = independent ? Math.min(this.coordinator.executionScheduler.capacity, receipt.commands.length) : 1
      const workers = Array.from({ length: count }, (_, index) => receipt.commands.map((command, at) => ({ command, at })).filter((_, at) => at % count === index))
      // Workers share the native scheduler's slots and the original graph transaction queue.
      await Promise.all(workers.map(async (commands, index) => {
        const runtimeId = `${key}:${index}`, resources = executionResources(this.nativeCommands(commands.map((entry) => entry.command), receipt.baseRevision),
          this.coordinator.canvas.store.state(control.canvasId).graph)
        let release: (() => void) | undefined
        try {
          release = await this.coordinator.executionScheduler.acquire(control.canvasId, resources, signal, guard)
          guard(); run.phase = 'executing'; receipt.status = 'running'; await this.receipts.persist(); guard()
          this.coordinator.presentation.startHost(runtimeId, control, receipt.requestId, actor.sessionId)
          for (const { command, at } of commands) await this.commit(run, command, at, runtimeId, resources, guard, signal)
        } catch (error) {
          for (const { at } of commands) if (['queued', 'running'].includes(receipt.items[at].status)) {
            receipt.items[at].status = signal.aborted ? 'cancelled' : 'failed'
            receipt.items[at].code = signal.aborted ? 'CONTROL_REVOKED' : error instanceof CanvasError ? error.code : 'EXECUTION_FAILED'
          }
        } finally { release?.(); this.coordinator.presentation.endHost(runtimeId) }
      }))
      const committed = receipt.items.filter(terminal)
      if (committed.length && !signal.aborted && this.coordinator.control(control.canvasId).epoch === control.epoch) {
        try {
          const intent = await this.coordinator.presentation.publish(control, `${receipt.requestId}:result`, receipt.commands.every((command) => command.tool === 'canvas_create_node') ? 'create' : 'update',
            this.coordinator.canvas.store.state(control.canvasId).graphRevision, [...new Set(committed.flatMap((item) => item.nodeIds))])
          receipt.presentation.status = (await this.coordinator.presentation.wait(intent, signal)).status
        } catch { receipt.presentation.status = signal.aborted ? 'paused' : 'failed' }
      }
    } catch (error) {
      for (const item of receipt.items) if (item.status === 'queued' || item.status === 'running') {
        item.status = signal.aborted ? 'cancelled' : 'failed'; item.code = signal.aborted ? 'CONTROL_REVOKED' : error instanceof CanvasError ? error.code : 'EXECUTION_FAILED'
      }
    } finally {
      this.receipts.settle(receipt)
      if (receipt.status === 'unknown') this.coordinator.holdOutcome(control.canvasId)
      await this.receipts.persist().catch(() => { this.receipts.disabled = true; this.coordinator.holdOutcome(control.canvasId) })
      this.work.delete(key)
      try {
        await this.coordinator.serial(async () => {
          const current = this.coordinator.control(control.canvasId)
          if (current.epoch === control.epoch && current.mode === 'agent' && !this.running(actor.sessionId) && !this.coordinator.isSettling(control.canvasId)) {
            this.coordinator.ledger.setControl({ ...current, mode: 'manual', epoch: current.epoch + 1, updatedAt: Date.now(), reason: '外部画布操作已结算' })
            await this.coordinator.ledger.persist()
          }
          this.coordinator.presentation.changed()
        })
      } catch { this.coordinator.holdOutcome(control.canvasId) }
      finally { run.finish() }
    }
  }
  private async commit(run: Work, command: PublicCommand, index: number, runtimeId: string, resources: Resources, guard: () => void, signal: AbortSignal) {
    const { receipt, control } = run
    await this.coordinator.serial(async () => {
          guard()
          await this.checkFiles(run); guard()
          const state = this.coordinator.canvas.store.state(control.canvasId), native = { ...command, input: { ...command.input, revision: state.graphRevision } } as NodeCommand
          const position = command.tool === 'canvas_create_node' ? command.input.position ?? (await this.coordinator.presentation.position(
            control, state.graph, command.input.kind, { group: command.input.kind === 'video-generation' ? 'shots' : command.input.kind === 'tts-generation' ? 'audio' : 'assets' }, signal, false)).position : undefined
          guard()
          const edit = prepareCanvasNode(state, native, this.coordinator.canvas.store.listModels(), (ref) => commandId({ operationId: command.input.operationId, reference: ref }), position)
          const mutation = nodeMutation(command.input.operationId, state.graphRevision, edit), item = receipt.items[index]
          item.status = 'running'; item.actualRevision = state.graphRevision; item.mutationHash = hash(mutation)
          await this.receipts.persist(); guard()
          this.coordinator.presentation.hostOperation(runtimeId, { operationId: item.operationId, action: command.tool === 'canvas_create_node' ? 'create' : 'update', phase: 'started',
            point: { x: edit.node.position.x + 36, y: edit.node.position.y + 28 }, text: command.tool === 'canvas_update_node' && (command.input.patch.prompt !== undefined || command.input.patch.title !== undefined),
            nodeIds: [edit.node.id], graphRevision: state.graphRevision })
          try {
            const saved = await commitCanvasNode(this.coordinator.canvas, control.canvasId, mutation, () => { guard(); run.phase = 'committing' })
            item.status = saved.mutation.hasChanges ? 'committed' : 'no-change'; item.mutationId = item.operationId; item.committedRevision = saved.graphRevision
            for (const key of resources.write) run.fingerprints.set(key, resourceFingerprint(key, saved.graph, saved.assets))
            run.phase = 'executing'
            this.coordinator.presentation.hostOperation(runtimeId, { operationId: item.operationId, action: command.tool === 'canvas_create_node' ? 'create' : 'update', phase: 'committed',
              point: { x: edit.node.position.x + 36, y: edit.node.position.y + 28 }, text: false, nodeIds: [edit.node.id], graphRevision: saved.graphRevision })
            await this.receipts.persist()
          } catch (error) {
            if (terminal(item)) throw error
            let row
            try { row = await this.coordinator.canvas.store.db.get('SELECT request_hash,committed_revision,has_changes FROM canvas_mutations WHERE canvas_id=? AND mutation_id=?', [control.canvasId, item.operationId]) }
            catch { item.status = 'unknown'; item.code = 'COMMIT_OUTCOME_UNKNOWN'; this.coordinator.holdOutcome(control.canvasId); throw error }
            if (row?.request_hash === item.mutationHash) {
              item.status = row.has_changes ? 'committed' : 'no-change'; item.mutationId = item.operationId; item.committedRevision = row.committed_revision
              try {
                const state = await this.coordinator.canvas.store.reloadCommitted(control.canvasId)
                for (const key of resources.write) run.fingerprints.set(key, resourceFingerprint(key, state.graph, state.assets))
              } catch { this.coordinator.holdOutcome(control.canvasId) }
            }
            else { item.status = row ? 'unknown' : signal.aborted ? 'cancelled' : 'failed'; item.code = row ? 'RECEIPT_MISMATCH' : error instanceof CanvasError ? error.code : 'EXECUTION_FAILED' }
            if (item.status === 'unknown') this.coordinator.holdOutcome(control.canvasId)
            throw error
          }
    })
  }
  async call(actor: OperatorActor, tool: keyof typeof API_SCHEMAS, raw: unknown) {
    this.valid(actor)
    if (tool !== 'canvas_api_operation') this.receipts.check()
    if (Buffer.byteLength(JSON.stringify(raw)) > API_LIMITS.maxRequestBytes) fail('LIMIT_EXCEEDED', '请求正文超过限制', 413)
    const args = API_SCHEMAS[tool].parse(raw)
    let value: unknown
    switch (tool) {
      case 'canvas_api_capabilities': {
        const approvals = this.session(actor.sessionId).approvals.filter((item) => item.read === 'granted')
        const effective = new Set<string>(['capability.read', 'session.read', 'receipt.read'])
        if (approvals.length) { effective.add('canvas.read'); effective.add('canvas.present') }
        if (approvals.some((item) => item.edit === 'granted')) for (const permission of PUBLIC_PERMISSIONS) effective.add(permission)
        const catalog = actor.mount.catalog ? ['catalog.read'] : []
        value = { pluginVersion: version, contractFingerprint: this.contractFingerprint, supportedCommands: Object.keys(PUBLIC_COMMANDS),
          visiblePermissions: [...PUBLIC_PERMISSIONS, ...catalog],
          effectivePermissions: [...PUBLIC_PERMISSIONS.filter((permission) => effective.has(permission)), ...catalog],
          sessionStateSemantics: SESSION_STATE_SEMANTICS, limits: API_LIMITS, skill: actor.mount.skill }; break
      }
      case 'canvas_api_session': value = { ...this.session(actor.sessionId), control: this.coordinator.ledger.controls().find((control) => control.sessionId === actor.sessionId && control.mode === 'agent') ?? null }; break
      case 'canvas_api_catalog':
        if (!actor.mount.catalog) fail('CAPABILITY_DISABLED', '当前挂载未开放目录读取', 403)
        value = await this.snapshots.catalog(actor.sessionId, actor.mount.id, args as z.infer<typeof API_SCHEMAS.canvas_api_catalog>); break
      case 'canvas_api_access': value = await this.access(actor, args as z.infer<typeof API_SCHEMAS.canvas_api_access>); break
      case 'canvas_api_inspect': { const input = args as z.infer<typeof API_SCHEMAS.canvas_api_inspect>; const scope = this.scope(actor, input.canvasId);
        await this.canvas(input.canvasId);
        value = await this.snapshots.inspect(scope, input);
        if (hash(scope) !== hash(this.scope(actor, input.canvasId))) fail('SNAPSHOT_EXPIRED', '读取期间画布权限已变化');
        break }
      case 'canvas_api_execute': value = await this.execute(actor, args as z.infer<typeof API_SCHEMAS.canvas_api_execute>); break
      case 'canvas_api_operation': {
        const input = args as z.infer<typeof API_SCHEMAS.canvas_api_operation>, receipt = this.receipts.get(actor.sessionId, input.requestId)
        if (!receipt) fail('OPERATION_NOT_FOUND', '该会话没有接受此执行请求', 404)
        const work = this.work.get(this.receipts.key(actor.sessionId, input.requestId))
        if (input.action === 'cancel' && work) { work.abort.abort(); await work.done }
        if (!work && !this.receipts.disabled && (receipt.status === 'unknown' || this.coordinator.isSettling(receipt.canvasId))) {
          if (receipt.status === 'unknown') await this.receipts.reconcile(receipt)
          await this.coordinator.canvas.store.reloadCommitted(receipt.canvasId); await this.receipts.persist()
          if (!this.receipts.unresolved(receipt.canvasId)) this.coordinator.clearOutcome(receipt.canvasId)
        }
        value = this.page(receipt, input.cursor, input.limit); break
      }
      case 'canvas_api_release': {
        const input = args as z.infer<typeof API_SCHEMAS.canvas_api_release>, key = `release:${this.receipts.key(actor.sessionId, input.requestId)}`, saved = this.receipts.action(key, hash(input))
        if (saved) { value = saved.value; break }
        value = await this.once(key, hash(input), () => this.coordinator.serial(async () => {
          this.valid(actor); actor.signal.throwIfAborted()
          const control = this.coordinator.control(input.canvasId)
          if (control.sessionId !== actor.sessionId || control.epoch !== input.expectedEpoch || this.running(actor.sessionId)) fail('CONTROL_REVOKED', '不能交还其他会话或仍有工作的画布')
          const next: CanvasControl = { ...control, mode: 'manual', epoch: control.epoch + 1, updatedAt: Date.now(), reason: '外部Agent正常交还' }
          this.coordinator.ledger.setControl(next); await this.coordinator.ledger.persist(); this.coordinator.presentation.changed(); return next
        }))
        break
      }
      case 'canvas_api_open': {
        const input = args as z.infer<typeof API_SCHEMAS.canvas_api_open>, key = `open:${this.receipts.key(actor.sessionId, input.requestId)}`, saved = this.receipts.action(key, hash(input))
        if (saved) { value = saved.value; break }
        value = await this.once(key, hash(input), async () => {
          this.approval(actor, input.canvasId); await this.canvas(input.canvasId); actor.signal.throwIfAborted(); this.approval(actor, input.canvasId)
          if ([...this.work.values()].some((run) => run.actor.sessionId === actor.sessionId && run.control.canvasId !== input.canvasId))
            fail('CANVAS_BUSY', '旧画布工作尚未结算，请先查询或取消原请求')
          this.coordinator.presentation.navigateRead(actor.sessionId, input.canvasId, input.requestId)
          return { canvasId: input.canvasId, presentation: { status: 'deferred' } }
        })
        break
      }
    }
    return { ok: true, apiVersion: '1.0', data: value }
  }
  async close() {
    this.closed = true
    for (const run of this.work.values()) run.abort.abort()
    for (const pending of this.pending.values()) pending.abort.abort()
    await Promise.all([...this.work.values()].map((run) => run.done))
    await Promise.allSettled([...this.ownerCalls.values()].map((call) => call.done))
    for (const id of [...this.actors.keys()]) this.invalidate(id)
    await this.receipts.persist().catch(() => {})
  }
}
export function apiFailure(error: unknown) {
  const code = error instanceof CanvasError ? error.code : error instanceof z.ZodError ? 'INPUT_INVALID' : 'EXECUTION_FAILED'
  const nextAction = code === 'ACCESS_REQUIRED' ? 'request-access' : ['SNAPSHOT_STALE', 'SNAPSHOT_EXPIRED', 'RESOURCE_CONFLICT', 'GRAPH_CONFLICT', 'CATALOG_CHANGED'].includes(code) ? 'inspect'
    : ['REQUEST_REUSED', 'COMMIT_OUTCOME_UNKNOWN'].includes(code) ? 'query-original' : ['INPUT_INVALID', 'REFERENCE_INVALID', 'LIMIT_EXCEEDED', 'OPERATION_NOT_FOUND'].includes(code) ? 'correct-input' : 'stop'
  return { ok: false, apiVersion: '1.0', error: { code, message: code === 'INPUT_INVALID' ? '参数字段或组合不合法' : error instanceof CanvasError ? error.message : '画布操作未完成，请核对原回执',
    phase: 'admission', nextAction, notStarted: true, ...('commandIndex' in Object(error) ? { commandIndex: (error as { commandIndex: number }).commandIndex } : {}) } }
}
