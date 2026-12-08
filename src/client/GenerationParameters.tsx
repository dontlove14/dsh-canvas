import { useId } from 'react'
import type { GenerationParams, PublicModel } from '../shared/contracts'
import { chooseResolution, paramsSummary, ratioChoices, sizeChoices } from './generationParams'
import { UiButton, UiSlider, UiCheckbox, UiSegments } from './ui'
import { ParameterPopover } from './ParameterPopover'
import { videoSizeAllowed } from '../shared/video'
import { setSeedanceDraft, supportsSeedanceDraft } from '../shared/seedanceDraft'

export function GenerationParameters({ model, params, disabled, onChange, sizeOnly = false }: {
  model: PublicModel; params: GenerationParams; disabled: boolean; onChange: (params: GenerationParams) => void; sizeOnly?: boolean
}) {
  const id = useId()
  const choices = sizeChoices(model).filter((choice) => videoSizeAllowed(model, params, choice.ratio)
    && (!params.draft || choice.resolution === '480p'))
  const current = choices.find((choice) => choice.size === params.size)
  const summary = sizeOnly ? [current?.ratio ?? params.size, current?.resolution].filter(Boolean).join(' · ') : paramsSummary(model, params)
  return <ParameterPopover label="生成参数" summary={summary} disabled={disabled} resetKey={model.id}
    icon={<span className="dc-ratio-mini" aria-hidden="true" />}>
      {!sizeOnly && supportsSeedanceDraft(model) && <fieldset><legend>生成类型</legend>
        <UiSegments id={`${id}-draft`} label="生成类型" value={params.draft ? 'draft' : 'final'} disabled={disabled}
          options={[{ value: 'final', label: '成片' }, { value: 'draft', label: '样片' }]}
          onChange={(value) => onChange(setSeedanceDraft(params, value === 'draft'))} />
      </fieldset>}
      <fieldset><legend>分辨率{params.draft && ' · 样片固定480p'}</legend><div className="dc-param-options">
        {[...new Set(choices.map((choice) => choice.resolution))].map((resolution) => <UiButton key={resolution} aria-pressed={current?.resolution === resolution}
          disabled={disabled || !!params.draft}
          onClick={() => onChange({ ...params, size: chooseResolution(choices, params.size, resolution) })}>{resolution}</UiButton>)}
      </div></fieldset>
      <fieldset><legend>比例</legend><div className="dc-ratio-options">
        {ratioChoices(choices, current?.resolution).map((choice) =>
          <UiButton key={choice.ratio} aria-pressed={params.size === choice.size} title={choice.size} disabled={disabled} onClick={() => onChange({ ...params, size: choice.size })}>
            <span className="dc-ratio-shape" style={{ width: Math.max(7, Math.round(18 * Math.min(1, choice.width / choice.height))), height: Math.max(7, Math.round(18 * Math.min(1, choice.height / choice.width))) }} />
            {choice.ratio === 'adaptive' ? '自动' : choice.ratio}
          </UiButton>)}
      </div></fieldset>
      {!sizeOnly && model.capabilities.backgrounds && <fieldset><legend>背景</legend><div className="dc-param-options">
        {model.capabilities.backgrounds.map((option) => <UiButton key={option.value} aria-pressed={(params.background ?? 'auto') === option.value}
          onClick={() => onChange({ ...params, background: option.value as GenerationParams['background'] })}>{option.label}</UiButton>)}
      </div></fieldset>}
      {!sizeOnly && model.capabilities.qualities && <fieldset><legend>画质</legend><div className="dc-param-options">
        {model.capabilities.qualities.map((option) => <UiButton key={option.value} aria-pressed={(params.quality ?? 'auto') === option.value}
          onClick={() => onChange({ ...params, quality: option.value as GenerationParams['quality'] })}>{option.label}</UiButton>)}
      </div></fieldset>}
      {!sizeOnly && <fieldset><legend>生成数量</legend>
        <UiSlider label="生成数量" value={params.n} values={model.capabilities.counts} showStops showLabels disabled={disabled}
          formatValue={(count) => `${count}${model.kind === 'image' ? '张' : '条'}`} onChange={(n) => onChange({ ...params, n })} />
      </fieldset>}
      {!sizeOnly && (model.capabilities.secondsRange || !!model.capabilities.seconds.length) && <fieldset><legend>时长</legend>
        <UiSlider label="视频时长" value={params.seconds ?? model.capabilities.secondsRange?.min ?? model.capabilities.seconds[0]}
          {...model.capabilities.secondsRange} values={model.capabilities.secondsRange ? undefined : model.capabilities.seconds}
          showStops={!model.capabilities.secondsRange} showLabels={!model.capabilities.secondsRange} disabled={disabled}
          formatValue={(seconds) => `${seconds}秒`} onChange={(seconds) => onChange({ ...params, seconds })} />
      </fieldset>}
      {!sizeOnly && model.capabilities.supportsAudioToggle && <fieldset><legend>音频</legend>
        <UiCheckbox label="生成同步音频" checked={params.generateAudio ?? true} disabled={disabled}
          onChange={(generateAudio) => onChange({ ...params, generateAudio })} />
      </fieldset>}
  </ParameterPopover>
}
