import { expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { PANORAMA_AREAS, ScenePlanSchema, SceneCoverageSchema, completeCoverage } from '../src/shared/scenes'

import { scenePlanFixture } from './support/scenes'
it('requires parent identities, layout evidence and full panorama expectations without cycles', () => {
  const { plan, rootId, childId } = scenePlanFixture()
  expect(() => ScenePlanSchema.parse({ scenes: [plan.scenes[1]] })).toThrow('父场景')
  expect(() => ScenePlanSchema.parse({ scenes: [...plan.scenes, plan.scenes[0]] })).toThrow('重复')
  expect(() => ScenePlanSchema.parse({ scenes: plan.scenes.map((s) => s.id === rootId ? { ...s, relation: 'contained', parentId: childId } : s) })).toThrow('成环')
  expect(() => ScenePlanSchema.parse({ scenes: [{ ...plan.scenes[0], panorama: undefined }] })).toThrow('全景')
  expect(() => ScenePlanSchema.parse({ scenes: [{ ...plan.scenes[0], layoutBasis: { kind: 'source', description: '来源未知' } }] })).toThrow('sourceId')
  expect(plan.scenes[1].imagePurpose).toBe('scene-panorama')
})
it('needs all seven actual checks; missing/unknown never count as complete', () => {
  const assetId = randomUUID(), { rootId } = scenePlanFixture()
  const input = { planArtifactId: randomUUID(), sceneId: rootId, imageAssetIds: [assetId],
    hiddenAreas: [], checks: Object.fromEntries(PANORAMA_AREAS.map((area) => [area, { status: 'covered', assetIds: [assetId], observation: '真实画面核对' }])) }
  const coverage = SceneCoverageSchema.parse(input)
  expect(completeCoverage(coverage)).toBe(true)
  for (const status of ['missing', 'unknown'] as const) expect(completeCoverage({ ...coverage, checks: { ...coverage.checks, ceiling: { ...coverage.checks.ceiling, status } } })).toBe(false)
  expect(() => SceneCoverageSchema.parse({ ...input, checks: { ...input.checks, ground: undefined } })).toThrow()
  expect(() => SceneCoverageSchema.parse({ ...input, checks: { ...input.checks, front: { status: 'covered', assetIds: [], observation: '凭提示词猜测' } } })).toThrow('真实图片')
})
