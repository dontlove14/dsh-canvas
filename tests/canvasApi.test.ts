import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { createScope, scopeOf, scopeTarget } from '@deepseek-ai/dsh-scope'
import { ToolRuntime, assertObjectJsonSchema, validateJsonSchemaValue } from '@deepseek-ai/dsh-tools'
import { SkillRegistry } from '@deepseek-ai/dsh-skill'
import { UserQuestionService } from '@deepseek-ai/dsh-user-questions'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { Readable } from 'node:stream'
import { CanvasService } from '../src/host/service'
import { CanvasAgentCoordinator } from '../src/host/agent/coordinator'
import { CanvasOperators } from '../src/host/canvasApi/service'
import { apply as publicPreset } from '../src/host/canvasApi/preset'
import { OperatorReceipts } from '../src/host/canvasApi/receipts'
import { API_TOOLS } from '../src/shared/canvasApi/contracts'
import { CanvasNodeSchema } from '../src/shared/contracts'
import { hash, sql } from '../src/host/persistence/database'
import { fakeFactory, initialize } from './support/objectStorage'
const cleanup: Array<() => Promise<unknown> | unknown> = []
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close() })

async function fixture() {
  const dir = await mkdtemp(join(tmpdir(), 'canvas-public-test-'))
  cleanup.push(() => rm(dir, { recursive: true, force: true }))
  const service = new CanvasService({ dataDir: dir, maxConcurrentTasks: 1, pollIntervalMs: 3000, requestTimeoutMs: 1000,
    maxMediaBytes: 1e6, maxReferenceBytes: 1e6 }, undefined, fakeFactory(dir))
  await initialize(service)
  cleanup.push(() => service.close())
  const root = createScope(new Context(), {}), ctx = root.ctx
  cleanup.push(() => root.dispose())
  const agents = new Map<string, Agent>(), presets = new Map<Context, string>(), roots: Agent[] = []
  ctx.reflect.provide('agents', { get: (id: string) => agents.get(id), list: () => [...agents.values()], roots: () => roots, isOwnedBy: () => false })
  ctx.reflect.provide('agentPresets', { composedPreset: (ctx: Context) => presets.get(ctx) })
  ctx.reflect.provide('systemPrompt', { section: vi.fn(() => () => {}), tools: () => () => {} })
  ctx.reflect.provide('llm', {}); ctx.reflect.provide('sessionController', {})
  new ToolRuntime(ctx); new SkillRegistry(ctx); new UserQuestionService(ctx)
  const coordinator = new CanvasAgentCoordinator(ctx, service)
  service.agentControl = coordinator
  await coordinator.init()
  const operators = new CanvasOperators(ctx, coordinator); await operators.init()
  cleanup.push(async () => { await operators.close(); await coordinator.drain(); coordinator.presentation.close() })
  const make = async (mounted = true, sameName = 'customer', catalogRead = true) => {
    const mountScope = createScope(ctx, {}, { parent: scopeOf(ctx) })
    if (mounted) publicPreset(mountScope.ctx, { catalogRead })
    const events: any[] = [{ type: 'user/message', data: { id: randomUUID(), source: { kind: 'user' } } }]
    const agent = { id: `session-${randomUUID()}`, status: 'running', session: { snapshotEvents: () => events },
      cancel: vi.fn() } as unknown as Agent
    const scope = createScope(mountScope.ctx, agent, { parent: scopeOf(mountScope.ctx) })
    Object.assign(agent, { ctx: scope.ctx }); agents.set(agent.id, agent); presets.set(agent.ctx, sameName); roots.push(agent)
    const raw = (name: string, args: unknown, signal = new AbortController().signal) => ctx.tools.execute({ agent, name,
      arguments: args, signal, callId: ToolCallId(randomUUID()) })
    const call = async (name: string, args: unknown = {}, signal?: AbortSignal) => {
      const result = await raw(name, args, signal)
      if (result.isError) throw new Error(JSON.stringify(result))
      return (result as any).value
    }
    return { agent, call, raw, events, mountScope, scope }
  }
  const client = await make()
  const created = await service.store.catalogCommand({ requestId: randomUUID(), operation: 'canvas-create', name: '客户画布' })
  const canvasId = created.id
  const approve = (mode: 'read' | 'edit' = 'edit', clientId = client.agent.id) => operators.owner({
    action: 'approve', requestId: randomUUID(), sessionId: clientId, canvasId, mode,
    revision: service.store.state(canvasId).graphRevision, expectedEpoch: coordinator.control(canvasId).epoch,
  })
  const inspect = (nodeIds?: string[], assetIds?: string[]) => client.call('canvas_api_inspect', { canvasId, view: nodeIds || assetIds ? 'detail' : 'list', ...(nodeIds ? { nodeIds } : {}), ...(assetIds ? { assetIds } : {}) })
  const execute = (snapshot: any, commands: any[], extra: object = {}, signal?: AbortSignal) => client.call('canvas_api_execute', {
    canvasId, requestId: randomUUID(), expectedEpoch: snapshot.epoch, snapshotId: snapshot.snapshotId,
    baseRevision: snapshot.graphRevision, action: 'commit', commands, ...extra,
  }, signal)
  return { ...client, service, coordinator, operators, canvasId, dir, make, approve, inspect, execute, ctx, roots }
}
const create = (title = '草稿', prompt = '') => ({ tool: 'canvas_create_node', input: { operationId: randomUUID(), kind: 'video-generation', title, prompt } })
function gate() { let release!: () => void; const wait = new Promise<void>((resolve) => { release = resolve }); return { wait, release } }

describe('Public canvas native adapter', () => {
  const opened = (f: Awaited<ReturnType<typeof fixture>>) => {
    const viewId = randomUUID(), selectionId = randomUUID()
    return { sessionId: f.agent.id, viewId, visible: true,
      openedCanvas: { canvasId: f.canvasId as string | null, selectionId, sequence: 1 } }
  }
  it('reads an actually opened owner canvas without editing, control or catalog grants', async () => {
    const f = await fixture(), other = await f.make(true, 'customer', false), report = opened(f)
    expect(await f.inspect()).toMatchObject({ error: { code: 'ACCESS_REQUIRED' } })
    await f.operators.reportOpened(report)
    const before = hash(f.service.store.state(f.canvasId)), control = f.coordinator.control(f.canvasId)
    expect(await f.call('canvas_api_session')).toMatchObject({ data: { openedCanvas: { canvasId: f.canvasId, name: '客户画布' },
      activeOperationCanvasId: null, approvals: [{ canvasId: f.canvasId, read: 'granted', edit: 'not-granted' }] } })
    const snapshot = (await f.inspect()).data
    expect(snapshot.total).toBe(0)
    expect(await f.execute(snapshot, [create()])).toMatchObject({ error: { code: 'ACCESS_REQUIRED' } })
    expect(await other.call('canvas_api_inspect', { canvasId: f.canvasId, view: 'list' })).toMatchObject({ error: { code: 'ACCESS_REQUIRED' } })
    const choices = await f.coordinator.chatReferences.choices(f.agent.id, '', new AbortController().signal, { currentCanvasId: f.canvasId })
    expect(choices.currentCanvasId).toBe(f.canvasId)
    expect(f.coordinator.presentation.state(f.agent.id)).toMatchObject({ intent: null })
    expect(f.coordinator.control(f.canvasId)).toEqual(control)
    expect(hash(f.service.store.state(f.canvasId))).toBe(before)
  })
  it('stops implicit reads on close, rejects old pages on reopen and does not revive revoked reads by heartbeat', async () => {
    const f = await fixture(), report = opened(f)
    await f.service.store.update(f.canvasId, (state) => {
      state.graph.nodes.push(...Array.from({ length: 3 }, () => CanvasNodeSchema.parse({ id: randomUUID(), kind: 'video-generation', title: '草稿', position: { x: 0, y: 0 } })))
    })
    await f.operators.reportOpened(report)
    const page = (await f.call('canvas_api_inspect', { canvasId: f.canvasId, view: 'list', limit: 1 })).data
    expect(page.next).toBeTruthy()
    await f.operators.reportOpened({ ...report, openedCanvas: { ...report.openedCanvas, canvasId: null, sequence: 2 } })
    expect(await f.inspect()).toMatchObject({ error: { code: 'ACCESS_REQUIRED' } })
    const reopened = { ...report, openedCanvas: { ...report.openedCanvas, selectionId: randomUUID(), sequence: 3 } }
    await f.operators.reportOpened(reopened)
    expect(await f.call('canvas_api_inspect', { canvasId: f.canvasId, view: 'list', limit: 1, cursor: page.next })).toMatchObject({ error: { code: 'SNAPSHOT_EXPIRED' } })
    await f.operators.owner({ requestId: randomUUID(), action: 'revoke', canvasId: f.canvasId, sessionId: f.agent.id, authorityVersion: 0 })
    await f.operators.reportOpened({ ...reopened, openedCanvas: { ...reopened.openedCanvas, sequence: 4 } })
    expect(await f.inspect()).toMatchObject({ error: { code: 'ACCESS_REQUIRED' } })
    await f.operators.reportOpened({ ...reopened, openedCanvas: { ...reopened.openedCanvas, selectionId: randomUUID(), sequence: 5 } })
    expect(await f.inspect()).toMatchObject({ ok: true })
    await f.mountScope.dispose()
    expect(f.operators.session(f.agent.id)).toMatchObject({ eligible: false })
  })
  it('ignores late opened reports, checks ownership and expires abandoned windows', async () => {
    const f = await fixture(), report = opened(f), gateRead = gate()
    const original = f.service.store.db.get.bind(f.service.store.db)
    const spy = vi.spyOn(f.service.store.db, 'get').mockImplementation(async (...args) => {
      if (String(args[0]).startsWith('SELECT id FROM canvases')) await gateRead.wait
      return original(...args)
    })
    const pending = f.operators.reportOpened(report)
    await f.operators.reportOpened({ ...report, openedCanvas: { ...report.openedCanvas, canvasId: null, sequence: 2 } })
    gateRead.release(); await pending; spy.mockRestore()
    expect(f.operators.session(f.agent.id).approvals).toEqual([])
    await f.operators.reportOpened(report)
    expect(f.operators.session(f.agent.id).approvals).toEqual([])
    await expect(f.operators.reportOpened({ ...report, openedCanvas: { ...report.openedCanvas, canvasId: randomUUID(), sequence: 3 } })).rejects.toMatchObject({ code: 'REFERENCE_INVALID' })
    await f.operators.reportOpened({ ...report, openedCanvas: { ...report.openedCanvas, sequence: 4 } })
    const now = Date.now(), clock = vi.spyOn(Date, 'now').mockReturnValue(now + 5001)
    expect(f.operators.session(f.agent.id).openedCanvas).toBeNull()
    expect(f.operators.session(f.agent.id).approvals).toEqual([])
    clock.mockRestore()
  })
  it('rejects an inspect reply completed after the automatic read selection changes', async () => {
    const f = await fixture(), report = opened(f), waiting = gate()
    await f.operators.reportOpened(report)
    const original = f.operators.snapshots.inspect.bind(f.operators.snapshots)
    let started = false
    vi.spyOn(f.operators.snapshots, 'inspect').mockImplementation(async (...args) => {
      started = true; await waiting.wait; return original(...args)
    })
    const result = f.inspect()
    await vi.waitFor(() => expect(started).toBe(true))
    await f.operators.reportOpened({ ...report, openedCanvas: { ...report.openedCanvas, selectionId: randomUUID(), sequence: 2 } })
    waiting.release()
    expect(await result).toMatchObject({ error: { code: 'SNAPSHOT_EXPIRED' } })
  })
  it.each(['允许', '拒绝'])('uses the native %s card answer to grant only the requested edit permission', async (label) => {
    const f = await fixture(); await f.operators.reportOpened(opened(f))
    const answer = vi.fn(async (request) => ({ answers: [{ id: request.questions[0].id, selected: [label] }] }))
    f.agent.ctx.on('user-questions/request', answer)
    const input = { canvasId: f.canvasId, requestId: randomUUID(), mode: 'edit', reason: '创建三个视频草稿' }
    const result = await f.call('canvas_api_access', input)
    expect(answer).toHaveBeenCalledTimes(1)
    expect(answer.mock.calls[0][0].questions[0]).toMatchObject({ header: '画布授权', detail: input.reason })
    expect(f.operators.session(f.agent.id).approvals[0].edit).toBe(label === '允许' ? 'granted' : 'not-granted')
    expect(result).toMatchObject(label === '允许' ? { data: { read: 'granted', edit: 'granted' } } : { data: { code: 'ACCESS_DECLINED' } })
    await f.call('canvas_api_access', input)
    expect(answer).toHaveBeenCalledTimes(1)
    if (label === '允许') expect(await f.execute((await f.inspect()).data, [create()])).toMatchObject({ data: { completed: true } })
  })
  it('rejects an authorization card after its opened canvas closes and preserves unrelated Agent work', async () => {
    const f = await fixture(), report = opened(f), waiting = gate()
    await f.operators.reportOpened(report)
    const answer = vi.fn(async (request) => {
      await waiting.wait; return { answers: [{ id: request.questions[0].id, selected: ['允许'] }] }
    })
    f.agent.ctx.on('user-questions/request', answer)
    const result = f.call('canvas_api_access', { canvasId: f.canvasId, requestId: randomUUID(), mode: 'edit' })
    await vi.waitFor(() => expect(answer).toHaveBeenCalledTimes(1))
    await f.operators.reportOpened({ ...report, openedCanvas: { ...report.openedCanvas, canvasId: null, sequence: 2 } })
    waiting.release()
    expect(await result).toMatchObject({ error: { code: 'CONTROL_REVOKED' } })
    expect(f.operators.session(f.agent.id).approvals).toEqual([])
    expect(f.agent.cancel).not.toHaveBeenCalled()
  })
  it('does not grant edit when the native authorization request is cancelled', async () => {
    const f = await fixture(), waiting = gate(), abort = new AbortController()
    await f.operators.reportOpened(opened(f))
    const answer = vi.fn(async (request) => {
      await waiting.wait; return { answers: [{ id: request.questions[0].id, selected: ['允许'] }] }
    })
    f.agent.ctx.on('user-questions/request', answer)
    const result = f.call('canvas_api_access', { canvasId: f.canvasId, requestId: randomUUID(), mode: 'edit' }, abort.signal)
    await vi.waitFor(() => expect(answer).toHaveBeenCalledTimes(1))
    abort.abort(); waiting.release()
    await expect(result).rejects.toThrow('ABORTED')
    expect(f.operators.session(f.agent.id).approvals[0].edit).toBe('not-granted')
    expect(f.service.store.state(f.canvasId).graph.nodes).toHaveLength(0)
  })
  it('shares exact node and media # references with an approved read-only customer without catalog permission', async () => {
    const f = await fixture(), client = await f.make(true, 'reader', false)
    await f.approve('read', client.agent.id)
    const node = CanvasNodeSchema.parse({ id: randomUUID(), kind: 'image-asset', title: '产品', position: { x: 0, y: 0 } })
    await f.service.store.update(f.canvasId, (state) => state.graph.nodes.push(node))
    const bytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aZAAAAABJRU5ErkJggg==', 'base64')
    const asset = await f.service.store.saveMedia(Readable.from([bytes]), { id: randomUUID(), nodeId: node.id, kind: 'image', filename: 'product.png', taskId: null, createdAt: 1 }, 10000, 'image')
    await f.service.store.update(f.canvasId, (state) => { state.graph.nodes[0].assetId = asset.id; state.assets.push(asset) })
    const hidden = await f.service.store.catalogCommand({ requestId: randomUUID(), operation: 'canvas-create', name: '未授权画布' })
    const references = f.coordinator.chatReferences, signal = new AbortController().signal
    const before = hash(f.service.store.state(f.canvasId)), control = f.coordinator.control(f.canvasId)
    const choices = await references.choices(client.agent.id, '', signal, { view: 'node-media', currentCanvasId: hidden.id })
    expect(choices.currentCanvasId).toBeNull()
    expect(choices.folders?.flatMap((folder) => folder.canvases).map((canvas) => canvas.id)).toEqual([f.canvasId])
    expect(choices.items?.map((item) => item.type)).toEqual(['node', 'media'])
    for (const item of choices.items ?? []) if ('ref' in item)
      expect(await references.resolve(client.agent.id, item.ref, signal)).toEqual(item.ref)
    expect(hash(f.service.store.state(f.canvasId))).toBe(before)
    expect(f.coordinator.control(f.canvasId)).toEqual(control)
    expect(f.operators.session(client.agent.id)).toMatchObject({ activeOperationCanvasId: null,
      approvals: [{ read: 'granted', edit: 'not-granted' }] })
    await expect(references.choices(client.agent.id, '', signal, { browseCanvasId: hidden.id })).rejects.toMatchObject({ status: 403 })
    await expect(references.resolve(client.agent.id, { version: 2, kind: 'node', sessionId: client.agent.id,
      canvasId: hidden.id, nodeId: node.id, label: node.title }, signal)).rejects.toMatchObject({ status: 403 })
    await expect(references.resolve(client.agent.id, { version: 1, kind: 'file', sessionId: client.agent.id,
      cwd: '/tmp', path: 'private', label: '文件' }, signal)).rejects.toMatchObject({ status: 403 })
  })
  it('does not lend # approvals to a same-name session or an unmounted preset', async () => {
    const f = await fixture(); await f.approve('read')
    const other = await f.make(), unmounted = await f.make(false)
    const signal = new AbortController().signal
    expect((await f.coordinator.chatReferences.choices(other.agent.id, '', signal)).folders).toEqual([])
    await expect(f.coordinator.chatReferences.choices(unmounted.agent.id, '', signal)).rejects.toMatchObject({ status: 403 })
    await f.mountScope.dispose()
    await expect(f.coordinator.chatReferences.choices(f.agent.id, '', signal)).rejects.toMatchObject({ status: 403 })
  })
  it.each(['choices', 'resolve'] as const)('rejects %s results arriving after read approval is revoked', async (operation) => {
    const f = await fixture(); await f.approve('read')
    const node = CanvasNodeSchema.parse({ id: randomUUID(), kind: 'video-generation', title: '草稿', position: { x: 0, y: 0 } })
    await f.service.store.update(f.canvasId, (state) => state.graph.nodes.push(node))
    const entered = gate(), release = gate(), original = f.service.store.snapshot.bind(f.service.store)
    vi.spyOn(f.service.store, 'snapshot').mockImplementation(async (...args) => {
      entered.release(); await release.wait; return original(...args)
    })
    const signal = new AbortController().signal
    const pending = operation === 'choices'
      ? f.coordinator.chatReferences.choices(f.agent.id, '', signal, { view: 'node-media' })
      : f.coordinator.chatReferences.resolve(f.agent.id, { version: 2, kind: 'node', sessionId: f.agent.id,
        canvasId: f.canvasId, nodeId: node.id, label: node.title }, signal)
    const rejected = expect(pending).rejects.toMatchObject({ code: 'REFERENCE_STALE' })
    await entered.wait
    const approval = f.operators.session(f.agent.id).approvals[0]
    await f.operators.owner({ action: 'revoke', requestId: randomUUID(), canvasId: f.canvasId, sessionId: f.agent.id, authorityVersion: approval.authorityVersion })
    release.release(); await rejected
    expect((await f.coordinator.chatReferences.choices(f.agent.id, '', signal)).folders).toEqual([])
  })
  it('mounts nine object-schema tools without changing customer identity or other tools', async () => {
    const f = await fixture()
    f.ctx.tools.register({ name: 'customer_lookup', description: 'lookup', parameters: { type: 'object', properties: {} },
      output: { schema: { type: 'object' }, render: () => [] }, execute: async () => ({ found: true }) })
    for (const name of API_TOOLS) {
      const definition = f.ctx.tools.get(name, scopeOf(f.agent.ctx))!
      expect(definition).toBeDefined(); assertObjectJsonSchema(definition.parameters)
    }
    const capabilities = await f.call('canvas_api_capabilities')
    expect(capabilities).toMatchObject({ ok: true, data: { supportedCommands: ['canvas_create_node', 'canvas_update_node'],
      effectivePermissions: ['capability.read', 'session.read', 'receipt.read', 'catalog.read'],
      sessionStateSemantics: { activeCanvasId: 'activeOperationCanvasId的兼容别名，语义相同。' } } })
    expect(capabilities.data.sessionStateSemantics.activeOperationCanvasId).toContain('不表示未授权或页面未打开')
    expect(await f.call('canvas_api_session')).toMatchObject({ data: { approvals: [], activeOperationCanvasId: null, activeCanvasId: null, control: null } })
    const withoutCatalog = await f.make(true, 'customer', false)
    expect((await withoutCatalog.call('canvas_api_capabilities')).data.effectivePermissions).toEqual(['capability.read', 'session.read', 'receipt.read'])
    expect(await withoutCatalog.call('canvas_api_catalog')).toMatchObject({ error: { code: 'CAPABILITY_DISABLED' } })
    expect(await f.raw('customer_lookup', {})).toMatchObject({ isError: false, value: { found: true } })
    expect(f.coordinator.session(f.agent.id).preset).toBe(false)
    const standalone = await f.make(false)
    expect(await standalone.raw('canvas_api_capabilities', {})).toMatchObject({ isError: true })
    expect(f.operators.session(standalone.agent.id)).toMatchObject({ eligible: false, approvals: [], activeOperationCanvasId: null, activeCanvasId: null })
    const customerPrefix = await f.make(true, 'canvas-customer-marketing')
    expect(await customerPrefix.call('canvas_api_capabilities')).toMatchObject({ ok: true })
  })
  it('denies forged identities, unrelated scopes and customer children', async () => {
    const f = await fixture()
    expect(await f.call('canvas_api_session', { sessionId: f.agent.id })).toMatchObject({ ok: false, error: { code: 'INPUT_INVALID' } })
    f.roots.splice(f.roots.indexOf(f.agent), 1)
    expect(await f.call('canvas_api_capabilities')).toMatchObject({ ok: false, error: { code: 'ACTOR_UNTRUSTED' } })
  })
  it('keeps same-name presets and sessions separate and read grants unlocked', async () => {
    const f = await fixture(), second = await f.make()
    await f.approve('read')
    expect(await f.call('canvas_api_session')).toMatchObject({ data: { activeOperationCanvasId: null, activeCanvasId: null,
      approvals: [{ canvasId: f.canvasId, read: 'granted', edit: 'not-granted' }] } })
    expect((await f.call('canvas_api_capabilities')).data.effectivePermissions).toEqual([
      'capability.read', 'session.read', 'canvas.read', 'receipt.read', 'canvas.present', 'catalog.read',
    ])
    expect((await second.call('canvas_api_capabilities')).data.effectivePermissions).toEqual([
      'capability.read', 'session.read', 'receipt.read', 'catalog.read',
    ])
    expect(await f.inspect()).toMatchObject({ ok: true, data: { graphRevision: 0 } })
    expect(await second.call('canvas_api_inspect', { canvasId: f.canvasId, view: 'list' })).toMatchObject({ ok: false, error: { code: 'ACCESS_REQUIRED' } })
    const snap = (await f.inspect()).data
    expect(await f.execute(snap, [create()])).toMatchObject({ ok: false, error: { code: 'ACCESS_REQUIRED', notStarted: true } })
    expect(f.coordinator.control(f.canvasId).mode).toBe('manual')
  })
  it('bounds complete session approval output and refuses grants beyond its advertised capacity', async () => {
    const f = await fixture(); await f.approve()
    for (let index = 1; index < 32; index++) {
      const created = await f.service.store.catalogCommand({ requestId: randomUUID(), operation: 'canvas-create', name: `授权${index}` })
      await f.operators.owner({ action: 'approve', requestId: randomUUID(), sessionId: f.agent.id, canvasId: created.id, mode: 'edit', revision: 0, expectedEpoch: 0 })
    }
    const session = await f.call('canvas_api_session')
    expect(session.data.approvals).toHaveLength(32)
    expect(Buffer.byteLength(JSON.stringify(session))).toBeLessThanOrEqual(8192)
    const extra = await f.service.store.catalogCommand({ requestId: randomUUID(), operation: 'canvas-create', name: '超额' })
    await expect(f.operators.owner({ action: 'approve', requestId: randomUUID(), sessionId: f.agent.id, canvasId: extra.id, mode: 'read', revision: 0, expectedEpoch: 0 })).rejects.toMatchObject({ code: 'STATE_FULL' })
  })
  it('binds native answers to exact access and never repeats a declined request', async () => {
    const f = await fixture(), requestId = randomUUID()
    const answer = vi.fn(async (request) => ({ answers: [{ id: request.questions[0].id, selected: ['拒绝'] }] }))
    f.agent.ctx.on('user-questions/request', answer)
    const input = { requestId, canvasId: f.canvasId, mode: 'edit' }
    expect(await f.call('canvas_api_access', input)).toMatchObject({ data: { approved: false, code: 'ACCESS_DECLINED' } })
    await f.call('canvas_api_access', input)
    expect(answer).toHaveBeenCalledTimes(1)
    expect(await f.call('canvas_api_access', { ...input, reason: '新的原因' })).toMatchObject({ error: { code: 'REQUEST_REUSED' } })
  })
  it('creates drafts once, releases control, retains approval and returns original receipts after revoke', async () => {
    const f = await fixture(); await f.approve()
    const ddl = await f.service.store.db.all('SELECT sql FROM sqlite_master WHERE sql IS NOT NULL ORDER BY name')
    const snap = (await f.inspect()).data, command = create(), requestId = randomUUID()
    const value = await f.execute(snap, [command], { requestId })
    expect(value).toMatchObject({ ok: true, data: { status: 'completed', completed: true, items: [{ status: 'committed', nodeIds: [command.input.operationId] }] } })
    expect(f.service.store.state(f.canvasId).graph.nodes[0]).toMatchObject({ id: command.input.operationId, modelId: null, params: null })
    expect(f.coordinator.control(f.canvasId).mode).toBe('manual')
    expect(await f.call('canvas_api_session')).toMatchObject({ data: { activeOperationCanvasId: null, activeCanvasId: null, control: null,
      approvals: [{ canvasId: f.canvasId, read: 'granted', edit: 'granted' }] } })
    expect((await f.call('canvas_api_capabilities')).data.effectivePermissions).toContain('node.create-draft')
    // A settled, idle session can read and submit its next batch without a GUI or another approval.
    const next = create('继续草稿')
    expect(await f.execute((await f.inspect()).data, [next])).toMatchObject({ data: { completed: true } })
    expect(await f.execute(snap, [command], { requestId })).toEqual(value)
    expect(await f.execute(snap, [create()], { requestId })).toMatchObject({ error: { code: 'REQUEST_REUSED' } })
    const approval = f.operators.session(f.agent.id).approvals[0]
    await f.operators.owner({ action: 'revoke', requestId: randomUUID(), canvasId: f.canvasId, sessionId: f.agent.id, authorityVersion: approval.authorityVersion })
    expect((await f.call('canvas_api_capabilities')).data.effectivePermissions).toEqual([
      'capability.read', 'session.read', 'receipt.read', 'catalog.read',
    ])
    expect(await f.inspect()).toMatchObject({ error: { code: 'ACCESS_REQUIRED' } })
    expect(await f.call('canvas_api_operation', { requestId, action: 'get' })).toMatchObject({ data: { completed: true } })
    expect(await f.service.store.db.all('SELECT sql FROM sqlite_master WHERE sql IS NOT NULL ORDER BY name')).toEqual(ddl)
  })
  it('does not turn a session permission summary into approval for another canvas', async () => {
    const f = await fixture(); await f.approve()
    const other = await f.service.store.catalogCommand({ requestId: randomUUID(), operation: 'canvas-create', name: '未批准画布' })
    expect((await f.call('canvas_api_capabilities')).data.effectivePermissions).toContain('node.create-draft')
    expect(await f.call('canvas_api_inspect', { canvasId: other.id, view: 'list' })).toMatchObject({ error: { code: 'ACCESS_REQUIRED' } })
    const snapshot = (await f.inspect()).data
    expect(await f.execute(snapshot, [create()], { canvasId: other.id })).toMatchObject({ error: { code: 'ACCESS_REQUIRED', notStarted: true } })
    expect(f.service.store.state(other.id).graph.nodes).toHaveLength(0)
  })
  it.each(['modelId', 'params', 'sceneRef', 'propRef', 'referenceExclusions'])('rejects native-only %s fields without writes', async (field) => {
    const f = await fixture(); await f.approve(); const command: any = create(); command.input[field] = field === 'modelId' ? randomUUID() : {}
    expect(await f.execute((await f.inspect()).data, [command])).toMatchObject({ ok: false, error: { code: 'INPUT_INVALID' } })
    expect(f.service.store.state(f.canvasId).graph.nodes).toHaveLength(0)
  })
  it('fully preflights a batch before recording or creating any command', async () => {
    const f = await fixture(); await f.approve()
    const requestId = randomUUID(), snapshot = (await f.inspect()).data
    const commands = [create(), { tool: 'canvas_update_node', input: { operationId: randomUUID(), nodeId: randomUUID(), patch: { title: 'missing' } } }]
    expect(await f.execute(snapshot, commands, { requestId })).toMatchObject({ error: { code: 'REFERENCE_INVALID', commandIndex: 1, notStarted: true } })
    expect(f.service.store.state(f.canvasId).graph.nodes).toHaveLength(0)
    expect(await f.call('canvas_api_operation', { requestId, action: 'get' })).toMatchObject({ error: { code: 'OPERATION_NOT_FOUND' } })
  })
  it('requires detail for existing targets and complete long prompt body before replacement', async () => {
    const f = await fixture(); await f.approve()
    const command = create('长文本', '原文😀'.repeat(2000))
    await f.execute((await f.inspect()).data, [command])
    const update = { tool: 'canvas_update_node', input: { operationId: randomUUID(), nodeId: command.input.operationId, patch: { prompt: '新提示词' } } }
    expect(await f.execute((await f.inspect()).data, [update])).toMatchObject({ error: { code: 'REFERENCE_INVALID' } })
    const detail = (await f.inspect([command.input.operationId])).data, prompt = detail.items[0].prompt
    expect(prompt.bodyRef).toBeDefined()
    expect(await f.execute(detail, [update])).toMatchObject({ error: { code: 'REFERENCE_INVALID' } })
    let start: number | null = 0
    while (start !== null) {
      const body: any = await f.call('canvas_api_inspect', { canvasId: f.canvasId, view: 'content', bodyRef: prompt.bodyRef, start })
      expect(Buffer.byteLength(JSON.stringify(body))).toBeLessThanOrEqual(8192)
      start = body.data.next
    }
    expect(await f.execute(detail, [update])).toMatchObject({ data: { completed: true } })
  })
  it('keeps formal node parameters during layout edits and denies draft prompt bypass', async () => {
    const f = await fixture(); await f.approve()
    const node = CanvasNodeSchema.parse({ id: randomUUID(), kind: 'video-generation', title: '正式节点', position: { x: 0, y: 0 }, modelId: randomUUID(), prompt: '原文' })
    await f.service.store.update(f.canvasId, (state) => state.graph.nodes.push(node))
    const update = { tool: 'canvas_update_node', input: { operationId: randomUUID(), nodeId: node.id, patch: { prompt: '绕过模型' } } }
    expect(await f.execute((await f.inspect([node.id])).data, [update])).toMatchObject({ error: { code: 'COMMAND_NOT_SUPPORTED' } })
    update.input.patch = { position: { x: 70, y: 30 } } as any
    expect(await f.execute((await f.inspect([node.id])).data, [update])).toMatchObject({ data: { completed: true } })
    expect(f.service.store.state(f.canvasId).graph.nodes[0]).toMatchObject({ modelId: node.modelId, prompt: node.prompt, position: { x: 70, y: 30 } })
  })
  it('attaches a real published reference and matching token in one transaction', async () => {
    const f = await fixture(); await f.approve()
    const node = CanvasNodeSchema.parse({ id: randomUUID(), kind: 'image-asset', title: '产品', position: { x: 0, y: 0 } })
    await f.service.store.update(f.canvasId, (state) => state.graph.nodes.push(node))
    const bytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aZAAAAABJRU5ErkJggg==', 'base64')
    const asset = await f.service.store.saveMedia(Readable.from([bytes]), { id: randomUUID(), nodeId: node.id, kind: 'image', filename: 'product.png', taskId: null, createdAt: 1 }, 10000, 'image')
    await f.service.store.update(f.canvasId, (state) => { state.assets.push(asset); state.graph.nodes[0].assetId = asset.id })
    const snapshot = (await f.inspect([node.id], [asset.id])).data, command: any = create('引用草稿', `使用产品参考{{asset:${asset.id}}}保持外观`)
    command.input.references = [{ source: node.id, assetId: asset.id }]
    expect(await f.execute(snapshot, [command])).toMatchObject({ data: { completed: true } })
    expect(f.service.store.state(f.canvasId).graph.edges).toMatchObject([{ source: node.id, target: command.input.operationId, assetId: asset.id }])
    const second = (await f.inspect([node.id], [asset.id])).data
    const release = await f.coordinator.executionScheduler.acquire(f.canvasId, { read: [], write: ['*'] }, new AbortController().signal, () => {})
    const queued = f.execute(second, [{ ...command, input: { ...command.input, operationId: randomUUID() } }])
    await vi.waitFor(() => expect(f.operators.session(f.agent.id).activity.queued).toBe(1))
    const locator = await f.service.store.locator(f.canvasId, asset.id)
    const spy = vi.spyOn(f.service.store, 'locator').mockResolvedValue({ ...locator, sha256: 'different-original-file' })
    release()
    expect(await queued).toMatchObject({ data: { completed: false, items: [{ code: 'RESOURCE_CONFLICT' }] } })
    spy.mockRestore()
  })
  it('stops queued writes on takeover without cancelling the customer root', async () => {
    const f = await fixture(); await f.approve()
    const snapshot = (await f.inspect()).data, requestId = randomUUID()
    const release = await f.coordinator.executionScheduler.acquire(f.canvasId, { read: [], write: ['*'] }, new AbortController().signal, () => {})
    const pending = f.execute(snapshot, [create()], { requestId })
    await vi.waitFor(() => expect(f.operators.session(f.agent.id).activity.queued).toBe(1))
    expect(await f.call('canvas_api_session')).toMatchObject({ data: { activeOperationCanvasId: f.canvasId, activeCanvasId: f.canvasId } })
    await f.coordinator.takeover(f.canvasId); release()
    expect(await pending).toMatchObject({ data: { completed: false, status: 'cancelled' } })
    expect(f.agent.cancel).not.toHaveBeenCalled()
    expect(f.service.store.state(f.canvasId).graph.nodes).toHaveLength(0)
    expect(f.operators.session(f.agent.id).approvals[0].edit).toBe('suspended')
    expect(await f.call('canvas_api_session')).toMatchObject({ data: { activeOperationCanvasId: null, activeCanvasId: null } })
    expect((await f.call('canvas_api_capabilities')).data.effectivePermissions).toEqual([
      'capability.read', 'session.read', 'canvas.read', 'receipt.read', 'canvas.present', 'catalog.read',
    ])
    expect(await f.inspect()).toMatchObject({ ok: true })
    expect(await f.call('canvas_api_access', { requestId: randomUUID(), canvasId: f.canvasId, mode: 'edit' })).toMatchObject({ error: { code: 'CONTROL_REVOKED' } })
  })
  it('reserves operation IDs at admission and merges duplicate requests while queued', async () => {
    const f = await fixture(); await f.approve()
    const snapshot = (await f.inspect()).data, requestId = randomUUID(), command = create()
    const release = await f.coordinator.executionScheduler.acquire(f.canvasId, { read: [], write: ['*'] }, new AbortController().signal, () => {})
    const a = f.execute(snapshot, [command], { requestId })
    await vi.waitFor(() => expect(f.operators.session(f.agent.id).activity.queued).toBe(1))
    const b = f.execute(snapshot, [command], { requestId })
    const fresh = (await f.inspect()).data
    expect(await f.execute(fresh, [command])).toMatchObject({ error: { code: 'REQUEST_REUSED', notStarted: true } })
    release()
    expect(await a).toEqual(await b)
    expect(f.service.store.state(f.canvasId).graph.nodes).toHaveLength(1)
  })
  it('recovers committed SQL after final receipt loss without re-executing', async () => {
    const f = await fixture(); await f.approve()
    const requestId = randomUUID(), command = create()
    await f.execute((await f.inspect()).data, [command], { requestId })
    const path = f.operators.receipts.path, file = JSON.parse(await readFile(path, 'utf8')), receipt = Object.values(file.executions)[0] as any
    receipt.status = 'running'; receipt.completed = false; receipt.items[0].status = 'running'; delete receipt.items[0].committedRevision
    await writeFile(path, JSON.stringify(file))
    const before = await f.service.store.db.all('SELECT mutation_id FROM canvas_mutations')
    const recovery = new OperatorReceipts(f.service); await recovery.init()
    expect(recovery.get(f.agent.id, requestId)).toMatchObject({ status: 'completed', completed: true, items: [{ status: 'committed' }] })
    expect(await f.service.store.db.all('SELECT mutation_id FROM canvas_mutations')).toEqual(before)
  })
  it('merges simultaneous access requests and rejects changed input during the native question', async () => {
    const f = await fixture(), pending = gate(), answer = vi.fn(async (request) => {
      await pending.wait; return { answers: [{ id: request.questions[0].id, selected: ['允许'] }] }
    })
    f.agent.ctx.on('user-questions/request', answer)
    const input = { requestId: randomUUID(), canvasId: f.canvasId, mode: 'edit' }
    const a = f.call('canvas_api_access', input), b = f.call('canvas_api_access', input)
    await vi.waitFor(() => expect(answer).toHaveBeenCalledTimes(1))
    expect(await f.call('canvas_api_access', { ...input, mode: 'read' })).toMatchObject({ error: { code: 'REQUEST_REUSED' } })
    pending.release(); expect(await a).toEqual(await b)
    expect(answer).toHaveBeenCalledTimes(1)
  })
  it('binds reused existing approval requests and simultaneous owner IDs to original input', async () => {
    const f = await fixture(); await f.approve()
    const input = { requestId: randomUUID(), canvasId: f.canvasId, mode: 'edit' }
    await f.call('canvas_api_access', input)
    expect(await f.call('canvas_api_access', { ...input, reason: 'changed' })).toMatchObject({ error: { code: 'REQUEST_REUSED' } })
    const owner = { requestId: randomUUID(), action: 'approve' as const, canvasId: f.canvasId, sessionId: f.agent.id,
      mode: 'read' as const, revision: 0, expectedEpoch: f.coordinator.control(f.canvasId).epoch }
    const a = f.operators.owner(owner)
    await expect(f.operators.owner({ ...owner, mode: 'edit' })).rejects.toMatchObject({ code: 'REQUEST_REUSED' })
    await a
  })
  it('freezes queued resource fingerprints before unrelated async admission work', async () => {
    const f = await fixture(); await f.approve()
    const command = create(), first = (await f.inspect()).data
    await f.execute(first, [command])
    const snap = (await f.inspect([command.input.operationId])).data
    const release = await f.coordinator.executionScheduler.acquire(f.canvasId, { read: [], write: ['*'] }, new AbortController().signal, () => {})
    const result = f.execute(snap, [{ tool: 'canvas_update_node', input: { operationId: randomUUID(), nodeId: command.input.operationId, patch: { title: 'agent' } } }])
    await vi.waitFor(() => expect(f.operators.session(f.agent.id).activity.queued).toBe(1))
    await f.service.store.update(f.canvasId, (state) => { state.graph.nodes[0].title = 'changed' })
    release()
    expect(await result).toMatchObject({ data: { completed: false, items: [{ code: 'RESOURCE_CONFLICT' }] } })
    expect(f.service.store.state(f.canvasId).graph.nodes[0].title).toBe('changed')
  })
  it.each(['unmount', 'root-end', 'revoke'])('stops queued work on %s without writing or cancelling unrelated root tasks', async (action) => {
    const f = await fixture(); await f.approve()
    const release = await f.coordinator.executionScheduler.acquire(f.canvasId, { read: [], write: ['*'] }, new AbortController().signal, () => {})
    const result = f.execute((await f.inspect()).data, [create()])
    await vi.waitFor(() => expect(f.operators.session(f.agent.id).activity.queued).toBe(1))
    if (action === 'unmount') f.operators.unmount((f.operators as any).actors.get(f.agent.id).mount)
    else if (action === 'root-end') { (f.agent as any).status = 'completed'; f.ctx.emit('agent/status', { agent: f.agent }) }
    else {
      const approval = f.operators.session(f.agent.id).approvals[0]
      await f.operators.owner({ action: 'revoke', requestId: randomUUID(), sessionId: f.agent.id, canvasId: f.canvasId, authorityVersion: approval.authorityVersion })
    }
    release()
    expect(await result).toMatchObject({ data: { completed: false } })
    expect(f.service.store.state(f.canvasId).graph.nodes).toHaveLength(0)
    expect(f.agent.cancel).not.toHaveBeenCalled()
  })
  it('revokes at the final synchronous commit guard before Worker submission', async () => {
    const f = await fixture(); await f.approve()
    const original = f.service.mutateGraph.bind(f.service)
    let takeover!: Promise<unknown>
    vi.spyOn(f.service, 'mutateGraph').mockImplementation((canvas, mutation, guard) => original(canvas, mutation, () => {
      takeover = f.coordinator.takeover(canvas); guard?.()
    }))
    expect(await f.execute((await f.inspect()).data, [create()])).toMatchObject({ data: { completed: false, items: [{ status: 'cancelled' }] } })
    await takeover
    expect(await f.service.store.db.all('SELECT mutation_id FROM canvas_mutations')).toHaveLength(0)
    expect(f.coordinator.isSettling(f.canvasId)).toBe(false)
  })
  it('recovers a committed Worker transaction whose caller lost the reply', async () => {
    const f = await fixture(); await f.approve()
    const original = f.service.mutateGraph.bind(f.service)
    vi.spyOn(f.service, 'mutateGraph').mockImplementation(async (...args) => { await original(...args); throw new Error('reply lost') })
    const result = await f.execute((await f.inspect()).data, [create()])
    expect(result).toMatchObject({ data: { completed: true, items: [{ status: 'committed', committedRevision: 1 }] } })
    expect(f.service.store.state(f.canvasId).graph.nodes).toHaveLength(1)
  })
  it('reloads committed SQL after a Worker reply loss before the original cache was updated', async () => {
    const f = await fixture(); await f.approve()
    const original = f.service.store.db.batch.bind(f.service.store.db)
    let lost = false
    vi.spyOn(f.service.store.db, 'batch').mockImplementation(async (...args) => {
      const value = await original(...args)
      if (!lost && args[0].some((statement) => statement.sql.startsWith('INSERT INTO canvas_mutations'))) {
        lost = true; throw new Error('worker response lost before cache update')
      }
      return value
    })
    const command = create()
    expect(await f.execute((await f.inspect()).data, [command])).toMatchObject({ data: { completed: true, items: [{ status: 'committed' }] } })
    expect(f.service.store.state(f.canvasId).graph.nodes[0].id).toBe(command.input.operationId)
    expect((await f.inspect()).data).toMatchObject({ graphRevision: 1, items: [{ id: command.input.operationId }] })
    expect(await f.service.store.db.all('SELECT mutation_id FROM canvas_mutations')).toHaveLength(1)
  })
  it('holds writes closed for an unknown database outcome and resolves only the original mutation', async () => {
    const f = await fixture(); await f.approve()
    const original = f.service.store.db.get.bind(f.service.store.db), requestId = randomUUID()
    vi.spyOn(f.service, 'mutateGraph').mockRejectedValue(new Error('worker disconnected'))
    const read = vi.spyOn(f.service.store.db, 'get').mockImplementation((query, ...args) =>
      query.startsWith('SELECT request_hash,committed_revision') ? Promise.reject(new Error('database disconnected')) : original(query, ...args))
    expect(await f.execute((await f.inspect()).data, [create()], { requestId })).toMatchObject({ data: { status: 'unknown', completed: false, items: [{ code: 'COMMIT_OUTCOME_UNKNOWN' }] } })
    await f.coordinator.takeover(f.canvasId)
    expect(f.coordinator.isSettling(f.canvasId)).toBe(true)
    read.mockRestore()
    expect(await f.call('canvas_api_operation', { requestId, action: 'get' })).toMatchObject({ data: { status: 'interrupted', completed: false } })
    expect(f.coordinator.isSettling(f.canvasId)).toBe(false)
    expect(f.service.store.state(f.canvasId).graph.nodes).toHaveLength(0)
  })
  it('returns admitted receipt on admission persistence cancellation and never claims notStarted', async () => {
    const f = await fixture(); await f.approve()
    const original = f.operators.receipts.persist.bind(f.operators.receipts)
    let first = true
    vi.spyOn(f.operators.receipts, 'persist').mockImplementation(async () => {
      if (first) { first = false; f.operators.suspend(f.canvasId, f.agent.id); throw new Error('save interrupted') }
      return original()
    })
    expect(await f.execute((await f.inspect()).data, [create()])).toMatchObject({ ok: true, data: { status: 'cancelled', completed: false } })
    expect(f.operators.running(f.agent.id)).toBe(false)
    expect(f.service.store.state(f.canvasId).graph.nodes).toHaveLength(0)
  })
  it('runs independent creates through up to four real host workers and preserves original receipt order', async () => {
    const f = await fixture(); await f.approve()
    const events: any[] = [], original = f.coordinator.presentation.hostOperation.bind(f.coordinator.presentation)
    vi.spyOn(f.coordinator.presentation, 'hostOperation').mockImplementation((id, event) => { events.push({ id, event }); original(id, event) })
    const commands = Array.from({ length: 8 }, (_, i) => create(`node${i}`))
    const value = await f.execute((await f.inspect()).data, commands)
    expect(new Set(events.filter((row) => row.event.phase === 'started').map((row) => row.id)).size).toBe(4)
    expect(value.data.items.map((item: any) => item.operationId)).toEqual(commands.map((command) => command.input.operationId))
    expect(value.data.completed).toBe(true)
    const serialEvents = events.length
    await f.execute((await f.inspect()).data, [create(), create()], { executionMode: 'serial' })
    expect(new Set(events.slice(serialEvents).filter((row) => row.event.phase === 'started').map((row) => row.id)).size).toBe(1)
  })
  it('keeps read navigation independent and clears it on revoke', async () => {
    const f = await fixture(); await f.approve('read')
    await f.call('canvas_api_open', { canvasId: f.canvasId, requestId: randomUUID() })
    expect(f.coordinator.presentation.state(f.agent.id).navigation?.canvasId).toBe(f.canvasId)
    expect(f.coordinator.control(f.canvasId).mode).toBe('manual')
    const approval = f.operators.session(f.agent.id).approvals[0]
    await f.operators.owner({ action: 'revoke', requestId: randomUUID(), canvasId: f.canvasId, sessionId: f.agent.id, authorityVersion: approval.authorityVersion })
    expect(f.coordinator.presentation.state(f.agent.id).navigation).toBeUndefined()
  })
  it('merges concurrent open and release requests without repeating navigation or control changes', async () => {
    const f = await fixture(); await f.approve()
    const navigation = vi.spyOn(f.coordinator.presentation, 'navigateRead'), open = { requestId: randomUUID(), canvasId: f.canvasId }
    const a = f.call('canvas_api_open', open), b = f.call('canvas_api_open', open)
    expect(await a).toEqual(await b); expect(navigation).toHaveBeenCalledTimes(1)
    await f.execute((await f.inspect()).data, [create()])
    const before = f.coordinator.control(f.canvasId).epoch, input = { requestId: randomUUID(), canvasId: f.canvasId, expectedEpoch: before }
    const c = f.call('canvas_api_release', input), d = f.call('canvas_api_release', input)
    expect(await c).toEqual(await d)
    expect(f.coordinator.control(f.canvasId).epoch).toBe(before + 1)
    expect(await f.call('canvas_api_release', { ...input, expectedEpoch: before + 1 })).toMatchObject({ error: { code: 'REQUEST_REUSED' } })
  })
  it('requires full oversized detail before editing and bounds 100-command receipts', async () => {
    const f = await fixture(); await f.approve()
    const commands = Array.from({ length: 100 }, (_, i) => create(`node${i}`)), requestId = randomUUID()
    const first = await f.execute((await f.inspect()).data, commands, { requestId })
    expect(first.data.completed).toBe(true)
    let cursor = first.data.next, count = first.data.items.length
    expect(Buffer.byteLength(JSON.stringify(first))).toBeLessThanOrEqual(8192)
    while (cursor) {
      const page = await f.call('canvas_api_operation', { requestId, action: 'get', cursor, limit: 100 })
      expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThanOrEqual(8192)
      count += page.data.items.length; cursor = page.data.next
    }
    expect(count).toBe(100)
    const id = commands[0].input.operationId
    // A long output history is returned as a complete detail body, not an implicit read grant.
    const state = f.service.store.state.bind(f.service.store)
    const history = vi.spyOn(f.service.store, 'state').mockImplementation((canvas) => ({
      ...state(canvas), tasks: Array.from({ length: 60 }, () => ({ id: randomUUID(), nodeId: id, status: 'completed', resultIds: [randomUUID(), randomUUID()] })) as any,
    }))
    const detail = (await f.inspect([id])).data
    history.mockRestore()
    expect(detail.items[0].detail.bodyRef).toBeDefined()
    const update = { tool: 'canvas_update_node', input: { operationId: randomUUID(), nodeId: id, patch: { title: 'new' } } }
    expect(await f.execute(detail, [update])).toMatchObject({ error: { code: 'REFERENCE_INVALID' } })
    let start: number | null = 0
    while (start !== null) start = (await f.call('canvas_api_inspect', { canvasId: f.canvasId, view: 'content', bodyRef: detail.items[0].detail.bodyRef, start })).data.next
    expect(await f.execute(detail, [update])).toMatchObject({ data: { completed: true } })
    expect(f.service.store.state(f.canvasId).graph.nodes.some((node) => node.id === id)).toBe(true)
  })
  it('waits for a real presentation ACK outside the commit queue and preserves committed after takeover', async () => {
    const f = await fixture(); await f.approve()
    const wait = vi.spyOn(f.coordinator.presentation, 'wait').mockImplementation(async (intent) => {
      const view = { sessionId: f.agent.id, canvasId: f.canvasId, epoch: intent.epoch, viewId: 'real-view', sequence: 1, visible: true, following: true }
      f.coordinator.presentation.report(view)
      const control = await f.coordinator.takeover(f.canvasId)
      expect(control.mode).toBe('manual')
      throw new Error('presentation stopped after commit')
    })
    const result = await f.execute((await f.inspect()).data, [create()])
    expect(wait).toHaveBeenCalledTimes(1)
    expect(result).toMatchObject({ data: { completed: true, items: [{ status: 'committed' }], presentation: { status: 'paused' } } })
    expect(f.coordinator.control(f.canvasId).mode).toBe('manual')
  })
  it('requires actual visible ACK to call presentation presented', async () => {
    const f = await fixture(); await f.approve()
    const publish = f.coordinator.presentation.publish.bind(f.coordinator.presentation)
    vi.spyOn(f.coordinator.presentation, 'publish').mockImplementation(async (...args) => {
      const intent = await publish(...args)
      if (args[1].endsWith(':result')) {
        const view = { sessionId: f.agent.id, canvasId: f.canvasId, epoch: intent.epoch, viewId: 'real-view', sequence: 1, visible: true, following: true }
        f.coordinator.presentation.reportPresence(view.viewId, f.agent.id, true); f.coordinator.presentation.report(view)
        f.coordinator.presentation.ack({ ...view, presentationId: intent.id, graphRevision: intent.graphRevision, status: 'presented' })
      }
      return intent
    })
    expect(await f.execute((await f.inspect()).data, [create()])).toMatchObject({ data: { completed: true, presentation: { status: 'presented' } } })
  })
})
