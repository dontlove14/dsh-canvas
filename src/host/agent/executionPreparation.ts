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
export const creativeUpdate = (command: Extract<ExecutionCommand, { tool: 'canvas_update_node' }>) =>
  ['prompt', 'params', 'modelId'].some((key) => Object.hasOwn(command.input.patch, key)) ||
  ['references', 'referenceExclusions', 'sceneRef', 'propRef', 'imagePurpose'].some((key) => Object.hasOwn(command.input, key))

/** Pure preparation shared by main preflight and the executor's real write. No receipts or scene intents. */
export function prepareExecutionNode(coordinator: CanvasAgentCoordinator, root: Agent, control: CanvasControl,
  state: State, command: Extract<ExecutionCommand, { tool: 'canvas_create_node' | 'canvas_update_node' }>,
  edgeId: (index: number) => string, position = { x: 0, y: 0 }, checkGeneration = false) {
  const input = command.input, create = command.tool === 'canvas_create_node'
  const current = !create ? state.graph.nodes.find((node) => node.id === command.input.nodeId) : undefined
  if (!create && !current) throw new CanvasError('节点不存在')
  const creative = create || creativeUpdate(command as Extract<ExecutionCommand, { tool: 'canvas_update_node' }>)
  let node = create ? nodeFor(state.graph, command.input.kind, position)
    : CanvasNodeSchema.parse({ ...current, ...(command as Extract<ExecutionCommand, { tool: 'canvas_update_node' }>).input.patch })
  const explicitModel = create ? command.input.modelId : (command as Extract<ExecutionCommand, { tool: 'canvas_update_node' }>).input.patch.modelId
  if (node.kind === 'tts-generation' && explicitModel) throw new CanvasError('FishTTS 节点不使用图片或视频模型')
  const formal = creative && ['image-generation', 'video-generation'].includes(node.kind) &&
    (!!explicitModel || !!node.modelId || (create ? command.input.params !== undefined || !!input.imagePurpose || !!input.sceneRef : false))
  if (formal) coordinator.generationModels.pin(root, node.kind === 'video-generation' ? 'video' : 'image')
  const model = formal ? coordinator.generationModels.require(root, node.kind === 'video-generation' ? 'video' : 'image',
    explicitModel ?? node.modelId) : coordinator.canvas.store.listModels().find((model) => model.id === node.modelId)
  if (create) {
    node = { ...nodeFor(state.graph, command.input.kind, position, model), id: input.operationId,
      title: command.input.title, prompt: command.input.prompt,
      ...(command.input.params !== undefined ? { params: command.input.params } : {}) }
    const ratio = input.imagePurpose && imageAspectRatio(input.imagePurpose)
    if (command.input.params === undefined && ratio && model && node.params && !isTtsParams(node.params))
      node.params = { ...node.params, size: imageSizes(model, ratio)[0] ?? node.params.size }
  } else {
    const patch = (command as Extract<ExecutionCommand, { tool: 'canvas_update_node' }>).input.patch
    if (patch.modelId && patch.params === undefined && (node.modelId !== current!.modelId || !node.params))
      node.params = defaultParams(model!)
  }
  if (creative) coordinator.generationModels.imageNode(root, control.canvasId, node, model, input.imagePurpose)
  if (create || Object.hasOwn((command as Extract<ExecutionCommand, { tool: 'canvas_update_node' }>).input.patch, 'params') ||
    Object.hasOwn((command as Extract<ExecutionCommand, { tool: 'canvas_update_node' }>).input.patch, 'modelId'))
    node = coordinator.videoSound.node(root, control, node, model, true)
  const edit = referencedNode(state, node, input.references, coordinator.canvas.store.listModels(), edgeId, creative, input.referenceExclusions)
  node = edit.node
  if (creative) coordinator.generationModels.imageNode(root, control.canvasId, node, model, input.imagePurpose, edit.references)
  if (checkGeneration && formal && model && node.prompt.trim()) validateAgentGeneration({
    ...state, graph: { ...state.graph, nodes: state.graph.nodes.filter((n) => n.id !== node.id).concat(node),
      edges: state.graph.edges.concat(edit.edges) },
  }, node, model, input.referenceExclusions)
  return { ...edit, node, model, creative }
}
