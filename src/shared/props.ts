import { z } from 'zod'

const id = z.string().uuid(), text = z.string().trim().min(1).max(300)
export const PropSchema = z.object({
  id, name: text,
  treatment: z.enum(['independent', 'shot-description', 'scene-setting', 'undetermined']),
  reasonKind: z.enum(['recurring', 'signature', 'plot-critical', 'user-request', 'ordinary', 'uncertain']),
  reason: text, identityRequired: z.boolean(),
  appearances: z.array(z.object({
    segment: z.string().trim().min(1).max(80), description: text,
  }).strict()).max(100),
  basis: z.object({
    kind: z.enum(['source', 'artifact', 'user', 'proposal']), description: text,
    sourceId: id.optional(), artifactId: id.optional(),
  }).strict(),
}).strict()
export type Prop = z.infer<typeof PropSchema>
/** Count distinct planned generation segments, never cuts within one segment. */
export function independentProp(prop: Prop) {
  if (!prop.identityRequired || prop.basis.kind === 'proposal') return false
  if (prop.reasonKind === 'recurring') return new Set(prop.appearances.map((item) => item.segment)).size > 2
  return ['signature', 'plot-critical', 'user-request'].includes(prop.reasonKind) && prop.appearances.length > 0
}
export const PropPlanSchema = z.object({ props: z.array(PropSchema).max(100) }).strict().superRefine(({ props }, ctx) => {
  const invalid = (message: string) => ctx.addIssue({ code: 'custom', message })
  if (new Set(props.map((prop) => prop.id)).size !== props.length) invalid('物品筛选ID不能重复')
  for (const prop of props) {
    if (prop.basis.kind === 'source' && !prop.basis.sourceId) invalid('物品依据须指向实际读取的sourceId')
    if (prop.basis.kind === 'artifact' && !prop.basis.artifactId) invalid('物品依据须指向获授artifactId')
    if (prop.reasonKind === 'user-request' && prop.treatment === 'independent' && prop.basis.kind !== 'user')
      invalid('用户指定例外须引用真实用户原话')
    if (prop.treatment === 'independent' && !independentProp(prop))
      invalid('独立物品须有外观一致性用途：普通物品仅一两次不独立；重复按不同生成片段计数，标志/关键剧情/用户指定可例外')
  }
})
export const PropRefSchema = z.object({ artifactId: id, propId: id }).strict()
export type PropRef = z.infer<typeof PropRefSchema>
