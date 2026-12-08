import { TtsParamsSchema, validateTtsText, validateTtsReferences, type CanvasNode, type TtsParams, type Asset, type CanvasEdge } from '../shared/contracts'
import type { TaskSummary } from '../shared/v2'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { EmotionTextArea, type EmotionEditorHandle } from './EmotionTextArea'
import { UiNumberCounter } from './UiNumberCounter'
import { UiButton, UiSelect } from './ui'
import { TtsIcon } from './TtsIcon'
import { AUDIO_SERVICES, defaultSeedAudioParams } from '../shared/seedAudio'
import type { CanvasApi } from './api'
import { SeedAudioEditor } from './SeedAudioEditor'
import { SeedAudioResults } from './SeedAudioResults'
import { ParameterPopover } from './ParameterPopover'

export function TtsEditor({ node, task, submitting, configured, configurationError = false, references = [], assets = [], disconnect, patchNode, generate, onError, api, workspace, onResult, onOpen, onAddAsset }: {
  node: CanvasNode; task?: TaskSummary; submitting: boolean
  configured: boolean | null; configurationError?: boolean
  patchNode: (id: string, fields: Partial<CanvasNode>) => void; generate: (node: CanvasNode) => Promise<void>
  onError?: (error: unknown) => void
  references?: readonly CanvasEdge[]; assets?: readonly Asset[]; disconnect?: (id: string) => void
  api?: CanvasApi; workspace?: string; onResult?: (assetId: string) => void; onOpen?: (asset: Asset) => void; onAddAsset?: (asset: Asset) => void
}) {
  const [seedConfig, setSeedConfig] = useState<{ configured: boolean; error?: string }>()
  useEffect(() => {
    if (!api) return
    const controller = new AbortController()
    setSeedConfig(undefined)
    void api.seedAudioSettings(controller.signal).then((value) => { if (!controller.signal.aborted) setSeedConfig({ configured: value.configured }) })
      .catch(() => { if (!controller.signal.aborted) setSeedConfig({ configured: false, error: 'Doubao 配置读取失败，请重新打开面板' }) })
    return () => controller.abort()
  }, [api, workspace, node.id])
  const params = TtsParamsSchema.parse(node.params)
  const service = params.service ?? 'fish'
  const videoPurpose = service === 'seed-audio' && ['video-sound', 'dub'].includes(params.seedAudio?.purpose ?? '')
  const switchService = (next: string) => {
    if (next === service || submitting || videoPurpose) return
    const seed = next === 'seed-audio'
    patchNode(node.id, { prompt: seed ? params.seedDraft ?? '' : params.fishDraft ?? '',
      params: { ...params, service: seed ? 'seed-audio' : 'fish', ...(seed ? { fishDraft: node.prompt, seedAudio: params.seedAudio ?? defaultSeedAudioParams() } : { seedDraft: node.prompt }) } })
  }
  const results = api && workspace && task?.audioService === 'seed-audio' ? <SeedAudioResults api={api} workspace={workspace} task={task} assets={assets}
    selectedResultId={node.selectedResultId} onResult={onResult} onOpen={onOpen} onAddAsset={onAddAsset} /> : undefined
  return <>
    <label className="dc-audio-service">音频模型<UiSelect label="音频模型" value={service} options={AUDIO_SERVICES} onChange={switchService} disabled={submitting || videoPurpose} /></label>
    {service === 'seed-audio' && api && workspace
      ? <SeedAudioEditor node={node} api={api} workspace={workspace} submitting={submitting} configured={seedConfig?.configured ?? null}
        configurationError={seedConfig?.error} references={references} assets={assets} disconnect={disconnect} patchNode={patchNode} generate={generate} onError={onError} onOpen={onOpen} results={results} />
      : <FishEditor node={node} submitting={submitting} configured={configured} configurationError={configurationError}
        references={references} assets={assets} disconnect={disconnect} patchNode={patchNode} generate={generate} onError={onError} results={results} />}
  </>
}

function FishEditor({ node, submitting, configured, configurationError = false, references = [], assets = [], disconnect, patchNode, generate, onError, results }: {
  node: CanvasNode; submitting: boolean; configured: boolean | null; configurationError?: boolean
  references?: readonly CanvasEdge[]; assets?: readonly Asset[]; disconnect?: (id: string) => void
  patchNode: (id: string, fields: Partial<CanvasNode>) => void; generate: (node: CanvasNode) => Promise<void>; onError?: (error: unknown) => void
  results?: ReactNode
}) {
  const editor = useRef<EmotionEditorHandle>(null)
  const params = TtsParamsSchema.parse(node.params)
  const disabled = submitting
  const patch = (fields: Partial<TtsParams>) => patchNode(node.id, { params: { ...params, ...fields } })
  const configurationReason = configurationError ? 'FishTTS 配置读取失败，请刷新页面重试'
    : configured === null ? '正在读取 FishTTS 配置…'
      : !configured ? '请前往设置页面配置模型' : ''
  let reason = configurationReason
  if (!reason) try {
    validateTtsText(node.prompt)
    validateTtsReferences(params, references.map((edge) => {
      const asset = assets.find((asset) => asset.id === edge.assetId)
      if (!asset) throw new Error('参考音频不可用')
      return asset
    }))
  } catch (error) { reason = (error as Error).message }
  return <>
    <label className="dc-audio-service">用途<UiSelect label="音频用途" value="speech" options={[{ value: 'speech', label: '单人配音' }]} onChange={() => {}} disabled /></label>
    {configurationReason && <p className="dc-tts-configuration dc-muted" role={configurationError ? 'alert' : 'status'}>{configurationReason}</p>}
    <div className="dc-tts-reference">
      <label>参考音频原文<textarea aria-label="参考音频原文" value={params.reference_text ?? ''} maxLength={32000} disabled={disabled}
        placeholder="填写参考音频中实际说出的文字，用于复刻音色" onChange={(event) => patch({ reference_text: event.target.value })} /></label>
    </div>
    {!!params.reference_id?.trim() && <p className="dc-muted">当前 FishTTS 仅支持参考音频，旧音色 ID 已停用。</p>}
    <EmotionTextArea key={node.id} ref={editor} value={node.prompt} disabled={disabled} onError={onError} onChange={(prompt) => patchNode(node.id, { prompt })} />
    <div className="dc-tts-editor-bottom"><ParameterPopover label="音频参数" summary="参数设置" disabled={disabled} resetKey={node.id} className="dc-audio-params">
      <fieldset><legend>参考音频</legend>
        {!references.length && <p className="dc-muted">将一份参考音频连接到左侧输入端口，再填写音频原文和要朗读的新文字。</p>}
        {references.map((edge) => <div className="dc-audio-row" key={edge.id}><span>{assets.find((asset) => asset.id === edge.assetId)?.filename ?? '参考音频不可用'}</span>
          <UiButton aria-label="移除参考音频" disabled={disabled || !disconnect} onClick={() => disconnect?.(edge.id)}>移除</UiButton></div>)}
      </fieldset>
      <fieldset><legend>声音设置</legend><div className="dc-tts-prosody">
        <label>语速<UiNumberCounter label="语速" value={params.speed} step={0.1} precision={2} min={0.1} disabled={disabled} onChange={(speed) => patch({ speed })} /></label>
        <label>音量<UiNumberCounter label="音量" value={params.volume} step={1} precision={2} disabled={disabled} onChange={(volume) => patch({ volume })} /></label>
      </div></fieldset>
      {results}
    </ParameterPopover><span className="dc-muted">{node.prompt.length.toLocaleString()} / 32,000</span>
      <UiButton variant="primary" className="dc-ui-generate" disabled={!!reason || disabled} title={reason || '生成语音'} aria-label="生成语音"
        onClick={() => { if (configured !== true || configurationError || disabled || reason) return; try { editor.current?.flush(); void generate(node) } catch (error) { onError?.(error) } }}>{disabled ? <span className="dc-spinner" /> : <TtsIcon size={18} />}生成语音</UiButton>
    </div>
  </>
}
