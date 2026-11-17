import { randomUUID } from 'node:crypto'
import { PANORAMA_AREAS, ScenePlanSchema } from '../../src/shared/scenes'

export function scenePlanFixture() {
  const rootId = randomUUID(), childId = randomUUID(), supplementId = randomUUID()
  const panorama = { observationPoint: '起居厅中心朝入口', expected: Object.fromEntries(PANORAMA_AREAS.map((key) => [key, `${key}真实覆盖及相邻锚点`])),
    hiddenAreas: ['关闭房门内的卧室不在该观察点可见'] }
  const base = { imagePurpose: 'scene-panorama', region: '套房', layoutBasis: { kind: 'user', description: '用户提供两卧室套房布局' },
    invariants: ['同一套房门窗、材质与光向'], allowedChanges: ['观察角度'], panorama }
  const { panorama: _panorama, ...detail } = base
  return { rootId, childId, supplementId, plan: ScenePlanSchema.parse({ scenes: [
    { ...base, id: rootId, name: '套房公共空间', relation: 'root' },
    { ...base, id: childId, name: '卧室A全景', relation: 'contained', parentId: rootId, region: '入口左侧第一扇房门内' },
    { ...detail, id: supplementId, name: '公共空间顶部补图', relation: 'coverage-supplement', parentId: rootId, imagePurpose: 'scene-detail' },
  ] }) }
}
