// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { ReactFlowProvider } from '@xyflow/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { MultiangleEditor } from '../src/client/MultiangleEditor'
import { MultiangleButton, MultiangleProvider } from '../src/client/MultiangleControls'
import { HistoryNode } from '../src/client/HistoryNode'
import { CanvasApi } from '../src/client/api'
import { BUILTIN_MODELS } from '../src/shared/modelCatalog'
import { capabilitiesFor, defaultParams, emptyGraph, validateGraph, type Asset, type CanvasNode, type PublicModel } from '../src/shared/contracts'
import { DEFAULT_CAMERA } from '../src/shared/multiangleCamera'
import { hasGenerationHistory } from '../src/client/generationHistory'
import { selectionDownloads, selectionOutputs } from '../src/client/selectionOutputs'
import { outputAvailable } from '../src/client/nodeCreation'

const roots: Root[] = []
const noop = () => {}
beforeEach(() => { vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true) })
afterEach(() => { act(() => roots.splice(0).forEach((root) => root.unmount())); document.body.replaceChildren(); vi.restoreAllMocks(); vi.unstubAllGlobals() })
function mount(element: React.ReactNode) {
  const container = document.createElement('div'); document.body.append(container)
  const root = createRoot(container); roots.push(root); act(() => root.render(<ReactFlowProvider>{element}</ReactFlowProvider>))
  return container
}
function fixture() {
  const builtin = BUILTIN_MODELS.find((model) => model.kind === 'image')!
  const model: PublicModel = { ...builtin, id: crypto.randomUUID(), capabilities: capabilitiesFor(builtin), has_api_key: true, api_key_mask: 'masked' }
  const node: CanvasNode = { id: crypto.randomUUID(), title: '原图', kind: 'image-asset', position: { x: 0, y: 0 }, modelId: model.id,
    params: defaultParams(model), prompt: '', assetId: null, selectedResultId: null }
  const source: Asset = { id: crypto.randomUUID(), kind: 'image', nodeId: node.id, taskId: null, filename: 'original.png', mime: 'image/png', bytes: 100, createdAt: 1, width: 320, height: 180 }
  node.assetId = source.id
  const api = new CanvasApi(); vi.spyOn(api, 'mediaUrls').mockResolvedValue({ urls: [] } as any)
  return { node, source, model, api }
}

it('opens only for a real image and disables the shared toolbar button when editing is unavailable', () => {
  const { source, node } = fixture(), open = vi.fn()
  const host = mount(<MultiangleProvider value={{ open, disabled: false }}><MultiangleButton nodeId={node.id} asset={source} /></MultiangleProvider>)
  const button = host.querySelector<HTMLButtonElement>('[aria-label="多角度"]')!
  expect(button.querySelector('svg')).toBeTruthy()
  act(() => button.click())
  expect(open).toHaveBeenCalledWith(node.id, source, undefined)
  const disabled = mount(<MultiangleProvider value={{ open, disabled: true }}><MultiangleButton nodeId={node.id} asset={source} /></MultiangleProvider>)
  expect(disabled.querySelector<HTMLButtonElement>('button')!.disabled).toBe(true)
  const video = mount(<MultiangleProvider value={{ open, disabled: false }}><MultiangleButton nodeId={node.id} asset={{ ...source, kind: 'video' }} /></MultiangleProvider>)
  expect(video.querySelector('button')).toBeNull()
})

it('lets uploaded images choose a size, sends the exact source and pose, and resets without generating', async () => {
  const { source, node, model, api } = fixture(), submit = vi.fn(), close = vi.fn()
  const host = mount(<MultiangleEditor node={node} asset={source} anchor={{ position: node.position, size: { width: 320, height: 180 } }}
    models={[model]} api={api} workspace="w" submitting={false} onClose={close} onSubmit={submit} />)
  await act(async () => { await import('../src/client/CameraPreview') })
  act(() => [...host.querySelectorAll('button')].find((button) => button.textContent === '背面视角')!.click())
  expect(host.querySelector<HTMLInputElement>('[aria-label="水平环绕"]')!.value).toBe('180')
  const sizeTrigger = host.querySelector<HTMLButtonElement>('[aria-label^="生成参数："]')!
  act(() => sizeTrigger.click())
  const popup = document.querySelector('[role="dialog"][aria-label="生成参数"]')!
  expect([...popup.querySelectorAll('legend')].map((legend) => legend.textContent)).toEqual(['分辨率', '比例'])
  const option = (name: string) => [...popup.querySelectorAll('button')].find((button) => button.textContent?.trim() === name)!
  act(() => option('16:9').click())
  act(() => option('2K').click())
  expect(option('16:9').getAttribute('aria-pressed')).toBe('true')
  expect(sizeTrigger.getAttribute('aria-label')).toBe('生成参数：16:9 · 2K')
  act(() => popup.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
  expect(document.querySelector('[role="dialog"][aria-label="生成参数"]')).toBeNull()
  expect(close).not.toHaveBeenCalled()
  expect(host.textContent).not.toContain('显示提示词')
  expect(host.querySelector('textarea')).toBeNull()
  act(() => host.querySelector<HTMLButtonElement>('[aria-label="生成新角度"]')!.click())
  expect(submit).toHaveBeenCalledWith(expect.objectContaining({ sourceAssetId: source.id, modelId: model.id,
    pose: { ...DEFAULT_CAMERA, azimuth: 180 }, params: expect.objectContaining({ size: '2048x1152' }) }))
  act(() => [...host.querySelectorAll('button')].find((button) => button.textContent?.includes('重置'))!.click())
  expect(host.querySelector<HTMLInputElement>('[aria-label="水平环绕"]')!.value).toBe('0')
  expect(submit).toHaveBeenCalledTimes(1)
  act(() => host.querySelector<HTMLButtonElement>('[aria-label="关闭多角度编辑器"]')!.click())
  expect(close).toHaveBeenCalledOnce()
})

it('locks generated images to their saved output size rather than the current node draft', () => {
  const { source, node, model, api } = fixture(), submit = vi.fn()
  const builtin = BUILTIN_MODELS.find((item) => item.model_id === 'gemini-3.1-flash-lite-image')!
  const lite = { ...model, ...builtin, id: crypto.randomUUID(), capabilities: capabilitiesFor(builtin) }
  const originalSize = model.capabilities.sizePresets!.find((size) => size.resolution === '2K' && size.ratio === '16:9')!.size
  const sourceTask = { imageOutputSize: { size: originalSize, model } }
  const host = mount(<MultiangleEditor node={{ ...node, kind: 'image-generation', modelId: lite.id, params: defaultParams(lite) }}
    asset={{ ...source, taskId: crypto.randomUUID() }} sourceTask={sourceTask} anchor={{ position: node.position, size: { width: 320, height: 180 } }}
    models={[lite, model]} api={api} workspace="w" submitting={false} onClose={noop} onSubmit={submit} />)
  expect(host.querySelector('[aria-label^="生成参数："]')).toBeNull()
  const generate = host.querySelector<HTMLButtonElement>('[aria-label="生成新角度"]')!
  act(() => generate.click())
  expect(submit).toHaveBeenCalledWith(expect.objectContaining({ modelId: model.id, sourceAssetId: source.id,
    params: expect.objectContaining({ size: originalSize }) }))
  act(() => host.querySelector<HTMLButtonElement>('[aria-label="生成模型"]')!.click())
  const liteOption = [...document.querySelectorAll('fieldset')].find((group) => group.querySelector('legend')?.textContent === lite.name)!
  act(() => liteOption.querySelector('button')!.click())
  expect(host.querySelector('[aria-label^="生成参数："]')).toBeNull()
  expect(host.textContent).toContain('当前模型不支持原图的宽高比和分辨率')
  expect(generate.disabled).toBe(true)
  expect(submit).toHaveBeenCalledTimes(1)
})

it('keeps an uploaded original separate from its generated history, with exact output ports and downloads', () => {
  const { source, node, model, api } = fixture()
  const task = { id: crypto.randomUUID(), requestId: crypto.randomUUID(), nodeId: node.id, workspaceId: 'w', status: 'completed' as const, createdAt: 2, updatedAt: 3, resultIds: [crypto.randomUUID()], cameraSourceAssetId: source.id }
  const result = { ...source, id: task.resultIds[0], taskId: task.id, filename: 'new-angle.png' }
  const env = { assets: [source, result], tasks: [task], models: [model], expandedGroups: { [node.id]: true } }
  const graph = { ...emptyGraph(), nodes: [node] }
  expect(hasGenerationHistory(node, env.tasks)).toBe(true)
  expect(selectionDownloads(graph, [node.id], env).map((asset) => asset.id)).toEqual([result.id, source.id])
  const outputs = selectionOutputs(graph, [node.id], env)
  expect(outputs.map((output) => output.assetId)).toEqual([result.id, source.id])
  for (const output of outputs) expect(outputAvailable(graph, output, env)).toBe(true)
  const host = mount(<MultiangleProvider value={{ open: noop, disabled: false }}><HistoryNode node={node} sourceAsset={source}
    cards={[{ task, results: [result] }]} connectedAssets={[]} selected expanded api={api} workspace="w" playing={false}
    onPlay={noop} onStop={noop} onRename={noop} onExpand={noop} onOpen={noop} onSize={noop} /></MultiangleProvider>)
  expect(host.querySelector(`[aria-label="上传原图"][data-asset-id="${source.id}"]`)).toBeTruthy()
  expect(host.querySelectorAll('[data-task-id]')).toHaveLength(1)
  expect(host.querySelectorAll('[data-handleid]')).toHaveLength(2)
  expect(() => validateGraph(graph, env.assets, env.tasks)).not.toThrow()
})
