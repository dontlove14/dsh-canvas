// @vitest-environment jsdom
import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { CanvasApi } from '../src/client/api'
import { TtsEditor } from '../src/client/TtsEditor'
import { SeedAudioResults } from '../src/client/SeedAudioResults'
import { generationHistory, historyFrame } from '../src/client/generationHistory'
import { createCanvasProjection } from '../src/client/canvasProjection'
import { nodeResults, defaultTtsParams, type Asset, type CanvasNode } from '../src/shared/contracts'
import { defaultSeedAudioParams, SEED_AUDIO_BASE, SEED_AUDIO_MODEL } from '../src/shared/seedAudio'
import type { TaskSummary } from '../src/shared/v2'
vi.mock('../src/client/AudioPlayer', () => ({ AudioPlayer: ({ asset }: { asset: Asset }) => <span data-player-id={asset.id}>播放器</span> }))
const roots: Root[] = []
afterEach(() => { act(() => roots.splice(0).forEach((root) => root.unmount())); document.body.replaceChildren(); vi.restoreAllMocks(); vi.unstubAllGlobals() })
async function mount(element: React.ReactNode) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const container = document.createElement('div'); document.body.append(container)
  const root = createRoot(container); roots.push(root)
  await act(async () => { root.render(element) })
  return container
}
function choose(container: HTMLElement, label: string, value: string) {
  const input = container.querySelector<HTMLSelectElement>(`select[aria-label="${label}"]`)!
  act(() => { input.value = value; input.dispatchEvent(new Event('change', { bubbles: true })) })
}
function node(): CanvasNode {
  return { id: crypto.randomUUID(), kind: 'tts-generation', title: '音频', position: { x: 0, y: 0 }, modelId: null, assetId: null, selectedResultId: null,
    prompt: '(happy)Fish原话', params: defaultTtsParams() }
}
function api() {
  const api = new CanvasApi()
  vi.spyOn(api, 'seedAudioSettings').mockResolvedValue({ revision: 1, api_base: SEED_AUDIO_BASE, model_id: SEED_AUDIO_MODEL, configured: true, has_api_key: true, api_key_mask: 'masked' })
  vi.spyOn(api, 'seedVoices').mockResolvedValue({ voices: [] })
  vi.spyOn(api, 'doubaoVoiceCatalog').mockResolvedValue({ revision: 0, voices: [] })
  return api
}
it('keeps independent Fish and Seed drafts, never imports Fish tags or asks Seed for a transcript', async () => {
  const service = api(), changed = vi.fn()
  function Editor() {
    const [value, setValue] = useState(node)
    return <TtsEditor node={value} api={service} workspace="w" configured={true} submitting={false} generate={vi.fn()}
      patchNode={(_id, fields) => { changed(fields); setValue((v) => ({ ...v, ...fields })) }} />
  }
  const container = await mount(<Editor />)
  choose(container, '音频模型', 'seed-audio')
  await act(async () => {})
  expect(container.querySelector('textarea[aria-label="台词与声音脚本"]')?.textContent).toBe('')
  expect(container.querySelector('[aria-label="参考音频原文"]')).toBeNull()
  expect(changed.mock.calls[0][0].params.fishDraft).toBe('(happy)Fish原话')
  choose(container, '音频模型', 'fish')
  expect(container.querySelector('[role="textbox"]')?.textContent).toContain('Fish原话')
  expect(changed.mock.calls[1][0].prompt).toBe('(happy)Fish原话')
})
it('keeps three node purposes outside the popup and switches only the applicable parameters', async () => {
  const service = api(), p = defaultSeedAudioParams()
  function Editor() {
    const [value, setValue] = useState({ ...node(), prompt: '具体台词', params: { ...defaultTtsParams(), service: 'seed-audio' as const, seedAudio: p } })
    return <TtsEditor node={value} api={service} workspace="w" configured={false} submitting={false} generate={vi.fn()}
      patchNode={(_id, fields) => setValue((v) => ({ ...v, ...fields } as typeof v))} />
  }
  const container = await mount(<Editor />)
  expect([...container.querySelectorAll('select[aria-label="音频用途"] option')].map((v) => v.getAttribute('value'))).toEqual(['speech', 'drama', 'separate'])
  expect(container.querySelector<HTMLButtonElement>('[aria-label="生成配音"]')?.disabled).toBe(false)
  const trigger = container.querySelector<HTMLButtonElement>('.dc-params-trigger')!
  expect(document.querySelector('[aria-label="角色 1 声音来源"]')).toBeNull()
  expect(container.querySelector('[aria-label="台词与声音脚本"]')).toBeTruthy()
  act(() => trigger.click())
  expect(document.querySelector('[aria-label="角色 1 声音来源"]')).toBeTruthy()
  expect(document.querySelector('[aria-label="语速"]')).toBeTruthy()
  expect(document.querySelector('[aria-label="音频格式"]')).toBeNull()
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain('WAV')
  expect(document.querySelector('[aria-label="输出 SRT 字幕"]')).toBeNull()
  expect(document.querySelector('[aria-label="输出 JSONL 字幕"]')).toBeNull()
  expect(container.querySelector('[role="dialog"]')).toBeNull()
  choose(container, '音频用途', 'drama')
  expect(document.querySelector('[role="dialog"]')).toBeNull()
  act(() => trigger.click())
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain('添加角色')
  choose(container, '音频用途', 'separate')
  expect(document.querySelector('[role="dialog"]')).toBeNull()
  expect(container.querySelector('[aria-label="分轨补充要求"]')).toBeTruthy()
  act(() => trigger.click())
  expect(document.querySelectorAll('.dc-audio-row input[aria-label^="音轨"]')).toHaveLength(3)
  expect(document.querySelector('[aria-label="角色 1 声音来源"]')).toBeNull()
  expect(document.querySelector('[aria-label="语速"]')).toBeNull()
  expect(document.querySelector('[aria-label="目标语言"]')).toBeNull()
  choose(container, '音频模型', 'fish')
  expect(document.querySelector('[role="dialog"]')).toBeNull()
})
it.each(['video-sound', 'dub'] as const)('retains the exact video shortcut or historical %s purpose without adding it to node choices', async (purpose) => {
  const service = api(), patchNode = vi.fn()
  function Editor() {
    const [value, setValue] = useState({ ...node(), prompt: '已有视频脚本', params: { ...defaultTtsParams(), service: 'seed-audio' as const, seedAudio: { ...defaultSeedAudioParams(), purpose } } })
    return <TtsEditor node={value} api={service} workspace="w" configured={true} submitting={false} generate={vi.fn()}
      patchNode={(_id, fields) => { patchNode(fields); setValue((v) => ({ ...v, ...fields } as typeof v)) }} />
  }
  const container = await mount(<Editor />)
  const select = container.querySelector<HTMLSelectElement>('[aria-label="音频用途"]')!
  expect(select.disabled).toBe(true); expect(select.value).toBe(purpose); expect(select.options).toHaveLength(1)
  expect(patchNode).not.toHaveBeenCalled()
  expect(container.querySelector<HTMLSelectElement>('[aria-label="音频模型"]')!.disabled).toBe(true)
  expect(!!container.querySelector('[aria-label="台词与声音脚本"]')).toBe(purpose === 'video-sound')
  act(() => container.querySelector<HTMLButtonElement>('.dc-params-trigger')!.click())
  if (purpose === 'dub') {
    expect(document.querySelector('[aria-label="原文 SRT 字幕"]')).toBeNull()
    expect(document.querySelector('[aria-label="原文 JSONL 字幕"]')).toBeNull()
    expect(document.querySelector('[aria-label="角色 1 声音来源"]')).toBeNull()
    expect(document.querySelector('[aria-label="语速"]')).toBeNull()
    expect(document.querySelector('[aria-label="目标语言"]')).toBeTruthy()
    choose(document.body, '翻配方式', 'subtitle')
    expect(document.querySelector('[aria-label="上传目标语言 SRT"]')).toBeTruthy()
    expect(document.querySelector('[aria-label="输出 SRT 字幕"]')).toBeNull()
  } else expect(document.querySelector('[aria-label="角色 1 声音来源"]')).toBeTruthy()
})
it('keeps multiple real audio tracks in one task and video out of the main audio port', async () => {
  const n = node()
  const assets: Asset[] = (['audio', 'audio', 'video'] as const).map((kind, i) => ({ id: crypto.randomUUID(), kind, mime: kind === 'audio' ? 'audio/wav' : 'video/mp4',
    bytes: 100, filename: `${i}.${kind === 'audio' ? 'wav' : 'mp4'}`, createdAt: 1, nodeId: n.id, taskId: null }))
  const task: TaskSummary = { id: crypto.randomUUID(), nodeId: n.id, workspaceId: 'w', status: 'completed', createdAt: 1, updatedAt: 1,
    audioService: 'seed-audio', resultIds: assets.map((a) => a.id) }
  expect(nodeResults(n.id, [task], assets).map((a) => a.kind)).toEqual(['audio', 'audio'])
  const cards = generationHistory(n.id, [task], assets)
  expect(cards).toHaveLength(1); expect(cards[0].results).toHaveLength(2)
  expect(historyFrame(cards, true, true).height).toBe(370)
  expect(createCanvasProjection()([task], assets, []).byNode.get(n.id)!.results).toHaveLength(2)
  const service = api(), onResult = vi.fn(), onAddAsset = vi.fn()
  vi.spyOn(service, 'seedAudioResults').mockResolvedValue({ tracks: [{ assetId: assets[0].id, description: '人声' }, { assetId: assets[1].id, description: '配乐' }], files: [] })
  const container = await mount(<SeedAudioResults api={service} workspace="w" task={task} assets={assets} onResult={onResult} onAddAsset={onAddAsset} />)
  expect(container.querySelectorAll('[data-player-id]')).toHaveLength(2)
  act(() => [...container.querySelectorAll('button')].find((b) => b.textContent === '选为输出音轨' && !b.disabled)!.click())
  expect(onResult).toHaveBeenCalledWith(assets[1].id)
  act(() => [...container.querySelectorAll('.dc-audio-row')].find((row) => row.textContent?.includes('配音视频'))!.querySelectorAll('button')[1].click())
  expect(onAddAsset).toHaveBeenCalledWith(assets[2])
})
