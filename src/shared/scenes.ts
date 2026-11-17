import { z } from 'zod'

export const PANORAMA_AREAS = ['front', 'right', 'back', 'left', 'ceiling', 'ground', 'seam'] as const
const text = z.string().trim().min(1).max(300)
const id = z.string().uuid()
const panorama = z.object({
  observationPoint: text,
  expected: z.object(Object.fromEntries(PANORAMA_AREAS.map((area) => [area, text])) as Record<typeof PANORAMA_AREAS[number], typeof text>).strict(),
  hiddenAreas: z.array(text).max(12),
}).strict()
export const SceneSchema = z.object({
  id, name: text, parentId: id.optional(),
  relation: z.enum(['root', 'contained', 'detail', 'coverage-supplement']),
  imagePurpose: z.enum(['scene-panorama', 'scene-detail']),
  region: text,
  layoutBasis: z.object({ kind: z.enum(['source', 'user', 'proposal']), description: text, sourceId: id.optional() }).strict(),
  invariants: z.array(text).min(1).max(12), allowedChanges: z.array(text).max(12),
  panorama: panorama.optional(),
  existingSource: z.object({ nodeId: id, assetId: id }).strict().optional(),
}).strict()
export const ScenePlanSchema = z.object({ scenes: z.array(SceneSchema).min(1).max(100) }).strict().superRefine(({ scenes }, ctx) => {
  const index = new Map(scenes.map((scene) => [scene.id, scene]))
  const invalid = (message: string) => ctx.addIssue({ code: 'custom', message })
  if (index.size !== scenes.length) invalid('场景ID不能重复')
  for (const scene of scenes) {
    if ((scene.relation === 'root') === !!scene.parentId) invalid('根场景不能有父级，派生场景必须有父级')
    if (scene.parentId && !index.has(scene.parentId)) invalid('父场景必须在本计划中')
    if (scene.relation === 'root' && scene.imagePurpose !== 'scene-panorama') invalid('根场景必须是共享全景')
    if (scene.imagePurpose === 'scene-panorama' && !scene.panorama) invalid('全景必须说明观察中心、四周、顶底、接缝与隐藏区')
    if (scene.existingSource && scene.relation !== 'root') invalid('仅根场景可显式复用既有源图，派生图须核对真实生成依赖')
    if (scene.layoutBasis.kind === 'source' && !scene.layoutBasis.sourceId) invalid('原文布局依据必须指向真实sourceId')
    const visited = new Set<string>([scene.id])
    let parent = scene.parentId
    while (parent && index.has(parent)) {
      if (visited.has(parent)) { invalid('场景层级不能成环'); break }
      visited.add(parent); parent = index.get(parent)!.parentId
    }
    if (scene.parentId && index.get(scene.parentId)?.imagePurpose !== 'scene-panorama') invalid('派生父场景必须是全景')
  }
})
const check = z.object({
  status: z.enum(['covered', 'missing', 'unknown']),
  assetIds: z.array(id).max(12), observation: text,
}).strict()
export const SceneCoverageSchema = z.object({
  planArtifactId: id, sceneId: id, imageAssetIds: z.array(id).min(1).max(12),
  checks: z.object(Object.fromEntries(PANORAMA_AREAS.map((area) => [area, check])) as Record<typeof PANORAMA_AREAS[number], typeof check>).strict(),
  hiddenAreas: z.array(text).max(12),
}).strict().superRefine((coverage, ctx) => {
  if (new Set(coverage.imageAssetIds).size !== coverage.imageAssetIds.length)
    ctx.addIssue({ code: 'custom', message: '覆盖图片不能重复' })
  for (const area of PANORAMA_AREAS) {
    const item = coverage.checks[area]
    if ((item.status === 'covered' && !item.assetIds.length) || item.assetIds.some((id) => !coverage.imageAssetIds.includes(id)) ||
      new Set(item.assetIds).size !== item.assetIds.length)
      ctx.addIssue({ code: 'custom', message: '覆盖结论必须引用本次核对的真实图片，且不能重复' })
  }
})
export const SceneRefSchema = z.object({
  artifactId: id, sceneId: id, parentAssetIds: z.array(id).min(1).max(12).optional(), parentCoverageId: id.optional(),
}).strict()
/** Filled by the host after actual image admission, never by a model. */
export const SceneEvidenceSchema = z.object({
  canvasId: id, images: z.array(z.object({ assetId: id, sha256: z.string().regex(/^[a-f0-9]{64}$/) }).strict()).min(1).max(12),
}).strict()
export type Scene = z.infer<typeof SceneSchema>
export type SceneRef = z.infer<typeof SceneRefSchema>
export type SceneCoverage = z.infer<typeof SceneCoverageSchema>
export type SceneEvidence = z.infer<typeof SceneEvidenceSchema>
export const completeCoverage = (coverage: SceneCoverage) => PANORAMA_AREAS.every((area) => coverage.checks[area].status === 'covered')
