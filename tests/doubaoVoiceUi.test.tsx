// @vitest-environment jsdom
import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { CanvasApi } from '../src/client/api'
import { CanvasSettings } from '../src/client/Settings'
import { DoubaoVoiceSettings } from '../src/client/DoubaoVoiceSettings'
import { SeedAudioEditor } from '../src/client/SeedAudioEditor'
import { HarnessUiProvider } from '../src/client/ui'
import { harnessPrimitives } from './support/harnessPrimitives'
import { defaultTtsParams, type CanvasNode } from '../src/shared/contracts'
import { defaultSeedAudioParams } from '../src/shared/seedAudio'
import type { DoubaoVoiceCatalog } from '../src/shared/doubaoVoiceCatalog'

const roots: Root[] = []
afterEach(() => { act(() => roots.splice(0).forEach((root) => root.unmount())); document.body.replaceChildren(); vi.restoreAllMocks(); vi.unstubAllGlobals() })
async function mount(element: React.ReactNode) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const container = document.createElement('div'); document.body.append(container)
  const root = createRoot(container); roots.push(root)
  await act(async () => { root.render(element) })
  return container
}
const entry = (name = '测试音色', voiceType = 'new_official_voice') => ({ id: crypto.randomUUID(), name, voiceType, modelFamily: 'tts-2.0' as const })
function api(initial: DoubaoVoiceCatalog = { revision: 0, voices: [entry()] }) {
  const service = new CanvasApi()
  let catalog = initial
  vi.spyOn(service, 'doubaoVoiceCatalog').mockImplementation(async () => catalog)
  vi.spyOn(service, 'saveDoubaoVoiceCatalog').mockImplementation(async (value) => (catalog = { ...value, revision: value.revision + 1 }))
  vi.spyOn(service, 'seedVoices').mockResolvedValue({ voices: [] })
  return service
}
function change(label: string, value: string) {
  const control = document.querySelector<HTMLInputElement | HTMLSelectElement>(`[aria-label="${label}"]`)!
  const proto = control instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype
  act(() => { Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(control, value); control.dispatchEvent(new Event(control instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true })) })
}
async function click(text: string) {
  await act(async () => [...document.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === text)!.click())
}
it('provides the settings tab, paginates and searches all official records without rendering the entire table', async () => {
  const service = api({ revision: 0, voices: Array.from({ length: 606 }, (_, i) => entry(`音色${i}`, `voice_${i}`)) })
  const container = await mount(<CanvasSettings api={service} initialTab="doubao-voices" />)
  expect(container.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toBe('Doubao 音色列表')
  expect(container.querySelectorAll('tbody tr')).toHaveLength(20)
  change('搜索 Doubao 音色', 'voice_605')
  expect(container.querySelectorAll('tbody tr')).toHaveLength(1); expect(container.textContent).toContain('音色605')
  expect(service.saveDoubaoVoiceCatalog).not.toHaveBeenCalled()
})
it('adds edits and deletes a manual voice in the saved list and supports conflict reload', async () => {
  const service = api(), changed = vi.fn()
  await mount(<DoubaoVoiceSettings api={service} onChanged={changed} />)
  await click('＋ 添加音色'); change('音色名称', '我的新音色'); change('voice_type', 'manual_new_voice')
  await click('保存音色')
  expect(changed).toHaveBeenCalledOnce()
  expect(service.saveDoubaoVoiceCatalog).toHaveBeenLastCalledWith(expect.objectContaining({ voices: expect.arrayContaining([expect.objectContaining({ name: '我的新音色', voiceType: 'manual_new_voice', modelFamily: 'tts-2.0' })]) }), expect.any(AbortSignal))
  await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="编辑音色 我的新音色"]')!.click())
  change('音色名称', '新名称')
  await click('保存音色')
  expect(document.body.textContent).toContain('新名称')
  await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="删除音色 新名称"]')!.click())
  expect(service.saveDoubaoVoiceCatalog).toHaveBeenCalledTimes(2)
  await click('确认删除')
  expect(document.body.textContent).not.toContain('新名称')
  vi.mocked(service.saveDoubaoVoiceCatalog).mockRejectedValueOnce(new Error('音色列表已更新，请重新读取后编辑'))
  await click('＋ 添加音色'); change('音色名称', '冲突'); change('voice_type', 'new_id'); await click('保存音色')
  expect(document.querySelector('[role="alert"]')?.textContent).toContain('重新读取')
  await click('重新读取')
  expect(document.querySelector('[aria-label="编辑 Doubao 音色"]')).toBeNull()
})
it('reads manual voices into Seed selection, excludes legacy IDs and preserves an existing ID absent from the list', async () => {
  const service = api({ revision: 1, voices: [entry(), { ...entry('旧版本', 'legacy_id'), modelFamily: 'tts-1.0' }] }), changed = vi.fn()
  const p = defaultSeedAudioParams(); p.characters[0].voice = { source: 'speaker', speakerId: 'saved_original_id' }
  function Editor() {
    const [value, setValue] = useState<CanvasNode>({ id: crypto.randomUUID(), kind: 'tts-generation', title: '配音', prompt: '你好',
      position: { x: 0, y: 0 }, modelId: null, assetId: null, selectedResultId: null, params: { ...defaultTtsParams(), service: 'seed-audio', seedAudio: p } })
    return <SeedAudioEditor node={value} api={service} workspace="w" submitting={false} configured references={[]} assets={[]} generate={vi.fn()}
      patchNode={(_id, fields) => { changed(fields); setValue((v) => ({ ...v, ...fields })) }} />
  }
  await mount(<Editor />)
  await act(async () => document.querySelector<HTMLButtonElement>('.dc-params-trigger')!.click())
  const select = document.querySelector<HTMLSelectElement>('[aria-label="角色 1 官方音色"]')!
  expect(select.value).toBe('saved_original_id'); expect(changed).not.toHaveBeenCalled()
  expect(document.querySelector('[aria-label="角色 1 官方音色 ID"]')).toBeNull()
  expect(document.body.textContent).not.toContain('查看官方音色目录')
  expect(document.body.textContent).not.toContain('维护名称和 voice_type')
  expect([...select.options].map((v) => v.value)).toEqual(['saved_original_id', 'new_official_voice'])
  change('角色 1 官方音色', 'new_official_voice')
  expect(changed).toHaveBeenLastCalledWith(expect.objectContaining({ params: expect.objectContaining({ seedAudio: expect.objectContaining({ characters: [expect.objectContaining({ voice: { source: 'speaker', speakerId: 'new_official_voice' } })] }) }) }))
})
it('selects a maintained official voice through both native menus with a full catalogue and keeps the panel open', async () => {
  const service = api({ revision: 0, voices: Array.from({ length: 606 }, (_, i) => ({
    ...entry(`维护音色${i}`, `official_${i}`), modelFamily: i < 473 ? 'tts-2.0' as const : 'tts-1.0' as const,
  })) }), changed = vi.fn()
  function Editor() {
    const [value, setValue] = useState<CanvasNode>({ id: crypto.randomUUID(), kind: 'tts-generation', title: '配音', prompt: '你好',
      position: { x: 0, y: 0 }, modelId: null, assetId: null, selectedResultId: null,
      params: { ...defaultTtsParams(), service: 'seed-audio', seedAudio: defaultSeedAudioParams() } })
    return <SeedAudioEditor node={value} api={service} workspace="w" submitting={false} configured references={[]} assets={[]} generate={vi.fn()}
      patchNode={(_id, fields) => { changed(fields); setValue((v) => ({ ...v, ...fields })) }} />
  }
  await mount(<HarnessUiProvider components={harnessPrimitives}><Editor /></HarnessUiProvider>)
  await act(async () => document.querySelector<HTMLButtonElement>('.dc-params-trigger')!.click())
  const panel = document.querySelector('[role="dialog"]')
  await act(async () => document.querySelector<HTMLButtonElement>('button[aria-label^="角色 1 声音来源："]')!.click())
  await act(async () => [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((b) => b.textContent === '官方音色')!.click())
  await act(async () => document.querySelector<HTMLButtonElement>('button[aria-label^="角色 1 官方音色："]')!.click())
  expect(document.querySelectorAll('[role="menuitem"]')).toHaveLength(473)
  await act(async () => [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((b) => b.textContent === '维护音色472')!.click())
  expect(document.querySelector('[role="dialog"]')).toBe(panel)
  expect(document.querySelector('button[aria-label^="角色 1 官方音色："]')?.textContent).toContain('维护音色472')
  expect(changed).toHaveBeenLastCalledWith(expect.objectContaining({ params: expect.objectContaining({ seedAudio: expect.objectContaining({
    characters: [expect.objectContaining({ voice: { source: 'speaker', speakerId: 'official_472' } })],
  }) }) }))
})
it('disables a new official source on catalogue failure but does not change an existing voice or description workflow', async () => {
  const service = api(), changed = vi.fn()
  vi.mocked(service.doubaoVoiceCatalog).mockRejectedValue(new Error('unavailable'))
  const n: CanvasNode = { id: crypto.randomUUID(), kind: 'tts-generation', title: '配音', prompt: '你好', position: { x: 0, y: 0 },
    modelId: null, assetId: null, selectedResultId: null, params: { ...defaultTtsParams(), service: 'seed-audio', seedAudio: defaultSeedAudioParams() } }
  await mount(<SeedAudioEditor node={n} api={service} workspace="w" submitting={false} configured references={[]} assets={[]} generate={vi.fn()} patchNode={changed} />)
  await act(async () => document.querySelector<HTMLButtonElement>('.dc-params-trigger')!.click())
  const source = document.querySelector<HTMLSelectElement>('[aria-label="角色 1 声音来源"]')!
  expect([...source.options].find((v) => v.value === 'speaker')?.disabled).toBe(true)
  expect(source.value).toBe('description'); expect(changed).not.toHaveBeenCalled()
})
