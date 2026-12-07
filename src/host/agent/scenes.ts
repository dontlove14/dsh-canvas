import { randomUUID } from 'node:crypto'
import { readFile, writeFile, rename } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { CanvasNode, Task, WorkspaceState } from '../../shared/contracts'
import { isTtsParams } from '../../shared/contracts'
import { resolvePrompt, promptParts } from '../../shared/promptMentions'
import { SceneRefSchema, completeCoverage, type Scene, type SceneRef, type SceneCoverage, type SceneEvidence } from '../../shared/scenes'
import type { CreativeArtifact } from '../../shared/creative'
import type { ImagePurpose } from '../../shared/imageAssets'
import { CanvasError } from '../store'
import { hash } from '../persistence/database'
import type { CanvasService } from '../service'
import type { CreativeProjects } from './creative'
import type { AgentWorkspace } from './workspace'

const BindingSchema = z.object({
  rootId: z.string(), projectId: z.string(), canvasId: z.string().uuid(), nodeId: z.string().uuid(),
  ref: SceneRefSchema, generationHash: z.string(), createdAt: z.number(),
}).strict()
type Binding = z.infer<typeof BindingSchema>
const fail = (message: string, code = 'AGENT_SCENE_SOURCE_INVALID'): never => { throw new CanvasError(message, 409, code) }
export function sceneGenerationHash(node: CanvasNode, referenceIds: string[], state: Pick<WorkspaceState, 'assets'>) {
  if (!node.params || isTtsParams(node.params)) return fail('场景图片缺少生成参数')
  return hash({ modelId: node.modelId, prompt: resolvePrompt(node.prompt.trim(), referenceIds, state.assets), params: node.params, referenceIds })
}
const taskHash = (task: Task) => hash({ modelId: task.snapshot.model.id, prompt: task.snapshot.prompt,
  params: task.snapshot.params, referenceIds: task.snapshot.referenceIds })

/** ADR-0118: immutable intents and observed evidence outside CanvasGraph and SQL schemas. */
export class AgentScenes {
  private bindings: Binding[] = []
  private saving: Promise<void> = Promise.resolve()
  private steps = new WeakMap<Agent, number>()
  private views = new WeakMap<Agent, Map<string, { step: number; canvasId: string; taskId: string; sha256: string }>>()
  private readonly path: string
  constructor(dataDir: string, private service: CanvasService, private creative: CreativeProjects) {
    this.path = join(dataDir, 'creative-scenes.json')
  }
  async init() {
    try { this.bindings = z.object({ version: z.literal(1), bindings: z.array(BindingSchema).max(10000) }).parse(JSON.parse(await readFile(this.path, 'utf8'))).bindings }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new CanvasError('场景来源记录无法读取，请恢复备份', 503, 'SCENE_STATE_INVALID') }
    await this.persist()
  }
  private persist() {
    const body = JSON.stringify({ version: 1, bindings: this.bindings })
    const work = this.saving.then(async () => {
      const temp = `${this.path}.${randomUUID()}.tmp`
      await writeFile(temp, body, { mode: 0o600, flag: 'wx' }); await rename(temp, this.path)
    })
    this.saving = work.catch(() => {}); return work
  }
  beginStep(agent: Agent) { this.steps.set(agent, (this.steps.get(agent) ?? 0) + 1) }
  clear(agent: Agent) { this.steps.delete(agent); this.views.delete(agent) }
  hasIntent(canvasId: string, nodeId: string) { return this.bindings.some((binding) => binding.canvasId === canvasId && binding.nodeId === nodeId) }
  observed(agent: Agent, canvasId: string, taskId: string, assetId: string, sha256: string) {
    const views = this.views.get(agent) ?? new Map()
    views.set(assetId, { step: this.steps.get(agent) ?? 0, canvasId, taskId, sha256 }); this.views.set(agent, views)
  }
  private plan(projectId: string, ref: Pick<SceneRef, 'artifactId' | 'sceneId'>) {
    const artifact = this.creative.artifact(projectId, ref.artifactId)
    const scene = artifact.scenePlan?.scenes.find((scene) => scene.id === ref.sceneId)
    if (!scene || artifact.status === 'rejected' || artifact.needsReview) return fail('场景须绑定当前有效的结构化场景计划', 'AGENT_SCENE_PLAN_REQUIRED')
    return { artifact, scene }
  }
  private latest(rootId: string, canvasId: string, nodeId: string) {
    return [...this.bindings].reverse().find((binding) => binding.rootId === rootId && binding.canvasId === canvasId && binding.nodeId === nodeId)
  }
  /** Original successful task snapshot is provenance; current edges/selected result are not. */
  private source(rootId: string, projectId: string, canvasId: string, planArtifactId: string, scene: Scene, assetId: string, trail = new Set<string>()) {
    if (trail.has(assetId) || trail.size > 100) return fail('场景实际来源存在循环或超出核对范围')
    const state = this.service.store.state(canvasId), asset = state.assets.find((asset) => asset.id === assetId)
    if (!asset || asset.kind !== 'image') return fail('父场景图片不存在或不可用')
    const node = state.graph.nodes.find((node) => node.id === asset.nodeId || node.assetId === assetId)
    if (!node) return fail('父场景源节点已删除')
    if (scene.existingSource?.assetId === assetId && scene.existingSource.nodeId === node.id) return { asset, node }
    const task = state.tasks.find((task) => task.id === asset.taskId && task.nodeId === node.id && task.resultIds.includes(assetId))
    if (!task || task.status !== 'completed' || task.snapshot.model.kind !== 'image') return fail('父场景必须先成功生成并保存真实图片', 'AGENT_SCENE_PARENT_PENDING')
    const binding = this.bindings.find((binding) => binding.rootId === rootId && binding.projectId === projectId &&
      binding.canvasId === canvasId && binding.nodeId === node.id && binding.ref.artifactId === planArtifactId &&
      binding.ref.sceneId === scene.id && task.createdAt >= binding.createdAt && binding.generationHash === taskHash(task) &&
      (binding.ref.parentAssetIds ?? []).every((id) => task.snapshot.referenceIds.includes(id)))
    if (!binding) return fail('图片并非本计划场景的真实生成结果；请核对原任务快照')
    if (scene.parentId) {
      const plan = this.creative.artifact(projectId, planArtifactId), parent = plan.scenePlan!.scenes.find((item) => item.id === scene.parentId)!
      for (const id of binding.ref.parentAssetIds ?? [])
        this.sourceOrSupplement(rootId, projectId, canvasId, plan, parent, id, new Set([...trail, assetId]))
    }
    return { asset, node }
  }
  private sourceOrSupplement(rootId: string, projectId: string, canvasId: string, plan: CreativeArtifact, scene: Scene, id: string, trail = new Set<string>()) {
    try { return this.source(rootId, projectId, canvasId, plan.id, scene, id, trail) }
    catch (error) {
      for (const supplement of plan.scenePlan!.scenes.filter((item) => item.relation === 'coverage-supplement' && item.parentId === scene.id)) {
        try { return this.source(rootId, projectId, canvasId, plan.id, supplement, id, trail) } catch { /* Try only explicitly declared supplements. */ }
      }
      throw error
    }
  }
  private async image(canvasId: string, assetId: string, signal: AbortSignal) {
    signal.throwIfAborted()
    if (!(await this.service.store.publishedAsset(canvasId, assetId))) return fail('场景原文件不可用')
    const locator = await this.service.store.locator(canvasId, assetId)
    signal.throwIfAborted(); return locator.sha256
  }
  private includesOriginal(rootId: string, projectId: string, canvasId: string, artifact: CreativeArtifact, scene: Scene, ids: string[]) {
    return ids.some((id) => {
      try { this.source(rootId, projectId, canvasId, artifact.id, scene, id); return true } catch { return false }
    })
  }
  async coverage(root: Agent, agent: Agent, projectId: string, canvasId: string, taskId: string, coverage: SceneCoverage,
    workspace: AgentWorkspace, signal: AbortSignal): Promise<SceneEvidence> {
    const { artifact, scene } = this.plan(projectId, { artifactId: coverage.planArtifactId, sceneId: coverage.sceneId })
    if (!scene.panorama || scene.imagePurpose !== 'scene-panorama') return fail('覆盖检查必须对应全景场景')
    if (scene.panorama.hiddenAreas.some((area) => !coverage.hiddenAreas.includes(area)))
      return fail('覆盖检查须保留计划中的隐藏/不可见区域，不能把未见房间当作已见')
    if (!this.includesOriginal(root.id, projectId, canvasId, artifact, scene, coverage.imageAssetIds))
      return fail('覆盖检查须含该父场景原全景，补图不能单独代替父图')
    await workspace.verify(root, artifact.file, signal)
    const images: SceneEvidence['images'] = []
    for (const assetId of coverage.imageAssetIds) {
      this.sourceOrSupplement(root.id, projectId, canvasId, artifact, scene, assetId)
      const sha256 = await this.image(canvasId, assetId, signal), view = this.views.get(agent)?.get(assetId)
      if (!view || view.canvasId !== canvasId || view.taskId !== taskId || view.sha256 !== sha256 ||
        view.step >= (this.steps.get(agent) ?? 0))
        return fail('须先用canvas_view_image读取本批真实图片，在下一次模型请求看到图片后逐项保存覆盖结论', 'AGENT_SCENE_IMAGE_UNSEEN')
      images.push({ assetId, sha256 })
    }
    return { canvasId, images }
  }
  /** Recheck exact evidence, including supplements, at every child preparation/handoff. */
  private async parent(root: Agent, projectId: string, canvasId: string, artifact: CreativeArtifact, scene: Scene, ref: SceneRef,
    workspace: AgentWorkspace, signal: AbortSignal) {
    if (!scene.parentId) {
      if (ref.parentAssetIds || ref.parentCoverageId) return fail('根场景不能伪填父图或覆盖回执')
      return
    }
    const parent = artifact.scenePlan!.scenes.find((item) => item.id === scene.parentId)!
    const ids = ref.parentAssetIds ?? []
    if (!ids.length || new Set(ids).size !== ids.length) return fail('派生场景必须引用具体父图，先生成父场景', 'AGENT_SCENE_PARENT_PENDING')
    if (!this.includesOriginal(root.id, projectId, canvasId, artifact, parent, ids))
      return fail('派生参考必须包含该父场景真实原全景，不能仅连补图')
    for (const id of ids) {
      this.sourceOrSupplement(root.id, projectId, canvasId, artifact, parent, id)
      await this.image(canvasId, id, signal)
    }
    // Missing coverage may be repaired using actual parent images, without a circular consent/coverage gate.
    if (scene.relation === 'coverage-supplement') return
    if (!ref.parentCoverageId) return fail('派生前须完成父全景四周、顶底及接缝检查', 'AGENT_SCENE_COVERAGE_REQUIRED')
    const result = this.creative.artifact(projectId, ref.parentCoverageId), coverage = result.sceneCoverage, evidence = result.sceneEvidence
    if (!coverage || !evidence || result.status === 'rejected' || result.needsReview || coverage.planArtifactId !== artifact.id ||
      coverage.sceneId !== parent.id || evidence.canvasId !== canvasId)
      return fail('父全景覆盖缺失或尚有缺区，先检查或补图；21:9不等于720°', 'AGENT_SCENE_COVERAGE_REQUIRED')
    if (!completeCoverage(coverage)) {
      const missing = Object.entries(coverage.checks).filter(([, check]) => check.status !== 'covered').map(([area]) => area)
      return fail(`父全景覆盖尚不完整，缺区：${missing.join('、')}；先完成已声明的覆盖补图和真实检查，不能改 root/other 或删除 sceneRef 绕过`, 'AGENT_SCENE_COVERAGE_REQUIRED')
    }
    await workspace.verify(root, result.file, signal)
    if (coverage.imageAssetIds.some((id) => !ids.includes(id)) || ids.some((id) => !coverage.imageAssetIds.includes(id)))
      return fail('父图清单须与实际覆盖回执一致，不能混入其他场景或换图')
    for (const id of coverage.imageAssetIds) {
      if (evidence.images.find((image) => image.assetId === id)?.sha256 !== await this.image(canvasId, id, signal))
        return fail('已检查的父图内容已变化，须重新检查', 'AGENT_SCENE_COVERAGE_STALE')
    }
  }
  /** Shared read-only admission for delegation and the final write; it never saves scene intents. */
  async preflight(root: Agent, projectId: string, canvasId: string, node: Pick<CanvasNode, 'id' | 'kind'>,
    references: readonly { source: string; assetId: string }[], explicit: SceneRef | undefined, purpose: ImagePurpose | undefined,
    workspace: AgentWorkspace, signal: AbortSignal, granted?: readonly string[]) {
    signal.throwIfAborted()
    const previous = this.latest(root.id, canvasId, node.id), ref = explicit ?? previous?.ref
    if (!ref) {
      if (purpose === 'scene-panorama' || purpose === 'scene-detail') return fail('场景生图必须绑定结构化sceneRef，不能独立创建多个同源房间', 'AGENT_SCENE_PLAN_REQUIRED')
      return undefined
    }
    if (node.kind !== 'image-generation') return fail('sceneRef仅用于场景生图')
    if (previous && explicit && (previous.ref.sceneId !== explicit.sceneId || previous.ref.artifactId !== explicit.artifactId))
      return fail('既有场景节点不能改成另一场景身份，请创建新节点')
    const { artifact, scene } = this.plan(projectId, ref)
    if (purpose && purpose !== scene.imagePurpose)
      return fail(`imagePurpose与场景计划不一致：目标场景是 ${scene.imagePurpose}；细节图须在专业计划中声明独立 detail 条目并指向真实全景父级，不能复用根场景 ID 或用 other 绕过`)
    if (granted && [ref.artifactId, ref.parentCoverageId].some((id) => id && !granted.includes(id)))
      return fail('场景计划及覆盖回执须显式授权给本批执行者', 'CREATIVE_SCOPE')
    await workspace.verify(root, artifact.file, signal)
    await this.parent(root, projectId, canvasId, artifact, scene, ref, workspace, signal)
    if ((ref.parentAssetIds ?? []).some((id) => !references.some((reference) => reference.assetId === id)))
      return fail('父场景真实图片须通过references和提示词@标签同次连入')
    return { artifact, scene, ref }
  }
  async prepare(root: Agent, projectId: string, canvasId: string, node: CanvasNode, references: readonly { source: string; assetId: string }[],
    explicit: SceneRef | undefined, purpose: ImagePurpose | undefined, workspace: AgentWorkspace, signal: AbortSignal, granted?: readonly string[]) {
    const checked = await this.preflight(root, projectId, canvasId, node, references, explicit, purpose, workspace, signal, granted)
    if (!checked) return undefined
    const { artifact, scene, ref } = checked
    const state = this.service.store.state(canvasId), model = this.service.store.listModels().find((model) => model.id === node.modelId)
    if (!model) return fail('场景模型不可用')
    if (scene.parentId && (!model.capabilities.referenceKinds.includes('image') || model.capabilities.maxReferences < references.length))
      return fail('所选模型无法容纳真实父图参考，请重新选型或调整经过核验的覆盖方案', 'AGENT_SCENE_MODEL_REQUIRED')
    const mentions = new Set(promptParts(node.prompt).flatMap((part) => part.kind === 'mention' ? [part.assetId] : []))
    if (references.some((ref) => !mentions.has(ref.assetId))) return fail('场景参考须逐份用真实@标签说明用途')
    const generationHash = sceneGenerationHash(node, references.map((ref) => ref.assetId), state)
    const sourceSignature = () => {
      const live = this.service.store.state(canvasId), ids = new Set(ref.parentAssetIds ?? [])
      const pending = [...ids]
      while (pending.length) {
        const id = pending.pop()!, asset = live.assets.find((asset) => asset.id === id)
        const task = live.tasks.find((task) => task.id === asset?.taskId && task.resultIds.includes(id))
        for (const dependency of task?.snapshot.referenceIds ?? []) if (!ids.has(dependency)) {
          if (ids.size >= 1000) return fail('场景来源核对范围过大，请拆分')
          ids.add(dependency); pending.push(dependency)
        }
      }
      return hash({ assets: live.assets.filter((asset) => ids.has(asset.id)),
        tasks: live.tasks.filter((task) => task.resultIds.some((id) => ids.has(id))),
        nodes: live.graph.nodes.filter((source) => live.assets.some((asset) => ids.has(asset.id) && (asset.nodeId === source.id || source.assetId === asset.id))).map((source) => source.id).sort() })
    }
    const signature = sourceSignature()
    const guard = () => {
      signal.throwIfAborted()
      const current = this.plan(projectId, ref)
      if (hash(current.artifact) !== hash(artifact) || signature !== sourceSignature())
        return fail('场景计划或父图状态已变化，请重新核对', 'AGENT_SCENE_COVERAGE_STALE')
      if (ref.parentCoverageId) {
        const result = this.creative.artifact(projectId, ref.parentCoverageId)
        if (result.status === 'rejected' || result.needsReview) return fail('覆盖回执已失效')
      }
    }
    return { ref, purpose: scene.imagePurpose, generationHash, guard,
      saveIntent: async () => {
        guard()
        if (!this.bindings.some((binding) => binding.rootId === root.id && binding.projectId === projectId && binding.canvasId === canvasId &&
          binding.nodeId === node.id && binding.generationHash === generationHash && hash(binding.ref) === hash(ref))) {
          if (this.bindings.length >= 10000) return fail('场景来源记录容量已满；已有记录保留')
          this.bindings.push({ rootId: root.id, projectId, canvasId, nodeId: node.id, ref: structuredClone(ref), generationHash, createdAt: Date.now() })
        }
        await this.persist()
        guard()
      } }
  }
}
