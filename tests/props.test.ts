import { describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { PropPlanSchema, independentProp, type Prop } from '../src/shared/props'

const item = (segments: string[], patch: Partial<Prop> = {}): Prop => ({
  id: randomUUID(), name: '铜盒', treatment: 'independent', reasonKind: 'recurring',
  reason: '后续交接与再发现须认出同一铜盒', identityRequired: true,
  appearances: segments.map((segment) => ({ segment, description: '同一铜盒入画' })),
  basis: { kind: 'source', description: '原文中的交接与再发现', sourceId: randomUUID() }, ...patch,
})
describe('Independent prop prerequisites', () => {
  it.each([1, 2])('keeps ordinary props appearing in %i segments out of independent assets', (n) => {
    const prop = item(Array.from({ length: n }, (_, i) => `片段${i}`))
    expect(PropPlanSchema.safeParse({ props: [prop] }).success).toBe(false)
    expect(PropPlanSchema.safeParse({ props: [{ ...prop, treatment: 'shot-description', reasonKind: 'ordinary' }] }).success).toBe(true)
  })
  it('counts cuts within the same segment once and never requires high frequency scenery to become an asset', () => {
    expect(independentProp(item(['片段1', '片段1', '片段1']))).toBe(false)
    const prop = item(['片段1', '片段2', '片段3'], { identityRequired: false })
    expect(independentProp(prop)).toBe(false)
    expect(PropPlanSchema.safeParse({ props: [{ ...prop, treatment: 'scene-setting' }] }).success).toBe(true)
  })
  it.each(['signature', 'plot-critical'] as const)('allows an evidenced %s prop with few appearances', (reasonKind) => {
    expect(PropPlanSchema.safeParse({ props: [item(['片段1'], { reasonKind })] }).success).toBe(true)
  })
  it('requires true user evidence for a requested exception and rejects invented future reuse', () => {
    const prop = item(['片段1'], { reasonKind: 'user-request' })
    expect(PropPlanSchema.safeParse({ props: [prop] }).success).toBe(false)
    expect(PropPlanSchema.safeParse({ props: [{ ...prop, basis: { kind: 'user', description: '把这个杯子单独做参考图' } }] }).success).toBe(true)
    expect(PropPlanSchema.safeParse({ props: [item(['1', '2', '3'], { basis: { kind: 'proposal', description: '猜后续会复用' } })] }).success).toBe(false)
  })
  it('supports zero independent props, unknown futures and unique decision identity', () => {
    expect(PropPlanSchema.parse({ props: [] })).toEqual({ props: [] })
    const prop = item([], { treatment: 'undetermined', reasonKind: 'uncertain', identityRequired: false })
    expect(PropPlanSchema.safeParse({ props: [prop] }).success).toBe(true)
    expect(PropPlanSchema.safeParse({ props: [prop, prop] }).success).toBe(false)
  })
})
