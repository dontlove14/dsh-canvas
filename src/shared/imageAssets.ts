import { z } from 'zod'
import type { PublicModel } from './contracts'

/** Creative intent lives in Agent contracts, never in saved CanvasGraph/media. */
export const ImagePurposeSchema = z.enum(['character-multiview', 'prop-multiview', 'scene-panorama', 'scene-detail', 'other'])
export const ImagePurposesSchema = z.array(ImagePurposeSchema).min(1).max(5)
export type ImagePurpose = z.infer<typeof ImagePurposeSchema>
export const imageAspectRatio = (purpose: ImagePurpose) =>
  purpose === 'scene-panorama' ? '21:9' : ['character-multiview', 'prop-multiview'].includes(purpose) ? '16:9' : null

/** Use named presets, including protocol-specific rounded pixels; unknown support is not support. */
export function imageSizes(model: Pick<PublicModel, 'kind' | 'capabilities'>, ratio: string) {
  if (model.kind !== 'image') return []
  const { sizes, sizePresets } = model.capabilities
  return sizes.filter((size) => {
    if (sizePresets?.length) return sizePresets.some((preset) => preset.size === size && preset.ratio === ratio)
    const match = /^(\d+)x(\d+)$/.exec(size), parts = ratio.split(':').map(Number)
    return !!match && Number(match[1]) * parts[1] === Number(match[2]) * parts[0]
  })
}
export function imageModelSupports(model: Pick<PublicModel, 'kind' | 'capabilities'>, purposes: readonly ImagePurpose[] = []) {
  return purposes.every((purpose) => {
    const ratio = imageAspectRatio(purpose)
    return model.kind === 'image' && (!ratio || imageSizes(model, ratio).length > 0)
  })
}
export function imageRequirements(purposes: readonly ImagePurpose[]) {
  return [...new Set(purposes)].map((purpose) => ({ purpose, aspectRatio: imageAspectRatio(purpose) }))
}
