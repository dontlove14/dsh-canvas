import { describe, expect, it } from 'vitest'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { BUILTIN_MODELS } from '../src/shared/modelCatalog'
import { capabilitiesFor, CanvasNodeSchema, type PublicModel } from '../src/shared/contracts'
import { imageSizes, imageModelSupports, imageRequirements } from '../src/shared/imageAssets'
import { AgentModelSelection } from '../src/host/agent/modelSelection'

const publicImage = (protocol: string): PublicModel => {
  const model = BUILTIN_MODELS.find((item) => item.protocol === protocol)!
  return { ...model, has_api_key: true, api_key_mask: '', capabilities: capabilitiesFor(model) }
}
describe('Asset image ratios and live selection scopes', () => {
  it('scopes remembered intent by root and canvas, and records committed intent without rechecking later choices', () => {
    const model = publicImage('openai-image'), selection = new AgentModelSelection(() => [model]), agent = {} as Agent
    selection.confirm(agent, 'image', selection.begin(agent, 'image'), model)
    const node = CanvasNodeSchema.parse({ id: 'a35d3c47-d090-48e0-a0aa-1c8c02a30277', kind: 'image-generation',
      title: '既有普通图', position: { x: 0, y: 0 }, modelId: model.id, params: { size: '1024x1024', n: 1 } })
    selection.begin(agent, 'image')
    selection.rememberImage(agent, 'canvas-a', node.id, 'scene-panorama')
    expect(() => selection.imageNode(agent, 'canvas-a', node, model)).toThrow()
    expect(() => selection.imageNode(agent, 'canvas-b', node, model)).not.toThrow()
    expect(() => selection.imageNode({} as Agent, 'canvas-a', node, model)).not.toThrow()
    selection.clear(agent)
    expect(() => selection.imageNode(agent, 'canvas-a', node, model)).not.toThrow()
  })
  it.each(['openai-image', 'gemini-image', 'seedream-image'])('uses real %s presets, including nominal rounded ratios', (protocol) => {
    const model = publicImage(protocol)
    expect(imageModelSupports(model, ['character-multiview', 'prop-multiview', 'scene-panorama'])).toBe(true)
    for (const ratio of ['16:9', '21:9']) {
      expect(imageSizes(model, ratio).length).toBeGreaterThan(0)
      expect(imageSizes(model, ratio).every((size) => model.capabilities.sizePresets!.some((item) => item.ratio === ratio && item.size === size))).toBe(true)
    }
    expect(imageRequirements(['character-multiview', 'prop-multiview', 'scene-panorama', 'scene-detail']))
      .toEqual([{ purpose: 'character-multiview', aspectRatio: '16:9' }, { purpose: 'prop-multiview', aspectRatio: '16:9' },
        { purpose: 'scene-panorama', aspectRatio: '21:9' }, { purpose: 'scene-detail', aspectRatio: null }])
  })
  it('does not infer capability from name, unused presets, wide-but-wrong sizes or a video model', () => {
    const model = publicImage('openai-image')
    for (const changed of [
      { ...model, name: '720°全景21:9', capabilities: { ...model.capabilities, sizes: ['1024x1024'] } },
      { ...model, capabilities: { ...model.capabilities, sizePresets: [], sizes: ['1536x1024', '1792x1024'] } },
      { ...model, kind: 'video' as const },
    ]) expect(imageModelSupports(changed, ['scene-panorama'])).toBe(false)
    expect(imageModelSupports({ ...model, capabilities: { ...model.capabilities, sizePresets: undefined, sizes: ['3136x1344'] } }, ['scene-panorama'])).toBe(true)
  })
  it('filters only configured same-provider entries and freezes both capability and purpose scope', () => {
    const wide = publicImage('gemini-image'), narrow = publicImage('openai-image')
    narrow.capabilities = { ...narrow.capabilities, sizes: ['1024x1024', '1280x720'], sizePresets: [
      { size: '1280x720', resolution: '1K', ratio: '16:9', width: 1280, height: 720 },
    ] }
    let models = [wide, narrow, { ...wide, has_api_key: false }, { ...wide, api_base: 'https://unrelated.example/v1' }]
    const selection = new AgentModelSelection(() => models), agent = {} as Agent
    expect(selection.models('image', ['character-multiview'])).toEqual([wide, narrow])
    expect(selection.models('image', ['character-multiview', 'scene-panorama'])).toEqual([wide])
    selection.confirm(agent, 'image', selection.begin(agent, 'image'), narrow, ['character-multiview'])
    expect(selection.reuse(agent, 'image', ['scene-panorama'])).toBeNull()
    expect(() => selection.pin(agent, 'image', ['scene-panorama'])).toThrow(/imagePurposes/)
    selection.confirm(agent, 'image', selection.begin(agent, 'image'), wide, ['scene-panorama'])
    const plan = selection.pin(agent, 'image', ['scene-panorama'])
    expect(plan.imageRequirements).toEqual([{ purpose: 'scene-panorama', aspectRatio: '21:9' }])
    selection.reuse(agent, 'image', ['character-multiview'])
    expect(() => selection.assertPlan(agent, [plan])).toThrow(/变化/)
    const token = selection.begin(agent, 'image')
    models = [{ ...wide, capabilities: narrow.capabilities }]
    expect(() => selection.confirm(agent, 'image', token, wide, ['scene-panorama'])).toThrow(/变化/)
  })
})
