import { readFile, writeFile, rename } from 'node:fs/promises'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { PresentationIntentSchema, type PresentationIntent, type PresentationAck, type ViewReport, type PresentationResult, type AutoPlacement, type CursorActivity, type HostCursorActivity } from '../../shared/presentation'
import { initialNodeSize, placeAgentNode } from '../../shared/agentLayout'
import type { CanvasControl } from '../../shared/agent'
import type { CanvasNode, CanvasGraph } from '../../shared/contracts'
import { CanvasError } from '../store'

const FileSchema = z.object({ version: z.literal(1), canvases: z.record(z.string(), z.object({
  intent: PresentationIntentSchema, origin: z.object({ x: z.number().finite(), y: z.number().finite() }).optional(),
})) })
/** Independent sidecar: rendering metadata never becomes CanvasGraph or a task identity. */
export class AgentPresentation {
  closed = false
  private data: z.infer<typeof FileSchema> = { version: 1, canvases: {} }
  private saving: Promise<void> = Promise.resolve()
  private views = new Map<string, ViewReport & { receivedAt: number }>()
  private presence = new Map<string, { sessionId: string; visible: boolean; receivedAt: number }>()
  private acks = new Map<string, PresentationAck>()
  private listeners = new Set<() => void>()
  private readonly path: string
  private readonly cursorStream = randomUUID()
  private cursorSequence = 0
  private executors = new Map<string, { control: CanvasControl; taskId: string; activity?: CursorActivity }>()
  private cursorEvents: CursorActivity[] = []
  private focusChild = new Map<string, string>()
  private hosts = new Map<string, { control: CanvasControl; requestId: string; actorId: string; activity?: HostCursorActivity }>()
  private hostEvents: HostCursorActivity[] = []
  private hostSequence = 0
  private navigation = new Map<string, { id: string; sessionId: string; canvasId: string }>()
  constructor(dataDir: string, private control: (canvasId: string) => CanvasControl,
    private running: (sessionId: string) => boolean = () => true,
    private external: (sessionId: string) => boolean = () => false) { this.path = join(dataDir, 'agent-presentation.json') }
  async init() {
    try { this.data = FileSchema.parse(JSON.parse(await readFile(this.path, 'utf8'))) }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new CanvasError('画布呈现记录无法读取', 503, 'PRESENTATION_INVALID') }
  }
  private valid(value: { canvasId: string; sessionId: string; epoch: number }) {
    const control = this.control(value.canvasId)
    return control.mode === 'agent' && control.sessionId === value.sessionId && control.epoch === value.epoch
  }
  state(sessionId: string) {
    const intent = Object.values(this.data.canvases).map((entry) => entry.intent)
      .filter((entry) => entry.sessionId === sessionId && this.valid(entry)).sort((a, b) => b.createdAt - a.createdAt)[0]
    const active = [...this.executors.values()].flatMap((entry) => entry.activity && this.valid(entry.activity) && entry.control.sessionId === sessionId ? [entry.activity] : [])
    return { ...(intent ? { intent, running: this.running(sessionId) } : { intent: null }),
      ...(this.external(sessionId) ? { driver: 'host-operation' as const,
        hostCursors: { streamId: this.cursorStream, sequence: this.hostSequence, floor: this.hostEvents[0]?.sequence ?? this.hostSequence + 1,
          active: [...this.hosts.values()].flatMap((entry) => entry.activity && entry.control.sessionId === sessionId && this.valid(entry.activity) ? [entry.activity] : []),
          events: this.hostEvents.filter((event) => event.sessionId === sessionId && this.valid(event)) },
        ...(this.navigation.has(sessionId) ? { navigation: this.navigation.get(sessionId) } : {}) } : {}),
      cursors: { streamId: this.cursorStream, sequence: this.cursorSequence, floor: this.cursorEvents[0]?.sequence ?? this.cursorSequence + 1, active,
        events: this.cursorEvents.filter((event) => event.sessionId === sessionId && this.valid(event)) } }
  }
  navigateRead(sessionId: string, canvasId: string, requestId: string) {
    this.navigation.set(sessionId, { id: requestId, sessionId, canvasId }); this.changed()
  }
  clearRead(sessionId: string) { this.navigation.delete(sessionId); this.changed() }
  startHost(runtimeExecutorId: string, control: CanvasControl, requestId: string, actorId: string) {
    this.hosts.set(runtimeExecutorId, { control: structuredClone(control), requestId, actorId })
  }
  hostOperation(runtimeExecutorId: string, activity: Omit<HostCursorActivity, 'actorKind' | 'runtimeExecutorId' | 'actorId' | 'requestId' | 'sessionId' | 'canvasId' | 'epoch' | 'sequence'>) {
    const host = this.hosts.get(runtimeExecutorId)
    if (!host?.control.sessionId || !this.valid({ ...host.control, sessionId: host.control.sessionId })) return
    const event: HostCursorActivity = { ...activity, actorKind: 'host-operation', runtimeExecutorId, actorId: host.actorId, requestId: host.requestId,
      sessionId: host.control.sessionId, canvasId: host.control.canvasId, epoch: host.control.epoch, sequence: ++this.hostSequence }
    host.activity = event; this.hostEvents.push(event); this.hostEvents = this.hostEvents.slice(-128); this.changed()
  }
  endHost(runtimeExecutorId: string) {
    const host = this.hosts.get(runtimeExecutorId)
    if (host?.activity) this.hostOperation(runtimeExecutorId, { ...host.activity, phase: 'ended' })
    this.hosts.delete(runtimeExecutorId); this.changed()
  }
  startExecutor(childId: string, control: CanvasControl, taskId: string) {
    if (!this.executors.has(childId)) this.executors.set(childId, { control: structuredClone(control), taskId })
  }
  operation(childId: string, activity: Omit<CursorActivity, 'childId' | 'taskId' | 'role' | 'sessionId' | 'canvasId' | 'epoch' | 'sequence'>) {
    const executor = this.executors.get(childId)
    if (!executor?.control.sessionId || !this.valid({ ...executor.control, sessionId: executor.control.sessionId })) return
    const event: CursorActivity = { ...activity, childId, taskId: executor.taskId, role: 'executor',
      sessionId: executor.control.sessionId, canvasId: executor.control.canvasId, epoch: executor.control.epoch, sequence: ++this.cursorSequence }
    executor.activity = event
    this.cursorEvents.push(event); this.cursorEvents = this.cursorEvents.slice(-128)
    if (!this.focusChild.has(event.canvasId)) this.focusChild.set(event.canvasId, childId)
    this.changed()
  }
  followsExecutor(canvasId: string, childId: string) { return !this.focusChild.has(canvasId) || this.focusChild.get(canvasId) === childId }
  endExecutor(childId: string) {
    const executor = this.executors.get(childId)
    if (executor?.activity) this.operation(childId, { ...executor.activity, phase: 'ended' })
    this.executors.delete(childId)
    if (executor && this.focusChild.get(executor.control.canvasId) === childId) {
      this.focusChild.delete(executor.control.canvasId)
      const next = [...this.executors].find(([, entry]) => entry.activity && entry.control.canvasId === executor.control.canvasId && this.valid(entry.activity))
      if (next) this.focusChild.set(executor.control.canvasId, next[0])
    }
    this.changed()
  }
  current(canvasId: string) {
    const intent = this.data.canvases[canvasId]?.intent
    return intent && this.valid(intent) ? intent : undefined
  }
  subscribe(listener: () => void) { this.listeners.add(listener); return () => { this.listeners.delete(listener) } }
  changed() {
    for (const [id, host] of this.hosts) if (!host.control.sessionId || !this.valid({ ...host.control, sessionId: host.control.sessionId })) this.hosts.delete(id)
    for (const [id, entry] of this.executors) if (!entry.control.sessionId || !this.valid({ ...entry.control, sessionId: entry.control.sessionId })) {
      this.executors.delete(id)
      if (this.focusChild.get(entry.control.canvasId) === id) this.focusChild.delete(entry.control.canvasId)
    }
    for (const listener of this.listeners) listener()
  }
  endRoot(sessionId: string) {
    for (const [id, entry] of [...this.executors]) if (entry.control.sessionId === sessionId) this.endExecutor(id)
  }
  close() { this.closed = true; this.executors.clear(); this.hosts.clear(); this.navigation.clear(); this.focusChild.clear(); this.changed(); this.listeners.clear() }
  reportPresence(viewId: string, sessionId: string, visible: boolean) {
    this.presence.set(viewId, { sessionId, visible, receivedAt: Date.now() }); this.prune(); this.changed()
  }
  report(view: ViewReport) {
    if (!this.valid(view)) throw new CanvasError('呈现身份已失效', 409, 'PRESENTATION_STALE')
    const previous = this.views.get(view.viewId)
    if (previous && previous.sequence >= view.sequence) return
    this.views.set(view.viewId, { ...view, receivedAt: Date.now() }); this.prune(); this.changed()
  }
  ack(value: PresentationAck) {
    const current = this.current(value.canvasId), view = this.views.get(value.viewId)
    if (!this.valid(value) || current?.id !== value.presentationId || !view || view.sessionId !== value.sessionId || view.canvasId !== value.canvasId || view.epoch !== value.epoch)
      throw new CanvasError('呈现回执已失效', 409, 'PRESENTATION_STALE')
    if (value.status === 'presented' && (!view.visible || !view.following || Date.now() - view.receivedAt > 5000 || value.graphRevision < current.graphRevision))
      throw new CanvasError('画布尚未呈现对应版本', 409, 'PRESENTATION_NOT_READY')
    this.acks.set(`${current.id}:${value.viewId}`, value); this.changed()
  }
  private prune() {
    for (const [id, view] of this.views) if (Date.now() - view.receivedAt > 30000) this.views.delete(id)
    for (const [id, view] of this.presence) if (Date.now() - view.receivedAt > 30000) this.presence.delete(id)
    if (this.acks.size > 500) this.acks.clear()
  }
  view(control: CanvasControl) {
    return [...this.views.values()].filter((view) => view.canvasId === control.canvasId && view.sessionId === control.sessionId && view.epoch === control.epoch && view.visible && Date.now() - view.receivedAt < 5000)
      .sort((a, b) => b.receivedAt - a.receivedAt)[0]
  }
  private foreground(sessionId: string) { return [...this.presence.values()].some((view) => view.sessionId === sessionId && view.visible && Date.now() - view.receivedAt < 5000) }
  async publish(control: CanvasControl, id: string, action: PresentationIntent['action'], graphRevision: number, nodeIds: string[], taskId?: string) {
    if (!control.sessionId || !this.valid({ ...control, sessionId: control.sessionId })) throw new CanvasError('画布控制已失效', 409, 'PRESENTATION_STALE')
    const previous = this.data.canvases[control.canvasId]
    if (previous?.intent.id === `${control.epoch}:${id}`) return previous.intent
    const latest = Math.max(0, ...Object.values(this.data.canvases).map((entry) => entry.intent.createdAt))
    const intent: PresentationIntent = { id: `${control.epoch}:${id}`, sessionId: control.sessionId, canvasId: control.canvasId, epoch: control.epoch, action, graphRevision, nodeIds,
      ...(taskId ? { taskId } : {}), createdAt: Math.max(Date.now(), latest + 1) }
    this.data.canvases[control.canvasId] = { intent, origin: previous?.intent.epoch === control.epoch ? previous.origin : undefined }
    await this.persist(); this.changed(); return intent
  }
  /** Always called outside the graph commit queue so takeover can revoke immediately. */
  async wait(intent: PresentationIntent, signal: AbortSignal): Promise<PresentationResult> {
    const deadline = Date.now() + 8000
    for (;;) {
      signal.throwIfAborted()
      if (this.closed) return { id: intent.id, status: 'deferred', reason: '宿主正在关闭，稍后重新委托' }
      if (!this.valid(intent)) throw new CanvasError('画布已由人工接管', 409, 'AGENT_CONTROL_REVOKED')
      if (this.current(intent.canvasId)?.id !== intent.id) return { id: intent.id, status: 'deferred', reason: '已由更新的操作替代' }
      const view = this.view(this.control(intent.canvasId))
      const ack = view && this.acks.get(`${intent.id}:${view.viewId}`)
      if (ack) return { id: intent.id, status: ack.status, ...(ack.reason !== undefined ? { reason: ack.reason } : {}) }
      if (view && !view.following) return { id: intent.id, status: 'paused', reason: '用户正在自主浏览' }
      if (!this.foreground(intent.sessionId)) return { id: intent.id, status: 'deferred', reason: '当前会话无可见窗口' }
      if (Date.now() >= deadline) return { id: intent.id, status: 'deferred', reason: '等待窗口载入，返回时补呈现' }
      await this.wake(signal, Math.min(500, deadline - Date.now()))
    }
  }
  private wake(signal: AbortSignal, timeout: number) {
    return new Promise<void>((resolve) => {
      const finish = () => { clearTimeout(timer); this.listeners.delete(finish); signal.removeEventListener('abort', finish); resolve() }
      const timer = setTimeout(finish, timeout)
      this.listeners.add(finish); signal.addEventListener('abort', finish, { once: true })
    })
  }
  async position(control: CanvasControl, graph: CanvasGraph, kind: CanvasNode['kind'], placement: AutoPlacement, signal: AbortSignal, waitForView = true) {
    let view = this.view(control)
    const deadline = Date.now() + 8000
    while (waitForView && !this.closed && !graph.nodes.length && !view?.center && this.foreground(control.sessionId!) && Date.now() < deadline) {
      signal.throwIfAborted()
      if (this.control(control.canvasId).epoch !== control.epoch) throw new CanvasError('画布已由人工接管', 409, 'AGENT_CONTROL_REVOKED')
      await this.wake(signal, 300); view = this.view(control)
    }
    const size = initialNodeSize(kind), entry = this.data.canvases[control.canvasId]
    const source = entry?.origin ? 'fixed-origin' : graph.nodes.length ? 'existing-node' : view?.center ? 'visible-viewport' : 'saved-viewport'
    const origin = entry?.origin ?? graph.nodes[0]?.position ?? (view?.center
      ? { x: view.center.x - size.width / 2, y: view.center.y - size.height / 2 }
      : { x: -graph.viewport.x / graph.viewport.zoom + 160, y: -graph.viewport.y / graph.viewport.zoom + 90 })
    if (waitForView && entry && !entry.origin) { entry.origin = origin; await this.persist() }
    return { position: placeAgentNode(graph.nodes, size, origin, placement, view?.sizes), source }
  }
  persist() {
    const contents = JSON.stringify(this.data)
    const work = this.saving.then(async () => {
      const temp = `${this.path}.${randomUUID()}.tmp`
      await writeFile(temp, contents, { mode: 0o600 }); await rename(temp, this.path)
    })
    this.saving = work.catch(() => {}); return work
  }
}
