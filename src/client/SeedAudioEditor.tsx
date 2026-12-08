import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import type { Asset, CanvasEdge, CanvasNode } from '../shared/contracts'
import { TtsParamsSchema } from '../shared/contracts'
import { compileSeedAudio, defaultSeedAudioParams, fixedSeedAudioOutputParams, SEED_AUDIO_PURPOSES, SEED_AUDIO_LANGUAGES,
  type SeedAudioParams, type SeedVoiceRecord } from '../shared/seedAudio'
import { seedAudioVoiceOptions, type DoubaoVoiceEntry } from '../shared/doubaoVoiceCatalog'
import { assetToken } from '../shared/promptMentions'
import type { CanvasApi } from './api'
import { UiButton, UiCheckbox, UiInput, UiSelect, UiActionMenu } from './ui'
import { UiNumberCounter } from './UiNumberCounter'
import { TtsIcon } from './TtsIcon'
import { ParameterPopover } from './ParameterPopover'

export function SeedAudioEditor({ node, api, workspace, submitting, configured, configurationError, references, assets, disconnect, patchNode, generate, onError, onOpen, results }: {
  node: CanvasNode; api: CanvasApi; workspace: string; submitting: boolean; configured: boolean | null; configurationError?: string
  references: readonly CanvasEdge[]; assets: readonly Asset[]; disconnect?: (id: string) => void
  patchNode: (id: string, fields: Partial<CanvasNode>) => void; generate: (node: CanvasNode) => Promise<void>
  onError?: (error: unknown) => void; onOpen?: (asset: Asset) => void
  results?: ReactNode
}) {
  const params = TtsParamsSchema.parse(node.params), p = fixedSeedAudioOutputParams(params.seedAudio ?? defaultSeedAudioParams())
  const scriptId = useId()
  const [voices, setVoices] = useState<SeedVoiceRecord[]>([])
  const [voiceError, setVoiceError] = useState('')
  const [officialVoices, setOfficialVoices] = useState<DoubaoVoiceEntry[]>([])
  const [catalogError, setCatalogError] = useState('')
  const [catalogReady, setCatalogReady] = useState(false)
  const [busy, setBusy] = useState(false)
  const [revision, setRevision] = useState(0)
  const lifetime = useRef<AbortController>()
  const requests = useRef(new Map<string, string>())
  useEffect(() => {
    const controller = new AbortController(); lifetime.current = controller
    setVoices([]); setVoiceError('')
    setOfficialVoices([]); setCatalogError(''); setCatalogReady(false)
    void api.doubaoVoiceCatalog(controller.signal).then((value) => {
      if (!controller.signal.aborted) { setOfficialVoices(value.voices); setCatalogReady(true) }
    }).catch(() => { if (!controller.signal.aborted) setCatalogError('Doubao 音色列表读取失败，请重新打开面板') })
    void api.seedVoices(workspace, controller.signal).then((value) => { if (!controller.signal.aborted) setVoices(value.voices) })
      .catch(() => { if (!controller.signal.aborted) setVoiceError('音色记录读取失败，请重新打开面板') })
    return () => controller.abort()
  }, [api, workspace, node.id, revision])
  const officialOptions = seedAudioVoiceOptions(officialVoices)
  const patch = (fields: Partial<SeedAudioParams>) => patchNode(node.id, { params: { ...params, service: 'seed-audio', seedAudio: { ...p, ...fields } } })
  const inputAssets = references.flatMap((edge) => { const a = assets.find((a) => a.id === edge.assetId); return a ? [a] : [] })
  const audioAssets = inputAssets.filter((a) => a.kind === 'audio')
  const dub = p.purpose === 'dub', separate = p.purpose === 'separate', disabled = submitting || busy
  const videoPurpose = dub || p.purpose === 'video-sound'
  const action = SEED_AUDIO_PURPOSES.find((v) => v.value === p.purpose)!.action
  let reason = configurationError ?? (configured === null ? '正在读取 Doubao 配置…' : !configured ? '请在设置中配置 Doubao Seed Audio API Key' : '')
  if (!reason) try {
    if (inputAssets.length !== references.length) throw new Error('参考素材不可用')
    if (voiceError && p.characters.some((v) => v.voice.source === 'registered')) throw new Error(voiceError)
    compileSeedAudio(node.prompt, p, inputAssets, voices)
  } catch (e) { reason = e instanceof Error ? e.message : '请补齐音频输入' }
  const updateCharacter = (index: number, fields: Partial<SeedAudioParams['characters'][number]>) =>
    patch({ characters: p.characters.map((c, i) => i === index ? { ...c, ...fields } : c) })
  const chooseVoice = (index: number, source: string) => {
    if (source === 'description') updateCharacter(index, { voice: { source, description: '' } })
    if (source === 'speaker' && officialOptions[0]) updateCharacter(index, { voice: { source, speakerId: officialOptions[0].value } })
    if (source === 'audio' && audioAssets[0]) updateCharacter(index, { voice: { source, assetId: audioAssets[0].id } })
    const registered = voices.find((v) => v.status === 'active')
    if (source === 'registered' && registered) updateCharacter(index, { voice: { source, recordId: registered.id } })
  }
  const perform = async (run: (signal: AbortSignal) => Promise<void>) => {
    if (disabled || !lifetime.current || lifetime.current.signal.aborted) return
    setBusy(true)
    const signal = lifetime.current.signal
    try { await run(signal) } catch (e) { if (!signal.aborted) onError?.(e) } finally { if (!signal.aborted) setBusy(false) }
  }
  const register = (asset: Asset) => void perform(async (signal) => {
    const key = `${asset.id}:${asset.filename}`
    const requestId = requests.current.get(key) ?? crypto.randomUUID(); requests.current.set(key, requestId)
    const result = await api.registerSeedVoice(workspace, asset.id, asset.filename.replace(/\.[^.]+$/, ''), requestId, signal)
    if (signal.aborted) return
    setVoices((current) => [...current.filter((v) => v.id !== result.id), result])
    if (result.status !== 'active') onError?.(new Error(result.error ?? '音色注册尚未确认，请先核对原记录'))
  })
  const uploadSubtitle = (file: File) => void perform(async (signal) => {
    if (!/\.srt$/i.test(file.name) || file.size > 1_000_000) throw new Error('请选择1 MB以内的 SRT 字幕')
    const text = await file.text()
    if (signal.aborted) return
    const key = `srt:${text}`, requestId = requests.current.get(key) ?? crypto.randomUUID(); requests.current.set(key, requestId)
    const result = await api.uploadSeedSubtitle(workspace, text, requestId, signal)
    if (!signal.aborted) patch({ subtitleId: result.id })
  })
  return <div className="dc-seed-audio-editor">
    <label>用途<UiSelect label="音频用途" value={p.purpose} options={SEED_AUDIO_PURPOSES.filter((v) => videoPurpose ? v.value === p.purpose : !['video-sound', 'dub'].includes(v.value))} disabled={disabled || videoPurpose}
      onChange={(purpose) => { if (!videoPurpose && ['speech', 'drama', 'separate'].includes(purpose)) patch({ purpose: purpose as SeedAudioParams['purpose'] }) }} /></label>
    {!!reason && <p className="dc-muted dc-tts-configuration" role={configurationError ? 'alert' : 'status'}>{reason}</p>}
    {!dub && <div className="dc-audio-script">
      <div className="dc-audio-script-heading">
        <label htmlFor={scriptId}>{separate ? '分轨补充要求' : '台词与声音脚本'}</label>
        {!separate && <UiActionMenu label="插入脚本辅助" disabled={disabled} children="插入"
          items={[['台词', '角色：“台词”'], ['表演', '（轻声，停顿后继续）'], ['时间', '0–3秒：']].map(([label, text]) => ({ id: label, label, onSelect: () => patchNode(node.id, { prompt: `${node.prompt}${node.prompt ? '\n' : ''}${text}` }) }))} />}
      </div>
      <textarea id={scriptId} aria-label={separate ? '分轨补充要求' : '台词与声音脚本'} value={node.prompt} maxLength={10000} disabled={disabled} rows={4}
      placeholder={separate ? '补充需要保留或排除的声音' : p.purpose === 'speech' ? '填写实际要朗读的文字' : '按角色和时间写具体台词，例如：女主轻声说：“进来吧。”'}
      onChange={(e) => patchNode(node.id, { prompt: e.target.value })} />
    </div>}
    {!dub && !separate && !!inputAssets.length && <div className="dc-audio-row"><UiActionMenu label="插入素材引用" children="引用素材" disabled={disabled}
      items={inputAssets.map((a) => ({ id: a.id, label: a.filename, onSelect: () => patchNode(node.id, { prompt: `${node.prompt} ${assetToken(a.id)}` }) }))} /></div>}
    <div className="dc-tts-editor-bottom"><ParameterPopover label="音频参数" summary="参数设置" disabled={disabled} resetKey={`${node.id}:${p.purpose}`} className="dc-audio-params">
    <fieldset><legend>参考素材</legend>
    <div className="dc-tts-reference">
      {!references.length && <p className="dc-muted">{dub || p.purpose === 'video-sound' ? '将原视频连接到左侧输入端口。' : separate ? '将需要分轨的音频连接到左侧输入端口。' : '可直接描述声音，或连接参考音频、人物图片、视频。'}</p>}
      {references.map((edge) => {
        const asset = assets.find((a) => a.id === edge.assetId)
        return <div key={edge.id}><UiButton disabled={!asset || !onOpen} onClick={() => asset && onOpen?.(asset)}>{asset?.filename ?? '素材不可用'}</UiButton>
          <UiButton disabled={disabled || !disconnect} onClick={() => disconnect?.(edge.id)}>移除</UiButton></div>
      })}
    </div>
    </fieldset>
    {!dub && !separate && <>
      <fieldset className="dc-audio-characters"><legend>角色与声音</legend>
        {p.characters.map((character, index) => <div className="dc-audio-character" key={index}>
          <div className="dc-audio-row"><UiInput aria-label={`角色 ${index + 1} 名称`} value={character.name} maxLength={80} disabled={disabled}
            onChange={(e) => updateCharacter(index, { name: e.target.value })} />
            <UiButton aria-label={`移除角色 ${index + 1}`} disabled={disabled || p.characters.length === 1}
              onClick={() => patch({ characters: p.characters.filter((_, i) => i !== index) })}>移除</UiButton></div>
          <UiSelect label={`角色 ${index + 1} 声音来源`} value={character.voice.source} disabled={disabled}
            options={[{ value: 'description', label: '描述声音' }, { value: 'speaker', label: '官方音色', disabled: !catalogReady || !officialOptions.length }, { value: 'audio', label: '参考音频', disabled: !audioAssets.length }, { value: 'registered', label: '已保存音色', disabled: !voices.some((v) => v.status === 'active') }]}
            onChange={(source) => chooseVoice(index, source)} />
          {character.voice.source === 'description' && <textarea aria-label={`角色 ${index + 1} 声音描述`} value={character.voice.description} maxLength={2000} disabled={disabled}
            placeholder="例如：青年女性，中低音，轻微沙哑，语气克制" onChange={(e) => updateCharacter(index, { voice: { source: 'description', description: e.target.value } })} />}
          {character.voice.source === 'speaker' && <>
            <UiSelect label={`角色 ${index + 1} 官方音色`} value={character.voice.speakerId} disabled={disabled || !catalogReady}
              options={[...(!officialOptions.some((v) => character.voice.source === 'speaker' && v.value === character.voice.speakerId) ? [{ value: character.voice.speakerId, label: character.voice.speakerId ? `原音色 · ${character.voice.speakerId}` : '请选择音色', disabled: true }] : []), ...officialOptions]}
              onChange={(speakerId) => updateCharacter(index, { voice: { source: 'speaker', speakerId } })} />
          </>}
          {character.voice.source === 'audio' && <>
            <UiSelect label={`角色 ${index + 1} 参考音频`} value={character.voice.assetId} disabled={disabled} options={audioAssets.map((v) => ({ value: v.id, label: v.filename }))}
              placeholder="先连接参考音频" onChange={(assetId) => updateCharacter(index, { voice: { source: 'audio', assetId } })} />
            {audioAssets.some((a) => character.voice.source === 'audio' && a.id === character.voice.assetId) &&
              <UiButton disabled={disabled || !configured} onClick={() => { const a = audioAssets.find((a) => character.voice.source === 'audio' && a.id === character.voice.assetId); if (a) register(a) }}>保存此参考为音色</UiButton>}
          </>}
          {character.voice.source === 'registered' && <UiSelect label={`角色 ${index + 1} 已保存音色`} value={character.voice.recordId} disabled={disabled}
            options={voices.map((v) => ({ value: v.id, label: `${v.name}${v.status === 'active' ? '' : ` · ${{ processing: '处理中', failed: '失败', unknown: '待核对', expired: '已过期' }[v.status]}`}`, disabled: v.status !== 'active' }))}
            placeholder="暂无可用音色" onChange={(recordId) => updateCharacter(index, { voice: { source: 'registered', recordId } })} />}
        </div>)}
        {p.purpose !== 'speech' && <UiButton disabled={disabled || p.characters.length >= 20} onClick={() => patch({ characters: [...p.characters, { name: `角色${p.characters.length + 1}`, voice: { source: 'description', description: '' } }] })}>＋ 添加角色</UiButton>}
        {catalogError && <p role="alert">{catalogError}<UiButton disabled={disabled} onClick={() => setRevision((v) => v + 1)}>重新读取</UiButton></p>}
        {voiceError && <p role="alert">{voiceError}<UiButton disabled={disabled} onClick={() => setRevision((v) => v + 1)}>重新读取</UiButton></p>}
        {voices.filter((v) => v.status !== 'active').map((v) => <div className="dc-audio-row" key={v.id}><span>{v.name} · {v.error ?? v.status}</span>
          <UiButton disabled={disabled} onClick={() => void perform(async (signal) => { const next = await api.refreshSeedVoice(workspace, v.id, signal); if (!signal.aborted) setVoices((all) => all.map((r) => r.id === v.id ? next : r)) })}>核对原音色记录</UiButton></div>)}
      </fieldset>
      <label>表演要求<textarea aria-label="表演要求" value={p.performance} maxLength={3000} disabled={disabled} placeholder="语气、情绪、停顿与重音" onChange={(e) => patch({ performance: e.target.value })} /></label>
      <fieldset><legend>背景声音与时间</legend>
        <label>背景声音<textarea aria-label="背景声音" value={p.background} maxLength={3000} disabled={disabled}
          placeholder="留空只生成干净人声；可描述环境声、动作音效、配乐及进入时间" onChange={(e) => patch({ background: e.target.value })} /></label>
        <UiCheckbox label="指定目标时长" checked={p.targetSeconds !== undefined} disabled={disabled} onChange={(checked) => patch({ targetSeconds: checked ? 15 : undefined })} />
        {p.targetSeconds !== undefined && <UiNumberCounter label="目标时长（秒）" value={p.targetSeconds} min={1} max={360} step={1} disabled={disabled} onChange={(targetSeconds) => patch({ targetSeconds })} />}
      </fieldset>
    </>}
    {separate && <>
      <div className="dc-audio-row"><strong>目标音轨</strong><UiButton disabled={disabled} onClick={() => patch({ tracks: ['人声', '背景音乐', '音效'] })}>人声 / 配乐 / 音效</UiButton>
        <UiButton disabled={disabled} onClick={() => patch({ tracks: ['第一位说话人的声音，填写其原话以定位', '第二位说话人的声音，填写其原话以定位'] })}>按说话人</UiButton></div>
      {p.tracks.map((track, index) => <div className="dc-audio-row" key={index}><UiInput aria-label={`音轨 ${index + 1}`} value={track} disabled={disabled} maxLength={1000}
        placeholder="填写这条轨保留的声音和边界" onChange={(e) => patch({ tracks: p.tracks.map((v, i) => i === index ? e.target.value : v) })} />
        <UiButton aria-label={`移除音轨 ${index + 1}`} disabled={disabled || p.tracks.length <= 1} onClick={() => patch({ tracks: p.tracks.filter((_, i) => i !== index) })}>移除</UiButton></div>)}
      <UiButton disabled={disabled || p.tracks.length >= 6} onClick={() => patch({ tracks: [...p.tracks, ''] })}>＋ 添加音轨</UiButton>
    </>}
    {dub && <>
      <p className="dc-muted">使用原视频说话人的声音和情绪。源视频支持中文或英文。</p>
      <label>目标语言<UiSelect label="目标语言" value={p.targetLanguage} options={SEED_AUDIO_LANGUAGES.map(([value, label]) => ({ value, label }))}
        disabled={disabled} onChange={(targetLanguage) => patch({ targetLanguage })} /></label>
      <UiSelect label="翻配方式" value={p.dubbingMode} options={[{ value: 'translate', label: '自动翻译配音' }, { value: 'subtitle', label: '按目标语言字幕配音' }]} disabled={disabled}
        onChange={(dubbingMode) => patch({ dubbingMode: dubbingMode as SeedAudioParams['dubbingMode'] })} />
      {p.dubbingMode === 'subtitle' ? <label>目标语言 SRT 字幕<input type="file" aria-label="上传目标语言 SRT" accept=".srt" disabled={disabled}
        onChange={(e) => { const file = e.target.files?.[0]; if (file) uploadSubtitle(file); e.target.value = '' }} />
        {p.subtitleId && <span>目标字幕已保存<UiButton disabled={disabled} onClick={() => patch({ subtitleId: undefined })}>移除字幕</UiButton></span>}</label>
        : <details><summary>术语与热词（最多20项）</summary>
          {p.glossaries.map((v, index) => <div className="dc-audio-row" key={index}>
            <UiInput aria-label={`术语 ${index + 1} 原文`} value={v.source} maxLength={50} disabled={disabled} placeholder="原文" onChange={(e) => patch({ glossaries: p.glossaries.map((g, i) => i === index ? { ...g, source: e.target.value } : g) })} />
            <UiInput aria-label={`术语 ${index + 1} 译文`} value={v.target ?? ''} maxLength={50} disabled={disabled} placeholder="译文（可选）" onChange={(e) => patch({ glossaries: p.glossaries.map((g, i) => i === index ? { ...g, target: e.target.value } : g) })} />
            <UiButton disabled={disabled} onClick={() => patch({ glossaries: p.glossaries.filter((_, i) => i !== index) })}>移除</UiButton></div>)}
          <UiButton disabled={disabled || p.glossaries.length >= 20} onClick={() => patch({ glossaries: [...p.glossaries, { source: '术语', target: '' }] })}>＋ 添加术语</UiButton>
        </details>}
      <label>人声增强<UiSelect label="人声增强" value={p.enhancement} disabled={disabled} options={[{ value: 'off', label: '关闭' }, { value: 'low', label: '轻度' }, { value: 'medium', label: '中度' }, { value: 'high', label: '强' }]}
        onChange={(enhancement) => patch({ enhancement: enhancement as SeedAudioParams['enhancement'] })} /></label>
    </>}
    <fieldset><legend>输出设置</legend>
      {!dub && !separate && <div className="dc-tts-prosody">
        {([['speechRate', '语速', -50, 100], ['loudnessRate', '音量', -50, 100], ['pitchRate', '音调', -12, 12]] as const).map(([key, label, min, max]) =>
          <label key={key}>{label}<UiNumberCounter label={label} value={p[key]} step={1} min={min} max={max} disabled={disabled} onChange={(value) => patch({ [key]: value })} /></label>)}
      </div>}
      <div className="dc-audio-row"><span>音频格式</span><span>WAV</span></div>
      <label>采样率<UiSelect label="采样率" value={p.sampleRate} disabled={disabled} options={[8000, 16000, 24000, 32000, 44100, 48000].map((value) => ({ value: String(value), label: `${value / 1000} kHz` }))}
        onChange={(value) => patch({ sampleRate: Number(value) as SeedAudioParams['sampleRate'] })} /></label>
      {!separate && <UiCheckbox label="同时输出配音视频" checked={p.video} disabled={disabled || !inputAssets.some((a) => a.kind === 'video')} onChange={(video) => patch({ video })} />}
    </fieldset>
    {results}
    </ParameterPopover>{!dub && <span className="dc-muted">{[...node.prompt].length.toLocaleString()} / 10,000</span>}
      <UiButton variant="primary" className="dc-ui-generate" title={reason || action} aria-label={action} disabled={disabled || !!reason}
        onClick={() => { if (!disabled && !reason) void generate(node) }}><TtsIcon size={18} />{action}</UiButton></div>
  </div>
}
