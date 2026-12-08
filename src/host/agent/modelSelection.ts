import type { Agent } from '@deepseek-ai/dsh-agent'
import { randomUUID } from 'node:crypto'
import { isTtsParams, type CanvasNode, type PublicModel, type TtsTaskSnapshot } from '../../shared/contracts'
import { SEED_AUDIO_PURPOSES } from '../../shared/seedAudio'
import { builtinDefinition, modelConfigured, providerFor, modelPromptFamily } from '../../shared/modelCatalog'
import { CanvasError } from '../store'
import { hash } from '../persistence/database'
import { videoReferenceLimits, videoReferenceDurations } from '../../shared/video'
import { KLING_IMAGE_ROLES, KLING_VIDEO_ROLES } from '../../shared/kling'
import { imageAspectRatio, imageSizes, imageModelSupports, imageRequirements, type ImagePurpose } from '../../shared/imageAssets'

export type GenerationModelKind = 'image' | 'video' | 'audio'
export interface AudioModelEntry {
  id: string; kind: 'audio'; name: string; model_id: string; protocol: 'fish-tts' | 'seed-audio'; api_base: string; endpoint_id?: string
  configRevision: number; service: 'fish' | 'seed-audio'; provider: string; providerName: string
  promptFamily: 'fish-audio' | 'seed-audio'
  purposes: Array<{ value: string; label: string }>; maxAudioReferences: number; maxTracks: number
}
export function audioModelEntry(model: TtsTaskSnapshot['model'], configRevision: number): AudioModelEntry {
  const seed = model.protocol === 'seed-audio'
  return { ...model, configRevision, service: seed ? 'seed-audio' : 'fish', provider: seed ? 'bytedance' : 'modellink',
    providerName: seed ? 'ByteDance / 火山方舟' : 'Model Link', promptFamily: seed ? 'seed-audio' : 'fish-audio',
    purposes: seed ? SEED_AUDIO_PURPOSES.map(({ value, label }) => ({ value, label })) : [{ value: 'speech', label: '单人配音' }],
    maxAudioReferences: seed ? 6 : 1, maxTracks: seed ? 6 : 1 }
}
export interface GenerationModelChoice {
  modelId: string
  kind: GenerationModelKind
  name: string
  model: string
  provider: string
  providerName: string
}
const catalogEntry = ({ api_key_mask: _mask, ...model }: PublicModel) => ({ ...model, ...choiceFor(model),
  promptFamily: modelPromptFamily(model),
  ...(model.kind === 'video' ? { referenceLimits: videoReferenceLimits(model), referenceDurations: videoReferenceDurations(model),
    ...(model.protocol === 'kling-video' ? { referenceRoles: { image: KLING_IMAGE_ROLES, video: KLING_VIDEO_ROLES } } : {}) } : {}) })
const identity = (model: PublicModel) => hash({
  id: model.id, kind: model.kind, name: model.name, model: model.model_id,
  protocol: model.protocol, apiBase: model.api_base, endpoint: model.endpoint_id ?? null,
  capabilities: model.capabilities, promptFamily: modelPromptFamily(model),
  ...(model.kind === 'video' ? { references: videoReferenceLimits(model), durations: videoReferenceDurations(model) } : {}),
})
export interface VisualPlanningModel {
  kind: 'image' | 'video'; modelId: string; approvalId: string; fingerprint: string
  model: ReturnType<typeof catalogEntry>
  imageRequirements?: ReturnType<typeof imageRequirements>
}
export type PlanningModel = VisualPlanningModel | { kind: 'audio'; modelId: string; approvalId: string; fingerprint: string; model: AudioModelEntry }
const audioChoice = (model: AudioModelEntry): GenerationModelChoice => ({
  modelId: model.id, kind: 'audio', name: model.name, model: model.model_id, provider: model.provider, providerName: model.providerName,
})
export const choiceFor = (model: Pick<PublicModel, 'id' | 'kind' | 'name' | 'model_id' | 'api_base'>): GenerationModelChoice => ({
  modelId: model.id, kind: model.kind as GenerationModelKind, name: model.name, model: model.model_id,
  provider: providerFor(model)!.id, providerName: providerFor(model)!.label,
})

/** Only native user answers can populate this live, main-Agent-owned registry. */
export class AgentModelSelection {
  private approved = new WeakMap<Agent, Map<GenerationModelKind, { model: GenerationModelChoice; identity: string; approvalId: string; imagePurposes: ImagePurpose[] }>>()
  private pending = new WeakMap<Agent, Map<GenerationModelKind, symbol>>()
  private imageUses = new WeakMap<Agent, Map<string, ImagePurpose>>()
  constructor(private readonly listModels: () => PublicModel[], private readonly listAudio: () => AudioModelEntry[] = () => []) {}
  audioModels() { return this.listAudio() }
  models(kind?: GenerationModelKind, purposes: readonly ImagePurpose[] = []) {
    return this.listModels().filter((model) => (!kind || model.kind === kind) &&
      !!builtinDefinition(model) && model.configurable !== false && !!providerFor(model) && modelConfigured(model) &&
      imageModelSupports(model, purposes))
  }
  catalog() {
    return [...this.models().map(catalogEntry), ...this.audioModels()]
  }
  current(agent: Agent, kind: GenerationModelKind) {
    const selected = this.approved.get(agent)?.get(kind)
    if (!selected) return null
    if (kind === 'audio') {
      const model = this.audioModels().find((m) => m.id === selected.model.modelId)
      if (!model || hash(model) !== selected.identity) { this.approved.get(agent)?.delete(kind); return null }
      return selected.model
    }
    const model = this.models(kind).find((model) => model.id === selected.model.modelId)
    if (!model || identity(model) !== selected.identity) {
      this.approved.get(agent)?.delete(kind)
      return null
    }
    return selected.model
  }
  selections(agent: Agent) { return { image: this.current(agent, 'image'), video: this.current(agent, 'video'), audio: this.current(agent, 'audio') } }
  pin(agent: Agent, kind: GenerationModelKind, purposes: ImagePurpose[] = []): PlanningModel {
    const choice = this.current(agent, kind)
    if (!choice) throw new CanvasError(`请先用 canvas_select_model 让用户选择${kind === 'audio' ? '音频' : kind === 'video' ? '视频' : '图片'}模型，再委派正式生成规格`, 409, 'AGENT_MODEL_SELECTION_REQUIRED')
    if (kind === 'audio') {
      const approved = this.approved.get(agent)!.get(kind)!, model = this.requireAudio(agent, choice.modelId)
      return { kind, modelId: model.id, approvalId: approved.approvalId, fingerprint: hash(model), model }
    }
    const approved = this.approved.get(agent)!.get(kind)!, model = this.require(agent, kind, choice.modelId)
    if (purposes.length && (!imageModelSupports(model, purposes) || purposes.some((purpose) => !approved.imagePurposes.includes(purpose))))
      throw new CanvasError('请先用 canvas_select_model 携带本批 imagePurposes，选择支持对应比例的图片模型', 409, 'AGENT_IMAGE_MODEL_REQUIRED')
    const effective = kind === 'image' ? purposes.length ? purposes : approved.imagePurposes : []
    return { kind, modelId: model.id, approvalId: approved.approvalId, fingerprint: identity(model), model: catalogEntry(model),
      ...(effective.length ? { imageRequirements: imageRequirements(effective) } : {}) }
  }
  assertPlan(agent: Agent, plans: readonly PlanningModel[] = []) {
    for (const plan of plans) {
      const current = this.current(agent, plan.kind), approval = this.approved.get(agent)?.get(plan.kind)
      if (current?.modelId !== plan.modelId || approval?.approvalId !== plan.approvalId || approval.identity !== plan.fingerprint)
        throw new CanvasError('模型选择或能力已变化，请主 Agent 核对受影响方案并以新批次继续', 409, 'AGENT_MODEL_PLAN_STALE')
    }
  }
  clear(agent: Agent) { this.approved.delete(agent); this.pending.delete(agent); this.imageUses.delete(agent) }
  /** Control epochs revoke writes and unanswered questions, not an already confirmed model. */
  suspend(agent: Agent) { this.pending.delete(agent) }
  reuse(agent: Agent, kind: GenerationModelKind, purposes: ImagePurpose[] = []) {
    const choice = this.current(agent, kind)
    if (kind === 'audio') return choice
    if (!choice || !imageModelSupports(this.require(agent, kind, choice.modelId), purposes)) return null
    const selected = this.approved.get(agent)!.get(kind)!
    if (hash(selected.imagePurposes) !== hash([...new Set(purposes)].sort())) {
      selected.imagePurposes = [...new Set(purposes)].sort()
      selected.approvalId = randomUUID()
    }
    return choice
  }
  /** Enforce explicit new intent, and keep that intent for later edits within the same root. */
  imageNode(agent: Agent, canvasId: string, node: CanvasNode, model: PublicModel | undefined, purpose?: ImagePurpose, references?: readonly { kind: string }[]) {
    if (node.kind !== 'image-generation') {
      if (purpose) throw new CanvasError('imagePurpose 只能用于图片生成节点', 400, 'AGENT_IMAGE_PURPOSE_INVALID')
      return node
    }
    const previous = this.imageUses.get(agent)?.get(`${canvasId}:${node.id}`)
    if (previous && purpose && previous !== purpose) throw new CanvasError('原节点图片用途不能被改写；请核对原规格', 409, 'AGENT_IMAGE_PURPOSE_CHANGED')
    purpose ??= previous
    const requested = this.approved.get(agent)?.get('image')?.imagePurposes ?? []
    if (purpose && !previous && requested.some((item) => imageAspectRatio(item)) && !requested.includes(purpose))
      throw new CanvasError('图片用途与本次选型范围不符，请核对 imagePurposes', 409, 'AGENT_IMAGE_PURPOSE_INVALID')
    if (!purpose && requested.some((item) => imageAspectRatio(item)))
      throw new CanvasError('请在精确执行清单中填写 imagePurpose，区分人物、物品、场景全景与细节', 409, 'AGENT_IMAGE_PURPOSE_REQUIRED')
    const ratio = purpose && imageAspectRatio(purpose)
    if (ratio) {
      if (!model || !imageModelSupports(model, [purpose!])) throw new CanvasError(`该图片模型不支持所需 ${ratio} 比例，请重新选型`, 409, 'AGENT_IMAGE_MODEL_REQUIRED')
      this.require(agent, 'image', model.id)
      if (!node.params || isTtsParams(node.params) || !imageSizes(model, ratio).includes(node.params.size))
        throw new CanvasError(`该资产图片需要 ${ratio}，请使用当前模型的对应尺寸预设`, 409, 'AGENT_IMAGE_RATIO_REQUIRED')
    }
    if (purpose === 'scene-detail' && references && !references.some((ref) => ref.kind === 'image'))
      throw new CanvasError('场景细节必须连接真实全景图片参考并使用对应 @ 标签', 409, 'AGENT_IMAGE_REFERENCE_REQUIRED')
    return node
  }
  /** The read-only remembered purpose prevents omitting it to bypass asset prerequisites. */
  imagePurpose(agent: Agent, canvasId: string, nodeId: string) {
    return this.imageUses.get(agent)?.get(`${canvasId}:${nodeId}`)
  }
  /** Record only after commit; a later choice change must not turn a committed write into a failure. */
  rememberImage(agent: Agent, canvasId: string, nodeId: string, purpose?: ImagePurpose) {
    if (!purpose) return
    const uses = this.imageUses.get(agent) ?? new Map<string, ImagePurpose>()
    uses.set(`${canvasId}:${nodeId}`, purpose); this.imageUses.set(agent, uses)
  }
  begin(agent: Agent, kind: GenerationModelKind) {
    // Requesting a replacement revokes the old choice until the user answers.
    this.approved.get(agent)?.delete(kind)
    const token = Symbol(kind), pending = this.pending.get(agent) ?? new Map()
    pending.set(kind, token); this.pending.set(agent, pending)
    return token
  }
  confirm(agent: Agent, kind: GenerationModelKind, token: symbol, offered: PublicModel, purposes: ImagePurpose[] = []) {
    const model = this.models(kind, purposes).find((model) => model.id === offered.id)
    if (this.pending.get(agent)?.get(kind) !== token || !model || identity(model) !== identity(offered))
      throw new CanvasError('选择期间模型配置或控制状态已变化，请重新询问用户', 409, 'AGENT_MODEL_SELECTION_STALE')
    const selected = { model: choiceFor(model), identity: identity(model), approvalId: randomUUID(), imagePurposes: [...new Set(purposes)].sort() }
    const approved = this.approved.get(agent) ?? new Map()
    approved.set(kind, selected); this.approved.set(agent, approved)
    this.pending.get(agent)?.delete(kind)
    return selected.model
  }
  confirmAudio(agent: Agent, token: symbol, offered: AudioModelEntry) {
    const model = this.audioModels().find((m) => m.id === offered.id)
    if (this.pending.get(agent)?.get('audio') !== token || !model || hash(model) !== hash(offered))
      throw new CanvasError('选择期间音频账户或控制状态已变化，请重新询问用户', 409, 'AGENT_MODEL_SELECTION_STALE')
    const selected = { model: audioChoice(model), identity: hash(model), approvalId: randomUUID(), imagePurposes: [] }
    const approved = this.approved.get(agent) ?? new Map()
    approved.set('audio', selected); this.approved.set(agent, approved); this.pending.get(agent)?.delete('audio')
    return selected.model
  }
  requireAudio(agent: Agent, modelId: string) {
    const model = this.audioModels().find((m) => m.id === modelId)
    if (!model) throw new CanvasError('音频服务未配置或已变化', 409, 'AGENT_MODEL_NOT_AVAILABLE')
    if (this.current(agent, 'audio')?.modelId !== modelId) throw new CanvasError('请先用 canvas_select_model 确认音频模型', 409, 'AGENT_MODEL_SELECTION_REQUIRED')
    return model
  }
  require(agent: Agent, kind: GenerationModelKind, modelId: string | null) {
    const model = this.models(kind).find((model) => model.id === modelId)
    if (!model) throw new CanvasError('请用 canvas_select_model 从当前已配置的模型与供应商中让用户选择', 409, 'AGENT_MODEL_NOT_AVAILABLE')
    if (this.current(agent, kind)?.modelId !== modelId)
      throw new CanvasError('尚未得到用户对该模型与供应商的确认，请先调用 canvas_select_model', 409, 'AGENT_MODEL_SELECTION_REQUIRED')
    return model
  }
}
