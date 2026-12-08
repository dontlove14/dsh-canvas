import { describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { CameraGenerationSchema, CameraPoseSchema, DEFAULT_CAMERA, cameraPrompt, inheritedCameraSize, supportsCamera } from '../src/shared/multiangleCamera'
import { capabilitiesFor, type ModelRecord } from '../src/shared/contracts'
import { BUILTIN_MODELS } from '../src/shared/modelCatalog'

describe('multiangle camera prompt and input', () => {
  it('supports every current real image model through its own reference-image protocol', () => {
    const images = BUILTIN_MODELS.filter((model) => model.kind === 'image')
    expect(new Set(images.map((model) => model.model_id)).size).toBe(10)
    for (const model of images) {
      expect(supportsCamera(model)).toBe(true)
      expect(capabilitiesFor(model).referenceKinds).toContain('image')
    }
    expect(supportsCamera({ kind: 'image', protocol: 'openai-dalle-3', model_id: 'dall-e-3' })).toBe(false)
    expect(supportsCamera({ kind: 'video', protocol: 'seedance-video', model_id: 'doubao-seedance-2-5' })).toBe(false)
  })
  it('keeps the saved output preset or translates both its resolution and ratio across model families', () => {
    const gpt = BUILTIN_MODELS.find((model) => model.model_id === 'gpt-image-2.5-flare')!
    const banana = BUILTIN_MODELS.find((model) => model.model_id === 'gemini-3.1-flash-image')!
    const lite = BUILTIN_MODELS.find((model) => model.model_id === 'gemini-3.1-flash-lite-image')!
    const original = { size: '2048x1152', model: gpt }
    expect(inheritedCameraSize(original, gpt)).toBe(original.size)
    expect(inheritedCameraSize(original, banana)).toBe('2752x1536')
    expect(inheritedCameraSize(original, lite)).toBeUndefined()
    expect(inheritedCameraSize({ size: '', model: gpt }, gpt)).toBeUndefined()
  })
  it('uses model-family editing instructions, relative viewpoints, and unchanged scene identity', () => {
    const pose = { ...DEFAULT_CAMERA, azimuth: 45, elevation: -30, distance: 2 }
    const texts = ['openai-image', 'gemini-image', 'seedream-image'].map((protocol) => cameraPrompt({ protocol: protocol as ModelRecord['protocol'] }, pose, '保留红色外套'))
    expect(new Set(texts).size).toBe(3)
    for (const text of texts) {
      expect(text).toContain('向主体右侧环绕约 45°')
      expect(text).toContain('向上仰拍约 30°')
      expect(text).toContain('近距离特写')
      expect(text).toContain('不移动、不旋转')
      expect(text).toContain('自然遮挡')
      expect(text).toContain('保留红色外套')
      expect(text).not.toContain('<sks>')
    }
  })
  it('handles a full orbit, back view, bird view and fisheye without claiming a recovered hidden view', () => {
    const model = { protocol: 'gemini-image' as const }
    expect(cameraPrompt(model, { ...DEFAULT_CAMERA, azimuth: 360 })).toContain('保留原图观察方向')
    const back = cameraPrompt(model, { ...DEFAULT_CAMERA, azimuth: 180, elevation: 90, distance: 10, lens: 'fisheye' })
    expect(back).toContain('从背面观察')
    expect(back).toContain('俯拍约 90°')
    expect(back).toContain('全景')
    expect(back).toContain('鱼眼广角镜头')
    expect(back).toContain('原图未展示的区域')
  })
  it('rejects hidden commands, foreign parameters and nonfinite or out-of-range controls', () => {
    const input = { sourceAssetId: randomUUID(), modelId: randomUUID(), pose: DEFAULT_CAMERA, params: { size: '1024x1024', n: 1 } }
    expect(CameraGenerationSchema.parse(input).instruction).toBe('')
    expect(CameraGenerationSchema.safeParse({ ...input, commands: [] }).success).toBe(false)
    expect(CameraGenerationSchema.safeParse({ ...input, params: { ...input.params, generateAudio: false } }).success).toBe(false)
    for (const pose of [{ ...DEFAULT_CAMERA, azimuth: -1 }, { ...DEFAULT_CAMERA, elevation: 91 }, { ...DEFAULT_CAMERA, distance: 0 }, { ...DEFAULT_CAMERA, azimuth: Infinity }])
      expect(CameraPoseSchema.safeParse(pose).success).toBe(false)
  })
})
