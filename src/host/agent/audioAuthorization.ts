import type { Agent } from '@deepseek-ai/dsh-agent'
import type { CanvasControl } from '../../shared/agent'
import { isTtsParams, type CanvasNode, type Asset, type CanvasGraph } from '../../shared/contracts'
import { fixedSeedAudioOutputParams, SEED_AUDIO_PURPOSES } from '../../shared/seedAudio'
import type { AudioModelEntry } from './modelSelection'
import { hash } from '../persistence/database'
import { CanvasError } from '../store'

export function audioSubmissionIdentity(node: CanvasNode, graph: CanvasGraph, assets: readonly Asset[], model: AudioModelEntry) {
  if (!isTtsParams(node.params) || node.params.service !== 'seed-audio' || !node.params.seedAudio)
    throw new CanvasError('该授权只适用于 Doubao 音频节点', 400, 'AGENT_AUDIO_INPUT_INVALID')
  const references = graph.edges.filter((e) => e.target === node.id).map((e) => {
    const a = assets.find((a) => a.id === e.assetId)
    if (!a) throw new CanvasError('音频输入素材不可用', 409, 'AGENT_AUDIO_INPUT_INVALID')
    return { source: e.source, assetId: a.id, asset: a }
  })
  const p = fixedSeedAudioOutputParams(node.params.seedAudio)
  const voiceDescriptions = ['dub', 'separate'].includes(p.purpose) ? [] : p.characters.map(({ name, voice }) =>
    `${name}：${voice.source === 'description' ? voice.description.trim() || '自然清晰的声音'
      : voice.source === 'speaker' ? `官方音色 ${voice.speakerId}`
      : voice.source === 'audio' ? `参考音频 ${voice.assetId}` : `本画布注册音色 ${voice.recordId}`}`)
  return { nodeId: node.id, title: node.title, purpose: p.purpose,
    purposeName: SEED_AUDIO_PURPOSES.find((v) => v.value === p.purpose)!.label,
    inputAssetIds: references.map((r) => r.assetId),
    voiceDescriptions,
    maxTracks: p.purpose === 'separate' ? p.tracks.filter((v) => v.trim()).length : 1,
    outputs: { audio: true, video: p.video, subtitles: p.subtitles, sourceSubtitles: p.sourceSubtitles },
    fingerprint: hash({ nodeId: node.id, prompt: node.prompt, params: p, references, model }) }
}
export type AudioAuthorizationTarget = ReturnType<typeof audioSubmissionIdentity>
/** Native-answer grants bind exact inputs and one paid request per node, independently of allowTts. */
export class AgentAudioAuthorization {
  private grants = new WeakMap<Agent, Map<string, { canvasId: string; epoch: number; fingerprint: string; operationId?: string }>>()
  private pending = new WeakMap<Agent, symbol>()
  clear(agent: Agent) { this.grants.delete(agent); this.pending.delete(agent) }
  begin(agent: Agent, targets: AudioAuthorizationTarget[]) {
    targets.forEach((v) => this.grants.get(agent)?.delete(v.nodeId))
    const token = Symbol('audio'); this.pending.set(agent, token); return token
  }
  confirm(agent: Agent, control: CanvasControl, targets: AudioAuthorizationTarget[], token: symbol) {
    if (this.pending.get(agent) !== token) throw new CanvasError('音频授权卡已失效', 409, 'AGENT_AUDIO_AUTHORIZATION_STALE')
    const grants = this.grants.get(agent) ?? new Map()
    for (const target of targets) grants.set(target.nodeId, { canvasId: control.canvasId, epoch: control.epoch, fingerprint: target.fingerprint })
    this.grants.set(agent, grants); this.pending.delete(agent)
  }
  require(agent: Agent, control: CanvasControl, target: AudioAuthorizationTarget, operationId?: string) {
    const grant = this.grants.get(agent)?.get(target.nodeId)
    if (!grant || grant.canvasId !== control.canvasId || grant.epoch !== control.epoch || grant.fingerprint !== target.fingerprint ||
      grant.operationId && grant.operationId !== operationId)
      throw new CanvasError('Doubao 任务须由 canvas_confirm_audio 核对用途、真实输入、输出范围及每节点一次生成授权；allowTts 不授予分轨或翻配', 403, 'AGENT_AUDIO_AUTHORIZATION_REQUIRED')
    if (operationId) grant.operationId = operationId
  }
}
