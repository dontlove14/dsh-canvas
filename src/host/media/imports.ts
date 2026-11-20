import { randomUUID } from 'node:crypto'
import { CanvasError, type Store } from '../store'
import { hash, sql } from '../persistence/database'
import type { Asset, CanvasNode } from '../../shared/contracts'
import type { ObjectLocator } from '../../shared/objectStorage'
import type { ImportMediaItem, MediaImportInput, MediaImportResult } from '../../shared/mediaImports'
import type { ReviewJob, ReviewStore } from '../review/store'

interface CopyItem { source: ObjectLocator; asset: Asset; node: CanvasNode; approvals: ReviewJob[] }
interface CopyPlan { canvasId: string; storageId: string; items: CopyItem[]; completed: boolean }
export interface ImportGuard { signal?: AbortSignal; guard?: () => void }

/** Reuse the catalog receipt journal; graph/asset schemas and generation jobs stay unchanged. */
export class MediaImports {
  private running = new Map<string, Promise<MediaImportResult>>()
  constructor(private store: Store, private reviews: ReviewStore, private limit: number) {}
  async accessible(canvasId: string) {
    const row = await this.store.db.get('SELECT id FROM canvases WHERE id=? AND owner_id=? AND deleted_at IS NULL', [canvasId, this.store.owner])
    if (!row) throw new CanvasError('源画布不存在或不可访问', 404, 'CANVAS_NOT_FOUND')
  }
  async browse(canvasId: string): Promise<{ items: ImportMediaItem[] }> {
    await this.accessible(canvasId)
    const state = this.store.state(canvasId)
    const items: ImportMediaItem[] = []
    const seen = new Set<string>()
    for (const node of state.graph.nodes) {
      const ids = new Set([...(node.assetId ? [node.assetId] : []),
        ...state.tasks.filter((task) => task.nodeId === node.id).flatMap((task) => task.resultIds)])
      for (const id of ids) {
        const asset = state.assets.find((item) => item.id === id)
        if (!asset || seen.has(id)) continue
        const row = await this.store.db.get("SELECT file_hash FROM canvas_assets WHERE canvas_id=? AND id=? AND file_state='ready'", [canvasId, id])
        if (row) { seen.add(id); items.push({ canvasId, nodeId: node.id, nodeTitle: node.title, sha256: row.file_hash,
          asset: { ...asset, taskId: null } }) }
      }
    }
    return { items }
  }
  /** Read-only admission shared by main dispatch and actual copying. */
  async preflight(canvasId: string, input: Pick<MediaImportInput, 'items'>, options: ImportGuard = {}) {
    const check = () => { options.signal?.throwIfAborted(); options.guard?.() }
    check(); await this.accessible(canvasId)
    const seen = new Set<string>(), candidates: ImportMediaItem[] = []
    for (const selection of input.items) {
      check()
      if (selection.canvasId === canvasId) throw new CanvasError('请选择其他画布的素材')
      const key = `${selection.canvasId}:${selection.assetId}`
      if (seen.has(key)) throw new CanvasError('不能重复选择同一份素材')
      seen.add(key)
      const candidate = (await this.browse(selection.canvasId)).items.find((item) => item.asset.id === selection.assetId)
      if (!candidate || candidate.sha256 !== selection.sha256) throw new CanvasError('选择的素材已不可用，请重新选择', 409, 'SOURCE_CHANGED')
      if (candidate.asset.bytes > this.limit) throw new CanvasError('选择的素材超过单文件大小限制', 413)
      const locator = await this.store.locator(selection.canvasId, selection.assetId)
      if (locator.sha256 !== selection.sha256) throw new CanvasError('选择的素材内容发生变化', 409, 'SOURCE_CHANGED')
      candidates.push(candidate)
    }
    check()
    return candidates
  }
  copy(canvasId: string, input: MediaImportInput, options: ImportGuard = {}): Promise<MediaImportResult> {
    const key = `${canvasId}:${input.requestId}`, requestHash = hash({ canvasId, ...input })
    const existing = this.running.get(key)
    // Also validate concurrent uses of the same request ID against the journal.
    if (existing) return existing.then(async () => this.execute(canvasId, input, requestHash, options))
    const work = this.execute(canvasId, input, requestHash, options)
    this.running.set(key, work)
    void work.finally(() => { if (this.running.get(key) === work) this.running.delete(key) }).catch(() => {})
    return work
  }
  private async execute(canvasId: string, input: MediaImportInput, requestHash: string, options: ImportGuard): Promise<MediaImportResult> {
    const check = () => { options.signal?.throwIfAborted(); options.guard?.() }
    check()
    await this.accessible(canvasId)
    let plan = await this.store.serial(async (): Promise<CopyPlan | null> => {
      const row = await this.store.db.get('SELECT * FROM catalog_mutations WHERE owner_id=? AND request_id=?', [this.store.owner, input.requestId])
      if (!row) return null
      if (row.operation !== 'media-import' || row.request_hash !== requestHash) throw new CanvasError('引入请求 ID 已用于其他内容', 409, 'REQUEST_REUSED')
      return JSON.parse(row.result_json)
    })
    if (!plan) {
      const candidates = await this.preflight(canvasId, input, options)
      const items: CopyItem[] = []
      for (const [index, selection] of input.items.entries()) {
        const candidate = candidates[index]
        const source = await this.store.locator(selection.canvasId, selection.assetId)
        if (source.sha256 !== selection.sha256) throw new CanvasError('选择的素材内容发生变化', 409, 'SOURCE_CHANGED')
        const record = await this.store.storageRecord(source.providerId)
        source.credentialRef = record.readCredentialRef ?? record.credentialRef
        const asset: Asset = { ...candidate.asset, id: randomUUID(), nodeId: randomUUID(), taskId: null, createdAt: Date.now() }
        const node: CanvasNode = { id: asset.nodeId!, kind: `${asset.kind}-asset`, title: candidate.nodeTitle,
          position: { x: input.position.x + (index % 4) * 380, y: input.position.y + Math.floor(index / 4) * 580 },
          prompt: '', modelId: null, params: null, assetId: asset.id, selectedResultId: null }
        items.push({ source, asset, node, approvals: await this.reviews.copyApprovals(selection.canvasId, selection.assetId, source.sha256) })
      }
      plan = await this.store.serial(async () => {
        const next: CopyPlan = { canvasId, storageId: await this.store.currentStorageTarget(canvasId), items, completed: false }
        check()
        await this.store.db.batch([sql('INSERT INTO catalog_mutations VALUES(?,?,?,?,?,?,?,?)',
          [this.store.owner, input.requestId, 'media-import', 'canvas', canvasId, requestHash, JSON.stringify(next), Date.now()])])
        return next
      })
    }
    const result: MediaImportResult = { requestId: input.requestId, nodeIds: plan.items.map((item) => item.node.id), assetIds: plan.items.map((item) => item.asset.id) }
    if (plan.completed) return result
    if (options.guard || options.signal) await this.preflight(canvasId, input, options)
    const assets: Asset[] = []
    for (const item of plan.items) {
      check()
      await this.accessible(canvasId)
      const asset = await this.store.publish(canvasId, item.asset, item.source,
        { bytes: item.source.bytes, mime: item.source.mime, fileHash: item.source.sha256 }, options.signal, plan.storageId, item.node.title, check)
      assets.push(asset)
      check()
      await this.reviews.inheritApprovals(item.approvals, canvasId, asset, await this.store.locator(canvasId, asset.id), check)
    }
    await this.store.update(canvasId, async (state) => {
      if (options.guard || options.signal) await this.preflight(canvasId, input, options)
      await this.accessible(canvasId)
      for (const [index, item] of plan.items.entries()) {
        if (state.graph.nodes.some((node) => node.id === item.node.id)) throw new CanvasError('引入节点身份冲突', 409, 'IMPORT_CONFLICT')
        state.graph.nodes.push(item.node)
        state.assets = state.assets.filter((asset) => asset.id !== item.asset.id)
        state.assets.push(assets[index])
      }
    }, () => [sql('UPDATE catalog_mutations SET result_json=? WHERE owner_id=? AND request_id=? AND request_hash=?',
      [JSON.stringify({ ...plan, completed: true }), this.store.owner, input.requestId, requestHash], 'run', 1)], check)
    return result
  }
  async drain() { await Promise.allSettled(this.running.values()) }
}
