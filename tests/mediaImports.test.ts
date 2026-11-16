import { afterEach, expect, it, vi } from 'vitest'
import { mkdtemp, rm, readFile, unlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { Readable } from 'node:stream'
import { CanvasService } from '../src/host/service'
import { fakeFactory, initialize, cloudPath, storageInput } from './support/objectStorage'
import type { CanvasNode, MediaKind } from '../src/shared/contracts'
import { BUILTIN_MODELS, providerFor } from '../src/shared/modelCatalog'
import { defaultParams } from '../src/shared/contracts'
import type { MediaImportInput } from '../src/shared/mediaImports'
import { sql } from '../src/host/persistence/database'

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aZAAAAABJRU5ErkJggg==', 'base64')
const cleanup: Array<() => Promise<void>> = []
afterEach(async () => { vi.restoreAllMocks(); for (const dispose of cleanup.splice(0).reverse()) await dispose() })
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'canvas-media-imports-'))
  cleanup.push(() => rm(root, { recursive: true, force: true }))
  const config = { dataDir: root, maxConcurrentTasks: 1, pollIntervalMs: 50, requestTimeoutMs: 1000, maxMediaBytes: 100000, maxReferenceBytes: 10000 }
  const factory = fakeFactory(root)
  const service = new CanvasService(config, undefined, factory)
  await initialize(service); cleanup.push(() => service.close())
  await service.store.ensureCanvas('source', '源画布'); await service.store.ensureCanvas('target', '目标画布')
  return { service, config, factory }
}
async function resource(service: CanvasService, name = '参考图') {
  const node: CanvasNode = { id: randomUUID(), kind: 'image-asset', title: name, position: { x: 0, y: 0 }, modelId: null, params: null, prompt: '', assetId: null, selectedResultId: null }
  await service.store.update('source', (state) => state.graph.nodes.push(node))
  const asset = await service.store.saveMedia(Readable.from([png]), { id: randomUUID(), kind: 'image', filename: 'reference.png', nodeId: node.id, taskId: null, createdAt: 1, width: 1, height: 1 }, 10000, 'image')
  await service.store.update('source', (state) => { state.assets.push(asset); state.graph.nodes.find((item) => item.id === node.id)!.assetId = asset.id })
  return { node, asset }
}
async function input(service: CanvasService): Promise<MediaImportInput> {
  const { items } = await service.mediaImports.browse('source')
  return { requestId: randomUUID(), items: items.map((item) => ({ canvasId: 'source', assetId: item.asset.id, sha256: item.sha256 })), position: { x: 30, y: 70 } }
}
async function approve(service: CanvasService, assetId: string, provider: 'bytedance' | 'byteplus' = 'bytedance') {
  await service.reviews.saveSettings({ provider, revision: 0, projectName: 'test', accessKeyId: 'ak', accessKeySecret: 'sk' })
  const submitted = await service.reviews.submit('source', { requestId: randomUUID(), assetId, provider, groupType: 'AIGC' })
  const job = await service.reviews.job('source', submitted.id)
  job.status = 'active'; job.providerAssetId = `official-${provider}`; job.groupId = `official-group-${provider}`; job.issued = true
  await service.reviews.saveJob(job)
  return job
}
it('makes an independent uploaded copy and one graph commit; source deletion cannot break it', async () => {
  const { service } = await fixture(), original = await resource(service)
  const ddl = await service.store.db.all("SELECT sql FROM sqlite_master WHERE sql IS NOT NULL ORDER BY name")
  const revision = service.store.state('target').graphRevision
  const request = await input(service)
  const [result, replay] = await Promise.all([service.mediaImports.copy('target', request), service.mediaImports.copy('target', request)])
  expect(replay).toEqual(result)
  const state = service.store.state('target'), node = state.graph.nodes[0], asset = state.assets[0]
  expect(state.graphRevision).toBe(revision + 1); expect(state.graph.nodes).toHaveLength(1)
  expect(node).toMatchObject({ kind: 'image-asset', title: original.node.title, prompt: '', modelId: null, params: null, selectedResultId: null, position: request.position })
  expect(asset).toMatchObject({ nodeId: node.id, taskId: null, width: 1, height: 1 })
  expect(asset.id).not.toBe(original.asset.id); expect(node.id).not.toBe(original.node.id)
  expect(state.graph.edges).toEqual([]); expect(state.tasks).toEqual([])
  const source = await service.store.locator('source', original.asset.id), destination = await service.store.locator('target', asset.id)
  expect(destination.objectKey).not.toBe(source.objectKey); expect(destination.sha256).toBe(source.sha256)
  expect(await service.store.db.get('SELECT origin_kind FROM canvas_assets WHERE id=?', [asset.id])).toEqual({ origin_kind: 'uploaded' })
  await unlink(await cloudPath(service.store, original.asset.id))
  await service.store.catalogCommand({ requestId: randomUUID(), operation: 'canvas-delete', id: 'source', revision: 0 })
  expect(await service.store.objects.read(destination, 10000)).toEqual(png)
  expect(await service.mediaImports.copy('target', request)).toEqual(result)
  expect(await service.store.db.all("SELECT sql FROM sqlite_master WHERE sql IS NOT NULL ORDER BY name")).toEqual(ddl)
})
it('lists concrete generated historical results and imports them without generation settings or history', async () => {
  const { service } = await fixture(), first = await resource(service), second = await resource(service)
  const model = BUILTIN_MODELS.find((item) => item.kind === 'image')!
  await service.store.update('source', (state) => {
    state.graph.nodes = [ { ...first.node, kind: 'image-generation', assetId: null, selectedResultId: second.asset.id, modelId: model.id,
      prompt: '私有生成提示词', params: defaultParams(model) } ]
    state.tasks.push({ id: randomUUID(), nodeId: first.node.id, workspaceId: 'source', status: 'completed',
      resultIds: [first.asset.id, second.asset.id], createdAt: 1, updatedAt: 2,
      snapshot: { model, prompt: '原始提示词', params: defaultParams(model), referenceIds: [] } })
  })
  const choices = await service.mediaImports.browse('source')
  expect(choices.items.map((item) => item.asset.id)).toEqual([first.asset.id, second.asset.id])
  expect(JSON.stringify(choices)).not.toContain('提示词')
  const request = await input(service), result = await service.mediaImports.copy('target', request)
  expect(service.store.state('target').graph.nodes.map((node) => [node.kind, node.prompt, node.selectedResultId])).toEqual([
    ['image-asset', '', null], ['image-asset', '', null],
  ])
  expect(result.assetIds).toHaveLength(2)
})
it.each(['bytedance', 'byteplus'] as const)('inherits approved %s identities into independent records and generation bindings', async (provider) => {
  const { service } = await fixture(), { asset } = await resource(service)
  const original = await approve(service, asset.id, provider)
  const result = await service.mediaImports.copy('target', await input(service))
  const page = await service.reviews.page('target'), copy = page.items[0]
  expect(copy).toMatchObject({ canvasId: 'target', assetId: result.assetIds[0], status: 'active', providerAssetId: original.providerAssetId, groupId: original.groupId, provider, profileId: original.profileId })
  expect(copy.id).not.toBe(original.id); expect(copy.requestId).not.toBe(original.requestId)
  await service.reviews.db.batch([sql('DELETE FROM review_requests WHERE job_id=?', [original.id]), sql('DELETE FROM review_jobs WHERE canvas_id=?', ['source'])])
  const model = BUILTIN_MODELS.find((item) => item.protocol === 'seedance-video' && providerFor(item)?.id === provider)!
  const requestId = randomUUID()
  await service.reviews.pin('target', requestId, 'hash', { model, prompt: '新片段', params: defaultParams(model), referenceIds: result.assetIds })
  const binding = await service.reviews.db.get('SELECT payload FROM generation_review_bindings WHERE request_id=?', [requestId])
  expect(JSON.parse(binding.payload).references[0]).toMatchObject({ assetId: result.assetIds[0], reviewId: copy.id, providerAssetId: original.providerAssetId })
})
it('does not inherit pending, rejected, mismatched-byte or former-domain approvals', async () => {
  const { service } = await fixture(), { asset } = await resource(service)
  const original = await approve(service, asset.id)
  original.status = 'failed'; await service.reviews.saveJob(original)
  expect((await service.reviews.copyApprovals('source', asset.id, original.locator.sha256))).toEqual([])
  original.status = 'processing'; await service.reviews.saveJob(original)
  expect((await service.reviews.copyApprovals('source', asset.id, original.locator.sha256))).toEqual([])
  original.status = 'active'; await service.reviews.saveJob(original)
  expect((await service.reviews.copyApprovals('source', asset.id, '0'.repeat(64)))).toEqual([])
  await service.reviews.saveSettings({ provider: 'bytedance', revision: 1, projectName: 'another', accessKeyId: 'new-ak', accessKeySecret: 'new-sk' })
  const result = await service.mediaImports.copy('target', await input(service))
  expect((await service.reviews.page('target')).items).toEqual([])
  expect(result.assetIds).toHaveLength(1)
})
it('resumes a partially prepared batch after restart with the same frozen files, IDs and one insertion', async () => {
  const f = await fixture(), { service } = f
  await resource(service, '一'); const second = await resource(service, '二')
  const request = await input(service), publish = service.store.objects.copy.bind(service.store.objects)
  let count = 0
  vi.spyOn(service.store.objects, 'copy').mockImplementation(async (source, target) => {
    if (++count === 2) throw new Error('模拟网络中断')
    return publish(source, target)
  })
  await expect(service.mediaImports.copy('target', request)).rejects.toThrow('网络中断')
  expect(service.store.state('target').graph.nodes).toEqual([])
  const row = await service.store.db.get('SELECT result_json FROM catalog_mutations WHERE request_id=?', [request.requestId])
  const plan = JSON.parse(row.result_json)
  await service.store.update('source', (state) => { state.graph.nodes[0].assetId = second.asset.id })
  await service.close()
  const resumed = new CanvasService(f.config, undefined, f.factory)
  await initialize(resumed); cleanup.push(() => resumed.close())
  const result = await resumed.mediaImports.copy('target', request)
  expect(result.assetIds).toEqual(plan.items.map((item: any) => item.asset.id))
  expect(resumed.store.state('target').graph.nodes).toHaveLength(2)
  expect((await resumed.mediaImports.copy('target', request)).nodeIds).toEqual(result.nodeIds)
  expect(await readFile(await cloudPath(resumed.store, result.assetIds[0]))).toEqual(png)
})
it('streams across storage providers and rejects unavailable sources, hash changes, duplicates and reused requests', async () => {
  const { service } = await fixture(); await resource(service)
  const request = await input(service)
  await service.store.setStorage(storageInput(1, 'another-bucket'))
  const result = await service.mediaImports.copy('target', request)
  const src = await service.store.locator('source', request.items[0].assetId), dst = await service.store.locator('target', result.assetIds[0])
  expect(dst.providerId).not.toBe(src.providerId); expect(await service.store.objects.read(dst, 10000)).toEqual(png)
  await expect(service.mediaImports.copy('target', { ...request, position: { x: 99, y: 70 } })).rejects.toMatchObject({ code: 'REQUEST_REUSED' })
  await expect(service.mediaImports.copy('target', { ...request, requestId: randomUUID(), items: [...request.items, ...request.items] })).rejects.toThrow('重复')
  await expect(service.mediaImports.copy('target', { ...request, requestId: randomUUID(), items: [{ ...request.items[0], sha256: '0'.repeat(64) }] })).rejects.toMatchObject({ code: 'SOURCE_CHANGED' })
  await expect(service.mediaImports.browse('missing')).rejects.toMatchObject({ code: 'CANVAS_NOT_FOUND' })
  await service.store.db.batch([sql("UPDATE canvases SET owner_id='different-owner' WHERE id='source'")])
  await expect(service.mediaImports.browse('source')).rejects.toMatchObject({ code: 'CANVAS_NOT_FOUND' })
})
it.each(['audio', 'video'] as const)('preserves %s bytes and metadata as an uploaded resource', async (kind: MediaKind) => {
  const { service } = await fixture()
  const bytes = kind === 'video'
    ? Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypisom0000isommp42'), Buffer.alloc(80)])
    : Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WAVEfmt '), Buffer.alloc(80)])
  const node: CanvasNode = { id: randomUUID(), kind: `${kind}-asset`, title: '镜头与对白', position: { x: 0, y: 0 }, modelId: null, params: null, prompt: '', assetId: null, selectedResultId: null }
  await service.store.update('source', (state) => state.graph.nodes.push(node))
  const asset = await service.store.saveMedia(Readable.from([bytes]), { id: randomUUID(), kind, filename: `媒体.${kind === 'video' ? 'mp4' : 'wav'}`,
    nodeId: node.id, taskId: null, createdAt: 1, duration: 12, ...(kind === 'video' ? { width: 1920, height: 1080 } : {}) }, 10000, kind)
  await service.store.update('source', (state) => { state.assets.push(asset); state.graph.nodes[0].assetId = asset.id })
  const result = await service.mediaImports.copy('target', await input(service))
  expect(service.store.state('target').graph.nodes[0].kind).toBe(`${kind}-asset`)
  expect(service.store.state('target').assets[0]).toMatchObject({ kind, duration: 12, mime: asset.mime })
  expect(await service.store.objects.read(await service.store.locator('target', result.assetIds[0]), 10000)).toEqual(bytes)
})
it('keeps a LivenessFace official group and recovers across the review/main database commit gap', async () => {
  const f = await fixture(), { service } = f, { asset } = await resource(service)
  const job = await approve(service, asset.id)
  job.groupType = 'LivenessFace'; await service.reviews.saveJob(job)
  const request = await input(service)
  vi.spyOn(service.store, 'update').mockRejectedValueOnce(new Error('模拟主库提交中断'))
  await expect(service.mediaImports.copy('target', request)).rejects.toThrow('主库提交中断')
  const prepared = await service.reviews.page('target')
  expect(prepared.items).toHaveLength(1); expect(service.store.state('target').graph.nodes).toHaveLength(0)
  await service.close()
  const resumed = new CanvasService(f.config, undefined, f.factory)
  await initialize(resumed); cleanup.push(() => resumed.close())
  await resumed.mediaImports.copy('target', request)
  const page = await resumed.reviews.page('target')
  expect(page.items).toHaveLength(1)
  expect(page.items[0]).toMatchObject({ id: prepared.items[0].id, groupType: 'LivenessFace', groupId: job.groupId, providerAssetId: job.providerAssetId })
})
it('deduplicates shared-node assets and keeps source/read and destination/manual guards on the route', async () => {
  const { service } = await fixture(), { node, asset } = await resource(service)
  await service.store.update('source', (state) => state.graph.nodes.push({ ...node, id: randomUUID(), assetId: asset.id }))
  expect((await service.mediaImports.browse('source')).items).toHaveLength(1)
  const request = await input(service)
  const manual = vi.fn(async (_request: Request, operation: () => Promise<Response>) => Response.json({ code: 'CANVAS_READ_ONLY' }, { status: 409 }))
  service.agentControl = { manual } as any
  const denied = await service.handle(new Request('http://localhost/api/canvas/v2/import-media?canvas=target', { method: 'POST', body: JSON.stringify(request) }))
  expect(denied.status).toBe(409); expect(manual).toHaveBeenCalledOnce()
  service.agentControl = undefined
  expect(service.store.state('target').graph.nodes).toHaveLength(0)
  await service.store.db.batch([sql("UPDATE canvases SET owner_id='other' WHERE id='target'")])
  await expect(service.mediaImports.copy('target', request)).rejects.toMatchObject({ code: 'CANVAS_NOT_FOUND' })
})
