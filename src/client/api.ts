import { type ModelInput, type ModelsResponse, type PublicModel, type MediaKind, type TaskAction, type PublicTtsSettings, type TtsSettingsInput } from '../shared/contracts'
import { V2_ROOT, browserHash, type CanvasSnapshot, type GraphMutation, type Catalog, type TaskDetail, type TaskSummary, type TaskSearchQuery, type TaskPage, type SeedanceFinalize } from '../shared/v2'
import { WaveformSchema, WAVEFORM_VERSION, type AudioWaveform } from '../shared/audioWaveform'
import type { ObjectStorageSettings, StorageInput, MediaUrl, MediaVariant } from '../shared/objectStorage'
import type { SettingSecretRequest, SettingSecretResponse } from '../shared/settingSecrets'
import type { ReviewSettings, ReviewSettingsInput, ReviewProvider, ReviewPage, ReviewSubmit, PublicReview, ReviewGroups } from '../shared/seedanceReview'
import { ApiError, ResumableUploads, uploadCacheFor } from './resumableUploads'
import { UploadSessionSchema, UploadStatusSchema, UploadResultSchema, type UploadStatus } from '../shared/uploads'
import type { CachedUpload } from './uploadCache'
import { connectAssetReference } from '../shared/referenceConnection'
import { ChatAudioResultSchema, type ChatAudioHandle, type ChatAudioResult } from '../shared/chatAudio'
import type { CanvasControl, AgentSessionState } from '../shared/agent'
import type { PresentationState, PresentationAck, ViewReport } from '../shared/presentation'
import type { ChatReference, ChatReferenceChoices, ChatReferenceBrowse } from '../shared/chatReferences'
import type { ImportMediaItem, MediaImportInput, MediaImportResult } from '../shared/mediaImports'
import { StageCardSchema, type StageCard } from '../shared/creativeStage'
import type { OperatorSession } from '../shared/canvasApi/contracts'
import type { PublicSeedAudioSettings, SeedAudioSettingsInput, SeedVoiceRecord, SeedAudioResults } from '../shared/seedAudio'
import type { DoubaoVoiceCatalog } from '../shared/doubaoVoiceCatalog'
export { ApiError } from './resumableUploads'

export class CanvasApi {
  private uploadManager?: ResumableUploads
  constructor(readonly base = `/${V2_ROOT}`) {}
  get uploads() {
    return this.uploadManager ??= new ResumableUploads({
      start: async (canvas, input) => UploadSessionSchema.parse(await this.request('upload-start', { canvas }, { ...this.json(input), signal: AbortSignal.timeout(30000) })),
      status: async (canvas, id) => UploadStatusSchema.parse(await this.request('upload-status', { canvas, id }, { signal: AbortSignal.timeout(30000), cache: 'no-store' })),
      chunk: (job, offset, blob, checksum, progress) => this.uploadChunk(job, offset, blob, checksum, progress),
      complete: async (canvas, id) => UploadResultSchema.parse(await this.request('upload-complete', { canvas }, { ...this.json({ id }), signal: AbortSignal.timeout(120000) })),
      cancel: (canvas, id) => this.request('upload-cancel', { canvas }, { ...this.json({ id }), signal: AbortSignal.timeout(30000) }),
      link: (job, result) => this.linkUpload(job, result.nodeId),
    }, uploadCacheFor(this.base))
  }
  resumeUploads() { return this.uploads.restore() }
  url(path: string, params: Record<string, string> = {}): string {
    const query = new URLSearchParams(params).toString()
    return `${this.base}/${path}${query ? `?${query}` : ''}`
  }
  private async request<T>(path: string, params: Record<string, string>, init?: RequestInit): Promise<T> {
    const response = await fetch(this.url(path, params), { credentials: 'same-origin', ...init })
    const body = await response.json().catch(() => ({}))
    if (!response.ok) throw new ApiError(body.error ?? `请求失败（${response.status}）`, body.code ?? 'NETWORK_ERROR', response.status)
    return body as T
  }
  private json(data: unknown): RequestInit { return { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) } }
  async models(): Promise<PublicModel[]> { return (await this.request<ModelsResponse>('models', {})).models }
  async saveModel(input: ModelInput): Promise<PublicModel[]> { return (await this.request<ModelsResponse>('models', {}, this.json(input))).models }
  async settingSecret(input: SettingSecretRequest, signal?: AbortSignal): Promise<string> {
    return (await this.request<SettingSecretResponse>('settings-secret', {}, { ...this.json(input), signal, cache: 'no-store' })).value
  }
  reviewSettings(signal?: AbortSignal): Promise<ReviewSettings> { return this.request('seedance-review-settings', {}, { signal, cache: 'no-store' }) }
  saveReviewSettings(input: ReviewSettingsInput): Promise<ReviewSettings> { return this.request('seedance-review-settings', {}, this.json(input)) }
  testReviewSettings(provider: ReviewProvider): Promise<{ ok: boolean }> { return this.request('seedance-review-settings-test', {}, this.json({ provider })) }
  reviews(canvas: string, signal?: AbortSignal): Promise<ReviewPage> { return this.request('asset-reviews', { canvas }, { signal, cache: 'no-store' }) }
  submitReview(canvas: string, input: ReviewSubmit): Promise<PublicReview> { return this.request('asset-reviews', { canvas }, this.json(input)) }
  reviewAction(canvas: string, id: string, action: 'retry' | 'resume' | 'reconcile' | 'abandon', requestId?: string): Promise<PublicReview> {
    return this.request('asset-review-action', { canvas, id }, this.json({ action, ...(requestId ? { requestId } : {}) }))
  }
  reviewGroups(canvas: string, provider: ReviewProvider, nextToken?: string, signal?: AbortSignal): Promise<ReviewGroups> {
    return this.request('review-groups', { canvas, provider, ...(nextToken ? { nextToken } : {}) }, { signal, cache: 'no-store' })
  }
  async deleteModel(id: string): Promise<PublicModel[]> { return (await this.request<ModelsResponse>('model-delete', { id }, { method: 'POST' })).models }
  catalog(): Promise<Catalog> { return this.request('catalog', {}) }
  importMediaChoices(canvas: string, signal?: AbortSignal): Promise<{ items: ImportMediaItem[] }> {
    return this.request('import-media', { canvas }, { signal, cache: 'no-store' })
  }
  importMedia(canvas: string, input: MediaImportInput): Promise<MediaImportResult> {
    return this.request('import-media', { canvas }, this.json(input))
  }
  catalogCommand(input: { operation: string; id?: string; name?: string; revision?: number; folderId?: string | null }): Promise<{ id: string }> {
    return this.request('catalog', {}, this.json({ ...input, requestId: crypto.randomUUID() }))
  }
  state(canvas: string): Promise<CanvasSnapshot> { return this.request('graph', { canvas }) }
  agentSession(sessionId: string): Promise<AgentSessionState> { return this.request('agent-session', { sessionId }) }
  operatorSession(sessionId: string, signal?: AbortSignal): Promise<OperatorSession> { return this.request('operator-session', { sessionId }, { signal, cache: 'no-store' }) }
  approveOperator(canvasId: string, sessionId: string, revision: number, expectedEpoch: number) {
    return this.request('operator-control', {}, this.json({ action: 'approve', requestId: crypto.randomUUID(), canvasId, sessionId, revision, expectedEpoch, mode: 'edit' }))
  }
  revokeOperator(canvasId: string, sessionId: string, authorityVersion: number) {
    return this.request('operator-control', {}, this.json({ action: 'revoke', requestId: crypto.randomUUID(), canvasId, sessionId, authorityVersion }))
  }
  async stageCard(sessionId: string, operationId: string, signal: AbortSignal, cursor = 0): Promise<StageCard> {
    return StageCardSchema.parse(await this.request('agent-stage', { sessionId, operationId, cursor: String(cursor) }, { signal, cache: 'no-store' }))
  }
  stageOpen(sessionId: string, operationId: string, artifactId: string, signal: AbortSignal): Promise<{ address?: string; canvasId?: string; nodeId?: string }> {
    return this.request('agent-stage', { sessionId, operationId, artifactId }, { signal, cache: 'no-store' })
  }
  referenceChoices(sessionId: string, query: string, signal: AbortSignal, browse?: ChatReferenceBrowse): Promise<ChatReferenceChoices> {
    return this.request('agent-reference-choices', { sessionId, query, ...(browse?.view ? { view: browse.view } : {}),
      ...(browse ? { browse: JSON.stringify(browse) } : {}) }, { signal, cache: 'no-store' })
  }
  resolveReference(sessionId: string, ref: ChatReference, signal: AbortSignal): Promise<{ text: string }> {
    return this.request('agent-reference-resolve', {}, { ...this.json({ sessionId, ref }), signal })
  }
  presentation(sessionId: string): Promise<PresentationState> { return this.request('agent-presentation', { sessionId }, { cache: 'no-store', signal: AbortSignal.timeout(10000) }) }
  reportView(view: ViewReport): Promise<{ ok: boolean }> { return this.request('agent-view', { canvas: view.canvasId }, this.json(view)) }
  acknowledgePresentation(ack: PresentationAck): Promise<{ ok: boolean }> { return this.request('agent-presentation-ack', { canvas: ack.canvasId }, this.json(ack)) }
  presence(sessionId: string, viewId: string, visible: boolean, openedCanvas?: { canvasId: string | null; selectionId: string; sequence: number }): Promise<{ ok: boolean }> {
    return this.request('agent-presence', {}, this.json({ sessionId, viewId, visible, ...(openedCanvas ? { openedCanvas } : {}) }))
  }
  agentModels(): Promise<{ models: Array<{ provider: string; providerName: string; model: string; name: string; eligible: boolean }> }> { return this.request('agent-models', {}) }
  control(canvas: string): Promise<CanvasControl> { return this.request('agent-control', { canvas }) }
  delegate(canvas: string, sessionId: string, revision: number, epoch?: number, source?: 'user-message'): Promise<CanvasControl> { return this.request('agent-control', { canvas }, this.json({ action: 'delegate', sessionId, revision, ...(epoch === undefined ? {} : { epoch }), ...(source ? { source } : {}) })) }
  takeover(canvas: string): Promise<CanvasControl> { return this.request('agent-control', { canvas }, this.json({ action: 'takeover' })) }
  save(canvas: string, mutation: GraphMutation): Promise<CanvasSnapshot> { return this.request('graph', { canvas }, this.json(mutation)) }
  generate(canvas: string, nodeId: string, revision: number, requestId = crypto.randomUUID(), finalize?: SeedanceFinalize, camera?: import('../shared/multiangleCamera').CameraGeneration): Promise<TaskSummary> { return this.request('generate', { canvas }, this.json({ nodeId, revision, requestId, ...(finalize ? { finalize } : {}), ...(camera ? { camera } : {}) })) }
  mockGenerate(canvas: string, nodeId: string, revision: number, requestId = crypto.randomUUID()): Promise<TaskSummary> { return this.request('mock-generate', { canvas }, this.json({ nodeId, revision, requestId })) }
  ttsGenerate(canvas: string, nodeId: string, revision: number, requestId = crypto.randomUUID()): Promise<TaskSummary> { return this.request('tts-generate', { canvas }, this.json({ nodeId, revision, requestId })) }
  ttsSettings(): Promise<PublicTtsSettings> { return this.request('tts-settings', {}) }
  saveTtsSettings(input: TtsSettingsInput): Promise<PublicTtsSettings> { return this.request('tts-settings', {}, this.json(input)) }
  seedAudioSettings(signal?: AbortSignal): Promise<PublicSeedAudioSettings> { return this.request('seed-audio-settings', {}, { signal }) }
  saveSeedAudioSettings(input: SeedAudioSettingsInput): Promise<PublicSeedAudioSettings> { return this.request('seed-audio-settings', {}, this.json(input)) }
  doubaoVoiceCatalog(signal?: AbortSignal): Promise<DoubaoVoiceCatalog> { return this.request('doubao-voice-catalog', {}, { signal }) }
  saveDoubaoVoiceCatalog(input: DoubaoVoiceCatalog, signal?: AbortSignal): Promise<DoubaoVoiceCatalog> { return this.request('doubao-voice-catalog', {}, { ...this.json(input), signal }) }
  seedVoices(canvas: string, signal?: AbortSignal): Promise<{ voices: SeedVoiceRecord[] }> { return this.request('seed-audio-voices', { canvas }, { signal }) }
  registerSeedVoice(canvas: string, assetId: string, name: string, requestId: string, signal?: AbortSignal): Promise<SeedVoiceRecord> {
    return this.request('seed-audio-voices', { canvas }, { ...this.json({ assetId, name, requestId }), signal })
  }
  refreshSeedVoice(canvas: string, id: string, signal?: AbortSignal): Promise<SeedVoiceRecord> { return this.request('seed-audio-voice-refresh', { canvas }, { ...this.json({ id }), signal }) }
  uploadSeedSubtitle(canvas: string, text: string, requestId: string, signal?: AbortSignal): Promise<{ id: string; filename: string }> {
    return this.request('seed-audio-subtitle', { canvas }, { ...this.json({ text, requestId }), signal })
  }
  seedAudioResults(canvas: string, taskId: string, signal?: AbortSignal): Promise<SeedAudioResults> { return this.request('seed-audio-results', { canvas, taskId }, { signal }) }
  seedAudioFile(canvas: string, taskId: string, id: string): Promise<{ url: string; expiresAt: number }> { return this.request('seed-audio-file', { canvas, taskId, id }) }
  taskDetail(canvas: string, id: string, signal?: AbortSignal): Promise<TaskDetail> { return this.request('task', { canvas, id }, { signal }) }
  taskExchange(canvas: string, id: string, exchange: 'request' | 'response', signal?: AbortSignal): Promise<{ text: string }> {
    return this.request('task', { canvas, id, exchange }, { signal, cache: 'no-store' })
  }
  async audioResult(handle: ChatAudioHandle, signal: AbortSignal): Promise<ChatAudioResult> {
    return ChatAudioResultSchema.parse(await this.request('audio-result', { canvas: handle.canvasId,
      ...(handle.taskId ? { taskId: handle.taskId } : {}), ...(handle.assetId ? { assetId: handle.assetId } : {}) }, { signal, cache: 'no-store' }))
  }
  searchTasks(query: Partial<TaskSearchQuery>, signal?: AbortSignal): Promise<TaskPage> {
    const params = Object.fromEntries(Object.entries(query).filter(([, value]) => value !== undefined).map(([key, value]) => [key, String(value)]))
    return this.request('task-search', params, { signal })
  }
  tasks(canvas: string, cursor = 0): Promise<{ items: Array<{ id: string; nodeId: string; kind: string; title: string; sequence: number; status: string; progress: number | null; createdAt: number; updatedAt: number }>; nextCursor: number | null }> { return this.request('tasks', { canvas, cursor: String(cursor) }) }
  taskAction(canvas: string, id: string, action: TaskAction): Promise<{ ok: boolean }> { return this.request('task', { canvas }, this.json({ id, action })) }
  storage(): Promise<ObjectStorageSettings> { return this.request('storage', {}) }
  setStorage(input: StorageInput): Promise<ObjectStorageSettings> { return this.request('storage', {}, this.json(input)) }
  testStorage(input: StorageInput): Promise<{ ok: boolean }> { return this.request('storage-test', {}, this.json(input)) }
  mediaUrls(canvas: string, items: Array<{ assetId: string; variant: MediaVariant }>, force = false): Promise<{ items: Array<MediaUrl | { assetId: string; variant: MediaVariant; error: string }> }> {
    return this.request('media-urls', { canvas }, this.json({ items, force }))
  }
  retryMoves(): Promise<{ ok: boolean }> { return this.request('storage-retry', {}, { method: 'POST' }) }
  upload(canvas: string, file: File, kind: MediaKind, position: { x: number; y: number }, onStarted?: () => Promise<void>, onProgress?: (value: number) => void, target?: string) {
    return this.uploads.upload(canvas, file, kind, position, { started: onStarted, progress: onProgress }, target)
  }
  private uploadChunk(job: CachedUpload, offset: number, blob: Blob, checksum: string, progress: (bytes: number) => void): Promise<UploadStatus> {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest()
      xhr.open('POST', this.url('upload', { canvas: job.canvas, id: job.requestId, kind: job.kind, offset: String(offset) }))
      xhr.timeout = 120000
      xhr.setRequestHeader('Content-Type', 'application/octet-stream')
      xhr.setRequestHeader('x-canvas-filename', encodeURIComponent(job.filename))
      xhr.setRequestHeader('x-canvas-chunk-sha256', checksum)
      xhr.upload.onprogress = (event) => { if (event.lengthComputable) progress(event.loaded) }
      xhr.onload = () => {
        try {
          const body = JSON.parse(xhr.responseText || '{}')
          if (xhr.status >= 200 && xhr.status < 300) resolve(UploadStatusSchema.parse(body))
          else reject(new ApiError(body.error ?? '上传失败', body.code ?? 'UPLOAD_FAILED', xhr.status))
        } catch { reject(new Error('上传响应中断，等待同步进度')) }
      }
      xhr.onerror = xhr.ontimeout = xhr.onabort = () => reject(new Error('上传连接中断，等待自动恢复'))
      xhr.send(blob)
    })
  }
  private async linkUpload(job: CachedUpload, nodeId: string): Promise<void> {
    for (;;) {
      const snapshot = await this.request<CanvasSnapshot>('graph', { canvas: job.canvas }, { signal: AbortSignal.timeout(30000) })
      const target = snapshot.graph.nodes.find((node) => node.id === job.target)
      const resource = snapshot.graph.nodes.find((node) => node.id === nodeId)
      if (!target || !resource) return
      if (!resource.assetId) {
        const detail = await this.taskDetail(job.canvas, job.result!.taskId)
        if (detail.failureCode) throw new ApiError('素材已接收，但保存失败；请在任务中重试保存后连接素材', 'IMPORT_FAILED', 409)
        await new Promise((resolve) => setTimeout(resolve, 500)); continue
      }
      if (snapshot.graph.edges.some((edge) => edge.source === nodeId && edge.target === job.target && edge.assetId === resource.assetId)) return
      const asset = snapshot.assets.find((item) => item.id === resource.assetId)!
      const models = await this.request<ModelsResponse>('models', {}, { signal: AbortSignal.timeout(30000) })
      try {
        connectAssetReference(snapshot.graph, nodeId, target.id, asset.id, snapshot.assets, snapshot.tasks, models.models, job.requestId)
      } catch (error) { throw new ApiError(error instanceof Error ? error.message : '素材连接失败', 'REFERENCE_INVALID', 400) }
      const edge = { id: job.requestId, source: nodeId, target: target.id, assetId: resource.assetId }
      try {
        await this.save(job.canvas, { mutationId: crypto.randomUUID(), baseRevision: snapshot.graphRevision,
          nodes: [], edges: [{ value: edge, hash: await browserHash(edge) }], deleteNodes: [], deleteEdges: [] })
        return
      } catch (error) {
        if (!(error instanceof ApiError) || error.code !== 'GRAPH_CONFLICT') throw error
      }
    }
  }
  media(canvas: string, id: string, download = false): string { return this.url('media', { canvas, id, ...(download ? { download: '1' } : {}) }) }
  preview(canvas: string, id: string): string { return this.url('media', { canvas, id, variant: 'preview', v: '1' }) }
  async waveform(canvas: string, id: string, signal?: AbortSignal): Promise<AudioWaveform> {
    return WaveformSchema.parse(await this.request('media', { canvas, id, variant: 'waveform', v: WAVEFORM_VERSION }, { signal }))
  }
}
