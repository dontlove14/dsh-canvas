import { randomUUID } from 'node:crypto'
import { CanvasError } from '../store'
import { hash } from '../persistence/database'
import type { CanvasService } from '../service'
import { GenerationParamsSchema, TtsParamsSchema, isTtsParams, type CanvasNode } from '../../shared/contracts'
import { API_LIMITS, API_SCHEMAS } from '../../shared/canvasApi/contracts'
import type { z } from 'zod'
import { resourceFingerprint } from '../agent/executionScheduler'
import { referenceDependencyCatalog } from '../agent/references'

export interface SnapshotScope { sessionId: string; mountId: string; canvasId: string; authorityVersion: number; epoch: number; readAccessId?: string }
export interface ReadSnapshot extends SnapshotScope {
  id: string; revision: number; nodes: Set<string>; assets: Set<string>; fingerprints: Map<string, string>; promptRead: Set<string>; assetHashes: Map<string, string>
}
type Cursor = { scope: string; snapshotId?: string; offset: number; query: string; rows: unknown[]; revision: string; bytes?: number }
type Grant = { type: string; id: string; fingerprint: string; sha256?: string; promptComplete?: boolean }
type Body = { snapshotId: string; value: string; nodeId?: string; grant?: Grant; next: number }
/** Opaque references are held by the host, never decoded into client-selected resources. */
export class OperatorSnapshots {
  private snapshots = new Map<string, ReadSnapshot>()
  private cursors = new Map<string, Cursor>()
  private bodies = new Map<string, Body>()
  constructor(readonly service: CanvasService) {}
  scope(value: SnapshotScope) { return JSON.stringify(value) }
  clear(sessionId: string, canvasId?: string) {
    for (const snap of [...this.snapshots.values()]) if (snap.sessionId === sessionId && (!canvasId || snap.canvasId === canvasId)) this.remove(snap.id)
    for (const [id, cursor] of this.cursors) if (cursor.scope.includes(JSON.stringify(sessionId))) this.cursors.delete(id)
  }
  private remove(id: string) {
    this.snapshots.delete(id)
    for (const [ref, body] of this.bodies) if (body.snapshotId === id) this.bodies.delete(ref)
    for (const [ref, cursor] of this.cursors) if (cursor.snapshotId === id) this.cursors.delete(ref)
  }
  get(id: string, scope: SnapshotScope) {
    const snapshot = this.snapshots.get(id)
    if (!snapshot) throw new CanvasError('读取快照已过期', 409, 'SNAPSHOT_EXPIRED')
    for (const key of ['sessionId', 'mountId', 'canvasId', 'authorityVersion', 'epoch', 'readAccessId'] as const)
      if (snapshot[key] !== scope[key]) throw new CanvasError('快照权限已失效', 409, 'SNAPSHOT_EXPIRED')
    if (snapshot.revision !== this.service.store.state(scope.canvasId).graphRevision) throw new CanvasError('画布已变化，请重新读取', 409, 'SNAPSHOT_STALE')
    return snapshot
  }
  private make(scope: SnapshotScope) {
    while ([...this.snapshots.values()].filter((snap) => snap.sessionId === scope.sessionId).length >= API_LIMITS.snapshotsPerSession)
      this.remove([...this.snapshots.values()].find((snap) => snap.sessionId === scope.sessionId)!.id)
    const snapshot: ReadSnapshot = { ...scope, id: randomUUID(), revision: this.service.store.state(scope.canvasId).graphRevision,
      nodes: new Set(), assets: new Set(), fingerprints: new Map(), promptRead: new Set(), assetHashes: new Map() }
    this.snapshots.set(snapshot.id, snapshot); return snapshot
  }
  private reference(snapshot: ReadSnapshot, value: string, nodeId?: string, grant?: Grant) {
    if (this.bodies.size >= 4096 || [...this.bodies.values()].reduce((sum, body) => sum + Buffer.byteLength(body.value), 0) + Buffer.byteLength(value) > API_LIMITS.maxReadStateBytes)
      throw new CanvasError('读取正文容量已满，请缩小读取范围', 429, 'STATE_FULL')
    const bodyRef = randomUUID()
    this.bodies.set(bodyRef, { snapshotId: snapshot.id, value, nodeId, grant, next: 0 })
    return { bodyRef, length: value.length, sha256: hash(value) }
  }
  private prompt(snapshot: ReadSnapshot, node: CanvasNode) {
    if (Buffer.byteLength(node.prompt) > 1000) return this.reference(snapshot, node.prompt, node.id)
    return node.prompt
  }
  private grant(snapshot: ReadSnapshot, grant: Grant) {
    if (grant.type === 'node') snapshot.nodes.add(grant.id)
    if (grant.type === 'asset') snapshot.assets.add(grant.id)
    snapshot.fingerprints.set(`${grant.type}:${grant.id}`, grant.fingerprint)
    if (grant.sha256) snapshot.assetHashes.set(grant.id, grant.sha256)
    if (grant.promptComplete) snapshot.promptRead.add(grant.id)
  }
  private putCursor(cursor: Cursor) {
    const bytes = cursor.bytes ?? Buffer.byteLength(JSON.stringify(cursor.rows))
    if (bytes > API_LIMITS.maxReadStateBytes) throw new CanvasError('读取摘要容量已满，请缩小读取范围', 429, 'STATE_FULL')
    let used = [...this.cursors.values()].reduce((sum, item) => sum + (item.bytes ?? 0), 0)
    while (this.cursors.size && (this.cursors.size >= 4096 || used + bytes > API_LIMITS.maxReadStateBytes)) {
      const id = this.cursors.keys().next().value!
      used -= this.cursors.get(id)!.bytes ?? 0; this.cursors.delete(id)
    }
    cursor.bytes = bytes
    const id = randomUUID(); this.cursors.set(id, cursor); return id
  }
  private page(rows: unknown[], offset: number, limit: number, metadata: object, next: (offset: number) => string) {
    const items: unknown[] = []
    while (offset + items.length < rows.length && items.length < limit) {
      const value = rows[offset + items.length]
      if (Buffer.byteLength(JSON.stringify({ ok: true, apiVersion: '1.0', data: { ...metadata, items: [...items, value], next: randomUUID() } })) > 7800) break
      items.push(value)
    }
    if (!items.length && offset < rows.length) throw new CanvasError('单项摘要超过输出限制', 413, 'LIMIT_EXCEEDED')
    return { ...metadata, items, next: offset + items.length < rows.length ? next(offset + items.length) : null }
  }
  async catalog(sessionId: string, mountId: string, input: z.infer<typeof API_SCHEMAS.canvas_api_catalog>) {
    const catalog = await this.service.store.catalog(), revision = hash(catalog), scope = JSON.stringify([sessionId, mountId])
    let cursor = input.cursor ? this.cursors.get(input.cursor) : undefined
    if (input.cursor && (!cursor || cursor.scope !== scope || cursor.query !== input.query || cursor.revision !== revision))
      throw new CanvasError('目录已变化或游标失效', 409, 'CATALOG_CHANGED')
    const rows = cursor?.rows ?? catalog.canvases.filter((row) => row.name.includes(input.query)).map((row) =>
      ({ id: row.id, name: row.name, folderId: row.folderId, revision: row.revision }))
    cursor ??= { scope, query: input.query, revision, rows, offset: 0 }
    return this.page(rows, cursor.offset, input.limit, { revision, total: rows.length }, (offset) => this.putCursor({ ...cursor!, offset }))
  }
  async inspect(scope: SnapshotScope, input: z.infer<typeof API_SCHEMAS.canvas_api_inspect>) {
    if (input.view === 'content') {
      const body = this.bodies.get(input.bodyRef!)
      if (!body) throw new CanvasError('正文引用已失效', 409, 'SNAPSHOT_EXPIRED')
      const snapshot = this.get(body.snapshotId, scope), start = input.start!
      if (start > body.next || start > body.value.length) throw new CanvasError('正文需按原顺序完整读取', 400, 'INPUT_INVALID')
      let end = Math.min(start + 2000, body.value.length)
      if (end < body.value.length && /[\uD800-\uDBFF]/.test(body.value[end - 1])) end--
      while (Buffer.byteLength(JSON.stringify(body.value.slice(start, end))) > 6000) end--
      if (end < body.value.length && /[\uD800-\uDBFF]/.test(body.value[end - 1])) end--
      body.next = Math.max(body.next, end)
      if (end === body.value.length && body.nodeId) snapshot.promptRead.add(body.nodeId)
      if (end === body.value.length && body.grant) this.grant(snapshot, body.grant)
      return { snapshotId: snapshot.id, start, end, next: end < body.value.length ? end : null, content: body.value.slice(start, end) }
    }
    const state = this.service.store.state(scope.canvasId)
    const query = hash({ view: input.view, nodeIds: input.nodeIds, assetIds: input.assetIds })
    const existing = input.cursor ? this.cursors.get(input.cursor) : undefined
    if (input.cursor && (!existing || existing.scope !== this.scope(scope) || existing.query !== query)) throw new CanvasError('游标不属于本次读取', 409, 'SNAPSHOT_EXPIRED')
    const snapshot = existing ? this.get(existing.snapshotId!, scope) : this.make(scope)
    let rows = existing?.rows
    if (!rows) {
      if (input.view === 'list') rows = state.graph.nodes.map((node) => ({ id: node.id, kind: node.kind, title: node.title, position: node.position }))
      else {
        const nodes = [...new Set(input.nodeIds ?? [])].map((id) => {
          const node = state.graph.nodes.find((node) => node.id === id)
          if (!node) throw new CanvasError('所选节点不存在', 404, 'REFERENCE_INVALID')
          const model = this.service.store.listModels().find((model) => model.id === node.modelId)
          const keys = node.params && isTtsParams(node.params) ? Object.keys(TtsParamsSchema.shape).filter((key) => key !== 'reference_id') : Object.keys(GenerationParamsSchema.shape)
          const params = node.params ? Object.fromEntries(Object.entries(node.params).filter(([key]) => keys.includes(key))) : null
          return { type: 'node', id, kind: node.kind, title: node.title, position: node.position, prompt: this.prompt(snapshot, node),
            params: params && Buffer.byteLength(JSON.stringify(params)) > 1000 ? this.reference(snapshot, JSON.stringify(params)) : params,
            model: model ? { id: model.id, name: model.name, kind: model.kind } : null, assetId: node.assetId, selectedResultId: node.selectedResultId,
            references: state.graph.edges.filter((edge) => edge.target === id).map((edge) => ({ source: edge.source, assetId: edge.assetId })),
            outputs: state.tasks.filter((task) => task.nodeId === id).map((task) => ({ taskId: task.id, status: task.status, assetIds: task.resultIds,
              selected: task.resultIds.includes(node.selectedResultId ?? node.assetId ?? ''), provenance: 'original-task-snapshot' })),
          }
        })
        const dependencies = referenceDependencyCatalog(state)
        const assets = await Promise.all([...new Set(input.assetIds ?? [])].map(async (id) => {
          const asset = state.assets.find((asset) => asset.id === id)
          if (!asset) throw new CanvasError('所选素材不存在', 404, 'REFERENCE_INVALID')
          const locator = await this.service.store.locator(scope.canvasId, id)
          if (!locator.sha256 || !await this.service.store.publishedAsset(scope.canvasId, id)) throw new CanvasError('素材原文件不可用', 409, 'REFERENCE_INVALID')
          const provenance = dependencies.find((row) => row.assetId === id)
          return { type: 'asset', id, source: asset.nodeId, kind: asset.kind, sha256: locator.sha256, ready: true,
            token: `{{asset:${id}}}`, provenance: provenance?.provenance, originTaskId: provenance?.originTaskId,
            dependencies: provenance?.dependencies.map((ref) => ({ assetId: ref.assetId, available: ref.available })) ?? [] }
        }))
        rows = [...nodes, ...assets].map((row) => {
          const grant: Grant = { type: row.type, id: row.id, fingerprint: resourceFingerprint(`${row.type}:${row.id}`, state.graph, state.assets),
            ...('sha256' in row ? { sha256: row.sha256 } : {}), ...('prompt' in row ? { promptComplete: typeof row.prompt === 'string' } : {}) }
          return Buffer.byteLength(JSON.stringify(row)) > 4500
            ? { type: row.type, id: row.id, detail: this.reference(snapshot, JSON.stringify(row), undefined, grant) } : row
        })
      }
    }
    const cursor: Cursor = { scope: this.scope(scope), snapshotId: snapshot.id, offset: existing?.offset ?? 0, query, rows, revision: String(snapshot.revision) }
    const page = this.page(rows, cursor.offset, input.limit, { snapshotId: snapshot.id, graphRevision: snapshot.revision, epoch: scope.epoch, total: rows.length,
      assetCount: state.assets.length, taskCount: state.tasks.length }, (offset) => this.putCursor({ ...cursor, offset }))
    if (input.view === 'detail') for (const row of page.items as Array<{ type: string; id: string; detail?: unknown; sha256?: string; prompt?: unknown }>) {
      if (!row.detail) this.grant(snapshot, { type: row.type, id: row.id, fingerprint: resourceFingerprint(`${row.type}:${row.id}`, state.graph, state.assets),
        sha256: row.sha256, promptComplete: row.type === 'node' && typeof row.prompt === 'string' })
    }
    this.get(snapshot.id, scope)
    return page
  }
}
