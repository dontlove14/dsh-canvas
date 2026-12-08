import { randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { Readable } from 'node:stream'
import { encode } from '@msgpack/msgpack'
import { getGlobalDispatcher, type Dispatcher } from 'undici'
import { CanvasError, detectMedia, type Output } from './store'
import { FISH_TTS_MODEL, isTtsSnapshot, isFishTtsSnapshot, isSeedAudioSnapshot, validateGeneration, validateTtsReferences, type Asset, type AnyTaskSnapshot, type FishTtsTaskSnapshot, type SeedAudioTaskSnapshot, type TaskSnapshot } from '../shared/contracts'
import { SEED_AUDIO_TIMEOUT_MS, validateSeedAudioMedia } from '../shared/seedAudio'
import { isGptImage25, builtinDefinition, bananaSizePresets, providerFor, seedreamSizePresets, seedreamRequiresEndpoint, seedanceRequiresEndpoint, isMultimodalVideo } from '../shared/modelCatalog'
import { receive } from './media/files'
import { ReviewAssetIdSchema } from '../shared/seedanceReview'
import { klingReferenceId, klingRole, resolveKlingPrompt } from '../shared/kling'
import { fetchWithExchange, type ProviderExchangeWriter } from './providerExchange'
import type { ProviderExchangeStep } from '../shared/taskDiagnostics'

export class ProviderFailure extends Error {
  constructor(message: string, readonly definitive: boolean) { super(message) }
}
export interface ProviderResult { id?: string; status: 'queued' | 'generating' | 'completed' | 'failed'; progress?: number; outputs?: Output[]; error?: string; errorCode?: string; providerCreatedAt?: number; usageMs?: number; responseId?: string; missingOutputs?: string[] }
export const DEFAULT_IMAGE_REQUEST_TIMEOUT_MS = 600000
export interface ProviderOptions { requestTimeoutMs: number; imageRequestTimeoutMs?: number; maxMediaBytes: number; maxReferenceBytes: number }
export interface MediaReader extends ProviderExchangeWriter {
  readMedia(id: string, limit: number, taskId?: string): Promise<Buffer>; stagePath(name: string): string
  inspectReference?(taskId: string, assetId: string, signal: AbortSignal, protocol?: string): Promise<Asset & { frameRate?: number }>
  modelReferenceUrl?(taskId: string, assetId: string): Promise<string>
  seedAudioReferences?(taskId: string, snapshot: SeedAudioTaskSnapshot, duration?: number): Promise<string | undefined>
}
interface VideoReference { asset: Asset; url: string; approvedAsset?: boolean }
type PreparedReferences = Map<string, Buffer> | Map<string, VideoReference>
export type ReviewReferenceResolver = (taskId: string, snapshot: TaskSnapshot) => Promise<Map<string, string>>

export function endpoint(base: string, path: string): string {
  return `${base.replace(/\/+$/, '')}/${path}`
}
async function responseText(response: Response, limit: number): Promise<string> {
  if (!response.body) throw new ProviderFailure('模型服务返回空响应', false)
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let bytes = 0
  try {
    for (;;) {
      const next = await reader.read()
      if (next.done) break
      bytes += next.value.length
      if (bytes > limit) throw new ProviderFailure('模型服务响应超过大小限制', false)
      chunks.push(next.value)
    }
    return Buffer.concat(chunks).toString('utf8')
  } catch (error) { await reader.cancel().catch(() => {}); throw error }
}
async function jsonResponse(response: Response, limit: number): Promise<Record<string, any>> {
  return JSON.parse(await responseText(response, limit))
}
async function providerError(response: Response, fallback: string): Promise<string> {
  const text = await responseText(response, 1024 * 1024).catch(() => '')
  try {
    const body = JSON.parse(text)
    return typeof body.error?.message === 'string' ? body.error.message
      : typeof body.message === 'string' ? body.message
        : typeof body.error === 'string' ? body.error : text.trim() ? text : fallback
  } catch { return text.trim() ? text : fallback }
}

export class Providers {
  constructor(private store: MediaReader, private options: ProviderOptions, private signal: AbortSignal, private reviewReferences?: ReviewReferenceResolver,
    private trace?: { taskId: string; step: ProviderExchangeStep }) {}
  forTask(taskId: string, step: ProviderExchangeStep): Providers {
    return new Providers(this.store, this.options, this.signal, this.reviewReferences, { taskId, step })
  }
  private fetch(url: string | URL, init: RequestInit, key: string): Promise<Response> {
    return fetchWithExchange(this.store, this.trace, url, init, [key], Math.ceil(this.options.maxMediaBytes * 1.4) + 1024 * 1024)
  }
  private get imageRequestTimeoutMs(): number { return this.options.imageRequestTimeoutMs ?? DEFAULT_IMAGE_REQUEST_TIMEOUT_MS }
  private imageRequest(url: string, key: string, init: RequestInit, auth: 'bearer' | 'google' = 'bearer'): Promise<Record<string, any>> {
    const timeoutMs = this.imageRequestTimeoutMs
    // Node fetch otherwise stops waiting for headers/body after 300 seconds.
    // Compose per request to retain the host's dispatcher, proxy and connection policy.
    const dispatcher = getGlobalDispatcher().compose((dispatch) => (options, handler) =>
      dispatch({ ...options, headersTimeout: timeoutMs, bodyTimeout: timeoutMs }, handler))
    return this.request(url, key, { ...init, dispatcher }, auth, timeoutMs)
  }
  private async request(url: string, key: string, init: RequestInit & { dispatcher?: Dispatcher } = {}, auth: 'bearer' | 'google' = 'bearer', timeoutMs = this.options.requestTimeoutMs): Promise<Record<string, any>> {
    const response = await this.fetch(url, {
      ...init, headers: { ...init.headers, ...(key ? auth === 'google' ? { 'x-goog-api-key': key } : { Authorization: `Bearer ${key}` } : {}) },
      redirect: 'error',
      signal: AbortSignal.any([this.signal, AbortSignal.timeout(timeoutMs)]),
    }, key)
    if (!response.ok) {
      const message = await providerError(response, `模型服务返回 HTTP ${response.status}`)
      // A gateway/server failure may happen after the provider accepted the request.
      throw new ProviderFailure(message, response.status >= 400 && response.status < 500 && ![408, 409, 429].includes(response.status))
    }
    return jsonResponse(response, Math.ceil(this.options.maxMediaBytes * 1.4) + 1024 * 1024)
  }
  async prepare(snapshot: AnyTaskSnapshot, taskId?: string): Promise<PreparedReferences> {
    if ('seedanceDraftSource' in snapshot && snapshot.seedanceDraftSource) {
      validateGeneration(snapshot, [])
      return new Map<string, VideoReference>()
    }
    if (isSeedAudioSnapshot(snapshot)) {
      const references = new Map<string, VideoReference>()
      if (snapshot.referenceIds.length && (!taskId || !this.store.inspectReference || !this.store.modelReferenceUrl))
        throw new ProviderFailure('音频参考素材需要已接受的任务及对象存储', true)
      for (const id of snapshot.referenceIds) {
        const asset = await this.store.inspectReference!(taskId!, id, this.signal, snapshot.params.seedAudio.purpose === 'separate' ? 'seed-audio-separate' : 'seed-audio')
        references.set(id, { asset, url: '' })
      }
      validateSeedAudioMedia(snapshot.params.seedAudio, [...references.values()].map((v) => v.asset))
      for (const [id, ref] of references) ref.url = await this.store.modelReferenceUrl!(taskId!, id)
      return references
    }
    if (isFishTtsSnapshot(snapshot)) {
      validateTtsReferences(snapshot.params, snapshot.referenceIds.map(() => ({ kind: 'audio' })))
      const references = new Map<string, Buffer>()
      for (const id of snapshot.referenceIds) {
        const bytes = await this.store.readMedia(id, this.options.maxReferenceBytes, taskId)
        if (bytes.length > this.options.maxReferenceBytes) throw new ProviderFailure('参考音频超过大小限制', true)
        if (detectMedia(bytes)?.kind !== 'audio') throw new ProviderFailure('FishTTS 参考素材必须是有效音频', true)
        references.set(id, bytes)
      }
      return references
    }
    if (isMultimodalVideo(snapshot.model)) {
      const references = new Map<string, VideoReference>()
      if (snapshot.referenceIds.length && (!taskId || !this.store.inspectReference || !this.store.modelReferenceUrl))
        throw new ProviderFailure('视频参考素材需要已接受的任务及对象存储', true)
      // One temporary file at a time; no aggregate video buffers or Base64 payload.
      for (const id of snapshot.referenceIds) {
        const asset = await this.store.inspectReference!(taskId!, id, this.signal, snapshot.model.protocol)
        references.set(id, { asset, url: '' })
      }
      validateGeneration(snapshot as TaskSnapshot, [...references.values()].map((item) => item.asset))
      const approved = snapshot.model.protocol === 'seedance-video' && taskId && this.reviewReferences
        ? await this.reviewReferences(taskId, snapshot as TaskSnapshot) : new Map<string, string>()
      // Sign only after potentially slow inspection, immediately before submission.
      for (const [id, reference] of references) {
        reference.approvedAsset = approved.has(id)
        reference.url = approved.get(id) ?? await this.store.modelReferenceUrl!(taskId!, id)
      }
      return references
    }
    const references = new Map<string, Buffer>(); let total = 0
    for (const id of snapshot.referenceIds) {
      const bytes = await this.store.readMedia(id, this.options.maxReferenceBytes - total, taskId)
      total += bytes.length
      const { detectMedia } = await import('./store')
      if (!['image/png', 'image/jpeg', 'image/webp'].includes(detectMedia(bytes)?.mime ?? ''))
        throw new ProviderFailure('参考素材仅支持 PNG、JPEG 和 WebP', true)
      references.set(id, bytes)
    }
    return references
  }
  async submit(snapshot: AnyTaskSnapshot, key: string, prepared?: PreparedReferences): Promise<ProviderResult> {
    if (isSeedAudioSnapshot(snapshot)) return this.submitSeedAudio(snapshot, key, (prepared ?? await this.prepare(snapshot)) as Map<string, VideoReference>)
    if (isFishTtsSnapshot(snapshot)) return this.submitTts(snapshot, key, (prepared ?? await this.prepare(snapshot)) as Map<string, Buffer>)
    const input = prepared ?? await this.prepare(snapshot)
    if (snapshot.model.protocol === 'seedance-video') return this.submitSeedance(snapshot, key, input as Map<string, VideoReference>)
    if (snapshot.model.protocol === 'wan-video') return this.submitWan(snapshot, key, input as Map<string, VideoReference>)
    if (snapshot.model.protocol === 'minimax-video') return this.submitMiniMax(snapshot, key, input as Map<string, VideoReference>)
    if (snapshot.model.protocol === 'kling-video') return this.submitKling(snapshot, key, input as Map<string, VideoReference>)
    const references = input as Map<string, Buffer>
    const { model, params, prompt, referenceIds } = snapshot
    if (model.protocol === 'seedream-image') return this.submitSeedream(snapshot, key, references)
    if (model.protocol === 'gemini-image') return this.submitBanana(snapshot, key, references)
    if (model.protocol === 'openai-video') {
      const payload: Record<string, unknown> = { model: model.model_id, prompt, size: params.size, seconds: String(params.seconds) }
      if (referenceIds.length) {
        const bytes = references.get(referenceIds[0])!
        if (bytes.length > this.options.maxReferenceBytes) throw new ProviderFailure('参考图超过大小限制', true)
        const { detectMedia } = await import('./store')
        const mime = detectMedia(bytes)?.mime
        if (!['image/png', 'image/jpeg', 'image/webp'].includes(mime ?? '')) throw new ProviderFailure('视频参考图仅支持 PNG、JPEG 和 WebP', true)
        payload.input_reference = { image_url: `data:${mime};base64,${bytes.toString('base64')}` }
      }
      const body = await this.request(endpoint(model.api_base, 'videos'), key, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
      })
      return this.videoResult(body, model.api_base)
    }
    let init: RequestInit
    let path = 'images/generations'
    const imageOptions = isGptImage25(model) ? { output_format: 'png', background: params.background ?? 'auto', quality: params.quality ?? 'auto' } : {}
    if (referenceIds.length) {
      path = 'images/edits'
      const form = new FormData()
      form.set('model', model.model_id); form.set('prompt', prompt); form.set('size', params.size); form.set('n', String(params.n))
      for (const [key, value] of Object.entries(imageOptions)) form.set(key, value)
      let total = 0
      for (const id of referenceIds) {
        const bytes = references.get(id)!
        total += bytes.length
        if (total > this.options.maxReferenceBytes) throw new ProviderFailure('参考图片总大小超过限制', true)
        const { detectMedia } = await import('./store')
        const mime = detectMedia(bytes)?.mime ?? ''
        if (!['image/png', 'image/jpeg', 'image/webp'].includes(mime)) throw new ProviderFailure('图生图参考素材仅支持 PNG、JPEG 和 WebP', true)
        form.append('image[]', new Blob([new Uint8Array(bytes)], { type: mime }), `${id}.${mime.split('/')[1]}`)
      }
      init = { method: 'POST', body: form }
    } else {
      const payload = { model: model.model_id, prompt, size: params.size, n: params.n, ...imageOptions, ...(model.protocol !== 'openai-image' ? { response_format: 'b64_json' } : {}) }
      init = { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) }
    }
    const body = await this.imageRequest(endpoint(model.api_base, path), key, init)
    if (!Array.isArray(body.data) || !body.data.length || body.data.length > 10) throw new ProviderFailure('模型没有返回有效的图片结果，提交结果需要确认', false)
    const outputs: Output[] = []
    for (const item of body.data) {
      if (typeof item?.b64_json === 'string' && /^[A-Za-z0-9+/=\r\n]+$/.test(item.b64_json)) {
        const bytes = Buffer.from(item.b64_json, 'base64')
        const { detectMedia } = await import('./store')
        if (bytes.length <= this.options.maxMediaBytes && detectMedia(bytes)?.kind === 'image')
          outputs.push({ id: randomUUID(), mime: 'image/png', filename: 'generated-image.png', base64: item.b64_json })
      } else if (typeof item?.url === 'string') {
        try {
          const url = new URL(item.url)
          if (['http:', 'https:'].includes(url.protocol) && !url.username && !url.password)
            outputs.push({ id: randomUUID(), mime: 'image/png', filename: 'generated-image.png', url: url.href, authenticated: false })
        } catch {}
      }
    }
    if (!outputs.length) throw new ProviderFailure('模型返回了无法识别的图片结果，提交结果需要确认', false)
    return { status: 'completed', outputs, ...(outputs.length !== params.n ? { error: `部分失败：请求 ${params.n} 张，收到 ${outputs.length} 张有效图片` } : {}) }
  }
  private nativeVideoMedia(snapshot: TaskSnapshot, key: string, references: Map<string, VideoReference>) {
    const { model, params, referenceIds } = snapshot
    if (!builtinDefinition(model) || !key || model.endpoint_id) throw new ProviderFailure('请前往设置页面配置模型', true)
    const assets = referenceIds.map((id) => references.get(id)?.asset)
    if (assets.some((asset) => !asset)) throw new ProviderFailure('视频参考素材未准备完成', true)
    try { validateGeneration(snapshot, assets as Asset[]) }
    catch (error) { throw new ProviderFailure(error instanceof Error ? error.message : '视频参数或参考素材无效', true) }
    return referenceIds.map((id) => {
      const reference = references.get(id)!
      let url: URL
      try { url = new URL(reference.url) } catch { throw new ProviderFailure('视频参考地址无效', true) }
      if (reference.approvedAsset || url.protocol !== 'https:' || url.username || url.password)
        throw new ProviderFailure('视频参考地址无效', true)
      return { role: params.videoMode === 'frames' ? id === params.firstFrameId ? 'first_frame' : 'last_frame'
        : `reference_${reference.asset.kind}`, kind: reference.asset.kind, url: url.href }
    })
  }
  private async submitWan(snapshot: TaskSnapshot, key: string, references: Map<string, VideoReference>): Promise<ProviderResult> {
    const { model, params, prompt } = snapshot
    const media = this.nativeVideoMedia(snapshot, key, references).map(({ role, url }) => ({ type: role, url }))
    const [resolution, ratio] = params.size.split('/')
    const body = await this.request(endpoint(model.api_base, 'services/aigc/video-generation/video-synthesis'), key, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-DashScope-Async': 'enable' },
      body: JSON.stringify({ model: model.model_id, input: { prompt, ...(media.length ? { media } : {}) },
        parameters: { resolution, ratio, duration: params.seconds, audio: params.generateAudio ?? true, prompt_extend: true, watermark: false } }),
    })
    if (typeof body.code === 'string' && body.code) return { status: 'failed',
      error: typeof body.message === 'string' ? body.message : 'Wan 提交失败', errorCode: body.code.slice(0, 160) }
    return this.wanResult(body)
  }
  private async submitKling(snapshot: TaskSnapshot, key: string, references: Map<string, VideoReference>): Promise<ProviderResult> {
    const { model, params, referenceIds } = snapshot
    const media = this.nativeVideoMedia(snapshot, key, references).map(({ url, kind }, index) => ({
      type: klingRole(params, references.get(referenceIds[index])!.asset), url, id: klingReferenceId(kind, index),
    }))
    const official = providerFor(model)?.id === 'klingai'
    const prompt = resolveKlingPrompt(snapshot.prompt, referenceIds, [...references.values()].map((item) => item.asset))
    const [resolution, aspect_ratio] = params.size.split('/')
    const body = await this.request(endpoint(model.api_base, `${official ? '' : 'klingapi/'}${media.length ? 'omni-video' : 'text-to-video'}/kling-4.0`), key, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
        ...(media.length ? { contents: [{ type: 'prompt', text: prompt }, ...media] } : { prompt }),
        settings: { duration: params.seconds, resolution, aspect_ratio }, options: { watermark_info: { enabled: false } },
      }),
    })
    if (body.error || typeof body.code === 'number' && body.code !== 0) return {
      status: 'failed', error: typeof body.error?.message === 'string' ? body.error.message : typeof body.message === 'string' ? body.message : 'Kling 提交失败',
      errorCode: String(body.error?.code ?? body.code ?? 'EXTERNAL_FAILED').slice(0, 160),
    }
    return this.klingResult(body, official)
  }
  /** The two providers own different task envelopes and IDs, despite sharing payloads. */
  private klingResult(body: Record<string, any>, official: boolean, expectedId?: string): ProviderResult {
    if (body.code !== 0) throw new ProviderFailure('Kling 没有返回成功的响应，请确认原任务', false)
    const task = official && expectedId
      ? Array.isArray(body.data) && body.data.length === 1 ? body.data[0] : undefined : body.data
    const id = official ? task?.id : task?.task_id
    if (typeof id !== 'string' || !id || id.length > 512 || expectedId && id !== expectedId)
      throw new ProviderFailure('Kling 没有返回匹配的任务 ID', false)
    const states: Record<string, ProviderResult['status']> = official
      ? { submitted: 'queued', processing: 'generating', succeeded: 'completed', failed: 'failed' }
      : { SUBMITTED: 'queued', IN_PROGRESS: 'generating', SUCCESS: 'completed', FAILURE: 'failed' }
    const status = typeof task.status === 'string' && Object.hasOwn(states, task.status) ? states[task.status] : undefined
    if (!status) throw new ProviderFailure('Kling 返回未知任务状态', false)
    if (status === 'failed') return { id, status, error: typeof (official ? task.message : task.fail_reason) === 'string'
      ? official ? task.message : task.fail_reason : 'Kling 视频生成失败', errorCode: 'KLING_FAILED' }
    const progress = typeof task.progress === 'string' && /^\d+(?:\.\d+)?%$/.test(task.progress) ? parseFloat(task.progress) : task.progress
    if (status !== 'completed') return { id, status, ...(typeof progress === 'number' && progress >= 0 && progress <= 100 ? { progress } : {}) }
    const results = Array.isArray(task.outputs) && task.outputs.length
      ? task.outputs.filter((item: any) => item?.type === 'video' || !official && item?.type === undefined)
      : !official && typeof task.url === 'string' ? [{ url: task.url }] : []
    if (results.length !== 1) throw new ProviderFailure('Kling 成功任务没有返回单个有效视频', false)
    let url: URL
    try { url = new URL(results[0].url) } catch { throw new ProviderFailure('Kling 返回的视频地址无效', false) }
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new ProviderFailure('Kling 返回的视频地址无效', false)
    return { id, status, outputs: [{ id: randomUUID(), mime: 'video/mp4', filename: 'generated-video.mp4', url: url.href, authenticated: false }] }
  }
  private async submitMiniMax(snapshot: TaskSnapshot, key: string, references: Map<string, VideoReference>): Promise<ProviderResult> {
    const { model, params, prompt } = snapshot
    const media = this.nativeVideoMedia(snapshot, key, references).map(({ role, kind, url }) => {
      const type = `${kind}_url`
      return { type, [type]: { url }, role }
    })
    const [resolution, ratio] = params.size.split('/')
    const body = await this.request(endpoint(model.api_base, 'v2/video_generation'), key, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: model.model_id, content: [{ type: 'text', text: prompt }, ...media],
        resolution, ratio, duration: params.seconds, ...(providerFor(model)?.id === 'minimax' ? { aigc_watermark: false } : {}) }),
    })
    if (body.error) return { status: 'failed', error: typeof body.error.message === 'string' ? body.error.message : 'MiniMax H3 提交失败',
      errorCode: typeof body.error.code === 'string' ? body.error.code.slice(0, 160) : 'EXTERNAL_FAILED' }
    if (typeof body.task_id !== 'string' || !body.task_id || body.task_id.length > 512)
      throw new ProviderFailure('MiniMax H3 没有返回有效任务 ID', false)
    return { id: body.task_id, status: 'queued' }
  }
  private minimaxResult(body: Record<string, any>, expectedId: string): ProviderResult {
    const task = body.task
    if (typeof task?.id !== 'string' || !task.id || task.id.length > 512 || task.id !== expectedId)
      throw new ProviderFailure('MiniMax H3 没有返回匹配的任务 ID', false)
    const states = { queued: 'queued', running: 'generating', succeeded: 'completed', failed: 'failed', cancelled: 'failed' } as const
    const status = states[task.status as keyof typeof states]
    if (!status) throw new ProviderFailure('MiniMax H3 返回未知任务状态', false)
    if (status === 'failed') return { id: task.id, status,
      error: typeof task.error?.message === 'string' ? task.error.message : task.status === 'cancelled' ? 'MiniMax H3 任务已取消' : 'MiniMax H3 视频生成失败',
      errorCode: typeof task.error?.code === 'string' ? task.error.code.slice(0, 160) : `MINIMAX_${String(task.status).toUpperCase()}` }
    if (status !== 'completed') return { id: task.id, status }
    let url: URL
    try { url = new URL(task.content?.url) } catch { throw new ProviderFailure('MiniMax H3 成功任务没有返回有效视频地址', false) }
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password)
      throw new ProviderFailure('MiniMax H3 返回的视频地址无效', false)
    return { id: task.id, status, outputs: [{ id: randomUUID(), mime: 'video/mp4',
      filename: 'generated-video.mp4', url: url.href, authenticated: false }] }
  }
  private wanResult(body: Record<string, any>, expectedId?: string): ProviderResult {
    const output = body.output
    if (typeof output?.task_id !== 'string' || !output.task_id || output.task_id.length > 512
      || expectedId && output.task_id !== expectedId) throw new ProviderFailure('Wan 没有返回匹配的任务 ID', false)
    const states = { PENDING: 'queued', RUNNING: 'generating', SUCCEEDED: 'completed',
      FAILED: 'failed', CANCELED: 'failed', UNKNOWN: 'failed' } as const
    const status = states[output.task_status as keyof typeof states]
    if (!status) throw new ProviderFailure('Wan 返回未知任务状态', false)
    if (status === 'failed') return { id: output.task_id, status,
      error: typeof output.message === 'string' ? output.message : output.task_status === 'UNKNOWN' ? 'Wan 任务已过期'
        : output.task_status === 'CANCELED' ? 'Wan 任务已取消' : 'Wan 视频生成失败',
      errorCode: typeof output.code === 'string' ? output.code.slice(0, 160) : `WAN_${output.task_status}` }
    if (status !== 'completed') return { id: output.task_id, status }
    let url: URL
    try { url = new URL(output.video_url) } catch { throw new ProviderFailure('Wan 成功任务没有返回有效视频地址', false) }
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password)
      throw new ProviderFailure('Wan 返回的视频地址无效', false)
    return { id: output.task_id, status, outputs: [{ id: randomUUID(), mime: 'video/mp4',
      filename: 'generated-video.mp4', url: url.href, authenticated: false }] }
  }
  private async submitSeedance(snapshot: TaskSnapshot, key: string, references: Map<string, VideoReference>): Promise<ProviderResult> {
    const { model, prompt, params, referenceIds } = snapshot
    const needsEndpoint = seedanceRequiresEndpoint(model)
    if (!builtinDefinition(model) || !key || (needsEndpoint ? !/^ep-[a-zA-Z0-9-]+$/.test(model.endpoint_id ?? '') : !!model.endpoint_id))
      throw new ProviderFailure('请前往设置页面配置模型', true)
    try { validateGeneration(snapshot, snapshot.seedanceDraftSource ? [] : referenceIds.map((id) => references.get(id)!.asset)) }
    catch (error) { throw new ProviderFailure(error instanceof Error ? error.message : '视频参数或参考素材无效', true) }
    if (snapshot.seedanceDraftSource && Date.now() >= snapshot.seedanceDraftSource.expiresAt)
      throw new ProviderFailure('样片已过期，请重新生成样片', true)
    const content: Array<Record<string, unknown>> = snapshot.seedanceDraftSource
      ? [{ type: 'draft_task', draft_task: { id: snapshot.seedanceDraftSource.providerTaskId } }]
      : [{ type: 'text', text: prompt }]
    const mode = params.videoMode ?? 'text'
    for (const id of snapshot.seedanceDraftSource ? [] : referenceIds) {
      const reference = references.get(id)
      if (!reference) throw new ProviderFailure('视频参考素材未准备完成', true)
      if (reference.approvedAsset) {
        if (!needsEndpoint || !reference.url.startsWith('asset://') || !ReviewAssetIdSchema.safeParse(reference.url.slice(8)).success)
          throw new ProviderFailure('视频预审素材引用无效', true)
      } else {
        const url = new URL(reference.url)
        if (url.protocol !== 'https:' || url.username || url.password) throw new ProviderFailure('视频参考地址无效', true)
      }
      const type = `${reference.asset.kind}_url`
      const role = mode === 'frames' ? id === params.firstFrameId ? 'first_frame' : 'last_frame'
        : `reference_${reference.asset.kind}`
      content.push({ type, [type]: { url: reference.url }, role })
    }
    const [resolution, ratio] = params.size.split('/')
    const body = await this.request(endpoint(model.api_base, 'contents/generations/tasks'), key, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
        model: needsEndpoint ? model.endpoint_id : model.model_id, content, resolution, watermark: false,
        ...(!snapshot.seedanceDraftSource ? { ratio, duration: params.seconds, generate_audio: params.generateAudio ?? true,
          ...(params.draft ? { draft: true } : {}),
          ...(model.model_id.includes('-2-5-') && mode === 'reference' ? { omni_reference_task_type: 'reference' } : {}) } : {}),
      }),
    })
    if (body.error) return { status: 'failed', error: typeof body.error.message === 'string' ? body.error.message : 'Seedance 提交失败',
      errorCode: typeof body.error.code === 'string' ? body.error.code.slice(0, 160) : 'EXTERNAL_FAILED' }
    // Official create returns just {id}; gateways may additionally return queued.
    return this.seedanceResult({ status: 'queued', ...body })
  }
  private async submitSeedream(snapshot: TaskSnapshot, key: string, references: Map<string, Buffer>): Promise<ProviderResult> {
    const { model, prompt, params, referenceIds } = snapshot
    const pro = model.model_id.includes('-pro-'), needsEndpoint = seedreamRequiresEndpoint(model)
    if (!builtinDefinition(model) || !seedreamSizePresets(model.model_id).some((preset) => preset.size === params.size)
      || params.n !== 1 || params.background || params.quality || referenceIds.length > (pro ? 10 : 14)
      || new Set(referenceIds).size !== referenceIds.length)
      throw new ProviderFailure('Seedream 模型、供应商或生成参数无效', true)
    if (!key || (needsEndpoint ? !/^ep-[a-zA-Z0-9-]+$/.test(model.endpoint_id ?? '') : !!model.endpoint_id))
      throw new ProviderFailure('请前往设置页面配置模型', true)
    const { default: sharp } = await import('sharp')
    const images: string[] = []
    let total = 0
    for (const id of referenceIds) {
      const bytes = references.get(id), mime = bytes && detectMedia(bytes)?.mime
      if (!bytes || (total += bytes.length) > this.options.maxReferenceBytes || bytes.length > 30 * 1024 * 1024
        || !['image/png', 'image/jpeg', 'image/webp'].includes(mime ?? ''))
        throw new ProviderFailure('Seedream 参考图片超限、格式无效或未准备完成', true)
      try {
        const { width, height } = await sharp(bytes, { limitInputPixels: 36_000_000, animated: false }).metadata()
        if (!width || !height || width <= 14 || height <= 14 || width * height > 36_000_000
          || width / height < 1 / 16 || width / height > 16) throw new Error('Invalid dimensions')
      } catch { throw new ProviderFailure('Seedream 参考图宽高需大于14像素，总像素不超过3600万，宽高比在1:16至16:1之间', true) }
      images.push(`data:${mime};base64,${bytes.toString('base64')}`)
    }
    const body = await this.imageRequest(endpoint(model.api_base, 'images/generations'), key, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
        model: needsEndpoint ? model.endpoint_id : model.model_id, prompt, size: params.size,
        response_format: 'b64_json', output_format: 'png',
        // Pro rejects this parameter even when explicitly set to "disabled".
        ...(!pro ? { sequential_image_generation: 'disabled' } : {}),
        ...(images.length ? { image: images.length === 1 ? images[0] : images } : {}),
      }),
    })
    const error = body.error ?? (Array.isArray(body.data) && body.data[0]?.error)
    if (error && typeof error.message === 'string') return {
      status: 'failed', error: error.message, errorCode: typeof error.code === 'string' ? error.code.slice(0, 160) : 'EXTERNAL_FAILED',
    }
    if (!Array.isArray(body.data) || body.data.length !== 1)
      throw new ProviderFailure('Seedream 没有返回单张有效图片，提交结果需要确认', false)
    const item = body.data[0]
    if (typeof item?.b64_json === 'string') {
      const base64 = item.b64_json.replace(/[\r\n]/g, '')
      if (base64.length && base64.length % 4 === 0 && base64.length <= 4 * Math.ceil(this.options.maxMediaBytes / 3)
        && /^[A-Za-z0-9+/]+={0,2}$/.test(base64)) {
        const bytes = Buffer.from(base64, 'base64'), media = detectMedia(bytes)
        if (bytes.length <= this.options.maxMediaBytes && media?.kind === 'image' && ['image/png', 'image/jpeg', 'image/webp'].includes(media.mime)) {
          try {
            const { width, height } = await sharp(bytes, { limitInputPixels: 100_000_000, animated: false }).metadata()
            if (width && height) return { status: 'completed', outputs: [{
              id: randomUUID(), mime: media.mime, filename: `generated-image.${media.mime === 'image/jpeg' ? 'jpg' : media.mime.split('/')[1]}`,
              width, height, base64,
            }] }
          } catch { /* Preserve ambiguity; never pay for an automatic replacement. */ }
        }
      }
    } else if (typeof item?.url === 'string') {
      try {
        const url = new URL(item.url)
        if (['http:', 'https:'].includes(url.protocol) && !url.username && !url.password) return {
          status: 'completed', outputs: [{ id: randomUUID(), mime: 'image/png', filename: 'generated-image.png', url: url.href, authenticated: false }],
        }
      } catch {}
    }
    throw new ProviderFailure('Seedream 返回的图片无效或超限，提交结果需要确认', false)
  }
  private async submitBanana(snapshot: TaskSnapshot, key: string, references: Map<string, Buffer>): Promise<ProviderResult> {
    const { model, prompt, params, referenceIds } = snapshot
    const preset = bananaSizePresets(model.model_id).find((item) => item.size === params.size)
    if (!builtinDefinition(model) || !preset || params.n !== 1)
      throw new ProviderFailure('Nano Banana 模型、供应商或生成参数无效', true)
    const input: Array<Record<string, string>> = [{ type: 'text', text: prompt }]
    let total = 0
    for (const id of referenceIds) {
      const bytes = references.get(id)
      if (!bytes || (total += bytes.length) > this.options.maxReferenceBytes)
        throw new ProviderFailure('参考图片总大小超过限制或素材未准备完成', true)
      const mime = detectMedia(bytes)?.mime
      if (!['image/png', 'image/jpeg', 'image/webp'].includes(mime ?? ''))
        throw new ProviderFailure('参考素材仅支持 PNG、JPEG 和 WebP', true)
      input.push({ type: 'image', mime_type: mime!, data: bytes.toString('base64') })
    }
    const imageSize = preset.resolution === '0.5K' ? '512' : preset.resolution
    let images: Array<{ data?: unknown; mime_type?: unknown }>
    if (providerFor(model)?.id === 'model-link') {
      const body = await this.imageRequest(endpoint(model.api_base, `v1/models/${encodeURIComponent(model.model_id)}:generateContent`), key, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ parts: input.map((part) => part.type === 'text' ? { text: part.text }
            : { inline_data: { mime_type: part.mime_type, data: part.data } }) }],
          generationConfig: { responseModalities: ['TEXT', 'IMAGE'],
            imageConfig: { aspectRatio: preset.ratio, imageSize } },
        }),
      })
      const feedback = body.promptFeedback ?? body.prompt_feedback
      const blocked = feedback?.blockReason ?? feedback?.block_reason
      if (typeof blocked === 'string' && blocked && blocked !== 'BLOCK_REASON_UNSPECIFIED')
        return { status: 'failed', error: `Nano Banana 请求被拒绝（${blocked.slice(0, 80)}）`, errorCode: 'EXTERNAL_FAILED' }
      if (!Array.isArray(body.candidates) || !body.candidates.length || body.candidates.length > 10)
        throw new ProviderFailure('Nano Banana 没有返回有效的生成候选，提交结果需要确认', false)
      // One requested candidate; alternatives are not additional requested images.
      const candidate = body.candidates[0]
      const finish = candidate?.finishReason ?? candidate?.finish_reason
      if (['SAFETY', 'RECITATION', 'BLOCKLIST', 'PROHIBITED_CONTENT', 'SPII', 'IMAGE_SAFETY',
        'IMAGE_PROHIBITED_CONTENT', 'IMAGE_RECITATION', 'NO_IMAGE'].includes(finish))
        return { status: 'failed', error: `Nano Banana 图片生成被拒绝（${finish}）`, errorCode: 'EXTERNAL_FAILED' }
      if (finish !== undefined && finish !== 'STOP')
        throw new ProviderFailure('Nano Banana 生成未完整结束，提交结果需要确认，不会自动重提', false)
      const parts = candidate?.content?.parts
      if (!Array.isArray(parts)) throw new ProviderFailure('Nano Banana 没有返回有效的最终图片，提交结果需要确认', false)
      images = parts.filter((part: any) => part && !part.thought).map((part: any) => {
        const image = part.inlineData ?? part.inline_data
        return { data: image?.data, mime_type: image?.mimeType ?? image?.mime_type }
      }).filter((image) => image.data !== undefined)
    } else {
      const body = await this.imageRequest(endpoint(model.api_base, 'v1beta/interactions'), key, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: model.model_id, input, store: false,
          response_format: { type: 'image', delivery: 'inline', mime_type: 'image/jpeg',
            aspect_ratio: preset.ratio, image_size: imageSize },
        }),
      }, 'google')
      if (body.status === 'failed' || body.status === 'cancelled') return {
        status: 'failed', error: typeof body.errors?.[0]?.message === 'string' ? body.errors[0].message : 'Nano Banana 图片生成失败',
        errorCode: 'EXTERNAL_FAILED',
      }
      if (body.status !== 'completed' || !Array.isArray(body.steps))
        throw new ProviderFailure('Nano Banana 返回了无法确认的生成状态，不会自动重提', false)
      images = body.steps.filter((step: any) => step?.type === 'model_output')
        .flatMap((step: any) => Array.isArray(step.content) ? step.content : [])
        .filter((content: any) => content?.type === 'image')
    }
    if (!images.length || images.length > 10)
      throw new ProviderFailure('Nano Banana 没有返回有效的最终图片，提交结果需要确认', false)
    const outputs: Output[] = []
    for (const image of images) {
      if (typeof image.data !== 'string') continue
      const base64 = image.data.replace(/[\r\n]/g, '')
      // Check encoded length before allocating the decoded buffer.
      if (!base64.length || base64.length % 4 !== 0 || base64.length > 4 * Math.ceil(this.options.maxMediaBytes / 3)
        || !/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) continue
      const bytes = Buffer.from(base64, 'base64'), media = detectMedia(bytes)
      if (bytes.length > this.options.maxMediaBytes || !media || media.kind !== 'image'
        || !['image/png', 'image/jpeg', 'image/webp'].includes(media.mime) || media.mime !== image.mime_type) continue
      try {
        const { default: sharp } = await import('sharp')
        const metadata = await sharp(bytes, { limitInputPixels: 100_000_000, animated: false }).metadata()
        if (!metadata.width || !metadata.height) continue
        outputs.push({ id: randomUUID(), mime: media.mime, filename: `generated-image.${media.mime === 'image/jpeg' ? 'jpg' : media.mime.split('/')[1]}`,
          width: metadata.width, height: metadata.height, base64 })
      } catch { /* Invalid image metadata is an invalid result, not a reason to regenerate. */ }
    }
    if (!outputs.length) throw new ProviderFailure('Nano Banana 返回的 Base64 图片无效、超限或格式不一致，提交结果需要确认', false)
    return { status: 'completed', outputs }
  }
  private async submitSeedAudio(snapshot: SeedAudioTaskSnapshot, key: string, references: Map<string, VideoReference>): Promise<ProviderResult> {
    const params = snapshot.params.seedAudio
    const content: Record<string, unknown>[] = []
    if (params.purpose !== 'dub') content.push({ type: 'text', text: snapshot.prompt })
    for (const input of snapshot.audioInputs) {
      const url = input.voiceUrl ?? (input.assetId ? references.get(input.assetId)?.url : undefined)
      if (!url) throw new ProviderFailure('声音输入尚未准备', true)
      content.push({ type: 'audio_url', audio_url: { url }, role: params.purpose === 'separate' ? 'separate_audio' : 'reference_audio' })
    }
    for (const ref of references.values()) if (ref.asset.kind !== 'audio')
      content.push({ type: `${ref.asset.kind}_url`, [`${ref.asset.kind}_url`]: { url: ref.url },
        role: ref.asset.kind === 'video' ? params.purpose === 'dub' ? 'dubbing_video' : 'reference_video' : 'reference_image' })
    const include: string[] = params.purpose === 'separate' ? [] : [
      ...(params.video ? ['video_url'] : []),
      ...(params.purpose === 'dub' && params.dubbingMode === 'subtitle' ? [] : params.subtitles.map((v) => `subtitles.${v}`)),
      ...(params.purpose === 'dub' && params.dubbingMode !== 'subtitle' ? params.sourceSubtitles.map((v) => `subtitles_source.${v}`) : []),
    ]
    const subtitleUrl = this.trace && this.store.seedAudioReferences
      ? await this.store.seedAudioReferences(this.trace.taskId, snapshot, [...references.values()].find((v) => v.asset.kind === 'video')?.asset.duration)
      : undefined
    if (params.purpose === 'dub' && params.dubbingMode === 'subtitle' && !subtitleUrl) throw new ProviderFailure('目标语言字幕未准备', true)
    const payload = {
      model: snapshot.model.endpoint_id ?? snapshot.model.model_id, content, output_format: params.format,
      audio_config: { sample_rate: params.sampleRate, ...(params.purpose === 'dub' || params.purpose === 'separate' ? {} : {
        speech_rate: params.speechRate, loudness_rate: params.loudnessRate, pitch_rate: params.pitchRate }) },
      ...(include.length ? { include } : {}),
      ...(params.purpose === 'dub' ? { dubbing_config: { target_language: params.targetLanguage, dialogue_enhancement: params.enhancement,
        ...(subtitleUrl ? { custom_subtitle: { format: 'srt', url: subtitleUrl } } : params.glossaries.length ? { glossaries: params.glossaries } : {}) } } : {}),
    }
    const dispatcher = getGlobalDispatcher().compose((dispatch) => (options, handler) =>
      dispatch({ ...options, headersTimeout: SEED_AUDIO_TIMEOUT_MS, bodyTimeout: SEED_AUDIO_TIMEOUT_MS }, handler))
    const body = await this.request(endpoint(snapshot.model.api_base, 'contents/generations'), key,
      { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload), dispatcher }, 'bearer', SEED_AUDIO_TIMEOUT_MS)
    const result = body.content
    if (!result || !Array.isArray(result.audios) || !result.audios.length || result.audios.length > (params.purpose === 'separate' ? 6 : 1))
      throw new ProviderFailure('Doubao 返回的音频成果清单无效；不会重新提交', false)
    const validUrl = (url: unknown): string => {
      if (typeof url !== 'string') throw new ProviderFailure('Doubao 结果缺少下载地址', false)
      const parsed = new URL(url)
      if (parsed.protocol !== 'https:' || parsed.username || parsed.password) throw new ProviderFailure('Doubao 结果地址无效', false)
      return url
    }
    const extension = params.format === 'ogg_opus' ? 'ogg' : params.format
    const outputs: Output[] = result.audios.map((audio: Record<string, unknown>, i: number) => ({
      id: randomUUID(), kind: 'audio', mime: params.format === 'mp3' ? 'audio/mpeg' : params.format === 'ogg_opus' ? 'audio/ogg' : 'audio/wav',
      filename: `seed-audio-${i + 1}.${extension}`, url: validUrl(audio.url),
      ...(typeof audio.description === 'string' ? { description: audio.description.slice(0, 2000) } : {}),
      ...(typeof audio.type === 'string' ? { trackType: audio.type.slice(0, 40) } : {}),
    }))
    if (result.video_url) {
      const original = [...references.values()].find((v) => v.asset.kind === 'video')
      outputs.push({ id: randomUUID(), kind: 'video', mime: original?.asset.mime ?? 'video/mp4',
        filename: original?.asset.mime === 'video/quicktime' ? 'seed-dubbed.mov' : 'seed-dubbed.mp4', url: validUrl(result.video_url) })
    }
    for (const field of ['subtitles', 'subtitles_source'] as const) {
      if (!include.some((value) => value.startsWith(`${field}.`))) continue
      if (result[field] !== undefined && !Array.isArray(result[field])) throw new ProviderFailure('字幕成果清单无效', false)
      for (const subtitle of result[field] ?? []) {
        if (!subtitle || !include.includes(`${field}.${subtitle.format}`)) continue
        if (!['srt', 'jsonl'].includes(subtitle.format)) throw new ProviderFailure('字幕格式无效', false)
        outputs.push({ id: randomUUID(), kind: 'subtitle', mime: 'text/plain', filename: `${field}.${subtitle.format}`,
          url: validUrl(subtitle.url), subtitleRole: field === 'subtitles' ? 'generated' : 'source' })
      }
    }
    const missingOutputs = include.filter((value) => value === 'video_url' ? !outputs.some((o) => o.kind === 'video')
      : !outputs.some((o) => o.kind === 'subtitle' && o.filename === value))
    if (params.purpose === 'separate' && outputs.filter((o) => o.kind === 'audio').length !== params.tracks.filter((v) => v.trim()).length)
      missingOutputs.push('目标音轨数量与实际回执不一致')
    return { status: 'completed', outputs, responseId: typeof body.id === 'string' ? body.id : undefined,
      usageMs: typeof body.usage?.duration_ms === 'number' ? body.usage.duration_ms : undefined,
      ...(missingOutputs.length ? { missingOutputs } : {}) }
  }
  private async submitTts(snapshot: FishTtsTaskSnapshot, key: string, references: Map<string, Buffer>): Promise<ProviderResult> {
    const signal = AbortSignal.any([this.signal, AbortSignal.timeout(this.options.requestTimeoutMs)])
    const { reference_text, speed, volume } = snapshot.params
    validateTtsReferences(snapshot.params, snapshot.referenceIds.map(() => ({ kind: 'audio' })))
    const payload = { text: snapshot.prompt, prosody: { speed, volume }, format: 'mp3',
      references: snapshot.referenceIds.map((id) => {
        const audio = references.get(id)
        if (!audio || audio.length > this.options.maxReferenceBytes || detectMedia(audio)?.kind !== 'audio')
          throw new ProviderFailure('参考音频尚未准备或超过限制', true)
        return { audio: new Uint8Array(audio), text: reference_text!.trim() }
      }) }
    const response = await this.fetch(snapshot.model.api_base, {
      method: 'POST', redirect: 'error', signal,
      headers: { 'Content-Type': 'application/msgpack', model: FISH_TTS_MODEL, ...(key ? { Authorization: `Bearer ${key}` } : {}) },
      body: new Uint8Array(encode(payload)),
    }, key)
    if (!response.ok) {
      throw new ProviderFailure(await providerError(response, `FishTTS 返回 HTTP ${response.status}`), response.status >= 400 && response.status < 500 && ![408, 409, 429].includes(response.status))
    }
    if (!response.body) throw new ProviderFailure('FishTTS 返回空音频', false)
    const id = randomUUID(); const stageFile = `${id}.raw`
    const media = await receive(Readable.fromWeb(response.body as import('node:stream/web').ReadableStream), this.store.stagePath(stageFile), this.options.maxMediaBytes, 'audio', signal)
    return { status: 'completed', outputs: [{ id, stageFile, mime: media.mime, filename: 'fish-tts.mp3' }] }
  }
  async poll(snapshot: AnyTaskSnapshot, key: string, id: string): Promise<ProviderResult> {
    if (isTtsSnapshot(snapshot)) throw new ProviderFailure('该同步音频接口没有可恢复查询的外部任务 ID', true)
    if (snapshot.model.protocol === 'kling-video') {
      if (!builtinDefinition(snapshot.model) || !key || snapshot.model.endpoint_id) throw new ProviderFailure('Kling 提供商配置无效', true)
      const official = providerFor(snapshot.model)?.id === 'klingai'
      const path = official ? `tasks?task_ids=${encodeURIComponent(id)}` : `klingapi/tasks/${encodeURIComponent(id)}`
      return this.klingResult(await this.request(endpoint(snapshot.model.api_base, path), key), official, id)
    }
    if (snapshot.model.protocol === 'minimax-video') {
      const body = await this.request(endpoint(snapshot.model.api_base, `v2/query/video_generation/${encodeURIComponent(id)}`), key)
      return this.minimaxResult(body, id)
    }
    if (snapshot.model.protocol === 'wan-video') {
      const body = await this.request(endpoint(snapshot.model.api_base, `tasks/${encodeURIComponent(id)}`), key)
      return this.wanResult(body, id)
    }
    if (snapshot.model.protocol === 'seedance-video') {
      const body = await this.request(endpoint(snapshot.model.api_base, `contents/generations/tasks/${encodeURIComponent(id)}`), key)
      return this.seedanceResult(body, id)
    }
    const body = await this.request(endpoint(snapshot.model.api_base, `videos/${encodeURIComponent(id)}`), key)
    return this.videoResult(body, snapshot.model.api_base, id)
  }
  private seedanceResult(body: Record<string, any>, expectedId?: string): ProviderResult {
    if (typeof body.id !== 'string' || !body.id || body.id.length > 512 || expectedId && body.id !== expectedId)
      throw new ProviderFailure('Seedance 没有返回匹配的任务 ID', false)
    const states = { queued: 'queued', running: 'generating', succeeded: 'completed', failed: 'failed', cancelled: 'failed', expired: 'failed' } as const
    const status = states[body.status as keyof typeof states]
    if (!status) throw new ProviderFailure('Seedance 返回未知任务状态', false)
    if (status === 'failed') return { id: body.id, status, error: typeof body.error?.message === 'string' ? body.error.message
      : body.status === 'expired' ? 'Seedance 任务已过期' : body.status === 'cancelled' ? 'Seedance 任务已取消' : 'Seedance 视频生成失败',
      errorCode: typeof body.error?.code === 'string' ? body.error.code.slice(0, 160) : `SEEDANCE_${String(body.status).toUpperCase()}` }
    const creation = typeof body.created_at === 'number' && Number.isFinite(body.created_at) && body.created_at > 0
      ? { providerCreatedAt: body.created_at * 1000 } : {}
    if (status !== 'completed') return { id: body.id, status, ...creation }
    let url: URL
    try { url = new URL(body.content?.video_url) } catch { throw new ProviderFailure('Seedance 成功任务没有返回有效视频地址', false) }
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password)
      throw new ProviderFailure('Seedance 返回的视频地址无效', false)
    return { id: body.id, status, ...creation, outputs: [{ id: randomUUID(), mime: 'video/mp4', filename: 'generated-video.mp4', url: url.href,
      authenticated: false }] }
  }
  private videoResult(body: Record<string, any>, base: string, expectedId?: string): ProviderResult {
    if (typeof body.id !== 'string' || !body.id || body.id.length > 512 || (expectedId && body.id !== expectedId))
      throw new ProviderFailure('视频服务没有返回有效的任务 ID', false)
    if (!['queued', 'in_progress', 'completed', 'failed'].includes(body.status)) throw new ProviderFailure('视频服务返回了未知任务状态', false)
    const status = body.status === 'in_progress' ? 'generating' : body.status
    return {
      id: body.id, status, progress: typeof body.progress === 'number' && Number.isFinite(body.progress) ? Math.min(100, Math.max(0, body.progress)) : undefined,
      ...(status === 'failed' ? { error: typeof body.error?.message === 'string' ? body.error.message : '视频生成失败', errorCode: typeof body.error?.code === 'string' ? body.error.code.slice(0, 160) : 'EXTERNAL_FAILED' } : {}),
      ...(status === 'completed' ? { outputs: [{ id: randomUUID(), mime: 'video/mp4', filename: 'generated-video.mp4', url: endpoint(base, `videos/${encodeURIComponent(body.id)}/content`), authenticated: true }] } : {}),
    }
  }
  async outputStream(output: Output, snapshot: AnyTaskSnapshot, key: string): Promise<Readable> {
    if (output.stageFile) return createReadStream(this.store.stagePath(output.stageFile))
    if (output.base64) return Readable.from([Buffer.from(output.base64, 'base64')])
    if (!output.url) throw new CanvasError('生成结果不可用')
    const url = new URL(output.url)
    const provider = new URL(snapshot.model.api_base)
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new CanvasError('结果地址无效')
    if (output.authenticated && url.origin !== provider.origin) throw new CanvasError('结果地址与模型服务不一致')
    const response = await this.fetch(url, {
      headers: output.authenticated && key ? { Authorization: `Bearer ${key}` } : {},
      redirect: output.authenticated ? 'error' : 'follow',
      signal: AbortSignal.any([this.signal, AbortSignal.timeout(this.options.requestTimeoutMs)]),
    }, key)
    if (!response.ok) throw new CanvasError(await providerError(response, `结果下载失败（HTTP ${response.status}）`), 502)
    if (!response.body) throw new CanvasError('结果下载失败：服务返回空响应', 502)
    return Readable.fromWeb(response.body as import('node:stream/web').ReadableStream)
  }
}
