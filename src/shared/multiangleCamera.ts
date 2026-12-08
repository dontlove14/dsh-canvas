import { z } from 'zod'
import { IdSchema, ModelRecordSchema, capabilitiesFor, type Asset, type ModelRecord, type Task } from './contracts'

export const CameraPoseSchema = z.object({
  azimuth: z.number().finite().min(0).max(360),
  elevation: z.number().finite().min(-90).max(90),
  distance: z.number().finite().min(1).max(10),
  lens: z.enum(['standard', 'fisheye']),
}).strict()
export type CameraPose = z.infer<typeof CameraPoseSchema>
export const DEFAULT_CAMERA: CameraPose = { azimuth: 0, elevation: 0, distance: 5, lens: 'standard' }
export const CAMERA_PRESETS = [
  { id: 'custom', label: '自定义', pose: DEFAULT_CAMERA },
  { id: 'fisheye', label: '鱼眼视角', pose: { ...DEFAULT_CAMERA, lens: 'fisheye' as const } },
  { id: 'low-oblique', label: '低斜视角', pose: { ...DEFAULT_CAMERA, azimuth: 45, elevation: -30 } },
  { id: 'front-high', label: '正面俯拍', pose: { ...DEFAULT_CAMERA, elevation: 60 } },
  { id: 'front-low', label: '正面仰拍', pose: { ...DEFAULT_CAMERA, elevation: -30 } },
  { id: 'wide-high', label: '全景俯拍', pose: { ...DEFAULT_CAMERA, elevation: 60, distance: 10 } },
  { id: 'back', label: '背面视角', pose: { ...DEFAULT_CAMERA, azimuth: 180 } },
] as const
export const CameraGenerationSchema = z.object({
  sourceAssetId: IdSchema,
  modelId: IdSchema,
  pose: CameraPoseSchema,
  params: z.object({
    size: z.string().min(1).max(32), n: z.number().int().min(1).max(10),
    background: z.enum(['auto', 'transparent', 'opaque']).optional(),
    quality: z.enum(['auto', 'low', 'medium', 'high', 'xhigh', 'max']).optional(),
  }).strict(),
  instruction: z.string().trim().max(4000).default(''),
}).strict()
export type CameraGeneration = z.infer<typeof CameraGenerationSchema>

export const CameraImageSizeSchema = z.object({
  size: z.string().max(32),
  model: ModelRecordSchema.pick({ id: true, protocol: true, model_id: true }),
}).strict()
export type CameraImageSize = z.infer<typeof CameraImageSizeSchema>

export function cameraSourceTask<T extends Pick<Task, 'id' | 'resultIds'>>(asset: Pick<Asset, 'id' | 'taskId'>, tasks: readonly T[]): T | undefined {
  return asset.taskId ? tasks.find((task) => task.id === asset.taskId && task.resultIds.includes(asset.id)) : undefined
}

export function cameraImageSize(task: Pick<Task, 'snapshot'>): CameraImageSize | undefined {
  const { model, params } = task.snapshot
  if (model.kind !== 'image' || !('size' in params)) return undefined
  return { size: params.size, model: { id: model.id, protocol: model.protocol, model_id: model.model_id } }
}

/** Keep the saved size, or translate its ratio and resolution tier to the new model's preset. */
export function inheritedCameraSize(source: CameraImageSize, target: CameraImageSize['model']): string | undefined {
  const available = capabilitiesFor(target)
  const originalPreset = capabilitiesFor(source.model).sizePresets?.find((preset) => preset.size === source.size)
  if (available.sizes.includes(source.size) && (!originalPreset || !available.sizePresets
    || available.sizePresets.some((preset) => preset.size === source.size && preset.ratio === originalPreset.ratio && preset.resolution === originalPreset.resolution)))
    return source.size
  if (!originalPreset) return undefined
  return available.sizePresets?.find((preset) => preset.ratio === originalPreset.ratio && preset.resolution === originalPreset.resolution)?.size
}

export function supportsCamera(model: Pick<ModelRecord, 'kind' | 'protocol' | 'model_id'>): boolean {
  const caps = capabilitiesFor(model)
  return model.kind === 'image' && caps.maxReferences >= 1 && caps.referenceKinds.includes('image')
    && ['openai-image', 'gemini-image', 'seedream-image'].includes(model.protocol)
}

/** Angles describe a requested viewpoint relative to the input, not reconstructed geometry. */
export function cameraPrompt(model: Pick<ModelRecord, 'protocol'>, pose: CameraPose, instruction = ''): string {
  const azimuth = pose.azimuth === 360 ? 0 : pose.azimuth
  const horizontal = azimuth === 0 ? '保留原图观察方向'
    : azimuth === 180 ? '绕到原观察方向的对侧，从背面观察'
      : `从原图观察方向出发，向主体右侧环绕约 ${azimuth}°（沿俯视图顺时针方向）`
  const vertical = pose.elevation === 0 ? '平视主体'
    : pose.elevation > 0 ? `相机位于主体上方，向下俯拍约 ${pose.elevation}°`
      : `相机位于主体下方，向上仰拍约 ${Math.abs(pose.elevation)}°`
  const framing = pose.distance <= 2 ? '近距离特写，突出主体细节'
    : pose.distance <= 4 ? '近景，主体占据画面大部分'
      : pose.distance <= 6 ? '中景，完整呈现主要主体'
        : pose.distance <= 8 ? '远景，保留主体及周围环境' : '全景，展示主体与更广的环境关系'
  const change = `${horizontal}；${vertical}；${framing}。${pose.lens === 'fisheye'
    ? '采用鱼眼广角镜头，允许明显的边缘弯曲与透视夸张。'
    : '采用自然摄影透视，避免鱼眼畸变。'}`
  const keep = '以唯一参考图为同一主体与场景的依据。保持人物身份、服装、物品造型、材质、颜色、场景布局及原有风格；主体和场景中的物体不移动、不旋转，只改变相机机位与取景。允许视角变化引起自然遮挡、透视、光影和可见面的变化。'
  const unseen = '原图未展示的区域只做与已知结构相容的合理延续，不凭空增加人物、物品或文字；输出一张完整的新视角图片，不输出多视图拼板、线框、相机或角度标注。'
  const parts = model.protocol === 'gemini-image' ? [
    '请基于所附原图拍摄同一个主体和同一场景的新镜头。', keep, `摄影与构图：${change}`, unseen,
  ] : model.protocol === 'seedream-image' ? [
    '参考图编辑：改变相机观察角度。', `机位与景别：${change}`, `一致性要求：${keep}`, unseen,
  ] : ['对所附原图进行视角编辑。', `保持项：${keep}`, `唯一变化：${change}`, unseen]
  if (instruction.trim()) parts.push(`补充要求：${instruction.trim()}`)
  return parts.join('\n\n')
}
