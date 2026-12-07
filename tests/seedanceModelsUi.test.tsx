// @vitest-environment jsdom
import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { ReactFlow, ReactFlowProvider, useNodesState, type NodeProps } from '@xyflow/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { FloatingEditor } from '../src/client/Canvas'
import { CanvasApi } from '../src/client/api'
import { ModelSettings } from '../src/client/Settings'
import { ModelPicker, selectableModels } from '../src/client/ModelPicker'
import { GenerationParameters } from '../src/client/GenerationParameters'
import { GenerationSnapshotEditor } from '../src/client/GenerationSnapshotEditor'
import { SeedanceDraftControls, SeedanceDraftContext, SeedanceFinalizeButton, SeedanceFinalizeDialog } from '../src/client/SeedanceDraftControls'
import { NodeContextMenu } from '../src/client/NodeContextMenu'
import { GenerationNode } from '../src/client/GenerationNode'
import { HistoryNode } from '../src/client/HistoryNode'
import { generationHistory } from '../src/client/generationHistory'
import type { HistoryInspection } from '../src/client/useHistoryInspection'
import { CanvasSelectionContext } from '../src/client/CanvasSelection'
import type { SeedanceFinalize, TaskSummary } from '../src/shared/v2'
import { BUILTIN_MODELS, SEEDANCE_MODELS, seedanceRequiresEndpoint } from '../src/shared/modelCatalog'
import { capabilitiesFor, defaultParams, emptyGraph, type Asset, type CanvasNode, type GenerationParams, type PublicModel } from '../src/shared/contracts'

const roots: Root[] = [], ep = 'ep-private-video-routing'
const catalog = (): PublicModel[] => BUILTIN_MODELS.map((model) => ({ ...model, has_api_key: false, api_key_mask: '',
  configurable: true, capabilities: capabilitiesFor(model) }))
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', class { observe() {}; unobserve() {}; disconnect() {} })
  vi.stubGlobal('DOMMatrixReadOnly', class {
    m22: number
    constructor(transform: string) { this.m22 = Number(/scale\(([^)]+)\)/.exec(transform)?.[1] ?? 1) }
  })
  vi.stubGlobal('IntersectionObserver', class { observe() {}; disconnect() {} })
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { callback(0); return 1 })
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value: vi.fn() })
  Object.defineProperty(HTMLDialogElement.prototype, 'close', { configurable: true, value: vi.fn() })
})
afterEach(() => { act(() => roots.splice(0).forEach((root) => root.unmount())); document.body.replaceChildren(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals() })
function mount(element: React.ReactNode) {
  const host = document.createElement('div'); document.body.append(host)
  const root = createRoot(host); roots.push(root); act(() => root.render(element)); return host
}
const button = (host: ParentNode, text: string) => [...host.querySelectorAll<HTMLButtonElement>('button')].find((element) => element.textContent === text || element.getAttribute('aria-label') === text)!
function choose(host: ParentNode, label: string, value: string) {
  const select = host.querySelector<HTMLSelectElement>(`select[aria-label="${label}"]`)!
  act(() => { select.value = value; select.dispatchEvent(new Event('change', { bubbles: true })) })
}
function input(host: ParentNode, selector: string, value: string) {
  const element = host.querySelector<HTMLInputElement>(selector)!
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(element, value)
  act(() => element.dispatchEvent(new Event('input', { bubbles: true })))
}
function DraftDialogHost({ children, finalize, readOnly = false }: {
  children: React.ReactNode; finalize: (task: TaskSummary, input: SeedanceFinalize) => Promise<void>; readOnly?: boolean
}) {
  const [target, setTarget] = useState<{ task: TaskSummary; asset: Asset } | null>(null)
  return <CanvasSelectionContext.Provider value={{ selecting: false, selectedIds: [], readOnly }}>
    <SeedanceDraftContext.Provider value={{ submitting: false, finalize, open: (task, asset) => setTarget({ task, asset }) }}>
      {children}<SeedanceFinalizeDialog target={target} readOnly={readOnly} onClose={() => setTarget(null)} />
    </SeedanceDraftContext.Provider>
  </CanvasSelectionContext.Provider>
}

it.each(SEEDANCE_MODELS)('configures independent $name providers and requires EP only on official channels', async (model) => {
  const list = catalog(), api = new CanvasApi(), standard = model.id.startsWith('doubao')
  vi.spyOn(api, 'models').mockResolvedValue(list)
  const save = vi.spyOn(api, 'saveModel').mockResolvedValue(list)
  const host = mount(<ModelSettings api={api} />)
  await act(async () => {})
  act(() => button(host, '＋ 配置模型').click())
  choose(host, '配置模型', `video:${model.id}`)
  expect([...host.querySelector<HTMLSelectElement>('select[aria-label="配置供应商"]')!.options].map((option) => option.text))
    .toEqual(standard ? ['Model Link', 'ByteDance'] : ['BytePlus'])
  const official = list.find((item) => item.model_id === model.id && seedanceRequiresEndpoint(item))!
  choose(host, '配置供应商', official.api_base)
  input(host, 'input[aria-label="模型供应商 API Key"]', 'video-private-key')
  expect(button(host, '保存配置').disabled).toBe(true)
  input(host, '[aria-label="模型供应商 EP"]', ep)
  expect(button(host, '保存配置').disabled).toBe(false)
  await act(async () => button(host, '保存配置').click())
  expect(save).toHaveBeenCalledWith({ id: official.id, kind: 'video', name: model.name, model_id: model.id,
    api_base: official.api_base, protocol: 'seedance-video', endpoint_id: ep, api_key: 'video-private-key' })
  if (standard) {
    act(() => button(host, '＋ 配置模型').click())
    choose(host, '配置模型', `video:${model.id}`)
    choose(host, '配置供应商', 'https://api.modellink.online/seedance/api/v3')
    expect(host.querySelector('[aria-label="模型供应商 EP"]')).toBeNull()
    input(host, 'input[aria-label="模型供应商 API Key"]', 'link-private-key')
    await act(async () => button(host, '保存配置').click())
    expect(save.mock.calls.at(-1)![0]).not.toHaveProperty('endpoint_id')
  }
})

it('hides incomplete video channels and displays the model name without exposing EP', () => {
  const models = catalog().filter((model) => model.protocol === 'seedance-video').map((model, index) => ({
    ...model, has_api_key: index < 2, ...(index === 1 ? { endpoint_id: ep } : {}),
  }))
  expect(selectableModels(models).map((model) => model.id)).toEqual([models[0].id, models[1].id])
  const host = mount(<ModelPicker models={models} value={models[1].id} disabled={false} onChange={vi.fn()} />)
  expect(host.textContent).toContain('Doubao Seedance 2.0 · ByteDance')
  act(() => host.querySelector('button')!.click())
  expect(document.body.innerHTML).not.toContain(ep)
})

it('keeps 2.5 frame parameters adaptive with an audio toggle and leaves mode selection outside the parameter popup', () => {
  const model = catalog().find((item) => item.model_id === 'doubao-seedance-2-5-260628')!, changed = vi.fn()
  function Parameters() {
    const [params, setParams] = useState<GenerationParams>({ ...defaultParams(model), size: '1080p/adaptive', videoMode: 'frames' })
    return <GenerationParameters model={model} params={params} disabled={false} onChange={(next) => { setParams(next); changed(next) }} />
  }
  const host = mount(<Parameters />)
  act(() => host.querySelector('button')!.click())
  const dialog = document.querySelector('[role="dialog"]')!
  expect(dialog.textContent).not.toMatch(/生成模式|编辑视频|视频修改|延长视频/)
  expect(dialog.querySelector('[aria-label="生成类型"]')).not.toBeNull()
  expect([...dialog.querySelectorAll('.dc-ratio-options button')].map((option) => option.textContent)).toEqual(['自动'])
  act(() => dialog.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click())
  expect(changed.mock.calls.at(-1)![0].generateAudio).toBe(false)
})

it('defaults to final inside parameters, locks draft resolution, keeps ratio editable and restores final resolution', () => {
  const model = catalog().find((item) => item.model_id === 'doubao-seedance-2-5-260628')!
  const changed = vi.fn()
  function Parameters() {
    const [params, setParams] = useState<GenerationParams>({ ...defaultParams(model), size: '1080p/16:9' })
    return <GenerationParameters model={model} params={params} disabled={false} onChange={(next) => { setParams(next); changed(next) }} />
  }
  const host = mount(<Parameters />)
  act(() => host.querySelector('button')!.click())
  const dialog = document.querySelector('[role="dialog"]')!
  expect(button(dialog, '成片').getAttribute('aria-selected')).toBe('true')
  act(() => button(dialog, '样片').click())
  expect(button(dialog, '480p').disabled).toBe(true)
  expect(dialog.textContent).not.toContain('1080p')
  act(() => button(dialog, '1:1').click())
  expect(changed.mock.calls.at(-1)![0]).toMatchObject({ draft: true, size: '480p/1:1' })
  act(() => button(dialog, '成片').click())
  expect(changed.mock.calls.at(-1)![0]).toMatchObject({ size: '1080p/1:1' })
  expect(changed.mock.calls.at(-1)![0]).not.toHaveProperty('draft')
})

it('keeps the exact draft badge, hides expired finalization and shares the toolbar dialog with read-only guards', async () => {
  const id = crypto.randomUUID(), assetId = crypto.randomUUID(), now = Date.now(), finalize = vi.fn(async () => {})
  const asset: Asset = { id: assetId, kind: 'video', filename: '样片A.mp4', mime: 'video/mp4', bytes: 1, nodeId: id, taskId: id, createdAt: now }
  const task: TaskSummary = { id, nodeId: id, workspaceId: 'w', status: 'completed', createdAt: now, updatedAt: now, resultIds: [assetId],
    seedanceDraft: { createdAt: now, expiresAt: now + 7 * 86400000, finalResolutions: ['1080p'] } }
  const host = mount(<DraftDialogHost finalize={finalize}>
    <SeedanceDraftControls task={task} asset={asset} /><SeedanceFinalizeButton task={task} asset={asset} />
  </DraftDialogHost>)
  expect(host.querySelector('.dc-draft-badge')!.textContent).toContain('样片 · 7天后过期')
  act(() => button(host, '生成成片').click())
  const dialog = host.querySelector('dialog')!
  expect(dialog.textContent).toContain('成片单独计费')
  await act(async () => button(dialog, '生成成片').click())
  expect(finalize).toHaveBeenCalledWith(task, { taskId: id, assetId, resolution: '1080p' })
  const expiredTask = { ...task, seedanceDraft: { ...task.seedanceDraft!, expiresAt: now - 1 } }
  const expired = mount(<><SeedanceDraftControls task={expiredTask} asset={asset} /><SeedanceFinalizeButton task={expiredTask} asset={asset} /></>)
  expect(expired.textContent).toContain('已过期')
  expect(button(expired, '生成成片')).toBeUndefined()
  const readonly = mount(<DraftDialogHost finalize={finalize} readOnly>
    <SeedanceDraftControls task={task} asset={asset} /><SeedanceFinalizeButton task={task} asset={asset} />
  </DraftDialogHost>)
  expect(button(readonly, '生成成片').disabled).toBe(true)
  const final = mount(<SeedanceDraftControls task={{ ...task, seedanceDraft: undefined }} asset={asset} />)
  expect(final.querySelector('.dc-draft-badge')).toBeNull()
  const mismatch = mount(<SeedanceDraftControls task={task} asset={{ ...asset, id: crypto.randomUUID() }} />)
  expect(mismatch.querySelector('.dc-draft-badge')).toBeNull()
})

it('opens finalization for the right-clicked historical draft after closing the menu and keeps its exact source', async () => {
  const nodeId = crypto.randomUUID(), now = Date.now(), finalize = vi.fn(async () => {})
  const tasks: TaskSummary[] = [0, 1].map((index) => ({ id: crypto.randomUUID(), nodeId, workspaceId: 'w', status: 'completed',
    createdAt: now + index, updatedAt: now + index, resultIds: [crypto.randomUUID()],
    seedanceDraft: { createdAt: now, expiresAt: now + 86400000, finalResolutions: ['1080p'] } }))
  const assets: Asset[] = tasks.map((task, index) => ({ id: task.resultIds[0], nodeId, taskId: task.id, kind: 'video',
    filename: `样片${index ? 'B' : 'A'}.mp4`, mime: 'video/mp4', bytes: 1, createdAt: now }))
  const node: CanvasNode = { id: nodeId, kind: 'video-generation', title: '视频', position: { x: 0, y: 0 },
    modelId: null, params: null, prompt: '', assetId: null, selectedResultId: assets[1].id }
  function Menu() {
    const [open, setOpen] = useState(true)
    return open ? <NodeContextMenu menu={{ screen: { x: 1, y: 1 }, ids: [nodeId], target: { nodeId, assetId: assets[0].id } }}
      graph={{ ...emptyGraph(), nodes: [node] }} environment={{ assets, tasks, models: [], expandedGroups: { [nodeId]: true } }}
      bounds={() => new DOMRect(0, 0, 1000, 800)} copyIcon={null} copyShortcut={null} onCopy={vi.fn()}
      onClose={() => setOpen(false)} onDownload={vi.fn()} onOpen={vi.fn()} onRotate={vi.fn()} onExpand={vi.fn()} onResult={vi.fn()} /> : null
  }
  const host = mount(<DraftDialogHost finalize={finalize}><Menu /></DraftDialogHost>)
  expect(button(document.querySelector('[role="menu"]')!, '生成成片').querySelector('svg')).not.toBeNull()
  act(() => button(document.querySelector('[role="menu"]')!, '生成成片').click())
  expect(document.querySelector('[role="menu"]')).toBeNull()
  const dialog = host.querySelector('dialog')!
  expect(dialog.textContent).toContain('样片A.mp4')
  expect(dialog.textContent).not.toContain('样片B.mp4')
  await act(async () => button(dialog, '生成成片').click())
  expect(finalize).toHaveBeenCalledWith(tasks[0], { taskId: tasks[0].id, assetId: assets[0].id, resolution: '1080p' })
})

it.each(['single', 'history'] as const)('puts the selected %s video actions in the real resource-style toolbar portal outside the card', async (mode) => {
  const nodeId = crypto.randomUUID(), now = Date.now(), open = vi.fn()
  const node: CanvasNode = { id: nodeId, kind: 'video-generation', title: '视频', position: { x: 50, y: 100 },
    modelId: null, params: null, prompt: '', assetId: null, selectedResultId: null }
  const tasks: TaskSummary[] = [0, 1].map((index) => ({ id: crypto.randomUUID(), nodeId, workspaceId: 'w', status: 'completed',
    createdAt: now + index, updatedAt: now + index, resultIds: [crypto.randomUUID()],
    seedanceDraft: { createdAt: now, expiresAt: now + 86400000, finalResolutions: ['1080p'] } }))
  const assets: Asset[] = tasks.map((task, index) => ({ id: task.resultIds[0], nodeId, taskId: task.id, kind: 'video',
    filename: `样片${index}.mp4`, mime: 'video/mp4', bytes: 1, createdAt: now, width: 320, height: 180 }))
  const cards = generationHistory(nodeId, tasks, assets), api = new CanvasApi(), noop = () => {}
  function Renderer({ selected }: NodeProps) {
    const [inspection, setInspection] = useState<HistoryInspection>()
    const common = { node, selected: !!selected, api, workspace: 'w', expanded: mode === 'history', playing: false,
      onPlay: noop, onStop: noop, onRename: noop, onExpand: noop, onOpen: noop, onSize: noop }
    return mode === 'single' ? <GenerationNode {...common} asset={assets[0]} results={[assets[0]]} task={tasks[0]} onResult={noop} />
      : <HistoryNode {...common} cards={cards} connectedAssets={[]} inspection={inspection} onInspect={setInspection} />
  }
  const nodeTypes = { result: Renderer }
  function Flow() {
    const [nodes, , onNodesChange] = useNodesState([{ id: nodeId, type: 'result', position: node.position, data: {},
      width: 320, height: mode === 'single' ? 180 : 376, selected: false }])
    return <ReactFlow nodes={nodes} onNodesChange={onNodesChange} nodeTypes={nodeTypes} width={800} height={800}
      defaultViewport={{ x: -40, y: 30, zoom: 2 }} />
  }
  const host = mount(<SeedanceDraftContext.Provider value={{ submitting: false, finalize: async () => {}, open }}>
    <ReactFlowProvider><Flow /></ReactFlowProvider>
  </SeedanceDraftContext.Provider>)
  expect(host.querySelector('.react-flow__node-toolbar')).toBeNull()
  const media = host.querySelector(`[data-asset-id="${assets[0].id}"] .dc-generation-media`)!
  await act(async () => media.dispatchEvent(new MouseEvent('click', { bubbles: true })))
  const toolbar = host.querySelector<HTMLElement>('.react-flow__node-toolbar.dc-result-toolbar')!
  expect(toolbar).not.toBeNull()
  expect(toolbar.closest('.react-flow__node')).toBeNull()
  expect(toolbar.querySelector('.dc-resource-toolbar')).not.toBeNull()
  expect(toolbar.style.zIndex).toBe('var(--dc-node-overlay-layer)')
  expect(toolbar.style.transform).toContain('700px')
  expect(toolbar.style.transform).toContain(mode === 'single' ? '188px' : '580px')
  expect(host.querySelector('.dc-generation-cell button')).toBeNull()
  expect(host.querySelector('.dc-draft-badge')!.textContent).toContain('样片')
  const finalizeButton = button(toolbar, '生成成片')
  expect(finalizeButton.querySelector('svg')).not.toBeNull()
  act(() => finalizeButton.click())
  expect(open).toHaveBeenCalledWith(tasks[0], assets[0])
})

it('hides the finalization entry and closes an open dialog at the actual draft deadline without submitting', () => {
  vi.useFakeTimers()
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
  const now = Date.now(), id = crypto.randomUUID(), assetId = crypto.randomUUID(), finalize = vi.fn(async () => {})
  const asset: Asset = { id: assetId, nodeId: id, taskId: id, kind: 'video', filename: '即将过期.mp4', mime: 'video/mp4', bytes: 1, createdAt: now }
  const task: TaskSummary = { id, nodeId: id, workspaceId: 'w', status: 'completed', resultIds: [assetId], createdAt: now, updatedAt: now,
    seedanceDraft: { createdAt: now, expiresAt: now + 1000, finalResolutions: ['1080p'] } }
  const host = mount(<DraftDialogHost finalize={finalize}>
    <SeedanceDraftControls task={task} asset={asset} /><SeedanceFinalizeButton task={task} asset={asset} />
  </DraftDialogHost>)
  act(() => button(host, '生成成片').click())
  expect(host.querySelector('dialog')).not.toBeNull()
  act(() => vi.advanceTimersByTime(1000))
  expect(host.querySelector('dialog')).toBeNull()
  expect(button(host, '生成成片')).toBeUndefined()
  expect(host.querySelector('.dc-draft-badge')!.textContent).toContain('已过期')
  expect(finalize).not.toHaveBeenCalled()
})

it('places the mode select in the footer, defaults first/last by connection order, permits swaps, and rejects incompatible modes', () => {
  const model = { ...catalog().find((item) => item.model_id === 'doubao-seedance-2-5-260628')!, has_api_key: true }
  const assets: Asset[] = Array.from({ length: 2 }, () => ({ id: crypto.randomUUID(), kind: 'image', mime: 'image/png', filename: 'frame.png',
    bytes: 1000, createdAt: 1, nodeId: crypto.randomUUID(), taskId: null, width: 600, height: 600 }))
  const id = crypto.randomUUID(), api = new CanvasApi(), report = vi.fn()
  function Editor() {
    const [node, setNode] = useState<CanvasNode>({ id, kind: 'video-generation', title: '视频', position: { x: 0, y: 0 },
      modelId: model.id, prompt: '镜头平移', params: { ...defaultParams(model), size: '1080p/1:1', videoMode: 'reference' }, assetId: null, selectedResultId: null })
    const graph = { ...emptyGraph(), nodes: [node], edges: assets.map((asset) => ({ id: asset.id, assetId: asset.id, source: asset.nodeId!, target: id })) }
    return <FloatingEditor api={api} workspace="w" node={node} graph={graph} assets={assets} tasks={[]} models={[model]}
      ttsConfigured={false} ttsConfigurationError={false} uploading={false} submitting={false} patchNode={(_id, fields) => setNode((node) => ({ ...node, ...fields }))}
      edit={vi.fn()} report={report} generate={vi.fn()} onResult={vi.fn()} askImport={vi.fn()} taskAction={vi.fn()} onOpen={vi.fn()} />
  }
  const host = mount(<ReactFlowProvider><Editor /></ReactFlowProvider>)
  const generate = () => host.querySelector<HTMLButtonElement>('button[aria-label="生成"]')!
  expect(host.querySelector('.dc-editor-bottom select[aria-label="视频生成模式"]')).not.toBeNull()
  expect([...host.querySelector<HTMLSelectElement>('select[aria-label="视频生成模式"]')!.options].map((option) => option.value)).toEqual(['reference', 'frames'])
  choose(host, '视频生成模式', 'frames')
  expect(host.querySelector<HTMLSelectElement>('select[aria-label="图片 1 的帧用途"]')!.value).toBe('first')
  expect(host.querySelector<HTMLSelectElement>('select[aria-label="图片 2 的帧用途"]')!.value).toBe('last')
  expect(generate().disabled).toBe(false)
  expect(host.querySelectorAll('.dc-reference .dc-frame-role')).toHaveLength(2)
  expect(host.querySelector('.dc-params-trigger')?.textContent).toContain('自动比例 · 1080p')
  choose(host, '图片 2 的帧用途', 'first')
  expect(host.querySelector<HTMLSelectElement>('select[aria-label="图片 1 的帧用途"]')!.value).toBe('last')
  expect(generate().disabled).toBe(false)
  choose(host, '视频生成模式', 'frames')
  expect(generate().disabled).toBe(false)
  expect(host.querySelector<HTMLSelectElement>('select[aria-label="图片 2 的帧用途"]')!.value).toBe('first')
  choose(host, '图片 1 的帧用途', 'first')
  expect(host.querySelector<HTMLSelectElement>('select[aria-label="图片 2 的帧用途"]')!.value).toBe('last')
  expect(generate().disabled).toBe(false)
  expect(report).not.toHaveBeenCalled()
  choose(host, '视频生成模式', 'reference')
  expect(host.querySelector('.dc-frame-role')).toBeNull()
})

it('shows history as read-only, with audio/video icons and logical model identity', () => {
  const model = { ...BUILTIN_MODELS.find((model) => model.model_id === 'dreamina-seedance-2-5-260628')!, endpoint_id: ep }
  const assets: Asset[] = ['video', 'audio'].map((kind) => ({ id: crypto.randomUUID(), kind: kind as Asset['kind'], mime: `${kind}/mp4`,
    filename: kind, bytes: 1, nodeId: null, taskId: null, createdAt: 1 }))
  const host = mount(<ReactFlowProvider><GenerationSnapshotEditor api={new CanvasApi()} workspace="w" assets={assets}
    snapshot={{ model, prompt: '生成记录', params: { ...defaultParams(model), videoMode: 'reference' }, referenceIds: assets.map((asset) => asset.id) }}
    anchor={{ position: { x: 0, y: 0 }, size: { width: 320, height: 180 } }} /></ReactFlowProvider>)
  expect(host.querySelector('[aria-readonly="true"]')).not.toBeNull()
  expect(host.querySelectorAll('.dc-reference-placeholder')).toHaveLength(2)
  expect(host.querySelector('img[alt^="参考素材"]')).toBeNull(); expect(host.innerHTML).not.toContain(ep)
  expect(host.textContent).toContain('Dreamina Seedance 2.5')
})
