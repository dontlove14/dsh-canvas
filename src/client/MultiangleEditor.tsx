import { lazy, Suspense, useMemo, useState } from 'react'
import { useStore, useViewport } from '@xyflow/react'
import { defaultParams, validateGeneration, type Asset, type CanvasNode, type PublicModel } from '../shared/contracts'
import { CAMERA_PRESETS, DEFAULT_CAMERA, cameraPrompt, inheritedCameraSize, supportsCamera, type CameraGeneration, type CameraPose } from '../shared/multiangleCamera'
import type { TaskSummary } from '../shared/v2'
import type { CanvasApi } from './api'
import { GenerationParameters } from './GenerationParameters'
import { ModelPicker } from './ModelPicker'
import { UiButton, UiSelect } from './ui'
import { nodeEditorPosition } from './nodeOverlayLayout'
import { CameraIcon, type CameraAnchor } from './MultiangleControls'

const CameraPreview = lazy(() => import('./CameraPreview'))
export function MultiangleEditor({ node, asset, sourceTask, anchor, models, api, workspace, submitting, onClose, onSubmit }: {
  node: CanvasNode; asset: Asset; sourceTask?: Pick<TaskSummary, 'imageOutputSize'>; anchor: CameraAnchor
  models: readonly PublicModel[]; api: CanvasApi; workspace: string
  submitting: boolean; onClose: () => void; onSubmit: (input: CameraGeneration) => void
}) {
  const viewport = useViewport(), width = useStore((state) => state.width)
  const options = useMemo(() => models.filter(supportsCamera), [models])
  const sourceSize = sourceTask?.imageOutputSize
  const inherited = useMemo(() => new Map(sourceSize?.size
    ? options.map((model) => [model.id, inheritedCameraSize(sourceSize, model)] as const) : []), [sourceSize, options])
  const initial = (sourceTask
    ? options.find((model) => model.id === sourceSize?.model.id && inherited.get(model.id))
      ?? options.find((model) => inherited.get(model.id))
    : options.find((model) => model.id === node.modelId)) ?? options[0]
  const [chosenModelId, setChosenModelId] = useState<string>()
  const [uploadSize, setUploadSize] = useState<string>()
  const [count, setCount] = useState<number>()
  const [pose, setPose] = useState<CameraPose>(DEFAULT_CAMERA)
  const [preset, setPreset] = useState('custom')
  const model = chosenModelId ? options.find((item) => item.id === chosenModelId) : initial
  const defaults = model && defaultParams(model)
  const fixedSize = model && inherited.get(model.id)
  const params = defaults && { ...defaults, size: sourceTask ? fixedSize ?? '' : uploadSize ?? defaults.size, n: count ?? defaults.n }
  let reason = model ? '' : '请先配置支持参考图的生图模型'
  if (model && params) {
    if (sourceTask && !sourceSize?.size) reason = '无法读取原图的生成尺寸'
    else if (sourceTask && !fixedSize) reason = '当前模型不支持原图的宽高比和分辨率，请选择其他模型'
    else try { validateGeneration({ model, prompt: cameraPrompt(model, pose), params, referenceIds: [asset.id] }, [asset]) }
    catch (error) { reason = String((error as Error).message) }
  }
  const position = nodeEditorPosition(anchor.position, viewport, anchor.size)
  const cardWidth = Math.min(600, Math.max(260, (width || 632) - 32))
  const style = { ...position, width: cardWidth, left: position.left + 265 - cardWidth / 2 }
  const change = (next: CameraPose) => { setPose(next); setPreset('custom') }
  return <section className="dc-editor dc-camera-editor nodrag nopan nowheel" style={style}
    data-dc-canvas-wheel="true" role="dialog" aria-label="多角度编辑器"
    onKeyDown={(event) => { event.stopPropagation(); if (event.key === 'Escape') onClose() }}>
    <header><span><CameraIcon />多角度编辑器</span><UiButton title="关闭" aria-label="关闭多角度编辑器" onClick={onClose}>×</UiButton></header>
    <div className="dc-camera-presets" role="group" aria-label="相机预设">
      {CAMERA_PRESETS.map((item) => <UiButton key={item.id} disabled={submitting} aria-pressed={preset === item.id}
        onClick={() => { setPreset(item.id); if (item.id !== 'custom') setPose({ ...item.pose }) }}>{item.label}</UiButton>)}
    </div>
    <div className="dc-camera-body">
      <Suspense fallback={<div className="dc-camera-preview" />}><CameraPreview pose={pose} onChange={change} api={api} workspace={workspace} assetId={asset.id} disabled={submitting} /></Suspense>
      <div className="dc-camera-sliders">
        {([{ key: 'azimuth', label: '水平环绕', min: 0, max: 360, unit: '°' },
          { key: 'elevation', label: '垂直俯仰', min: -90, max: 90, unit: '°' },
          { key: 'distance', label: '景别缩放', min: 1, max: 10, unit: '' }] as const).map((item) =>
          <label key={item.key}><span>{item.label}<output>{item.key === 'distance'
            ? pose.distance <= 2 ? '特写' : pose.distance <= 4 ? '近景' : pose.distance <= 6 ? '中景' : pose.distance <= 8 ? '远景' : '全景'
            : `${pose[item.key]}${item.unit}`}</output></span>
            <input type="range" aria-label={item.label} min={item.min} max={item.max} step="1" value={pose[item.key]} disabled={submitting}
              onChange={(event) => change({ ...pose, [item.key]: Number(event.target.value) })} />
            <small>{item.key === 'distance' ? '特写' : item.key === 'azimuth' ? '原图方向' : '仰拍'}<span>{item.key === 'distance' ? '全景' : item.key === 'azimuth' ? '环绕一周' : '俯拍'}</span></small>
          </label>)}
      </div>
    </div>
    <div className="dc-camera-model"><ModelPicker models={options} value={model?.id ?? null} disabled={submitting}
      onChange={(next) => { setChosenModelId(next.id); setUploadSize(undefined); setCount(undefined) }} />
      {model && params && !sourceTask && <GenerationParameters model={model} params={params} disabled={submitting}
        sizeOnly onChange={(next) => setUploadSize(next.size)} />}
    </div>
    <footer><UiButton disabled={submitting} onClick={() => { setPose(DEFAULT_CAMERA); setPreset('custom') }}>↺ 重置</UiButton>
      <div>{model && params && <UiSelect label="生成数量" value={params.n} disabled={submitting} options={model.capabilities.counts.map((n) => ({ value: String(n), label: String(n) }))}
        onChange={(n) => setCount(Number(n))} />}
        <UiButton variant="primary" className="dc-generate-arrow" disabled={submitting || !!reason} title={reason || '生成新角度'} aria-label="生成新角度"
          onClick={() => { if (model && params && !reason && !submitting) onSubmit({ modelId: model.id, sourceAssetId: asset.id, pose, params, instruction: '' }) }}>
          {submitting ? <span className="dc-spinner" /> : <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M12 19V5m-6 6 6-6 6 6" /></svg>}
        </UiButton></div></footer>
    {reason && <p className="dc-camera-reason" role="status">{reason}</p>}
  </section>
}
