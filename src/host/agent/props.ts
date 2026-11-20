import type { Agent } from '@deepseek-ai/dsh-agent'
import type { PropRef } from '../../shared/props'
import { independentProp } from '../../shared/props'
import type { CanvasAgentCoordinator } from './coordinator'
import type { AgentWorkspace } from './workspace'
import { CanvasError } from '../store'
import type { ImagePurpose } from '../../shared/imageAssets'

/** Read-only prerequisite shared by specialist dispatch, execution preflight and the actual write. */
export async function verifyPropSelection(coordinator: CanvasAgentCoordinator, workspace: AgentWorkspace,
  root: Agent, projectId: string, refs: readonly PropRef[], granted: readonly string[], signal: AbortSignal) {
  if (!refs.length) throw new CanvasError('先完成物品必要性筛选，并引用被选中的独立资产条目', 409, 'AGENT_PROP_PLAN_REQUIRED')
  const seen = new Set<string>()
  for (const ref of refs) {
    signal.throwIfAborted()
    if (!granted.includes(ref.artifactId)) throw new CanvasError('物品筛选计划未获本批精确授权', 403, 'CREATIVE_SCOPE')
    const key = `${ref.artifactId}:${ref.propId}`
    if (seen.has(key)) throw new CanvasError('同一物品筛选条目不能重复派发', 409, 'AGENT_PROP_SELECTION_INVALID')
    seen.add(key)
    const artifact = coordinator.creative.artifact(projectId, ref.artifactId)
    const prop = artifact.propPlan?.props.find((item) => item.id === ref.propId)
    if (artifact.draft.kind !== 'asset-spec' || artifact.status === 'rejected' || artifact.needsReview || !prop)
      throw new CanvasError('须引用当前有效、实际保存的物品筛选计划', 409, 'AGENT_PROP_PLAN_REQUIRED')
    if (prop.treatment !== 'independent' || !independentProp(prop))
      throw new CanvasError('该物品应交分镜描述或场景陈设，不能单独准备资产图', 409, 'AGENT_PROP_NOT_SELECTED')
    await workspace.verify(root, artifact.file, signal)
  }
}
export async function verifyPropNode(coordinator: CanvasAgentCoordinator, workspace: AgentWorkspace, root: Agent,
  projectId: string, canvasId: string, node: { id: string; kind: string }, purpose: ImagePurpose | undefined,
  ref: PropRef | undefined, granted: readonly string[], signal: AbortSignal) {
  const effective = purpose ?? coordinator.generationModels.imagePurpose(root, canvasId, node.id)
  if (ref && (node.kind !== 'image-generation' || effective !== 'prop-multiview'))
    throw new CanvasError('propRef仅用于对应独立物品的prop-multiview资产图', 409, 'AGENT_PROP_SELECTION_INVALID')
  if (node.kind === 'image-generation' && effective === 'prop-multiview')
    await verifyPropSelection(coordinator, workspace, root, projectId, ref ? [ref] : [], granted, signal)
}
