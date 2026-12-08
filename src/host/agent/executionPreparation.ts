import type { Agent } from '@deepseek-ai/dsh-agent'
import { CanvasNodeSchema, defaultParams, isTtsParams, type CanvasGraph, type Asset, type Task } from '../../shared/contracts'
import type { CanvasControl } from '../../shared/agent'
import { nodeFor } from '../../shared/nodeFactory'
import { imageAspectRatio, imageSizes } from '../../shared/imageAssets'
import type { ExecutionCommand } from '../../shared/execution'
import { executionIntent } from '../../shared/execution'
import type { CanvasAgentCoordinator } from './coordinator'
import { referencedNode, validateAgentGeneration } from './references'
import { CanvasError } from '../store'
import { prepareCanvasNode } from '../canvasApi/kernel'
export { creativeUpdate } from '../canvasApi/kernel'

type State = { graph: CanvasGraph; assets: Asset[]; tasks: Task[] }
/** Stage cards only point at operations with actual host receipts, including interrupted partial writes. */
export function executionNodeIds(coordinator: CanvasAgentCoordinator, canvasId: string, commands: ExecutionCommand[]) {
  return [...new Set(commands.flatMap((command) => {
    const receipt = coordinator.ledger.receipt(`${canvasId}:execution:${command.input.operationId}`,
      { tool: command.tool, input: executionIntent(command.input) })?.value as { result?: { nodeId?: string } } | undefined
    if (!receipt?.result) return []
    if (Array.isArray((receipt.result as { nodeIds?: string[] }).nodeIds)) return (receipt.result as { nodeIds: string[] }).nodeIds
    if (receipt.result.nodeId) return [receipt.result.nodeId]
    return 'nodeId' in command.input ? [command.input.nodeId] : command.tool === 'canvas_connect' ? [command.input.target] : []
  }))]
}
/** Pure preparation shared by main preflight and the executor's real write. No receipts or scene intents. */
export function prepareExecutionNode(coordinator: CanvasAgentCoordinator, root: Agent, control: CanvasControl,
  state: State, command: Extract<ExecutionCommand, { tool: 'canvas_create_node' | 'canvas_update_node' }>,
  edgeId: (index: number) => string, position = { x: 0, y: 0 }, checkGeneration = false) {
  return prepareCanvasNode(state, command, coordinator.canvas.store.listModels(), edgeId, position, {
    audio: (node) => {
      if (isTtsParams(node.params) && node.params.service === 'seed-audio')
        coordinator.generationModels.requireAudio(root, coordinator.canvas.store.seedAudio.service().model.id)
    },
    model: (kind, id) => { coordinator.generationModels.pin(root, kind); return coordinator.generationModels.require(root, kind, id ?? null) },
    image: (node, model, references) => coordinator.generationModels.imageNode(root, control.canvasId, node, model, command.input.imagePurpose, references),
    sound: (node, model) => coordinator.videoSound.node(root, control, node, model, true),
  }, checkGeneration)
}
