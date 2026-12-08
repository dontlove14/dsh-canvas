import { useViewport, useStore } from '@xyflow/react'
import { isTtsSnapshot, isSeedAudioSnapshot, type AnyTaskSnapshot, type Asset } from '../shared/contracts'
import { providerFor, SEEDANCE_VIDEO_MODES, KLING_VIDEO_MODES, isMultimodalVideo } from '../shared/modelCatalog'
import { klingRole, klingRoleLabel, type KlingRole } from '../shared/kling'
import type { CanvasApi } from './api'
import { SignedImage } from './SignedMedia'
import { nodeEditorPosition, readonlyEditorBounds } from './nodeOverlayLayout'
import { MediaIcon } from './MediaIcon'
import { UiButton } from './ui'
import { SEED_AUDIO_PURPOSES } from '../shared/seedAudio'
import type { TaskSummary } from '../shared/v2'
import { SeedAudioResults } from './SeedAudioResults'

/** Immutable task inputs: no graph, upload, parameter or submission callbacks. */
export function GenerationSnapshotEditor({ api, workspace, snapshot, assets = [], error, anchor, restoring = false, readOnly = false, onOpen, task, onAddAsset }: {
  api: CanvasApi; workspace: string; snapshot?: AnyTaskSnapshot; error?: string; restoring?: boolean; readOnly?: boolean
  assets?: readonly Asset[]
  onOpen?: (asset: Asset) => void
  task?: TaskSummary; onAddAsset?: (asset: Asset) => void
  anchor: { position: { x: number; y: number }; size: { width: number; height: number } }
}) {
  const viewport = useViewport()
  const canvasWidth = useStore((state) => state.width)
  const canvasHeight = useStore((state) => state.height)
  const basePosition = nodeEditorPosition(anchor.position, viewport, anchor.size)
  const position = readOnly ? readonlyEditorBounds(basePosition, canvasWidth || 562, canvasHeight || 700) : basePosition
  const tts = snapshot && isTtsSnapshot(snapshot)
  return <div className={`dc-editor dc-generation-editor dc-snapshot-editor nodrag nopan nowheel ${tts ? 'dc-tts-editor' : ''}`}
    data-dc-canvas-wheel="true" style={position}
    onKeyDown={(event) => { if (event.key !== 'Meta' && event.key !== 'Control') event.stopPropagation() }}
    role="region" aria-label={restoring ? '恢复最后一次提交' : '生成记录（只读）'}>
    <div className="dc-snapshot-heading"><strong>{restoring ? '最后一次提交' : '生成记录'}</strong>
      {!restoring && <small className="dc-muted">{readOnly ? '只读 · 本次任务的提交输入' : '只读 · 收起堆叠后可编辑并生成'}</small>}</div>
    {error ? <p role="alert">{error}</p> : !snapshot ? <p role="status">正在读取生成记录…</p> : <>
      {'seedanceDraftSource' in snapshot && snapshot.seedanceDraftSource && <p>
        基于原样片生成
        <UiButton disabled={!onOpen || !assets.some((asset) => asset.id === snapshot.seedanceDraftSource!.assetId)}
          onClick={() => { const asset = assets.find((asset) => asset.id === snapshot.seedanceDraftSource!.assetId); if (asset) onOpen?.(asset) }}>查看来源样片</UiButton>
      </p>}
      {!!snapshot.referenceIds.length && <div className="dc-reference-row">
        {snapshot.referenceIds.map((id, index) => <button className="dc-reference" key={id}
          aria-label={`查看引用 ${index + 1}`} disabled={!onOpen || !assets.some((asset) => asset.id === id)}
          onClick={() => { const asset = assets.find((asset) => asset.id === id); if (asset) onOpen?.(asset) }}>
          {assets.find((asset) => asset.id === id)?.kind && assets.find((asset) => asset.id === id)!.kind !== 'image'
            ? <span className="dc-reference-placeholder"><MediaIcon kind={assets.find((asset) => asset.id === id)!.kind} size={28} /></span>
            : <SignedImage api={api} canvas={workspace} assetId={id} alt={`参考素材 ${index + 1}`} />}
          <small className={isMultimodalVideo(snapshot.model) && !isTtsSnapshot(snapshot) && snapshot.params.videoMode === 'frames' ? 'dc-frame-label' : ''}>{
            isMultimodalVideo(snapshot.model) && !isTtsSnapshot(snapshot) && snapshot.params.videoMode === 'frames'
              ? snapshot.params.firstFrameId === id ? '首帧' : '尾帧'
              : snapshot.model.protocol === 'kling-video' && !isTtsSnapshot(snapshot) && assets.find((asset) => asset.id === id)
                ? klingRoleLabel(klingRole(snapshot.params, assets.find((asset) => asset.id === id)!)) : index + 1}</small>
        </button>)}
      </div>}
      <div className="dc-snapshot-prompt" data-dc-text-selectable="true" role="textbox" aria-label={tts ? '文字内容' : '提示词'} aria-readonly="true" contentEditable={false} tabIndex={0}>{snapshot.prompt}</div>
      <div className="dc-snapshot-model"><strong>{snapshot.model.name}</strong><small>{providerFor(snapshot.model)?.label ?? snapshot.model.model_id}</small></div>
      <dl className="dc-snapshot-params">
        {Object.entries(snapshot.params).filter(([key]) => !['type', 'draftFinalResolution', 'fishDraft', 'seedDraft', 'seedAudio', 'service'].includes(key) &&
          (!isSeedAudioSnapshot(snapshot) || !['speed', 'volume', 'reference_id', 'reference_text'].includes(key))).map(([key, value]) => <div key={key}>
          <dt>{{ size: '尺寸', n: '生成数量', seconds: '时长（秒）', background: '背景', quality: '画质',
            videoMode: '生成模式', firstFrameId: '首帧', lastFrameId: '尾帧', generateAudio: '同步音频', draft: '生成类型',
            klingReferenceRoles: '素材用途', audio: '音频', reference_id: '音色 ID', reference_text: '参考音频原文', speed: '语速', volume: '音量' }[key] ?? key}</dt><dd data-dc-text-selectable="true">{
              key === 'draft' ? value ? '样片' : '成片'
                : key === 'videoMode' ? (snapshot.model.protocol === 'kling-video' ? KLING_VIDEO_MODES : SEEDANCE_VIDEO_MODES).find((mode) => mode.value === value)?.label ?? String(value)
                : key === 'klingReferenceRoles' ? Object.entries(value as Record<string, KlingRole>).map(([id, role]) =>
                  `素材 ${snapshot.referenceIds.indexOf(id) + 1}：${klingRoleLabel(role)}`).join('；')
                : key === 'firstFrameId' || key === 'lastFrameId' ? `图片 ${snapshot.referenceIds.indexOf(String(value)) + 1}`
                  : typeof value === 'boolean' ? value ? '开启' : '关闭' : String(value)}</dd>
        </div>)}
      </dl>
      {isSeedAudioSnapshot(snapshot) && <><p>用途：{SEED_AUDIO_PURPOSES.find((v) => v.value === snapshot.params.seedAudio.purpose)?.label}</p>
        <dl className="dc-snapshot-params">{Object.entries(snapshot.params.seedAudio).filter(([key]) => !['characters', 'subtitleId', 'glossaries'].includes(key)).map(([key, value]) =>
          <div key={key}><dt>{{ performance: '表演', background: '背景声音', targetSeconds: '目标秒数', tracks: '目标音轨', speechRate: '语速', loudnessRate: '音量', pitchRate: '音调',
            format: '格式', sampleRate: '采样率', video: '配音视频', subtitles: '生成字幕', sourceSubtitles: '原文字幕', targetLanguage: '目标语言', dubbingMode: '翻配方式', enhancement: '人声增强', purpose: '用途' }[key] ?? key}</dt>
            <dd data-dc-text-selectable="true">{Array.isArray(value) ? value.join('；') : typeof value === 'boolean' ? value ? '开启' : '关闭' : String(value)}</dd></div>)}</dl>
        {!['separate', 'dub'].includes(snapshot.params.seedAudio.purpose) && snapshot.params.seedAudio.characters.map((c) =>
          <p key={c.name}>{c.name}：{c.voice.source === 'description' ? c.voice.description || '自然清晰的声音' : c.voice.source === 'speaker' ? `官方音色 ${c.voice.speakerId}` : c.voice.source === 'audio' ? `参考音频 ${snapshot.referenceIds.indexOf(c.voice.assetId) + 1}` : '已保存音色'}</p>)}
        {task && <SeedAudioResults api={api} workspace={workspace} task={task} assets={assets} onOpen={onOpen} onAddAsset={onAddAsset} />}
      </>}
    </>}
  </div>
}
