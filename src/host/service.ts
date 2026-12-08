import { randomUUID } from 'node:crypto'
import { rm } from 'node:fs/promises'
import { Readable } from 'node:stream'
import { z } from 'zod'
import { API_ROOT, IdSchema, WorkspaceIdSchema, ModelInputSchema, CanvasGraphSchema, TRACKED_STATUSES, validateGeneration, validateGraph, isGeneration, nodeMediaKind, type Asset, type CanvasNode, type CanvasGraph, type Task, type WorkspaceState, type TaskAction } from '../shared/contracts'
import { V2_ROOT, MutationSchema, NameSchema, parseTaskSearchParams, SeedanceFinalizeSchema, type SeedanceFinalize, type GraphMutation } from '../shared/v2'
import { CanvasError, Store } from './store'
import { CanvasRuntime } from './runtime'
import { hash, sql } from './persistence/database'
import { PreviewCache } from './media/previews'
import type { CredentialVault } from './credentials'
import { mockRecord, validateMockGeneration } from '../shared/mockModels'
import { resolvePrompt } from '../shared/promptMentions'
import { resolveKlingPrompt } from '../shared/kling'
import { WaveformCache } from './media/waveforms'
import { TtsSettingsInputSchema, TtsParamsSchema, TtsTaskSnapshotSchema, SeedAudioTaskSnapshotSchema, isTtsParams, isSeedAudioSnapshot, validateTtsText, validateTtsReferences, type AnyTaskSnapshot } from '../shared/contracts'
import { SeedAudioSettingsInputSchema, fixedSeedAudioOutputParams, seedAudioReferenceLimit } from '../shared/seedAudio'
import { DoubaoVoiceCatalogSchema } from '../shared/doubaoVoiceCatalog'
import { ChatAudioHandleSchema, ChatAudioResultSchema, type ChatAudioResult } from '../shared/chatAudio'
import { StorageInputSchema, MediaUrlsSchema, MediaVariantSchema } from '../shared/objectStorage'
import type { StorageFactory } from './object-storage/types'
import { DerivedAssets } from './object-storage/derived'
import { videoGenerationParams, videoReferenceLimit, validateVideoConnections } from '../shared/video'
import { isMultimodalVideo } from '../shared/modelCatalog'
import { SettingSecretRequestSchema } from '../shared/settingSecrets'
import { ReviewSettingsInputSchema, ReviewProviderSchema, ReviewSubmitSchema, ReviewActionSchema } from '../shared/seedanceReview'
import { ReviewStore, publicReview } from './review/store'
import { ReviewRuntime } from './review/runtime'
import { OfficialReviewTransport, type ReviewTransport } from './review/provider'
import { UploadStartSchema } from '../shared/uploads'
import { HashSchema } from '../shared/v2'
import type { CanvasAgentCoordinator } from './agent/coordinator'
import { AgentControlCommandSchema } from '../shared/agent'
import { PresenceSchema, ViewReportSchema, PresentationAckSchema } from '../shared/presentation'
import { MediaImportSchema } from '../shared/mediaImports'
import { MediaImports } from './media/imports'
import { OperatorControlSchema } from '../shared/canvasApi/contracts'
import { supportsSeedanceDraft, seedanceFinalResolutions } from '../shared/seedanceDraft'
import { CameraGenerationSchema, cameraImageSize, cameraPrompt, cameraSourceTask, inheritedCameraSize, supportsCamera, type CameraGeneration } from '../shared/multiangleCamera'

export interface CanvasConfig {
  dataDir: string; maxConcurrentTasks: number; pollIntervalMs: number; requestTimeoutMs: number; imageRequestTimeoutMs?: number
  maxMediaBytes: number; maxReferenceBytes: number; maxConcurrentAgents?: number
}
export const routeDefinitions = [
  { suffix: 'operator-session', methods: ['GET'] as const, requestBody: 'buffered' as const },
  { suffix: 'operator-control', methods: ['POST'] as const, requestBody: 'buffered' as const },
  { suffix: 'agent-stage', methods: ['GET'] as const, requestBody: 'buffered' as const },
  { suffix: 'import-media', methods: ['GET', 'POST'] as const, requestBody: 'buffered' as const },
  { suffix: 'agent-collaboration', methods: ['GET'] as const, requestBody: 'buffered' as const },
  { suffix: 'agent-collaboration-detail', methods: ['GET'] as const, requestBody: 'buffered' as const },
  { suffix: 'agent-collaboration-artifact', methods: ['GET'] as const, requestBody: 'buffered' as const },
  { suffix: 'agent-collaboration-events', methods: ['GET'] as const, requestBody: 'buffered' as const },
  { suffix: 'agent-reference-choices', methods: ['GET'] as const, requestBody: 'buffered' as const },
  { suffix: 'agent-reference-resolve', methods: ['POST'] as const, requestBody: 'buffered' as const },
  { suffix: 'agent-presentation', methods: ['GET'] as const, requestBody: 'buffered' as const },
  { suffix: 'agent-presentation-events', methods: ['GET'] as const, requestBody: 'buffered' as const },
  { suffix: 'agent-view', methods: ['POST'] as const, requestBody: 'buffered' as const },
  { suffix: 'agent-presence', methods: ['POST'] as const, requestBody: 'buffered' as const },
  { suffix: 'agent-presentation-ack', methods: ['POST'] as const, requestBody: 'buffered' as const },
  { suffix: 'agent-control', methods: ['GET', 'POST'] as const, requestBody: 'buffered' as const },
  { suffix: 'agent-session', methods: ['GET'] as const, requestBody: 'buffered' as const },
  { suffix: 'agent-models', methods: ['GET'] as const, requestBody: 'buffered' as const },
  { suffix: 'agent-drafts', methods: ['GET'] as const, requestBody: 'buffered' as const },
  { suffix: 'models', methods: ['GET', 'POST'] as const, requestBody: 'buffered' as const },
  { suffix: 'settings-secret', methods: ['POST'] as const, requestBody: 'buffered' as const },
  { suffix: 'seedance-review-settings', methods: ['GET', 'POST'] as const, requestBody: 'buffered' as const },
  { suffix: 'seedance-review-settings-test', methods: ['POST'] as const, requestBody: 'buffered' as const },
  { suffix: 'asset-reviews', methods: ['GET', 'POST'] as const, requestBody: 'buffered' as const },
  { suffix: 'asset-review', methods: ['GET'] as const, requestBody: 'buffered' as const },
  { suffix: 'asset-review-action', methods: ['POST'] as const, requestBody: 'buffered' as const },
  { suffix: 'review-groups', methods: ['GET'] as const, requestBody: 'buffered' as const },
  { suffix: 'model-delete', methods: ['POST'] as const, requestBody: 'buffered' as const },
  { suffix: 'catalog', methods: ['GET', 'POST'] as const, requestBody: 'buffered' as const },
  { suffix: 'graph', methods: ['GET', 'POST'] as const, requestBody: 'buffered' as const },
  { suffix: 'generate', methods: ['POST'] as const, requestBody: 'buffered' as const },
  { suffix: 'mock-generate', methods: ['POST'] as const, requestBody: 'buffered' as const },
  { suffix: 'tts-generate', methods: ['POST'] as const, requestBody: 'buffered' as const },
  { suffix: 'tts-settings', methods: ['GET', 'POST'] as const, requestBody: 'buffered' as const },
  { suffix: 'seed-audio-settings', methods: ['GET', 'POST'] as const, requestBody: 'buffered' as const },
  { suffix: 'doubao-voice-catalog', methods: ['GET', 'POST'] as const, requestBody: 'buffered' as const },
  { suffix: 'seed-audio-subtitle', methods: ['POST'] as const, requestBody: 'buffered' as const },
  { suffix: 'seed-audio-results', methods: ['GET'] as const, requestBody: 'buffered' as const },
  { suffix: 'seed-audio-file', methods: ['GET'] as const, requestBody: 'buffered' as const },
  { suffix: 'seed-audio-voices', methods: ['GET', 'POST'] as const, requestBody: 'buffered' as const },
  { suffix: 'seed-audio-voice-refresh', methods: ['POST'] as const, requestBody: 'buffered' as const },
  { suffix: 'audio-result', methods: ['GET'] as const, requestBody: 'buffered' as const },
  { suffix: 'tasks', methods: ['GET'] as const, requestBody: 'buffered' as const },
  { suffix: 'task-search', methods: ['GET'] as const, requestBody: 'buffered' as const },
  { suffix: 'task', methods: ['GET', 'POST'] as const, requestBody: 'buffered' as const },
  { suffix: 'upload-start', methods: ['POST'] as const, requestBody: 'buffered' as const },
  { suffix: 'upload-status', methods: ['GET'] as const, requestBody: 'buffered' as const },
  { suffix: 'upload', methods: ['POST'] as const, requestBody: 'streaming' as const },
  { suffix: 'upload-complete', methods: ['POST'] as const, requestBody: 'buffered' as const },
  { suffix: 'upload-cancel', methods: ['POST'] as const, requestBody: 'buffered' as const },
  { suffix: 'media', methods: ['GET', 'HEAD'] as const, requestBody: 'buffered' as const },
  { suffix: 'storage', methods: ['GET', 'POST'] as const, requestBody: 'buffered' as const },
  { suffix: 'storage-test', methods: ['POST'] as const, requestBody: 'buffered' as const },
  { suffix: 'media-urls', methods: ['POST'] as const, requestBody: 'buffered' as const },
  { suffix: 'storage-retry', methods: ['POST'] as const, requestBody: 'buffered' as const },
]
const CatalogCommand = z.object({
  requestId: IdSchema, operation: z.enum(['folder-create', 'folder-rename', 'folder-delete', 'canvas-create', 'canvas-rename', 'canvas-move', 'canvas-delete']),
  id: WorkspaceIdSchema.optional(), name: NameSchema.optional(), folderId: IdSchema.nullable().optional(), revision: z.number().int().nonnegative().optional(),
}).strict()

export class CanvasService {
  agentControl?: CanvasAgentCoordinator
  readonly store: Store
  readonly runtime: CanvasRuntime
  readonly previews: PreviewCache
  readonly waveforms: WaveformCache
  readonly derived: DerivedAssets
  readonly reviews: ReviewStore
  readonly reviewRuntime: ReviewRuntime
  readonly mediaImports: MediaImports
  private closing = false
  constructor(readonly config: CanvasConfig, vault?: CredentialVault, factory?: StorageFactory, reviewTransport?: ReviewTransport) {
    this.store = new Store(config.dataDir, vault, factory)
    this.reviews = new ReviewStore(this.store, reviewTransport ?? new OfficialReviewTransport(config.requestTimeoutMs))
    this.reviewRuntime = new ReviewRuntime(this.reviews)
    this.mediaImports = new MediaImports(this.store, this.reviews, config.maxMediaBytes)
    this.runtime = new CanvasRuntime(this.store, config, (id, snapshot) => this.reviews.referenceUris(id, snapshot))
    this.previews = new PreviewCache(config.dataDir)
    this.waveforms = new WaveformCache(config.dataDir)
    this.derived = new DerivedAssets(this.store, config.maxMediaBytes)
  }
  async init(): Promise<void> {
    await this.store.init()
    try { await this.agentControl?.init(); await this.reviews.init(); await this.reviewRuntime.start(); await this.runtime.start() } catch (error) { await this.close(); throw error }
  }
  private async validate(state: WorkspaceState, graph: CanvasGraph): Promise<void> {
    validateGraph(graph, state.assets, state.tasks)
    const models = new Map(this.store.listModels().map((model) => [model.id, model]))
    for (const previous of state.graph.nodes) if (!graph.nodes.some((n) => n.id === previous.id) && await this.store.hasUnfinished(state.workspaceId, previous.id)) throw new CanvasError('节点仍有未结束任务或上传', 409, 'NODE_BUSY')
    for (const node of graph.nodes) {
      NameSchema.parse(node.title)
      if (node.assetId) {
        const asset = state.assets.find((a) => a.id === node.assetId)
        if (isGeneration(node.kind) || !asset || asset.kind !== nodeMediaKind(node.kind)) throw new CanvasError('资源节点素材类型不一致')
      }
      if (node.selectedResultId && !state.tasks.some((t) => t.nodeId === node.id && t.resultIds.includes(node.selectedResultId!))) throw new CanvasError('选中的生成结果不属于这个节点')
      const model = node.modelId ? models.get(node.modelId) : undefined
      if (model && isMultimodalVideo(model) && node.params && !isTtsParams(node.params)) {
        const references = graph.edges.filter((edge) => edge.target === node.id)
        validateVideoConnections(videoGenerationParams(node.params, references.map((edge) => edge.assetId), model),
          references.map((edge) => state.assets.find((asset) => asset.id === edge.assetId)!), model)
      }
    }
  }
  async saveGraph(canvas: string, graph: CanvasGraph, revision: number): Promise<WorkspaceState> {
    graph = CanvasGraphSchema.parse(graph)
    await this.store.update(canvas, async (state) => {
      if (state.graphRevision !== revision) throw new CanvasError('画布已更新，请保留草稿并重新载入', 409, 'GRAPH_CONFLICT')
      await this.validate(state, graph)
      state.graph = graph; state.graphRevision++
    })
    return this.store.state(canvas)
  }
  async mutateGraph(canvas: string, input: GraphMutation, beforeCommit?: () => void) {
    const requestHash = hash(input)
    let replay = false
    await this.store.update(canvas, async (state) => {
      const receipt = await this.store.db.get('SELECT * FROM canvas_mutations WHERE canvas_id=? AND mutation_id=?', [canvas, input.mutationId])
      if (receipt) {
        if (receipt.request_hash !== requestHash) throw new CanvasError('增量 ID 已用于其他内容', 409, 'REQUEST_REUSED')
        replay = true; return
      }
      if (state.graphRevision !== input.baseRevision) throw new CanvasError('画布已更新，请保留草稿并重新载入', 409, 'GRAPH_CONFLICT')
      for (const entry of [...input.nodes, ...input.edges, ...(input.viewport ? [input.viewport] : [])]) if (hash(entry.value) !== entry.hash) throw new CanvasError('增量内容 hash 不匹配', 409, 'HASH_MISMATCH')
      if (new Set(input.nodes.map((n) => n.value.id)).size !== input.nodes.length || new Set(input.edges.map((e) => e.value.id)).size !== input.edges.length) throw new CanvasError('增量包含重复对象')
      const nodeUpserts = new Map(input.nodes.map(({ value }) => [value.id, value]))
      const edgeUpserts = new Map(input.edges.map(({ value }) => [value.id, value]))
      const graph: CanvasGraph = {
        ...state.graph,
        nodes: state.graph.nodes.filter((n) => !input.deleteNodes.includes(n.id)).map((n) => { const next = nodeUpserts.get(n.id) ?? n; nodeUpserts.delete(n.id); return next }).concat([...nodeUpserts.values()]),
        edges: state.graph.edges.filter((e) => !input.deleteEdges.includes(e.id)).map((e) => { const next = edgeUpserts.get(e.id) ?? e; edgeUpserts.delete(e.id); return next }).concat([...edgeUpserts.values()]),
        viewport: input.viewport?.value ?? state.graph.viewport,
      }
      await this.validate(state, graph)
      if (hash(graph) !== hash(state.graph)) { state.graph = graph; state.graphRevision++ }
    }, (before, after) => replay ? [] : [
      sql('INSERT INTO canvas_mutations VALUES(?,?,?,?,?,?,?,?,?,?,?)', [canvas, input.mutationId, 'user', requestHash, before.graphRevision, after.graphRevision, Number(after.graphRevision !== before.graphRevision), hash({ revision: before.graphRevision, graph: before.graph }), hash({ revision: after.graphRevision, graph: after.graph }), JSON.stringify(input), Date.now()]),
    ], beforeCommit)
    const snapshot = await this.store.snapshot(canvas)
    const receipt = await this.store.db.get('SELECT committed_revision AS revision,commit_hash AS commitHash,has_changes AS hasChanges FROM canvas_mutations WHERE canvas_id=? AND mutation_id=?', [canvas, input.mutationId])
    return { ...snapshot, mutation: { id: input.mutationId, replay, ...receipt } }
  }
  async prepareSeedAudio(canvas: string, node: CanvasNode, graph: CanvasGraph, assets: readonly Asset[], signal: AbortSignal) {
    if (!isTtsParams(node.params) || node.params.service !== 'seed-audio' || !node.params.seedAudio)
      throw new CanvasError('请选择 Doubao 音频生成节点')
    const references = graph.edges.filter((e) => e.target === node.id).map((e) => {
      const asset = assets.find((a) => a.id === e.assetId)
      if (!asset) throw new CanvasError('音频参考不可用', 409)
      return asset
    })
    return this.store.seedAudio.prepare(canvas, node.prompt, node.params.seedAudio, references, signal)
  }
  async generate(canvas: string, nodeId: string, revision: number, requestId: string = randomUUID(), mock = false, tts = false, beforeCommit?: () => void, finalize?: SeedanceFinalize, camera?: CameraGeneration): Promise<Task> {
    let acceptedTaskId = ''
    let ttsCredentialRef: string | undefined
    let sourceCredentialRef: string | undefined
    if (finalize) finalize = SeedanceFinalizeSchema.parse(finalize)
    if (camera) camera = CameraGenerationSchema.parse(camera)
    if (camera && (mock || tts || finalize)) throw new CanvasError('多角度编辑不能与其他生成模式合并')
    if (finalize && (mock || tts)) throw new CanvasError('只有视频任务可基于样片生成成片')
    const requestHash = hash({ canvas, nodeId, revision, ...(mock ? { mock: true } : {}), ...(tts ? { tts: true } : {}), ...(finalize ? { finalize } : {}), ...(camera ? { camera } : {}) })
    const task = await this.store.update(canvas, async (state) => {
      const replay = await this.store.db.get('SELECT task_id,request_hash FROM task_details WHERE request_id=?', [requestId])
      if (replay) {
        if (replay.request_hash !== requestHash) throw new CanvasError('请求 ID 已用于其他内容', 409, 'REQUEST_REUSED')
        const old = state.tasks.find((t) => t.id === replay.task_id)
        if (!old) throw new CanvasError('请求归属不一致', 409)
        acceptedTaskId = old.id; return old
      }
      await this.store.requireStorage()
      if (state.graphRevision !== revision) throw new CanvasError('请先保存当前画布后再生成', 409, 'GRAPH_CONFLICT')
      const node = state.graph.nodes.find((n) => n.id === nodeId)
      if (!node || (!camera && !isGeneration(node.kind))) throw new CanvasError('请选择生成节点')
      let snapshot: AnyTaskSnapshot
      if (camera) {
        const source = state.assets.find((asset) => asset.id === camera!.sourceAssetId)
        const sourceTask = source && cameraSourceTask(source, state.tasks)
        const belongs = node.kind === 'image-asset' && node.assetId === source?.id
          || sourceTask?.nodeId === node.id
        if (!['image-asset', 'image-generation'].includes(node.kind) || !source || source.kind !== 'image' || !belongs)
          throw new CanvasError('请选择此图片节点的真实原图或历史结果', 409, 'CAMERA_SOURCE_INVALID')
        const ready = await this.store.db.get('SELECT file_state FROM canvas_assets WHERE canvas_id=? AND id=?', [canvas, source.id])
        if (ready?.file_state !== 'ready') throw new CanvasError('参考图原文件尚未保存', 409, 'CAMERA_SOURCE_INVALID')
        const model = this.store.model(camera.modelId).model
        if (!supportsCamera(model)) throw new CanvasError('请选择支持参考图编辑的生图模型', 400, 'CAMERA_MODEL_INVALID')
        if (sourceTask) {
          const originalSize = cameraImageSize(sourceTask)
          if (!originalSize?.size) throw new CanvasError('无法读取原图的生成尺寸', 409, 'CAMERA_SIZE_UNAVAILABLE')
          const size = inheritedCameraSize(originalSize, model)
          if (!size) throw new CanvasError('当前模型不支持原图的宽高比和分辨率，请选择其他模型', 400, 'CAMERA_SIZE_MISMATCH')
          if (camera.params.size !== size) throw new CanvasError('生成图须沿用原图的宽高比和分辨率', 400, 'CAMERA_SIZE_MISMATCH')
        }
        snapshot = { model, prompt: cameraPrompt(model, camera.pose, camera.instruction), params: camera.params, referenceIds: [source.id] }
        validateGeneration(snapshot, state.assets)
      } else if (finalize) {
        const source = state.tasks.find((task) => task.id === finalize.taskId)
        if (node.kind !== 'video-generation' || !source || source.nodeId !== nodeId
          || source.workspaceId !== canvas || !supportsSeedanceDraft(source.snapshot.model)
          || !('draft' in source.snapshot.params) || !source.snapshot.params.draft
          || source.status !== 'completed' || !source.providerTaskId || !source.resultIds.includes(finalize.assetId))
          throw new CanvasError('请选择此节点已成功生成的样片', 409, 'DRAFT_SOURCE_INVALID')
        const asset = state.assets.find((asset) => asset.id === finalize.assetId)
        const ready = await this.store.db.get("SELECT file_state FROM canvas_assets WHERE canvas_id=? AND id=?", [canvas, finalize.assetId])
        if (!asset || asset.kind !== 'video' || asset.taskId !== source.id || ready?.file_state !== 'ready')
          throw new CanvasError('样片原文件尚未保存或已不可用', 409, 'DRAFT_SOURCE_INVALID')
        const info = await this.store.seedanceDraftInfo(source)
        if (!info?.expiresAt) throw new CanvasError('尚未取得样片有效期，请核对原任务回执', 409, 'DRAFT_EXPIRY_UNKNOWN')
        if (Date.now() >= info.expiresAt) throw new CanvasError('样片已过期，请重新生成样片', 409, 'DRAFT_EXPIRED')
        if (!seedanceFinalResolutions(source.snapshot.model).includes(finalize.resolution))
          throw new CanvasError('当前样片渠道不支持这个成片分辨率', 400, 'DRAFT_RESOLUTION_INVALID')
        const credential = await this.store.db.get('SELECT credential_ref FROM task_details WHERE task_id=?', [source.id])
        if (!credential?.credential_ref) throw new CanvasError('原样片凭据不可用', 409, 'TASK_CREDENTIALS_MISSING')
        await this.store.taskPrivate(source.id)
        sourceCredentialRef = credential.credential_ref
        const { draft: _draft, draftFinalResolution: _remembered, ...params } = source.snapshot.params as import('../shared/contracts').GenerationParams
        snapshot = { ...source.snapshot as import('../shared/contracts').TaskSnapshot,
          params: { ...params, size: `${finalize.resolution}/${params.size.split('/')[1]}` },
          seedanceDraftSource: { taskId: source.id, assetId: finalize.assetId, providerTaskId: source.providerTaskId, expiresAt: info.expiresAt } }
        validateGeneration(snapshot, [])
      } else if (tts) {
        if (node.kind !== 'tts-generation') throw new CanvasError('请选择语音生成节点')
        const params = TtsParamsSchema.parse(node.params)
        const referenceIds = state.graph.edges.filter((edge) => edge.target === node.id).map((edge) => edge.assetId)
        const references = referenceIds.map((id) => {
          const asset = state.assets.find((asset) => asset.id === id)
          if (!asset) throw new CanvasError('参考音频不可用')
          return asset
        })
        if (params.service === 'seed-audio') {
          const service = this.store.seedAudio.service()
          validateTtsReferences(params, references)
          const compiled = await this.prepareSeedAudio(canvas, node, state.graph, state.assets, new AbortController().signal)
          const { fishDraft: _fish, seedDraft: _seed, reference_id: _id, reference_text: _text, ...audioParams } = params
          snapshot = SeedAudioTaskSnapshotSchema.parse({ model: service.model, prompt: compiled.prompt, originalPrompt: node.prompt,
            params: { ...audioParams, seedAudio: fixedSeedAudioOutputParams(params.seedAudio!) }, referenceIds, audioInputs: compiled.audioInputs })
          ttsCredentialRef = service.credentialRef
        } else {
          validateTtsText(node.prompt)
          const service = this.store.ttsService()
          validateTtsReferences(params, references)
          const { reference_id: _historicalVoiceId, seedAudio: _seedParams, fishDraft: _fish, seedDraft: _seed, ...audioParams } = params
          snapshot = TtsTaskSnapshotSchema.parse({ model: service.model, prompt: node.prompt.trim(), params: audioParams, referenceIds })
          ttsCredentialRef = service.credentialRef
        }
      } else {
        if (node.kind === 'tts-generation') throw new CanvasError('语音节点请使用语音生成接口')
        if (!node.modelId || !node.params || isTtsParams(node.params)) throw new CanvasError('请先选择模型')
        const model = mock ? mockRecord(node.modelId) : this.store.model(node.modelId).model
        if (model.kind !== nodeMediaKind(node.kind)) throw new CanvasError('模型类型与节点不一致')
        const { draftFinalResolution: _preference, ...submittedParams } = node.params
        snapshot = { model, prompt: node.prompt.trim(), params: submittedParams, referenceIds: state.graph.edges.filter((e) => e.target === nodeId).map((e) => e.assetId) }
        if (isMultimodalVideo(model)) snapshot.params = videoGenerationParams(snapshot.params, snapshot.referenceIds, model)
        if (mock) validateMockGeneration(snapshot, state.assets)
        else validateGeneration(snapshot, state.assets)
        snapshot.prompt = model.protocol === 'kling-video' ? resolveKlingPrompt(snapshot.prompt, snapshot.referenceIds, state.assets)
          : resolvePrompt(snapshot.prompt, snapshot.referenceIds, state.assets)
      }
      let bytes = 0
      for (const id of finalize ? [] : snapshot.referenceIds) {
        const locator = await this.store.locator(canvas, id)
        bytes += locator.bytes
        if (snapshot.model.protocol === 'seed-audio') {
          const asset = state.assets.find((asset) => asset.id === id)!
          if (locator.bytes > seedAudioReferenceLimit(asset.kind, 'seedAudio' in snapshot.params && snapshot.params.seedAudio?.purpose === 'separate')) throw new CanvasError('音频参考文件超过该用途大小限制', 413)
        } else if (isMultimodalVideo(snapshot.model)) {
          const asset = state.assets.find((asset) => asset.id === id)!
          if (locator.bytes > videoReferenceLimit(asset.kind, snapshot.model.protocol)) throw new CanvasError('视频参考素材超过单文件大小限制', 413)
        } else if (bytes > this.config.maxReferenceBytes) throw new CanvasError('参考素材总大小超过限制', 413)
      }
      if ((await this.store.db.get("SELECT COUNT(*) AS count FROM task_catalog WHERE status IN ('queued','running','external_wait','saving')")).count >= 1000) throw new CanvasError('任务队列已满，请稍后再提交', 429, 'QUEUE_FULL')
      if (!mock && !finalize && snapshot.model.protocol === 'seedance-video') await this.reviews.pin(canvas, requestId, requestHash, snapshot as import('../shared/contracts').TaskSnapshot)
      const task: Task = { id: randomUUID(), nodeId, workspaceId: canvas, snapshot, status: 'submitted', resultIds: [], createdAt: Date.now(), updatedAt: Date.now() }
      state.tasks.push(task)
      acceptedTaskId = task.id
      return task
    }, (_before, after) => {
      return [sql('UPDATE task_details SET request_id=?,request_hash=? WHERE task_id=?', [requestId, requestHash, acceptedTaskId]),
        ...((ttsCredentialRef || sourceCredentialRef) ? [sql('UPDATE task_details SET credential_ref=? WHERE task_id=?', [ttsCredentialRef ?? sourceCredentialRef!, acceptedTaskId])] : [])]
    }, beforeCommit)
    this.runtime.wake()
    return task
  }
  chatAudioResult(canvas: string, input: { taskId?: string; assetId?: string }): ChatAudioResult {
    const state = this.store.state(canvas)
    const task = input.taskId ? state.tasks.find((task) => task.id === input.taskId) : undefined
    if (input.taskId && !task) throw new CanvasError('试听任务不存在于此画布', 404)
    const ids = input.assetId ? [input.assetId] : task?.resultIds.filter((id) => state.assets.some((a) => a.id === id && a.kind === 'audio')) ?? []
    if (input.assetId && task && !task.resultIds.includes(input.assetId)) throw new CanvasError('音频不属于指定任务', 403)
    const assets = ids.map((id) => {
      const asset = state.assets.find((asset) => asset.id === id)
      if (!asset || asset.kind !== 'audio' || task && (asset.taskId !== task.id || asset.nodeId !== task.nodeId))
        throw new CanvasError('音频成果不可用或任务归属不一致', 404)
      return asset
    })
    if (task && task.snapshot.model.kind !== 'audio') throw new CanvasError('请选择语音任务', 400)
    return ChatAudioResultSchema.parse({ status: task?.status ?? 'completed', assets, ...(task?.error ? { error: task.error } : {}),
      ...(task && isTtsParams(task.snapshot.params) ? { text: isSeedAudioSnapshot(task.snapshot) ? task.snapshot.originalPrompt : task.snapshot.prompt,
        voiceId: task.snapshot.params.reference_id } : {}) })
  }
  async taskAction(canvas: string, id: string, action: TaskAction): Promise<void> {
    if (this.runtime.isActive(id)) throw new CanvasError('任务正在处理，请稍后重试', 409)
    const catalog = await this.store.db.get('SELECT kind,status FROM task_catalog WHERE id=? AND canvas_id=?', [id, canvas])
    if (catalog?.kind === 'import') {
      if (catalog.status !== 'save_failed') throw new CanvasError('当前导入任务不可重试', 409)
      await this.store.db.batch([sql('UPDATE task_catalog SET status=? WHERE id=?', [action === 'abandon' ? 'abandoned' : 'queued', id])])
      if (action === 'abandon') {
        const descriptor = await this.store.db.get('SELECT import_json FROM task_details WHERE task_id=?', [id])
        if (descriptor?.import_json) await rm(this.store.stagePath(JSON.parse(descriptor.import_json).stageFile), { force: true })
      }
      this.runtime.wake(); return
    }
    await this.store.update(canvas, async (state) => {
      const task = state.tasks.find((t) => t.id === id)
      if (!task) throw new CanvasError('任务不存在', 404)
      if (action === 'retry-save') {
        if (task.status !== 'save_failed') throw new CanvasError('只有结果保存失败可重新保存')
        const data = await this.store.taskPrivate(id)
        if (!data.outputs && !task.providerTaskId) throw new CanvasError('原结果描述未能持久保存，无法恢复；请核对后结束本地等待', 409, 'RESULT_UNAVAILABLE')
        task.status = task.providerTaskId ? 'generating' : 'saving'; task.error = undefined
      } else if (action === 'resume-query') {
        if (task.status !== 'unknown' || !task.providerTaskId) throw new CanvasError('这个任务没有可恢复查询的外部 ID')
        await this.store.taskPrivate(id); task.status = 'generating'; task.error = undefined
      } else {
        if (!['unknown', 'save_failed'].includes(task.status)) throw new CanvasError('当前任务不能结束本地等待')
        task.status = 'abandoned'
      }
      task.updatedAt = Date.now()
    }, () => [sql('UPDATE task_details SET next_run_at=0 WHERE task_id=?', [id])])
    if (action === 'abandon') await this.store.removeTaskPrivate(id)
    this.runtime.wake()
  }
  async handle(request: Request): Promise<Response> {
    return this.agentControl ? this.agentControl.manual(request, () => this.handleInner(request)) : this.handleInner(request)
  }
  private async handleInner(request: Request): Promise<Response> {
    try {
      if (this.closing) throw new CanvasError('宿主正在停止', 503)
      const url = new URL(request.url)
      const isV2 = url.pathname.startsWith(`/${V2_ROOT}/`)
      const suffix = url.pathname.slice(`/${isV2 ? V2_ROOT : API_ROOT}/`.length)
      const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } })
      const canvas = () => WorkspaceIdSchema.parse(url.searchParams.get('canvas') ?? url.searchParams.get('workspace'))
      const requireCanvas = async () => {
        const id = canvas()
        if (!(await this.store.db.get('SELECT id FROM canvases WHERE id=? AND deleted_at IS NULL', [id]))) throw new CanvasError('画布不存在', 404)
        return id
      }
      if (suffix.startsWith('operator-')) {
        const operators = this.agentControl?.operators
        if (!operators) throw new CanvasError('外部画布能力未启用', 503, 'CAPABILITY_DISABLED')
        if (suffix === 'operator-session' && request.method === 'GET') return json(operators.session(z.string().min(1).max(200).parse(url.searchParams.get('sessionId'))))
        if (suffix === 'operator-control' && request.method === 'POST') return json(await operators.owner(OperatorControlSchema.parse(await request.json())))
      }
      if (suffix.startsWith('agent-')) {
        const agent = this.agentControl
        if (!agent) throw new CanvasError('当前环境未启用画布 Agent', 503, 'AGENT_UNAVAILABLE')
        if (suffix === 'agent-stage' && request.method === 'GET') {
          const sessionId = z.string().min(1).max(200).parse(url.searchParams.get('sessionId'))
          const operationId = z.string().min(1).max(200).parse(url.searchParams.get('operationId'))
          const cursor = z.coerce.number().int().min(0).max(10000).parse(url.searchParams.get('cursor') ?? 0)
          if (!url.searchParams.has('artifactId')) return json(agent.stages.card(sessionId, operationId, cursor))
          return json(await agent.openStage(sessionId, operationId, z.string().min(1).max(200).parse(url.searchParams.get('artifactId')), request.signal))
        }
        if (suffix.startsWith('agent-collaboration') && request.method === 'GET') {
          const sessionId = z.string().min(1).max(200).parse(url.searchParams.get('sessionId'))
          const cursor = z.coerce.number().int().min(0).max(10000).parse(url.searchParams.get('cursor') ?? 0)
          const limit = z.coerce.number().int().min(1).max(100).parse(url.searchParams.get('limit') ?? 30)
          if (suffix === 'agent-collaboration') return url.searchParams.has('id') ?
            json(agent.collaboration.task(sessionId, IdSchema.parse(url.searchParams.get('id')))) :
            json(agent.collaboration.page(sessionId, cursor, limit, url.searchParams.has('canvas') ? WorkspaceIdSchema.parse(url.searchParams.get('canvas')) : undefined))
          if (suffix === 'agent-collaboration-detail') return json(agent.collaboration.detail(sessionId,
            IdSchema.parse(url.searchParams.get('id')), url.searchParams.has('before') ?
              z.coerce.number().int().positive().parse(url.searchParams.get('before')) : undefined, limit))
          if (suffix === 'agent-collaboration-artifact') return json(agent.collaboration.artifact(sessionId,
            IdSchema.parse(url.searchParams.get('id')), IdSchema.parse(url.searchParams.get('artifactId'))))
          if (suffix === 'agent-collaboration-events') {
            let dispose = (_close = true) => {}
            let resume = () => {}
            const stream = new ReadableStream<Uint8Array>({
              start(controller) {
                const encoder = new TextEncoder()
                let stopped = false, last = -1
                const send = () => {
                  if (stopped) return
                  if (agent.collaboration.closed) { dispose(); return }
                  const page = agent.collaboration.page(sessionId)
                  // Latest-state stream: keep at most one queued snapshot. A slow
                  // reader catches up on pull instead of accumulating every event.
                  if ((controller.desiredSize ?? 0) > 0 && (page.revision !== last || page.error)) {
                    last = page.revision; controller.enqueue(encoder.encode(`id: ${last}\ndata: ${JSON.stringify(page)}\n\n`))
                  }
                }
                resume = send
                const unsubscribe = agent.collaboration.subscribe(send)
                const timer = setInterval(() => { if (!stopped && (controller.desiredSize ?? 0) > 0) controller.enqueue(encoder.encode(': heartbeat\n\n')) }, 15000)
                const abort = () => dispose()
                dispose = (close = true) => { if (stopped) return; stopped = true; clearInterval(timer); unsubscribe(); request.signal.removeEventListener('abort', abort); if (close) controller.close() }
                request.signal.addEventListener('abort', abort, { once: true })
                if (request.signal.aborted) dispose(); else send()
              },
              pull() { resume() },
              cancel() { dispose(false) },
            })
            return new Response(stream, { headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' } })
          }
        }
        if (suffix === 'agent-reference-choices' && request.method === 'GET') return json(await agent.chatReferences.choices(
          z.string().min(1).max(200).parse(url.searchParams.get('sessionId')), z.string().max(1000).parse(url.searchParams.get('query') ?? ''), request.signal,
          { ...(url.searchParams.has('browse') ? z.record(z.string(), z.unknown()).parse(JSON.parse(z.string().max(1000).parse(url.searchParams.get('browse')))) : {}),
            ...(url.searchParams.has('view') ? { view: url.searchParams.get('view') } : {}) }))
        if (suffix === 'agent-reference-resolve' && request.method === 'POST') {
          const input = z.object({ sessionId: z.string().min(1).max(200), ref: z.unknown() }).strict().parse(await request.json())
          return json({ text: await agent.chatReferences.serialize(input.sessionId, input.ref, request.signal) })
        }
        if (suffix === 'agent-session' && request.method === 'GET') return json(agent.session(z.string().min(1).max(200).parse(url.searchParams.get('sessionId'))))
        if (suffix === 'agent-models' && request.method === 'GET') return json(await agent.modelCatalog())
        if (suffix === 'agent-presence' && request.method === 'POST') {
          const input = PresenceSchema.parse(await request.json())
          agent.presentation.reportPresence(input.viewId, input.sessionId, input.visible)
          await agent.operators?.reportOpened(input)
          return json({ ok: true })
        }
        if (['agent-presentation', 'agent-presentation-events'].includes(suffix) && request.method === 'GET') {
          const sessionId = z.string().min(1).max(200).parse(url.searchParams.get('sessionId'))
          if (suffix === 'agent-presentation') return json(agent.presentation.state(sessionId))
          let dispose = (_close = true) => {}
          const stream = new ReadableStream<Uint8Array>({
            start(controller) {
              const encoder = new TextEncoder()
              let stopped = false, last = ''
              const send = () => {
                if (stopped) return
                if (agent.presentation.closed) { dispose(); return }
                const state = agent.presentation.state(sessionId), body = JSON.stringify(state)
                if (body !== last) { last = body; controller.enqueue(encoder.encode(`data: ${body}\n\n`)) }
              }
              const unsubscribe = agent.presentation.subscribe(send)
              const timer = setInterval(() => { send(); if (!stopped) controller.enqueue(encoder.encode(': heartbeat\n\n')) }, 2000)
              const abort = () => dispose()
              dispose = (close = true) => { if (stopped) return; stopped = true; clearInterval(timer); unsubscribe(); request.signal.removeEventListener('abort', abort); if (close) controller.close() }
              request.signal.addEventListener('abort', abort, { once: true }); send()
            },
            cancel() { dispose(false) },
          })
          return new Response(stream, { headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' } })
        }
        const id = await requireCanvas()
        if (suffix === 'agent-view' && request.method === 'POST') {
          const view = ViewReportSchema.parse(await request.json())
          if (view.canvasId !== id) throw new CanvasError('画布身份不一致')
          agent.presentation.report(view); return json({ ok: true })
        }
        if (suffix === 'agent-presentation-ack' && request.method === 'POST') {
          const ack = PresentationAckSchema.parse(await request.json())
          if (ack.canvasId !== id) throw new CanvasError('画布身份不一致')
          agent.presentation.ack(ack); return json({ ok: true })
        }
        if (suffix === 'agent-drafts' && request.method === 'GET') return json({ drafts: agent.ledger.drafts(id) })
        if (suffix === 'agent-control') {
          if (request.method === 'GET') return json(agent.control(id))
          const input = AgentControlCommandSchema.parse(await request.json())
          if (input.action === 'takeover') return json(await agent.takeover(id))
          if (!input.sessionId || input.revision === undefined) throw new CanvasError('请提供会话与已保存画布版本')
          return json(await agent.delegate(id, input.sessionId, input.revision, input.epoch, input.source))
        }
      }
      if (!isV2 && suffix === 'workspace' && request.method === 'GET') return json(this.store.state(canvas()))
      if (suffix === 'models') {
        if (request.method === 'GET') return json({ models: this.store.listModels() })
        if (request.method === 'POST') return json({ models: await this.store.saveModel(ModelInputSchema.parse(await request.json())) })
      }
      if (!isV2) throw new CanvasError('请使用 v2 接口', 410, 'API_RETIRED')
      if (suffix === 'settings-secret' && request.method === 'POST') {
        if (url.search) throw new CanvasError('凭据查看不接受查询参数')
        const input = SettingSecretRequestSchema.parse(await request.json())
        return json({ value: input.scope === 'seedance-review' ? await this.reviews.secret(input.provider, input.field) : await this.store.settingSecret(input) })
      }
      if (suffix === 'seedance-review-settings') {
        if (request.method === 'GET') return json(await this.reviews.settings())
        if (request.method === 'POST') {
          const result = await this.reviews.saveSettings(ReviewSettingsInputSchema.parse(await request.json()))
          this.reviewRuntime.wake(); return json(result)
        }
      }
      if (suffix === 'seedance-review-settings-test' && request.method === 'POST') {
        const input = z.object({ provider: ReviewProviderSchema }).strict().parse(await request.json())
        await this.reviewRuntime.test(input.provider); return json({ ok: true })
      }
      if (suffix === 'asset-reviews') {
        const id = await requireCanvas()
        if (request.method === 'GET') {
          const ids = url.searchParams.has('assetIds') ? z.array(IdSchema).max(100).parse(url.searchParams.get('assetIds')!.split(',')) : undefined
          return json(await this.reviews.page(id, ids))
        }
        if (request.method === 'POST') {
          const job = await this.reviews.submit(id, ReviewSubmitSchema.parse(await request.json()))
          this.reviewRuntime.wake(); return json(job, 202)
        }
      }
      if (suffix === 'asset-review' && request.method === 'GET')
        return json(publicReview(await this.reviews.job(await requireCanvas(), IdSchema.parse(url.searchParams.get('id')))))
      if (suffix === 'asset-review-action' && request.method === 'POST') {
        const id = await requireCanvas(), jobId = IdSchema.parse(url.searchParams.get('id'))
        return json(await this.reviewRuntime.action(id, jobId, ReviewActionSchema.parse(await request.json())))
      }
      if (suffix === 'review-groups' && request.method === 'GET') {
        const id = await requireCanvas(), provider = ReviewProviderSchema.parse(url.searchParams.get('provider'))
        const token = z.string().min(1).max(4096).optional().parse(url.searchParams.get('nextToken') ?? undefined)
        return json(await this.reviewRuntime.groups(id, provider, token))
      }
      if (suffix === 'tts-settings') {
        if (request.method === 'GET') return json(this.store.ttsSettings())
        if (request.method === 'POST') return json(await this.store.saveTtsSettings(TtsSettingsInputSchema.parse(await request.json())))
      }
      if (suffix === 'seed-audio-settings') {
        if (request.method === 'GET') return json(this.store.seedAudio.settings())
        if (request.method === 'POST') return json(await this.store.seedAudio.saveSettings(SeedAudioSettingsInputSchema.parse(await request.json())))
      }
      if (suffix === 'doubao-voice-catalog') {
        if (request.method === 'GET') return json(await this.store.seedAudio.voiceCatalog())
        if (request.method === 'POST') return json(await this.store.seedAudio.saveVoiceCatalog(DoubaoVoiceCatalogSchema.parse(await request.json())))
      }
      if (suffix === 'seed-audio-subtitle' && request.method === 'POST') {
        const body = z.object({ text: z.string().max(1_000_000), requestId: IdSchema }).strict().parse(await request.json())
        return json(await this.store.seedAudio.uploadSubtitle(await requireCanvas(), body.text, body.requestId))
      }
      if (suffix === 'seed-audio-results' && request.method === 'GET')
        return json(await this.store.seedAudio.resultFiles(await requireCanvas(), IdSchema.parse(url.searchParams.get('taskId'))))
      if (suffix === 'seed-audio-file' && request.method === 'GET')
        return json(await this.store.seedAudio.fileDownload(await requireCanvas(), IdSchema.parse(url.searchParams.get('taskId')), IdSchema.parse(url.searchParams.get('id'))))
      if (suffix === 'seed-audio-voices') {
        const id = await requireCanvas()
        if (request.method === 'GET') return json({ voices: await this.store.seedAudio.voices(id, true) })
        if (request.method === 'POST') {
          const body = z.object({ requestId: IdSchema, assetId: IdSchema, name: z.string().trim().min(1).max(200) }).strict().parse(await request.json())
          const record = await this.store.seedAudio.registerVoice(id, body, request.signal)
          return json({ ...record, credentialRef: undefined })
        }
      }
      if (suffix === 'seed-audio-voice-refresh' && request.method === 'POST') {
        const body = z.object({ id: IdSchema }).strict().parse(await request.json())
        return json(await this.store.seedAudio.refreshVoice(await requireCanvas(), body.id, request.signal))
      }
      if (suffix === 'audio-result' && request.method === 'GET') {
        const canvas = await requireCanvas()
        const handle = ChatAudioHandleSchema.parse({ canvasId: canvas, title: '音频',
          ...(url.searchParams.has('taskId') ? { taskId: url.searchParams.get('taskId') } : {}),
          ...(url.searchParams.has('assetId') ? { assetId: url.searchParams.get('assetId') } : {}) })
        return json(this.chatAudioResult(canvas, handle))
      }
      if (suffix === 'model-delete' && request.method === 'POST') return json({ models: await this.store.deleteModel(IdSchema.parse(url.searchParams.get('id'))) })
      if (suffix === 'catalog') {
        if (request.method === 'GET') return json(await this.store.catalog())
        if (request.method === 'POST') {
          const input = CatalogCommand.parse(await request.json())
          const result = await this.store.catalogCommand(input)
          if (input.operation === 'canvas-create') {
            await this.reviews.ensureCanvas(result.id).catch(() => {})
            this.reviewRuntime.wake()
          }
          return json(result)
        }
      }
      if (suffix === 'graph') {
        const id = await requireCanvas()
        if (request.method === 'GET') {
          if (url.searchParams.has('afterRevision')) {
            const after = z.coerce.number().int().nonnegative().parse(url.searchParams.get('afterRevision'))
            return json(await this.store.graphChanges(id, after))
          }
          return json({ ...await this.store.snapshot(id), ...(this.agentControl ? { agentControl: this.agentControl.control(id),
            operator: { external: !!this.agentControl.control(id).sessionId && (this.agentControl.operators?.isExternal(this.agentControl.control(id).sessionId!) ?? false),
              settling: this.agentControl.isSettling(id) } } : {}) })
        }
        if (request.method === 'POST') return json(await this.mutateGraph(id, MutationSchema.parse(await request.json())))
      }
      if (suffix === 'import-media') {
        const id = await requireCanvas()
        if (request.method === 'GET') return json(await this.mediaImports.browse(id))
        if (request.method === 'POST') return json(await this.mediaImports.copy(id, MediaImportSchema.parse(await request.json())))
      }
      if (['generate', 'mock-generate', 'tts-generate'].includes(suffix) && request.method === 'POST') {
        const body = z.object({ nodeId: IdSchema, revision: z.number().int().nonnegative(), requestId: IdSchema, finalize: SeedanceFinalizeSchema.optional(), camera: CameraGenerationSchema.optional() }).strict().parse(await request.json())
        const task = await this.generate(await requireCanvas(), body.nodeId, body.revision, body.requestId, suffix === 'mock-generate', suffix === 'tts-generate', undefined, body.finalize, body.camera)
        return json(await this.store.taskSummary(task, body.requestId), 202)
      }
      if (suffix === 'task-search' && request.method === 'GET') return json(await this.store.searchTasks(parseTaskSearchParams(url.searchParams)))
      if (suffix === 'tasks' && request.method === 'GET') {
        const id = await requireCanvas()
        const cursor = z.coerce.number().int().nonnegative().parse(url.searchParams.get('cursor') ?? 0)
        const rows = await this.store.db.all('SELECT id,node_id AS nodeId,kind,title,queue_seq AS sequence,status,progress,created_at AS createdAt,updated_at AS updatedAt FROM task_catalog WHERE canvas_id=? AND queue_seq>? ORDER BY queue_seq LIMIT 50', [id, cursor])
        return json({ items: rows, nextCursor: rows.length === 50 ? rows.at(-1).sequence : null })
      }
      if (suffix === 'task') {
        const id = await requireCanvas()
        if (request.method === 'GET') {
          const taskId = IdSchema.parse(url.searchParams.get('id'))
          const part = url.searchParams.get('exchange')
          return json(part === null ? await this.store.taskDetail(id, taskId)
            : await this.store.taskExchange(id, taskId, z.enum(['request', 'response']).parse(part)))
        }
        if (request.method === 'POST') {
          const body = z.object({ id: IdSchema, action: z.enum(['retry-save', 'resume-query', 'abandon']) }).strict().parse(await request.json())
          await this.taskAction(id, body.id, body.action); return json({ ok: true })
        }
      }
      if (suffix === 'upload-start' && request.method === 'POST') {
        const body = UploadStartSchema.parse(await request.json())
        return json(await this.runtime.uploads.start(await requireCanvas(), body), 201)
      }
      if (suffix === 'upload-status' && request.method === 'GET')
        return json(await this.runtime.uploads.status(await requireCanvas(), IdSchema.parse(url.searchParams.get('id'))))
      if (['upload-complete', 'upload-cancel'].includes(suffix) && request.method === 'POST') {
        const body = z.object({ id: IdSchema }).strict().parse(await request.json()), canvasId = await requireCanvas()
        if (suffix === 'upload-cancel') return json(await this.runtime.uploads.cancel(canvasId, body.id))
        const result = await this.runtime.uploads.complete(canvasId, body.id)
        this.runtime.wake(); return json(result, 202)
      }
      if (suffix === 'upload' && request.method === 'POST') {
        const id = await requireCanvas()
        if (!request.body) throw new CanvasError('请上传文件')
        if (Number(request.headers.get('content-length')) > this.config.maxMediaBytes) throw new CanvasError('文件过大', 413)
        const kind = z.enum(['image', 'video', 'audio']).parse(url.searchParams.get('kind'))
        const filename = decodeURIComponent(request.headers.get('x-canvas-filename') ?? 'media')
        const stream = Readable.fromWeb(request.body as import('node:stream/web').ReadableStream)
        const uploadId = IdSchema.parse(url.searchParams.get('id'))
        if (url.searchParams.has('offset')) {
          const offset = z.coerce.number().int().nonnegative().parse(url.searchParams.get('offset'))
          const checksum = HashSchema.parse(request.headers.get('x-canvas-chunk-sha256'))
          return json(await this.runtime.uploads.chunk(id, uploadId, stream, kind, filename, offset, checksum, request.signal))
        }
        const result = await this.runtime.uploads.accept(id, uploadId, stream, kind, filename, request.signal)
        this.runtime.wake(); return json(result, 202)
      }
      if (suffix === 'storage') {
        if (request.method === 'GET') return json(await this.store.storage())
        if (request.method === 'POST') return json(await this.store.setStorage(StorageInputSchema.parse(await request.json())))
      }
      if (suffix === 'storage-test' && request.method === 'POST') {
        await this.store.testStorage(StorageInputSchema.parse(await request.json())); return json({ ok: true })
      }
      if (suffix === 'media-urls' && request.method === 'POST') {
        const id = await requireCanvas()
        const body = MediaUrlsSchema.parse(await request.json())
        const items = []
        for (const item of body.items) {
          try {
            const locator = await this.derived.get(id, item.assetId, item.variant)
            items.push({ ...item, ...await this.store.objects.sign(locator, { method: 'GET', ttl: 3600 }, body.force) })
          } catch (error) {
            items.push({ ...item, error: this.store.redact(error instanceof Error ? error.message : '媒体读取失败') })
          }
        }
        return json({ items })
      }
      if (suffix === 'storage-retry' && request.method === 'POST') { await this.store.retryMoves(); this.runtime.wake(); return json({ ok: true }) }
      if (suffix === 'media' && ['GET', 'HEAD'].includes(request.method)) return await this.media(request, await requireCanvas(), IdSchema.parse(url.searchParams.get('id')))
      return json({ error: '接口不存在', code: 'NOT_FOUND' }, 404)
    } catch (error) {
      const message = error instanceof z.ZodError ? error.issues[0]?.message ?? '输入无效' : error instanceof SyntaxError ? '请求内容格式错误' : error instanceof Error ? error.message : '操作失败'
      return Response.json({ error: await this.reviews.redactPublic(message).catch(() => this.store.redact(message)), code: error instanceof CanvasError ? error.code : 'INVALID_REQUEST' }, { status: error instanceof CanvasError ? error.status : 400, headers: { 'Cache-Control': 'no-store' } })
    }
  }
  private async media(request: Request, canvas: string, id: string): Promise<Response> {
    const asset = this.store.state(canvas).assets.find((a) => a.id === id)
    if (!asset) throw new CanvasError('媒体文件不存在', 404)
    const params = new URL(request.url).searchParams
    const variant = MediaVariantSchema.parse(params.get('variant') ?? 'original')
    if (params.has('v') && params.get('v') !== '1') throw new CanvasError('派生资源版本不可用', 400)
    if (variant === 'waveform') {
      const bytes = await this.derived.waveform(canvas, id)
      return new Response(request.method === 'HEAD' ? null : new Uint8Array(bytes), {
        headers: { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': String(bytes.length),
          'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' },
      })
    }
    const locator = await this.derived.get(canvas, id, variant)
    const signed = await this.store.objects.sign(locator, { method: request.method === 'HEAD' ? 'HEAD' : 'GET', ttl: 3600,
      ...(params.has('download') ? { download: asset.filename } : {}) })
    return new Response(null, { status: 307, headers: { Location: signed.url, 'Cache-Control': 'no-store' } })
  }
  async close(): Promise<void> {
    if (this.closing) return
    this.closing = true
    await this.mediaImports.drain()
    await Promise.all([this.derived.close(), this.previews.close(), this.waveforms.close(), this.runtime.close(), this.reviewRuntime.close()])
    await this.reviews.close()
    await this.store.close()
  }
}
