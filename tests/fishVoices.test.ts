import { afterEach, expect, it, vi } from 'vitest'
import { fishPageUrl, parseFishListing, parseFishVoice, readFishPage } from '../src/host/agent/fishVoices'
import { validateVoiceDraft } from '../src/host/agent/voiceTools'
import { capabilities } from '../src/host/agent/capabilities'
import { MAIN_PROMPT, specialistPrompt } from '../src/host/agent/methods'
import { PACKAGED_SKILLS } from '../src/host/agent/skills/manifest'
import { FISH_VOICE_MANUAL_GUIDANCE, INTERNAL_CANVAS_PRESETS } from '../src/shared/agent'

afterEach(() => vi.unstubAllGlobals())
const id = 'a'.repeat(32), sourceUrl = `https://fish.audio/m/${id}/`
const page = `<meta property="og:title" content="中文旁白 - Fish Audio"><meta property="og:description" content="清晰自然">
<meta property="og:url" content="${sourceUrl}">`
it('reads only official public discovery/details and ignores audio clips and external links', () => {
  expect(fishPageUrl(sourceUrl).href).toBe(sourceUrl)
  for (const url of ['http://fish.audio/m/' + id, 'https://fish.audio.evil/m/' + id, 'https://fish.audio@evil/m/' + id,
    'https://fish.audio:3000/m/' + id, 'https://fish.audio/api/model', 'https://api.fish.audio/model', 'https://fish.audio/m/' + id + '#auth']) {
    expect(() => fishPageUrl(url)).toThrow()
  }
  const list = parseFishListing(`<a href="/m/${id}/"><b>中文旁白</b></a><a href="https://evil/m/${'b'.repeat(32)}">其他</a><a href="/audio/test.mp3">示例</a>`,
    'https://fish.audio/zh-CN/discovery/', '中文')
  expect(list.items).toEqual([{ id, title: '中文旁白', sourceUrl }])
  expect(parseFishListing('', 'https://fish.audio/zh-CN/discovery/').items).toEqual([])
  expect(parseFishVoice(page, sourceUrl)).toMatchObject({ id, sourceUrl, title: '中文旁白 - Fish Audio', description: '清晰自然' })
  expect(() => parseFishVoice('<title>Fish Audio</title>', sourceUrl)).toThrow('详情')
  expect(() => parseFishVoice(page.replace(id, 'b'.repeat(32)), sourceUrl)).toThrow('详情')
})
it('reports unavailable pages and enforces streamed response size without forwarding credentials', async () => {
  const fetch = vi.fn(async () => new Response('denied', { status: 403 })); vi.stubGlobal('fetch', fetch)
  await expect(readFishPage(sourceUrl, new AbortController().signal)).rejects.toMatchObject({
    code: 'FISH_PAGE_UNAVAILABLE', message: expect.stringContaining(FISH_VOICE_MANUAL_GUIDANCE),
  })
  expect(new Headers(fetch.mock.calls[0][1].headers).has('Authorization')).toBe(false)
  expect(fetch.mock.calls[0][1].redirect).toBe('error')
  fetch.mockResolvedValue(new Response('x'.repeat(2 * 1024 * 1024 + 1), { headers: { 'Content-Type': 'text/html' } }))
  await expect(readFishPage(sourceUrl, new AbortController().signal)).rejects.toMatchObject({ code: 'FISH_PAGE_UNAVAILABLE' })
})
it('retires website tools and requires scoped actual audio references instead of ID candidates', () => {
  for (const role of ['main', 'voice', 'audio', 'executor', 'review'] as const) {
    expect(capabilities(role).tools).not.toContain('fish_voice_search')
    expect(capabilities(role).tools).not.toContain('fish_voice_read')
  }
  expect(capabilities('voice')).toMatchObject({ disabled: true, tools: [], required: [] })
  const asset = { id: crypto.randomUUID(), kind: 'audio' as const, mime: 'audio/wav', bytes: 1, filename: '真实音频.wav', createdAt: 1, nodeId: null, taskId: null }
  const draft = { kind: 'audio-plan' as const, assetIds: [asset.id], content: JSON.stringify({
    references: [{ assetId: asset.id, reference_text: '用户提供的原话', suitability: '用户指定参考' }], limitation: '尚未试听',
  }) }
  expect(validateVoiceDraft(draft, [asset]).references[0].assetId).toBe(asset.id)
  expect(() => validateVoiceDraft(draft, [])).toThrow('真实音频')
  expect(() => validateVoiceDraft({ ...draft, assetIds: [] }, [asset])).toThrow('真实音频')
  expect(() => validateVoiceDraft(draft, [{ ...asset, kind: 'image' }])).toThrow('真实音频')
  expect(() => validateVoiceDraft({ ...draft, content: JSON.stringify({ candidates: [{ id }], limitation: '旧候选' }) }, [asset])).toThrow('JSON')
  expect(validateVoiceDraft({ ...draft, assetIds: [], content: JSON.stringify({ references: [], limitation: '请用户补音频及原文' }) }, []).references).toEqual([])
})
it('requires reference audio and real text and delegates authorized auditions through the executor and read-only chat card', () => {
  expect(INTERNAL_CANVAS_PRESETS).toContain('canvas-voice')
  expect(PACKAGED_SKILLS.get('canvas-fish-voice-discovery')!.content).toContain('references=[]')
  expect(specialistPrompt('voice')).toContain(FISH_VOICE_MANUAL_GUIDANCE)
  expect(MAIN_PROMPT).toContain(FISH_VOICE_MANUAL_GUIDANCE)
  expect(MAIN_PROMPT).toContain('不派官网查找、不以旧ID试生成')
  for (const text of ['canvas_show_audio', '本轮明确音色/数量授权', '不重复询问', 'reference_text', '不自动播放或重生成'])
    expect(MAIN_PROMPT).toContain(text)
})
