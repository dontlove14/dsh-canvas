import { CanvasNodeSchema, defaultParams, isTtsParams, type CanvasGraph, type CanvasNode, type Asset, type Task, type PublicModel } from '../../shared/contracts'
import { nodeFor } from '../../shared/nodeFactory'
import type { ExecutionCommand } from '../../shared/execution'
import { imageAspectRatio, imageSizes } from '../../shared/imageAssets'
import { referencedNode, validateAgentGeneration } from '../agent/references'
import { CanvasError } from '../store'
import { hash } from '../persistence/database'
import type { CanvasService } from '../service'
import type { GraphMutation } from '../../shared/v2'

export type NodeCommand = Extract<ExecutionCommand, { tool: 'canvas_create_node' | 'canvas_update_node' }>
export type NodeState = { graph: CanvasGraph; assets: Asset[]; tasks: Task[] }
export const creativeUpdate = (command: Extract<NodeCommand, { tool: 'canvas_update_node' }>) =>
  ['prompt', 'params', 'modelId'].some((key) => Object.hasOwn(command.input.patch, key)) ||
  ['references', 'referenceExclusions', 'sceneRef', 'propRef', 'imagePurpose'].some((key) => Object.hasOwn(command.input, key))
export interface NodePolicy {
  audio?: (node: CanvasNode) => void
  model: (kind: 'image' | 'video', id?: string | null) => PublicModel
  image: (node: CanvasNode, model?: PublicModel, references?: readonly { kind: string }[]) => void
  sound: (node: CanvasNode, model?: PublicModel) => CanvasNode
}
/** Shared deterministic preparation. Adapter policy owns model decisions and domain authority. */
export function prepareCanvasNode(state: NodeState, command: NodeCommand, models: readonly PublicModel[],
  edgeId: (index: number) => string, position = { x: 0, y: 0 }, policy?: NodePolicy, checkGeneration = false) {
  const input = command.input, create = command.tool === 'canvas_create_node'
  const current = !create ? state.graph.nodes.find((node) => node.id === command.input.nodeId) : undefined
  if (!create && !current) throw new CanvasError('节点不存在')
  const creative = create || creativeUpdate(command as Extract<NodeCommand, { tool: 'canvas_update_node' }>)
  let node = create ? nodeFor(state.graph, command.input.kind, position)
    : CanvasNodeSchema.parse({ ...current, ...(command as Extract<NodeCommand, { tool: 'canvas_update_node' }>).input.patch })
  const explicitModel = create ? command.input.modelId : (command as Extract<NodeCommand, { tool: 'canvas_update_node' }>).input.patch.modelId
  if (node.kind === 'tts-generation' && explicitModel) throw new CanvasError('FishTTS 节点不使用图片或视频模型')
  const formal = creative && ['image-generation', 'video-generation'].includes(node.kind) &&
    (!!explicitModel || !!node.modelId || (create ? command.input.params !== undefined || !!input.imagePurpose || !!input.sceneRef : false))
  if (formal && !policy) throw new CanvasError('正式节点只允许标题和位置编辑', 403, 'COMMAND_NOT_SUPPORTED')
  const model = formal ? policy!.model(node.kind === 'video-generation' ? 'video' : 'image', explicitModel ?? node.modelId)
    : models.find((model) => model.id === node.modelId)
  if (create) {
    node = { ...nodeFor(state.graph, command.input.kind, position, model), id: input.operationId,
      title: command.input.title, prompt: command.input.prompt,
      ...(command.input.params !== undefined ? { params: command.input.params } : {}) }
    const ratio = input.imagePurpose && imageAspectRatio(input.imagePurpose)
    if (command.input.params === undefined && ratio && model && node.params && !isTtsParams(node.params))
      node.params = { ...node.params, size: imageSizes(model, ratio)[0] ?? node.params.size }
  } else {
    const patch = (command as Extract<NodeCommand, { tool: 'canvas_update_node' }>).input.patch
    if (patch.modelId && patch.params === undefined && (node.modelId !== current!.modelId || !node.params)) node.params = defaultParams(model!)
  }
  if (creative) policy?.image(node, model)
  if (creative) policy?.audio?.(node)
  if (create || Object.hasOwn((command as Extract<NodeCommand, { tool: 'canvas_update_node' }>).input.patch, 'params') ||
    Object.hasOwn((command as Extract<NodeCommand, { tool: 'canvas_update_node' }>).input.patch, 'modelId')) node = policy?.sound(node, model) ?? node
  const edit = referencedNode(state, node, input.references, models, edgeId, creative, input.referenceExclusions)
  node = edit.node
  if (creative) policy?.image(node, model, edit.references)
  if (checkGeneration && formal && model && node.prompt.trim()) validateAgentGeneration({
    ...state, graph: { ...state.graph, nodes: state.graph.nodes.filter((n) => n.id !== node.id).concat(node), edges: state.graph.edges.concat(edit.edges) },
  }, node, model, input.referenceExclusions)
  return { ...edit, node, model, creative }
}
export function nodeMutation(operationId: string, revision: number, edit: Pick<ReturnType<typeof prepareCanvasNode>, 'node' | 'edges'>): GraphMutation {
  return { mutationId: operationId, baseRevision: revision, nodes: [{ value: edit.node, hash: hash(edit.node) }],
    edges: edit.edges.map((value) => ({ value, hash: hash(value) })), deleteNodes: [], deleteEdges: [] }
}
/** Both adapters submit through the original incremental transaction and its last synchronous guard. */
export function commitCanvasNode(service: CanvasService, canvasId: string, mutation: GraphMutation, guard: () => void) {
  return service.mutateGraph(canvasId, mutation, guard)
}
