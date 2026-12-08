import { isGeneration, nodeResults, type CanvasGraph } from '../shared/contracts'
import { generationHistory, hasGenerationHistory } from './generationHistory'
import type { NodeCreationEnvironment } from './nodeCreation'
import type { NodeMenuTarget } from './useCanvasNodeClipboard'

/** A menu freezes the clicked output; a later main-output change must not retarget it. */
export function nodeMenuState(graph: CanvasGraph, env: NodeCreationEnvironment, target: NodeMenuTarget) {
  const node = graph.nodes.find((item) => item.id === target.nodeId)
  if (!node) return undefined
  const history = hasGenerationHistory(node, env.tasks)
  const cards = history ? generationHistory(node.id, env.tasks, env.assets, node.kind === 'image-asset') : []
  const results = [...(history ? cards.flatMap((card) => card.results) : isGeneration(node.kind) ? nodeResults(node.id, env.tasks, env.assets) : []),
    ...env.assets.filter((asset) => asset.id === node.assetId)]
  const main = history ? cards[0]?.results[0] : results.find((asset) => asset.id === node.selectedResultId) ?? results[0]
  const asset = target.assetId ? results.find((item) => item.id === target.assetId) : undefined
  return { node, asset, main, history, expanded: !!env.expandedGroups[node.id], stacked: history || results.length > 1 }
}

export function nodeMenuTarget(graph: CanvasGraph, env: NodeCreationEnvironment, nodeId: string, element: EventTarget | null): NodeMenuTarget {
  const explicit = element instanceof Element ? element.closest<HTMLElement>('[data-asset-id]')?.dataset.assetId : undefined
  const taskId = element instanceof Element ? element.closest<HTMLElement>('[data-task-id]')?.dataset.taskId : undefined
  const state = nodeMenuState(graph, env, { nodeId })
  const assetId = explicit ?? (taskId ? generationHistory(nodeId, env.tasks, env.assets).find((card) => card.task.id === taskId)?.results[0]?.id
    : state?.main?.id)
  return { nodeId, assetId }
}
