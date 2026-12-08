import { randomUUID, createHash } from 'node:crypto'
import { mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Readable } from 'node:stream'
import { z } from 'zod'
import type { SqliteStore } from './sqlite-store'
import { CanvasError, type Output } from './store'
import { atomicJson } from './credentials'
import { maskSecret } from '../shared/settingSecrets'
import { SEED_AUDIO_BASE, SEED_AUDIO_MODEL, SeedAudioSettingsInputSchema, validateSrt, defaultSeedAudioParams,
  validateSeedAudioMedia, compileSeedAudio, type SeedAudioParams, type SeedAudioSettingsInput, type PublicSeedAudioSettings, type SeedVoiceRecord } from '../shared/seedAudio'
import type { Asset, SeedAudioTaskSnapshot } from '../shared/contracts'
import type { ObjectLocator } from '../shared/objectStorage'
import { inspectSeedanceReference } from './media/seedanceReferences'
import { DoubaoVoiceCatalogSchema, type DoubaoVoiceCatalog } from '../shared/doubaoVoiceCatalog'
import { DOUBAO_VOICE_DEFAULTS } from './doubaoVoiceDefaults'

interface FileRecord { id: string; canvasId: string; filename: string; role: 'generated' | 'source' | 'input'; locator: ObjectLocator; ready?: boolean }
interface AudioReceipt { tracks: Array<{ assetId: string; description?: string; type?: string }>; files: FileRecord[]; outputs?: Output[]; usageMs?: number; responseId?: string; missingOutputs?: string[] }
const ConfigSchema = SeedAudioSettingsInputSchema.omit({ api_key: true }).extend({ id: z.string().uuid(), credentialRef: z.string().min(1) })
/** Audio metadata is independent of graph/DDL and never grants access to arbitrary files. */
export class SeedAudioStore {
  private config: z.infer<typeof ConfigSchema> | null = null
  private key = ''
  constructor(private store: SqliteStore) {}
  private async read<T>(name: string, fallback: T): Promise<T> {
    try { return JSON.parse(await readFile(join(this.store.root, 'seed-audio', name), 'utf8')) }
    catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return fallback; throw e }
  }
  private async write(name: string, value: unknown): Promise<void> {
    await mkdir(join(this.store.root, 'seed-audio'), { recursive: true, mode: 0o700 })
    await atomicJson(join(this.store.root, 'seed-audio', name), value)
  }
  async init(): Promise<void> {
    const config = await this.read('settings.json', null)
    if (config) { this.config = ConfigSchema.parse(config); this.key = await this.store.vault.read(this.config.credentialRef) }
  }
  settings(): PublicSeedAudioSettings {
    return { revision: this.config?.revision ?? 0, id: this.config?.id, api_base: SEED_AUDIO_BASE, model_id: SEED_AUDIO_MODEL,
      endpoint_id: this.config?.endpoint_id, configured: !!this.key, has_api_key: !!this.key, api_key_mask: maskSecret(this.key) }
  }
  secret(): string { if (!this.key) throw new CanvasError('Doubao 尚未保存 API Key', 404); return this.key }
  service(): { model: SeedAudioTaskSnapshot['model']; credentialRef: string } {
    if (!this.config || !this.key) throw new CanvasError('请先配置 Doubao Seed Audio 服务 API Key', 400, 'AUDIO_NOT_CONFIGURED')
    return { model: { id: this.config.id, name: 'Doubao Seed Audio 1.5', kind: 'audio', model_id: SEED_AUDIO_MODEL,
      api_base: SEED_AUDIO_BASE, protocol: 'seed-audio', ...(this.config.endpoint_id ? { endpoint_id: this.config.endpoint_id } : {}) },
      credentialRef: this.config.credentialRef }
  }
  async saveSettings(input: SeedAudioSettingsInput): Promise<PublicSeedAudioSettings> {
    input = SeedAudioSettingsInputSchema.parse(input)
    return this.store.serial(async () => {
      if (input.revision !== (this.config?.revision ?? 0)) throw new CanvasError('音频服务配置已更新，请重新打开设置', 409, 'SETTINGS_CONFLICT')
      const credentialRef = input.api_key !== undefined || !this.config ? await this.store.vault.put(input.api_key?.trim() ?? '') : this.config.credentialRef
      const key = await this.store.vault.read(credentialRef)
      const { api_key: _k, ...fields } = input
      const next = { ...fields, revision: input.revision + 1, credentialRef, id: this.config?.id ?? randomUUID() }
      await this.write('settings.json', next); this.config = next; this.key = key
      return this.settings()
    })
  }
  async voiceCatalog(): Promise<DoubaoVoiceCatalog> {
    // Absence uses the shipped snapshot; a corrupt saved list must not erase user edits.
    try {
      return DoubaoVoiceCatalogSchema.parse(await this.read('voice-catalog.json', { revision: 0, voices: DOUBAO_VOICE_DEFAULTS }))
    } catch {
      throw new CanvasError('Doubao 音色列表读取失败，请检查本机音色配置文件', 500, 'VOICE_CATALOG_INVALID')
    }
  }
  async saveVoiceCatalog(input: DoubaoVoiceCatalog): Promise<DoubaoVoiceCatalog> {
    input = DoubaoVoiceCatalogSchema.parse(input)
    return this.store.serial(async () => {
      const current = await this.voiceCatalog()
      if (current.revision !== input.revision) throw new CanvasError('音色列表已更新，请重新读取后编辑', 409, 'SETTINGS_CONFLICT')
      const next = { ...input, revision: input.revision + 1 }
      await this.write('voice-catalog.json', next)
      return next
    })
  }
  private async fileLocator(canvasId: string, id: string, filename: string, bytes: Buffer, taskId?: string): Promise<ObjectLocator> {
    this.store.state(canvasId)
    const pinned = taskId ? await this.store.db.get('SELECT storage_id FROM storage_targets WHERE task_id=? AND canvas_id=?', [taskId, canvasId]) : null
    const storage = pinned?.storage_id ?? await this.store.serial(() => this.store.currentStorageTarget(canvasId))
    const location = await this.store.db.get('SELECT root_id FROM canvas_storage_locations WHERE canvas_id=? AND id=?', [canvasId, storage])
    return { providerId: location.root_id, objectKey: await this.store.actualPath(canvasId, storage, `subtitle-${id}.${filename.endsWith('.jsonl') ? 'jsonl' : 'srt'}`),
      mime: filename.endsWith('.jsonl') ? 'application/x-ndjson' : 'application/x-subrip',
      bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'),
      credentialRef: (await this.store.storageRecord(location.root_id)).credentialRef }
  }
  async uploadSubtitle(canvasId: string, text: string, requestId: string): Promise<{ id: string; filename: string }> {
    z.string().uuid().parse(requestId); validateSrt(text)
    const id = requestId, filename = `目标字幕-${id}.srt`, bytes = Buffer.from(text, 'utf8')
    let file = await this.read<FileRecord | null>(`input-${id}.json`, null)
    if (file && (file.canvasId !== canvasId || file.locator.sha256 !== createHash('sha256').update(bytes).digest('hex')))
      throw new CanvasError('字幕请求 ID 已用于其他内容', 409, 'REQUEST_REUSED')
    if (!file) {
      file = { id, canvasId, filename, role: 'input', locator: await this.fileLocator(canvasId, id, filename, bytes) }
      await this.write(`input-${id}.json`, file)
    }
    await this.store.objects.publish(file.locator, bytes)
    return { id, filename }
  }
  async inputSubtitle(canvasId: string, id: string, duration?: number): Promise<FileRecord> {
    z.string().uuid().parse(id)
    const file = await this.read<FileRecord | null>(`input-${id}.json`, null)
    if (!file || file.canvasId !== canvasId) throw new CanvasError('目标字幕不存在于当前画布', 404)
    const bytes = await this.store.objects.read(file.locator, 1_000_000)
    validateSrt(bytes.toString('utf8'), duration)
    return file
  }
  async subtitleUrl(canvasId: string, id: string, duration?: number): Promise<string> {
    const file = await this.inputSubtitle(canvasId, id, duration)
    return (await this.store.objects.sign(file.locator, { method: 'GET', ttl: 86400 }, true)).url
  }
  async saveSubtitle(canvasId: string, taskId: string, output: Output, source: Readable): Promise<void> {
    const current = await this.receipt(taskId)
    const existing = current.files.find((v) => v.id === output.id)
    if (existing?.ready) { source.destroy(); await this.store.objects.verify(existing.locator); return }
    const chunks: Buffer[] = []; let size = 0
    try {
      for await (const chunk of source) {
        size += chunk.length
        if (size > 2_000_000) throw new CanvasError('字幕结果超过2 MB', 413)
        chunks.push(Buffer.from(chunk))
      }
    } finally { source.destroy() }
    const bytes = Buffer.concat(chunks)
    if (!bytes.length) throw new CanvasError('字幕结果为空')
    if (output.filename.endsWith('.srt')) validateSrt(bytes.toString('utf8'))
    else for (const line of bytes.toString('utf8').trim().split('\n')) JSON.parse(line)
    const locator = existing?.locator ?? await this.fileLocator(canvasId, output.id, output.filename, bytes, taskId)
    if (locator.sha256 !== createHash('sha256').update(bytes).digest('hex')) throw new CanvasError('字幕恢复内容与原回执不一致', 409)
    await this.store.serial(async () => {
      const receipt = await this.receipt(taskId)
      if (!receipt.files.some((v) => v.id === output.id)) {
        receipt.files.push({ id: output.id, canvasId, filename: output.filename, role: output.subtitleRole ?? 'generated', locator, ready: false })
        await this.write(`task-${taskId}.json`, receipt)
      }
    })
    await this.store.objects.publish(locator, bytes)
    await this.markSubtitleReady(taskId, output.id)
  }
  private async markSubtitleReady(taskId: string, id: string): Promise<void> {
    await this.store.serial(async () => {
      const receipt = await this.receipt(taskId)
      const file = receipt.files.find((v) => v.id === id)
      if (!file) throw new CanvasError('字幕保存回执不存在', 409)
      file.ready = true
      await this.write(`task-${taskId}.json`, receipt)
    })
  }
  async recoverSubtitle(taskId: string, id: string): Promise<boolean> {
    const file = (await this.receipt(taskId)).files.find((v) => v.id === id)
    if (!file) return false
    const head = await (await this.store.objects.adapter(file.locator.providerId, file.locator.credentialRef)).head(file.locator.objectKey)
    if (!head) return false
    this.store.objects.check(head, file.locator)
    if (!file.ready) await this.markSubtitleReady(taskId, id)
    return true
  }
  async receipt(taskId: string): Promise<AudioReceipt> {
    z.string().uuid().parse(taskId)
    return this.read(`task-${taskId}.json`, { tracks: [], files: [] })
  }
  async recordOutputs(taskId: string, outputs: Output[], info?: { usageMs?: number; responseId?: string; missingOutputs?: string[] }): Promise<void> {
    await this.store.serial(async () => {
      const previous = await this.receipt(taskId)
      await this.write(`task-${taskId}.json`, { ...previous, ...info, outputs,
        tracks: outputs.filter((o) => o.kind === 'audio').map((o) => ({ assetId: o.id, description: o.description, type: o.trackType })) })
    })
  }
  async resultFiles(canvasId: string, taskId: string) {
    const task = this.store.state(canvasId).tasks.find((v) => v.id === taskId)
    if (!task) throw new CanvasError('任务不存在于当前画布', 404)
    const receipt = await this.receipt(taskId)
    const files = receipt.files.filter((f) => f.ready !== false)
    if ('seedAudio' in task.snapshot.params && task.snapshot.params.seedAudio?.purpose === 'dub'
      && task.snapshot.params.seedAudio.dubbingMode === 'subtitle' && task.snapshot.params.seedAudio.subtitleId)
      files.push(await this.inputSubtitle(canvasId, task.snapshot.params.seedAudio.subtitleId))
    return { tracks: receipt.tracks, usageMs: receipt.usageMs,
      files: files.map(({ locator: _l, ...file }) => file) }
  }
  async fileDownload(canvasId: string, taskId: string, id: string): Promise<{ url: string; expiresAt: number }> {
    z.string().uuid().parse(id)
    const allowed = await this.resultFiles(canvasId, taskId)
    if (!allowed.files.some((v) => v.id === id)) throw new CanvasError('附件不属于该任务', 404)
    const receipt = await this.receipt(taskId)
    const file = receipt.files.find((v) => v.id === id) ?? await this.inputSubtitle(canvasId, id)
    await this.store.objects.verify(file.locator)
    return this.store.objects.sign(file.locator, { method: 'GET', ttl: 300, download: file.filename })
  }
  async voices(canvasId: string, publicOnly = false): Promise<SeedVoiceRecord[]> {
    this.store.state(canvasId)
    const records = await this.read<SeedVoiceRecord[]>(`voices-${createHash('sha256').update(canvasId).digest('hex')}.json`, [])
    return records.filter((r) => r.serviceId === this.config?.id && r.credentialRef === this.config.credentialRef)
      .map((r) => ({ ...r, ...(r.expiresAt && r.expiresAt <= Date.now() ? { status: 'expired' as const } : {}), ...(publicOnly ? { credentialRef: undefined } : {}) }))
  }
  async assertVoices(canvasId: string, inputs: readonly { recordId?: string }[]): Promise<SeedVoiceRecord[]> {
    const records = await this.voices(canvasId)
    for (const input of inputs) if (input.recordId && !records.some((r) => r.id === input.recordId && r.status === 'active'))
      throw new CanvasError('注册音色未授权、已失效或账户配置已变化', 409)
    return records
  }
  async prepare(canvasId: string, text: string, params: SeedAudioParams, references: readonly Asset[], signal: AbortSignal) {
    signal.throwIfAborted()
    const compiled = compileSeedAudio(text, params, references, await this.voices(canvasId))
    const actual: Asset[] = []
    for (const asset of references) {
      const locator = await this.store.locator(canvasId, asset.id)
      await this.store.objects.verify(locator)
      const source = await (await this.store.objects.adapter(locator.providerId, locator.credentialRef)).openRead(locator)
      actual.push(await inspectSeedanceReference(source, { ...asset, bytes: locator.bytes, mime: locator.mime }, locator.sha256,
        signal, params.purpose === 'separate' ? 'seed-audio-separate' : 'seed-audio'))
    }
    validateSeedAudioMedia(params, actual)
    if (params.purpose === 'dub' && params.dubbingMode === 'subtitle')
      await this.inputSubtitle(canvasId, params.subtitleId!, actual.find((a) => a.kind === 'video')?.duration)
    signal.throwIfAborted()
    return compiled
  }
  async taskReferences(taskId: string, snapshot: SeedAudioTaskSnapshot, duration?: number): Promise<string | undefined> {
    const task = this.store.allStates().flatMap((s) => s.tasks).find((t) => t.id === taskId)
    if (!task) throw new CanvasError('音频任务不存在', 404)
    const binding = await this.store.db.get('SELECT credential_ref FROM task_details WHERE task_id=?', [taskId])
    const records = await this.read<SeedVoiceRecord[]>(`voices-${createHash('sha256').update(task.workspaceId).digest('hex')}.json`, [])
    for (const input of snapshot.audioInputs) if (input.recordId) {
      const record = records.find((r) => r.id === input.recordId && r.serviceId === snapshot.model.id && r.credentialRef === binding?.credential_ref)
      if (!record?.fileId || `file://${record.fileId}` !== input.voiceUrl || record.status !== 'active' || record.expiresAt && record.expiresAt <= Date.now())
        throw new CanvasError('原任务注册音色身份或有效期已变化', 409)
    }
    const p = snapshot.params.seedAudio
    return p.purpose === 'dub' && p.dubbingMode === 'subtitle' && p.subtitleId ? this.subtitleUrl(task.workspaceId, p.subtitleId, duration) : undefined
  }
  async registerVoice(canvasId: string, input: { requestId: string; assetId: string; name: string }, signal: AbortSignal, guard?: () => void): Promise<SeedVoiceRecord> {
    signal.throwIfAborted(); guard?.()
    const service = this.service(), key = this.secret()
    const asset = this.store.state(canvasId).assets.find((a) => a.id === input.assetId)
    if (!asset || asset.kind !== 'audio') throw new CanvasError('请选择当前画布的真实音频', 404)
    const locator = await this.store.locator(canvasId, asset.id)
    const path = `voices-${createHash('sha256').update(canvasId).digest('hex')}.json`
    const records = await this.voices(canvasId)
    const old = records.find((r) => r.requestId === input.requestId)
    if (old) {
      if (old.assetId !== asset.id || old.sha256 !== locator.sha256 || old.name !== input.name) throw new CanvasError('音色请求 ID 已用于其他内容', 409)
      return old
    }
    const reusable = records.find((r) => r.assetId === asset.id && r.sha256 === locator.sha256 && ['active', 'processing', 'unknown'].includes(r.status))
    if (reusable) return reusable
    await this.store.objects.verify(locator)
    const stream = await (await this.store.objects.adapter(locator.providerId, locator.credentialRef)).openRead(locator)
    const actual = await inspectSeedanceReference(stream, asset, locator.sha256, signal, 'seed-audio')
    validateSeedAudioMedia(defaultSeedAudioParams(), [actual])
    const bytes = await this.store.objects.read(locator, 15 * 1024 * 1024)
    const pending = await this.store.serial(async () => {
      const all = await this.read<SeedVoiceRecord[]>(path, [])
      const duplicate = all.find((r) => r.requestId === input.requestId)
      if (duplicate) {
        if (duplicate.assetId !== asset.id || duplicate.sha256 !== locator.sha256 || duplicate.name !== input.name)
          throw new CanvasError('音色请求 ID 已用于其他内容', 409)
        return { record: duplicate, submit: false }
      }
      if (this.service().credentialRef !== service.credentialRef) throw new CanvasError('音频账户配置已变化', 409)
      const record: SeedVoiceRecord = { id: randomUUID(), name: input.name, assetId: asset.id, sha256: locator.sha256,
        serviceId: service.model.id, credentialRef: service.credentialRef, createdAt: Date.now(), status: 'unknown', requestId: input.requestId }
      all.push(record); await this.write(path, all); return { record, submit: true }
    })
    if (!pending.submit) return pending.record
    const form = new FormData()
    form.append('purpose', 'voice'); form.append('model', SEED_AUDIO_MODEL); form.append('description', input.name)
    form.append('expire_at', '-1'); form.append('file', new Blob([new Uint8Array(bytes)], { type: asset.mime }), asset.filename)
    let changes: Partial<SeedVoiceRecord>
    try {
      signal.throwIfAborted()
      guard?.()
      if (this.service().credentialRef !== service.credentialRef ||
        !this.store.state(canvasId).assets.some((a) => a.id === asset.id) || (await this.store.locator(canvasId, asset.id)).sha256 !== locator.sha256)
        throw new CanvasError('音色来源或账户在提交前已变化', 409)
      const response = await fetch(`${SEED_AUDIO_BASE}/files`, { method: 'POST', redirect: 'error', headers: { Authorization: `Bearer ${key}` },
        body: form, signal: AbortSignal.any([signal, AbortSignal.timeout(120000)]) })
      if (!response.ok) throw new CanvasError(`音色注册返回 HTTP ${response.status}`, response.status)
      const body = await response.json() as Record<string, unknown>
      changes = this.voiceReceipt(body)
    } catch (e) {
      changes = { status: e instanceof CanvasError && e.status >= 400 && e.status < 500 && ![408, 409, 429].includes(e.status) ? 'failed' : 'unknown',
        error: this.store.redact(e instanceof Error ? e.message : '音色注册未取得回执', [key]) }
    }
    return this.updateVoice(canvasId, pending.record.id, changes)
  }
  private voiceReceipt(body: Record<string, unknown>): Partial<SeedVoiceRecord> {
    if (typeof body.id !== 'string' || !/^file-v-[a-zA-Z0-9-]+$/.test(body.id) || body.purpose !== 'voice' || body.model !== SEED_AUDIO_MODEL)
      throw new CanvasError('音色回执缺少有效的原 file ID', 502)
    return { fileId: body.id, status: body.status === 'active' ? 'active' : body.status === 'error' || body.status === 'failed' ? 'failed' : 'processing',
      ...(typeof body.expire_at === 'number' && body.expire_at > 0 ? { expiresAt: body.expire_at * 1000 } : {}), error: undefined }
  }
  private async updateVoice(canvasId: string, id: string, changes: Partial<SeedVoiceRecord>): Promise<SeedVoiceRecord> {
    return this.store.serial(async () => {
      const path = `voices-${createHash('sha256').update(canvasId).digest('hex')}.json`
      const records = await this.read<SeedVoiceRecord[]>(path, [])
      const record = records.find((v) => v.id === id)
      if (!record) throw new CanvasError('原音色记录不存在', 404)
      Object.assign(record, changes); await this.write(path, records)
      return { ...record, credentialRef: undefined }
    })
  }
  async refreshVoice(canvasId: string, id: string, signal: AbortSignal): Promise<SeedVoiceRecord> {
    const service = this.service(), key = this.secret()
    const record = (await this.voices(canvasId)).find((r) => r.id === id)
    if (!record?.fileId) throw new CanvasError('原注册回执没有可查询的 file ID；不会重新注册', 409)
    const response = await fetch(`${SEED_AUDIO_BASE}/files/${encodeURIComponent(record.fileId)}`, { redirect: 'error',
      headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.any([signal, AbortSignal.timeout(30000)]) })
    signal.throwIfAborted()
    if (this.service().credentialRef !== service.credentialRef) throw new CanvasError('音频账户在核对期间已变化', 409)
    if (response.status === 404) return this.updateVoice(canvasId, id, { status: 'expired' })
    if (!response.ok) throw new CanvasError(`音色查询返回 HTTP ${response.status}`, 502)
    const body = await response.json() as Record<string, unknown>
    if (body.id !== record.fileId) throw new CanvasError('音色查询回执身份不一致', 409)
    return this.updateVoice(canvasId, id, this.voiceReceipt(body))
  }
}
