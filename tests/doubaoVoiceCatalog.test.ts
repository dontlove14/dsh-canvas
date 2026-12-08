import { afterEach, expect, it, vi } from 'vitest'
import { createHash, randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { CanvasService } from '../src/host/service'
import { SeedAudioStore } from '../src/host/seedAudioStore'
import { DOUBAO_VOICE_DEFAULTS } from '../src/host/doubaoVoiceDefaults'
import { DoubaoVoiceCatalogSchema, seedAudioVoiceOptions } from '../src/shared/doubaoVoiceCatalog'
import { compileSeedAudio, defaultSeedAudioParams } from '../src/shared/seedAudio'
import { fakeFactory, initialize } from './support/objectStorage'

const cleanup: Array<() => Promise<void>> = []
afterEach(async () => { vi.restoreAllMocks(); for (const run of cleanup.splice(0).reverse()) await run() })
async function instance() {
  const root = await mkdtemp(join(tmpdir(), 'canvas-voice-catalog-'))
  cleanup.push(() => rm(root, { recursive: true, force: true }))
  const service = new CanvasService({ dataDir: root, maxConcurrentTasks: 2, pollIntervalMs: 25, requestTimeoutMs: 500,
    maxMediaBytes: 1_000_000, maxReferenceBytes: 1000 }, undefined, fakeFactory(root))
  await initialize(service); cleanup.push(() => service.close())
  return service
}
const voice = () => ({ id: randomUUID(), name: '新增音色', voiceType: 'official_new_voice', modelFamily: 'tts-2.0' as const })
const request = (input?: unknown) => new Request('http://localhost/api/canvas/v2/doubao-voice-catalog', input === undefined ? {} :
  { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) })

it('ships every exact official name/voice_type pair including legacy aliases and excludes other model families from Seed selection', async () => {
  const evidence = JSON.parse(await readFile(new URL('../docs/doubao-voice-catalog-source.json', import.meta.url), 'utf8'))
  const entries = DoubaoVoiceCatalogSchema.parse({ revision: 0, voices: DOUBAO_VOICE_DEFAULTS }).voices
  expect(entries).toHaveLength(606)
  expect(new Set(entries.map((v) => v.voiceType)).size).toBe(601)
  expect(createHash('sha256').update(JSON.stringify(entries)).digest('hex')).toBe(evidence.datasetJsonSha256)
  expect(seedAudioVoiceOptions(entries)).toHaveLength(473)
  expect(entries.filter((v) => v.voiceType === 'zh_male_xudong_conversation_wvae_bigtts').map((v) => v.name)).toEqual(['快乐小东', 'Daniel'])
  expect(seedAudioVoiceOptions(entries).some((v) => v.value === 'zh_male_xudong_conversation_wvae_bigtts')).toBe(false)
})
it('accepts distinct aliases, rejects exact duplicates, forged fields and invalid IDs', () => {
  const first = voice()
  expect(() => DoubaoVoiceCatalogSchema.parse({ revision: 0, voices: [first, { ...first, id: randomUUID(), name: '别名' }] })).not.toThrow()
  expect(() => DoubaoVoiceCatalogSchema.parse({ revision: 0, voices: [first, { ...first, id: randomUUID() }] })).toThrow('重复')
  expect(() => DoubaoVoiceCatalogSchema.parse({ revision: 0, voices: [{ ...first, voiceType: 'speaker://fake' }] })).toThrow()
  expect(() => DoubaoVoiceCatalogSchema.parse({ revision: 0, voices: [first], owner: 'forged' })).toThrow()
  expect(seedAudioVoiceOptions([first, { ...first, id: randomUUID(), name: '别名' }])).toEqual([{ value: first.voiceType, label: '新增音色 / 别名' }])
})
it('uses defaults without writes then persists user CRUD with CAS and keeps graph/DDL/credentials untouched', async () => {
  const service = await instance(), store = service.store.seedAudio
  const before = await service.store.db.all("SELECT name,sql FROM sqlite_master WHERE sql IS NOT NULL ORDER BY name")
  const defaults = await store.voiceCatalog()
  await expect(stat(join(service.store.root, 'seed-audio', 'voice-catalog.json'))).rejects.toMatchObject({ code: 'ENOENT' })
  const added = voice()
  const saved = await store.saveVoiceCatalog({ ...defaults, voices: [...defaults.voices, added] })
  expect(saved.revision).toBe(1)
  expect((await new SeedAudioStore(service.store).voiceCatalog()).voices.at(-1)).toEqual(added)
  await expect(store.saveVoiceCatalog(defaults)).rejects.toMatchObject({ status: 409, code: 'SETTINGS_CONFLICT' })
  const edited = await store.saveVoiceCatalog({ ...saved, voices: saved.voices.map((v) => v.id === added.id ? { ...v, name: '更新名称' } : v) })
  expect(edited.voices.at(-1)?.name).toBe('更新名称')
  const cleared = await store.saveVoiceCatalog({ ...edited, voices: [] })
  expect((await new SeedAudioStore(service.store).voiceCatalog()).voices).toEqual([])
  expect(cleared.revision).toBe(3)
  expect((await stat(join(service.store.root, 'seed-audio', 'voice-catalog.json'))).mode & 0o777).toBe(0o600)
  expect(await service.store.db.all("SELECT name,sql FROM sqlite_master WHERE sql IS NOT NULL ORDER BY name")).toEqual(before)
  expect(store.settings().revision).toBe(0)
})
it('retains the saved catalogue on write failure and refuses to replace a corrupt file with defaults', async () => {
  const service = await instance(), store = service.store.seedAudio
  const first = await store.saveVoiceCatalog({ revision: 0, voices: [voice()] })
  const write = vi.spyOn(store as any, 'write').mockRejectedValueOnce(new Error('disk-full'))
  await expect(store.saveVoiceCatalog({ ...first, voices: [] })).rejects.toThrow('disk-full')
  expect(await store.voiceCatalog()).toEqual(first); write.mockRestore()
  await writeFile(join(service.store.root, 'seed-audio', 'voice-catalog.json'), '{"bad":true}')
  await expect(store.voiceCatalog()).rejects.toMatchObject({ code: 'VOICE_CATALOG_INVALID' })
  await expect(store.saveVoiceCatalog({ revision: 0, voices: [] })).rejects.toMatchObject({ code: 'VOICE_CATALOG_INVALID' })
  expect(await readFile(join(service.store.root, 'seed-audio', 'voice-catalog.json'), 'utf8')).toBe('{"bad":true}')
})
it('serves the owner catalogue route, validates saves and returns a reloadable conflict without cloud requests', async () => {
  const service = await instance()
  const response = await service.handle(request())
  expect(response.status).toBe(200); expect(response.headers.get('Cache-Control')).toBe('no-store')
  const value = await response.json(), next = { ...value, voices: [...value.voices, voice()] }
  expect((await service.handle(request(next))).status).toBe(200)
  const conflict = await service.handle(request(next))
  expect(conflict.status).toBe(409); expect(await conflict.json()).toMatchObject({ code: 'SETTINGS_CONFLICT' })
  expect((await service.handle(request({ ...next, voices: [{ ...voice(), voiceType: 'https://bad' }] }))).status).toBe(400)
})
it('compiles manual voice_type exactly and keeps frozen parameters independent of later catalogue edits', () => {
  const added = voice(), p = defaultSeedAudioParams()
  p.characters[0].voice = { source: 'speaker', speakerId: added.voiceType }
  const before = JSON.stringify(p)
  expect(compileSeedAudio('你好', p, []).audioInputs).toEqual([{ voiceUrl: 'speaker://official_new_voice' }])
  seedAudioVoiceOptions([{ ...added, voiceType: 'replacement_id' }])
  expect(JSON.stringify(p)).toBe(before)
})
