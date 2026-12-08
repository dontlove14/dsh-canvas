import { afterEach, describe, expect, it, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm, readFile } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import ffmpeg from '@ffmpeg-installer/ffmpeg'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { CanvasService } from '../src/host/service'
import { fakeFactory, initialize } from './support/objectStorage'
import { Providers } from '../src/host/providers'
import { CanvasNodeSchema, defaultTtsParams, emptyGraph, isSeedAudioSnapshot, nodeResults, validateGraph, validateTtsReferences, type CanvasNode, type SeedAudioTaskSnapshot, type TaskStatus, type Asset } from '../src/shared/contracts'
import { compileSeedAudio, defaultSeedAudioParams, SEED_AUDIO_BASE, SEED_AUDIO_MODEL, validateSeedAudioMedia, validateSrt } from '../src/shared/seedAudio'
import { CanvasRuntime } from '../src/host/runtime'
import { sql } from '../src/host/persistence/database'
import { Readable } from 'node:stream'

const cleanups: Array<() => Promise<void>> = []
afterEach(async () => { for (const clean of cleanups.splice(0).reverse()) await clean(); vi.unstubAllGlobals() })
const options = { maxConcurrentTasks: 2, pollIntervalMs: 25, requestTimeoutMs: 500, maxMediaBytes: 1_000_000, maxReferenceBytes: 1000 }
async function instance() {
  const root = await mkdtemp(join(tmpdir(), 'canvas-seed-audio-'))
  cleanups.push(() => rm(root, { recursive: true, force: true }))
  const service = new CanvasService({ dataDir: root, ...options }, undefined, fakeFactory(root))
  await initialize(service, true); cleanups.push(() => service.close())
  await service.store.seedAudio.saveSettings({ revision: 0, api_base: SEED_AUDIO_BASE, model_id: SEED_AUDIO_MODEL, api_key: 'seed-fixture-key' })
  return service
}
function node(): CanvasNode {
  return { id: randomUUID(), kind: 'tts-generation', title: '配音', position: { x: 12, y: 24 }, modelId: null, assetId: null,
    selectedResultId: null, prompt: '你好，欢迎来到这里。', params: { ...defaultTtsParams(), service: 'seed-audio', seedAudio: defaultSeedAudioParams() } }
}
function audio() {
  const bytes = Buffer.alloc(44 + 48000)
  bytes.write('RIFF'); bytes.writeUInt32LE(bytes.length - 8, 4); bytes.write('WAVEfmt ', 8)
  bytes.writeUInt32LE(16, 16); bytes.writeUInt16LE(1, 20); bytes.writeUInt16LE(1, 22); bytes.writeUInt32LE(8000, 24)
  bytes.writeUInt32LE(16000, 28); bytes.writeUInt16LE(2, 32); bytes.writeUInt16LE(16, 34); bytes.write('data', 36); bytes.writeUInt32LE(48000, 40)
  return bytes
}
async function wait(service: CanvasService, id: string, status: TaskStatus, runtime = service.runtime) {
  const deadline = Date.now() + 5000
  for (;;) {
    const task = service.store.state('w').tasks.find((t) => t.id === id)!
    if (task.status === status && !runtime.isActive(id)) return task
    if (Date.now() > deadline) throw new Error(`Wanted ${status}, received ${task.status}: ${task.error}`)
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}
const asset = (kind: Asset['kind'], id = randomUUID()): Asset => ({ id, kind, bytes: 1000, filename: '参考.wav', mime: kind === 'audio' ? 'audio/wav' : kind === 'video' ? 'video/mp4' : 'image/png', createdAt: 1, nodeId: null, taskId: null, duration: 10, width: 1280, height: 720 })
const srt = '1\n00:00:00,000 --> 00:00:01,000\n欢迎来到这里。\n'
// Seed a pre-188 queued snapshot; production admission must never accept these outputs again.
async function resumeHistorical(service: CanvasService, n: CanvasNode) {
  await service.runtime.close()
  const task = await service.generate('w', n.id, service.store.state('w').graphRevision, randomUUID(), false, true)
  if (!isSeedAudioSnapshot(task.snapshot)) throw new Error('Expected historical Seed snapshot')
  const snapshot = { ...task.snapshot, params: { ...task.snapshot.params, seedAudio: structuredClone((n.params as any).seedAudio) } }
  await service.store.db.batch([sql('UPDATE task_details SET snapshot_json=? WHERE task_id=?', [JSON.stringify(snapshot), task.id])])
  await service.store.reloadCommitted('w')
  task.snapshot = snapshot
  const runtime = new CanvasRuntime(service.store, options); cleanups.push(() => runtime.close())
  await runtime.start()
  return { task, runtime }
}
describe('Seed Audio shared contracts and script compilation', () => {
  it('preserves Fish defaults and permits description-only Seed without inventing reference audio', () => {
    expect(defaultTtsParams()).toEqual({ type: 'tts', speed: 1, volume: 0 })
    expect(CanvasNodeSchema.parse(node()).kind).toBe('tts-generation')
    expect(() => validateTtsReferences(defaultTtsParams(), [])).toThrow('参考音频')
    expect(() => validateTtsReferences(node().params as any, [])).not.toThrow()
    expect(compileSeedAudio('你好', defaultSeedAudioParams(), [])).toMatchObject({ audioInputs: [], prompt: expect.stringContaining('仅保留干净人声') })
  })
  it('binds character references to frozen input order, deduplicates voices and rejects forged indices', () => {
    const first = asset('audio'), second = asset('audio'), p = defaultSeedAudioParams()
    p.purpose = 'drama'
    p.characters = [{ name: '乙', voice: { source: 'audio', assetId: second.id } },
      { name: '甲', voice: { source: 'speaker', speakerId: 'zh_female_tianmeitaozi_uranus_bigtts' } },
      { name: '丙', voice: { source: 'audio', assetId: second.id } }]
    const result = compileSeedAudio(`乙：“你好” 参考{{asset:${first.id}}}`, p, [first, second])
    expect(result.audioInputs).toEqual([{ assetId: second.id }, { voiceUrl: 'speaker://zh_female_tianmeitaozi_uranus_bigtts' }, { assetId: first.id }])
    expect(result.prompt).toContain('乙使用@音频1')
    expect(result.prompt).toContain('参考@音频3')
    expect(() => compileSeedAudio('@音频1 你好', p, [first, second])).toThrow('系统编排')
    expect(() => compileSeedAudio('你好', p, [first])).toThrow('必须连接')
  })
  it('rejects invalid modality combinations and validates the exact probed media limits', () => {
    const p = defaultSeedAudioParams()
    expect(() => compileSeedAudio('你好', p, [asset('image'), asset('audio')])).toThrow('不能')
    p.purpose = 'dub'
    expect(() => compileSeedAudio('', p, [asset('audio')])).toThrow('只能连接')
    expect(() => compileSeedAudio('', p, [asset('video')])).not.toThrow()
    p.dubbingMode = 'subtitle'
    expect(() => compileSeedAudio('', p, [asset('video')])).toThrow('SRT')
    expect(() => validateSeedAudioMedia(defaultSeedAudioParams(), [{ ...asset('video'), frameRate: 12 }])).not.toThrow()
    expect(() => validateSeedAudioMedia(defaultSeedAudioParams(), [{ ...asset('video'), frameRate: 11 }])).toThrow('12至60')
    expect(() => validateSeedAudioMedia(defaultSeedAudioParams(), [{ ...asset('audio'), duration: 31 }])).toThrow('2至30')
    expect(() => compileSeedAudio('台词'.repeat(5000), defaultSeedAudioParams(), [])).toThrow('10,000')
    expect(() => compileSeedAudio('', defaultSeedAudioParams(), [])).toThrow('具体台词')
  })
  it('validates SRT syntax, ordering and video duration', () => {
    expect(() => validateSrt(srt, 2)).not.toThrow()
    expect(() => validateSrt(srt, .5)).toThrow('超出')
    expect(() => validateSrt('not srt')).toThrow('格式无效')
  })
})
describe('Seed Audio synchronous provider and durable output publishing', () => {
  async function addReference(service: CanvasService, target: CanvasNode, kind: 'audio' | 'video', bytes: Buffer) {
    const source = { ...node(), id: randomUUID(), kind: `${kind}-asset` as CanvasNode['kind'], params: null, prompt: '' }
    await service.saveGraph('w', { ...emptyGraph(), nodes: [source] }, 0)
    const media = await service.store.saveMedia(Readable.from([bytes]), { id: randomUUID(), kind, filename: `source.${kind === 'video' ? 'mp4' : 'wav'}`,
      createdAt: 1, nodeId: source.id, taskId: null }, 1_000_000, kind)
    await service.store.update('w', (s) => { s.assets.push(media); s.graph.nodes[0].assetId = media.id })
    const state = service.store.state('w')
    await service.saveGraph('w', { ...state.graph, nodes: [...state.graph.nodes, target],
      edges: [{ id: randomUUID(), source: source.id, target: target.id, assetId: media.id }] }, state.graphRevision)
    return { source, media }
  }
  it('publishes three actual separated tracks with independent IDs, descriptions and original audio untouched', async () => {
    const fetch = vi.fn(async (url: string | URL) => String(url).endsWith('/contents/generations')
      ? new Response(JSON.stringify({ content: { audios: ['人声', '背景音乐', '音效'].map((description, i) =>
        ({ url: `https://outputs.example/${i}.wav`, description, type: i === 0 ? 'vocal' : 'other' })) } }))
      : new Response(audio()))
    vi.stubGlobal('fetch', fetch)
    const service = await instance(), n = node(); (n.params as any).seedAudio.purpose = 'separate'
    const { media } = await addReference(service, n, 'audio', audio())
    const task = await service.generate('w', n.id, service.store.state('w').graphRevision, randomUUID(), false, true)
    const result = await wait(service, task.id, 'completed')
    expect(result.resultIds).toHaveLength(3)
    expect(new Set(result.resultIds).size).toBe(3)
    const tracks = (await service.store.seedAudio.resultFiles('w', task.id)).tracks
    expect(tracks.map((t) => t.assetId)).toEqual(result.resultIds)
    expect(tracks.map((t) => t.description)).toEqual(['人声', '背景音乐', '音效'])
    expect(service.store.state('w').assets.find((a) => a.id === media.id)).toEqual(media)
    expect(service.store.state('w').graph.nodes).toHaveLength(2)
    expect(fetch.mock.calls.filter(([u]) => String(u).endsWith('/contents/generations'))).toHaveLength(1)
  })
  it('preserves historical video and subtitle outputs while exposing only real audio on the source port', async () => {
    const root = await mkdtemp(join(tmpdir(), 'seed-audio-video-'))
    cleanups.push(() => rm(root, { recursive: true, force: true }))
    const path = join(root, 'source.mp4')
    execFileSync(ffmpeg.path, ['-nostdin', '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=black:s=640x360:r=24',
      '-t', '4', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-threads', '1', path], { timeout: 20000 })
    const video = await readFile(path)
    vi.stubGlobal('fetch', vi.fn(async (url: string | URL) => String(url).endsWith('/contents/generations')
      ? new Response(JSON.stringify({ content: { audios: [{ url: 'https://outputs.example/a.wav' }], video_url: 'https://outputs.example/v.mp4',
        subtitles: [{ url: 'https://outputs.example/a.srt', format: 'srt' }] } }))
      : new Response(String(url).endsWith('.srt') ? srt : String(url).endsWith('.mp4') ? video : audio())))
    const service = await instance(), n = node(), p = (n.params as any).seedAudio
    p.purpose = 'video-sound'; p.video = true; p.subtitles = ['srt']
    await addReference(service, n, 'video', video)
    const { task, runtime } = await resumeHistorical(service, n)
    const complete = await wait(service, task.id, 'completed', runtime), state = service.store.state('w')
    expect(complete.resultIds.map((id) => state.assets.find((a) => a.id === id)!.kind)).toEqual(['audio', 'video'])
    expect(nodeResults(n.id, state.tasks, state.assets).map((a) => a.kind)).toEqual(['audio'])
    expect(service.chatAudioResult('w', { taskId: task.id })).toMatchObject({ assets: [{ kind: 'audio' }], text: n.prompt })
    expect((await service.store.seedAudio.resultFiles('w', task.id)).files).toHaveLength(1)
    const outputVideo = state.assets.find((a) => a.id === complete.resultIds[1])!
    const next = { ...node(), id: randomUUID() }
    expect(() => validateGraph({ ...state.graph, nodes: [...state.graph.nodes, next],
      edges: [...state.graph.edges, { id: randomUUID(), source: n.id, target: next.id, assetId: outputVideo.id }] }, state.assets, state.tasks)).toThrow('输出端口只能引用音轨')
  })
  it('fixes new outputs to WAV without subtitles, pins account/model and leaves DDL and old node params untouched', async () => {
    const fetch = vi.fn(async (url: string | URL, init?: RequestInit) => String(url).endsWith('/contents/generations')
      ? new Response(JSON.stringify({ id: 'real-request', usage: { duration_ms: 3000 }, content: {
        audios: [{ url: 'https://outputs.example/audio.wav' }], subtitles: [{ format: 'srt', url: 'https://outputs.example/result.srt' }],
      } }), { headers: { 'Content-Type': 'application/json' } })
      : new Response(String(url).endsWith('.srt') ? srt : audio()))
    vi.stubGlobal('fetch', fetch)
    const service = await instance(); await service.runtime.close()
    const ddl = await service.store.db.all("SELECT name,sql FROM sqlite_master WHERE sql IS NOT NULL ORDER BY name")
    const n = node(), p = (n.params as any).seedAudio
    p.format = 'ogg_opus'; p.sampleRate = 48000; p.subtitles = ['srt', 'jsonl']; p.sourceSubtitles = ['srt', 'jsonl']
    await service.saveGraph('w', { ...emptyGraph(), nodes: [n] }, 0)
    const revision = service.store.state('w').graphRevision, requestId = randomUUID()
    const task = await service.generate('w', n.id, revision, requestId, false, true)
    expect((task.snapshot as SeedAudioTaskSnapshot).params.seedAudio).toMatchObject({ format: 'wav', subtitles: [], sourceSubtitles: [] })
    expect((await service.generate('w', n.id, revision, requestId, false, true)).id).toBe(task.id)
    await service.store.seedAudio.saveSettings({ revision: 1, api_base: SEED_AUDIO_BASE, model_id: SEED_AUDIO_MODEL, endpoint_id: 'ep-next', api_key: 'next-key' })
    const runtime = new CanvasRuntime(service.store, options); cleanups.push(() => runtime.close()); await runtime.start()
    const deadline = Date.now() + 5000
    while (service.store.state('w').tasks[0].status !== 'completed' || runtime.isActive(task.id)) {
      if (Date.now() > deadline) throw new Error(service.store.state('w').tasks[0].error)
      await new Promise((r) => setTimeout(r, 10))
    }
    const calls = fetch.mock.calls.filter(([u]) => String(u).endsWith('/contents/generations'))
    expect(calls).toHaveLength(1)
    const payload = JSON.parse(calls[0][1]!.body as string)
    expect(payload.model).toBe(SEED_AUDIO_MODEL)
    expect(payload).not.toHaveProperty('duration')
    expect(payload).not.toHaveProperty('emotion')
    expect(new Headers(calls[0][1]!.headers).get('Authorization')).toBe('Bearer seed-fixture-key')
    expect(payload.audio_config).toEqual({ sample_rate: 48000, speech_rate: 0, loudness_rate: 0, pitch_rate: 0 })
    expect(payload.output_format).toBe('wav')
    expect(payload).not.toHaveProperty('include')
    expect(fetch.mock.calls.some(([u]) => String(u).endsWith('.srt'))).toBe(false)
    const result = await service.store.seedAudio.resultFiles('w', task.id)
    expect(result.files).toHaveLength(0); expect(result.usageMs).toBe(3000)
    expect(service.store.state('w').assets).toHaveLength(1)
    expect(service.store.state('w').graph.nodes[0]).toEqual(n)
    expect(await service.store.db.all("SELECT name,sql FROM sqlite_master WHERE sql IS NOT NULL ORDER BY name")).toEqual(ddl)
    await expect(service.store.seedAudio.fileDownload('w', task.id, randomUUID())).rejects.toThrow('不属于')
  })
  it('keeps a lost synchronous response unknown across restart and never polls or resubmits', async () => {
    const fetch = vi.fn(async () => { throw new TypeError('socket closed after POST') }); vi.stubGlobal('fetch', fetch)
    const service = await instance(), n = node()
    await service.saveGraph('w', { ...emptyGraph(), nodes: [n] }, 0)
    const task = await service.generate('w', n.id, service.store.state('w').graphRevision, randomUUID(), false, true)
    await wait(service, task.id, 'unknown')
    await service.runtime.close()
    const runtime = new CanvasRuntime(service.store, options); cleanups.push(() => runtime.close()); await runtime.start()
    expect(service.store.state('w').tasks[0].status).toBe('unknown')
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(isSeedAudioSnapshot(task.snapshot)).toBe(true)
    await expect(new Providers(service.store, options, new AbortController().signal).poll(task.snapshot, 'key', 'response-id')).rejects.toThrow('同步音频')
  })
  it('preserves historical missing-subtitle failures without another generation', async () => {
    const fetch = vi.fn(async (url: string | URL) => String(url).endsWith('/contents/generations')
      ? new Response(JSON.stringify({ content: { audios: [{ url: 'https://outputs.example/audio.wav' }] } }))
      : new Response(audio())); vi.stubGlobal('fetch', fetch)
    const service = await instance(), n = node(); (n.params as any).seedAudio.subtitles = ['srt']
    await service.saveGraph('w', { ...emptyGraph(), nodes: [n] }, 0)
    const { task, runtime } = await resumeHistorical(service, n)
    const result = await wait(service, task.id, 'failed', runtime)
    expect(result.resultIds).toHaveLength(1); expect(result.error).toContain('subtitles.srt')
    expect(fetch.mock.calls.filter(([u]) => String(u).endsWith('/contents/generations'))).toHaveLength(1)
  })
  it('builds video dubbing without prompt, external voices or prosody and uses only the actual subtitle file', async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify({ content: { audios: [{ url: 'https://outputs.example/a.wav' }], video_url: 'https://outputs.example/v.mp4' } })))
    vi.stubGlobal('fetch', fetch)
    const p = defaultSeedAudioParams(); p.purpose = 'dub'; p.video = true; p.dubbingMode = 'subtitle'; p.subtitleId = randomUUID()
    const video = { ...asset('video'), frameRate: 30 }
    const seedAudioReferences = vi.fn(async () => 'https://storage.example/exact.srt')
    const reader = { readMedia: vi.fn(), stagePath: (n: string) => n, inspectReference: vi.fn(async () => video),
      modelReferenceUrl: vi.fn(async () => 'https://storage.example/exact.mp4'), seedAudioReferences }
    const provider = new Providers(reader, options, new AbortController().signal).forTask(randomUUID(), 'submit')
    const snapshot: SeedAudioTaskSnapshot = { model: { id: randomUUID(), name: 'Doubao Seed Audio 1.5', kind: 'audio', protocol: 'seed-audio', api_base: SEED_AUDIO_BASE, model_id: SEED_AUDIO_MODEL },
      prompt: '', originalPrompt: '', params: { ...defaultTtsParams(), service: 'seed-audio', seedAudio: p }, referenceIds: [video.id], audioInputs: [] }
    const prepared = await provider.prepare(snapshot, 'real-task')
    const result = await provider.submit(snapshot, 'key', prepared)
    const payload = JSON.parse(fetch.mock.calls[0][1].body as string)
    expect(payload.content).toEqual([{ type: 'video_url', video_url: { url: 'https://storage.example/exact.mp4' }, role: 'dubbing_video' }])
    expect(payload.audio_config).toEqual({ sample_rate: 44100 })
    expect(payload.dubbing_config.custom_subtitle).toEqual({ format: 'srt', url: 'https://storage.example/exact.srt' })
    expect(result.outputs?.map((o) => o.kind)).toEqual(['audio', 'video'])
    expect(seedAudioReferences).toHaveBeenCalledWith(expect.any(String), snapshot, 10)
  })
  it('checks subtitle ownership and refuses request ID reuse', async () => {
    const service = await instance(); await service.store.ensureCanvas('w')
    const requestId = randomUUID()
    const file = await service.store.seedAudio.uploadSubtitle('w', srt, requestId)
    expect((await service.store.seedAudio.uploadSubtitle('w', srt, requestId)).id).toBe(file.id)
    await expect(service.store.seedAudio.uploadSubtitle('w', srt.replace('欢迎', '你好'), requestId)).rejects.toThrow('其他内容')
    await service.store.ensureCanvas('other')
    await expect(service.store.seedAudio.inputSubtitle('other', file.id)).rejects.toThrow('当前画布')
  })
  it('recovers historical subtitle publication and preserves paid submission count after storage failure', async () => {
    const fetch = vi.fn(async (url: string | URL) => String(url).endsWith('/contents/generations')
      ? new Response(JSON.stringify({ content: { audios: [{ url: 'https://outputs.example/a.wav' }], subtitles: [{ format: 'srt', url: 'https://outputs.example/a.srt' }] } }))
      : new Response(String(url).endsWith('.srt') ? srt : audio()))
    vi.stubGlobal('fetch', fetch)
    const service = await instance(), n = node(); (n.params as any).seedAudio.subtitles = ['srt']
    await service.saveGraph('w', { ...emptyGraph(), nodes: [n] }, 0)
    const original = service.store.seedAudio.saveSubtitle.bind(service.store.seedAudio)
    const save = vi.spyOn(service.store.seedAudio, 'saveSubtitle').mockImplementationOnce(async (_c, _t, _o, stream) => { stream.destroy(); throw new Error('subtitle storage unavailable') })
    const { task, runtime } = await resumeHistorical(service, n)
    const partial = await wait(service, task.id, 'save_failed', runtime)
    expect(partial.resultIds).toHaveLength(1)
    const ids = (await service.store.taskPrivate(task.id)).outputs!.map((o) => o.id)
    save.mockImplementation(original)
    await service.taskAction('w', task.id, 'retry-save')
    runtime.wake()
    const complete = await wait(service, task.id, 'completed', runtime)
    expect(complete.resultIds).toEqual(partial.resultIds)
    expect((await service.store.seedAudio.resultFiles('w', task.id)).files[0].id).toBe(ids[1])
    expect(fetch.mock.calls.filter(([u]) => String(u).endsWith('/contents/generations'))).toHaveLength(1)
  })
  it('registers only an explicit real source, reuses the exact active file and never repeats an unknown upload', async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify({ object: 'file', purpose: 'voice', model: SEED_AUDIO_MODEL,
      id: 'file-v-real-123', status: 'active', expire_at: -1 })))
    vi.stubGlobal('fetch', fetch)
    const service = await instance(), source = { ...node(), kind: 'audio-asset' as const, params: null, prompt: '' }
    await service.saveGraph('w', { ...emptyGraph(), nodes: [source] }, 0)
    const original = await service.store.saveMedia(Readable.from([audio()]), { id: randomUUID(), kind: 'audio', filename: 'voice.wav', createdAt: 1, nodeId: source.id, taskId: null }, 1_000_000, 'audio')
    await service.store.update('w', (s) => { s.assets.push(original); s.graph.nodes[0].assetId = original.id })
    const input = { requestId: randomUUID(), assetId: original.id, name: '原参考声音' }
    const record = await service.store.seedAudio.registerVoice('w', input, new AbortController().signal)
    expect(record).toMatchObject({ status: 'active', fileId: 'file-v-real-123' })
    const form = fetch.mock.calls[0][1].body as FormData
    expect(form.get('purpose')).toBe('voice'); expect(form.get('model')).toBe(SEED_AUDIO_MODEL)
    expect(form.get('file')).toBeInstanceOf(Blob)
    await service.store.seedAudio.registerVoice('w', { ...input, requestId: randomUUID() }, new AbortController().signal)
    expect(fetch).toHaveBeenCalledTimes(1)
    await expect(service.store.seedAudio.registerVoice('w', { ...input, name: '改变内容' }, new AbortController().signal)).rejects.toThrow('其他内容')
    await service.store.seedAudio.saveSettings({ revision: 1, api_base: SEED_AUDIO_BASE, model_id: SEED_AUDIO_MODEL, api_key: 'other-account' })
    expect(await service.store.seedAudio.voices('w')).toEqual([])
    fetch.mockRejectedValueOnce(new TypeError('response lost'))
    const unknownInput = { ...input, requestId: randomUUID() }
    const unknown = await service.store.seedAudio.registerVoice('w', unknownInput, new AbortController().signal)
    expect(unknown.status).toBe('unknown')
    await service.store.seedAudio.registerVoice('w', unknownInput, new AbortController().signal)
    await service.store.seedAudio.registerVoice('w', { ...unknownInput, requestId: randomUUID() }, new AbortController().signal)
    expect(fetch).toHaveBeenCalledTimes(2)
    await expect(service.store.seedAudio.refreshVoice('w', unknown.id, new AbortController().signal)).rejects.toThrow('不会重新注册')
  })
})
