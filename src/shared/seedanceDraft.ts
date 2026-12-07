import type { GenerationParams } from './contracts'
import { providerFor } from './modelCatalog'

type VideoModel = { protocol: string; model_id: string; api_base: string }
const DAY = 86400000
const BYTEPLUS_EXTENDED_DRAFTS = Date.parse('2026-10-28T10:00:00+08:00')

export function supportsSeedanceDraft(model: Pick<VideoModel, 'protocol' | 'model_id'>): boolean {
  return model.protocol === 'seedance-video' && /^(doubao|dreamina)-seedance-2-5-260628$/.test(model.model_id)
}

export function seedanceFinalResolutions(model: VideoModel): readonly string[] {
  return supportsSeedanceDraft(model) ? providerFor(model)?.id === 'byteplus' ? ['1080p', '4k'] : ['1080p'] : []
}

export function seedanceDraftExpiresAt(model: VideoModel, createdAt: number): number {
  return createdAt + (providerFor(model)?.id === 'byteplus' && createdAt >= BYTEPLUS_EXTENDED_DRAFTS ? 14 : 7) * DAY
}

/** Remember the final resolution while the draft's wire resolution stays fixed at 480p. */
export function setSeedanceDraft(params: GenerationParams, draft: boolean): GenerationParams {
  if (!!params.draft === draft) return params
  const [resolution, ratio] = params.size.split('/')
  const { draft: _draft, draftFinalResolution, ...rest } = params
  return draft ? { ...rest, draft: true, draftFinalResolution: resolution, size: `480p/${ratio}` }
    : { ...rest, size: `${draftFinalResolution ?? '720p'}/${ratio}` }
}

export function draftExpiryLabel(expiresAt: number | undefined, now: number): string {
  if (expiresAt === undefined) return '有效期确认中'
  if (expiresAt <= now) return '已过期'
  const minutes = Math.ceil((expiresAt - now) / 60000)
  const days = Math.floor(minutes / 1440), hours = Math.floor(minutes % 1440 / 60)
  return days ? `${days}天${hours ? `${hours}小时` : ''}后过期`
    : hours ? `${hours}小时${minutes % 60 ? `${minutes % 60}分钟` : ''}后过期` : `${minutes}分钟后过期`
}
