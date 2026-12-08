import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { StepNote, ActiveSpecialistRoleSchema } from '../../shared/agent'
import { CreativeTaskSchema, SpecialistResultSchema } from '../../shared/creative'
import { ExecutionBatchSchema, ParallelExecutionSchema, executionIntent, type ExecutionBatch } from '../../shared/execution'
import type { CreativeToolsContext } from './creativeTools'
import { CanvasError } from '../store'
import { hash } from '../persistence/database'
import { agentDisplayName } from '../../shared/collaboration'
import { executionResources, executionGroup, independentCreateBatches } from './executionScheduler'
import { taskSkills, capabilities } from './capabilities'
import { planningKinds, matchingPromptSkills, MODEL_PROMPT_SKILLS } from './modelPromptSkills'
import { audioSubmissionIdentity } from './audioAuthorization'
import { isTtsParams } from '../../shared/contracts'
import { artifactReceipt } from './handoffStore'
import { collaborationText } from './collaboration'
import { prepareExecutionNode, creativeUpdate } from './executionPreparation'
import type { PlanningModel } from './modelSelection'
import { connectAssetReference } from '../../shared/referenceConnection'
import { verifyPropSelection, verifyPropNode } from './props'

const failureCode = (error: unknown) => {
  const code = (error as { code?: unknown } | null)?.code
  return typeof code === 'string' && /^[a-z0-9_.-]{1,80}$/i.test(code) ? code : 'SPECIALIST_DELIVERY_FAILED'
}

const DraftOutput = { type: 'object' as const, properties: {
  kind: { type: 'string' as const, enum: ['brief', 'asset-spec', 'storyboard', 'shot-plan', 'audio-plan', 'review'] },
  title: { type: 'string' as const }, content: { type: 'string' as const },
  dependencies: { type: 'array' as const, items: { type: 'string' as const } },
  assetIds: { type: 'array' as const, items: { type: 'string' as const } },
}, required: ['kind', 'title', 'content', 'dependencies', 'assetIds'], additionalProperties: false }
export const SpecialistOutput = { type: 'object' as const, properties: { result: { oneOf: [
  { type: 'object' as const, properties: {
    artifactId: { type: 'string' as const }, summary: { type: 'string' as const },
    remaining: { type: 'array' as const, items: { type: 'string' as const } },
  }, required: ['artifactId'], additionalProperties: false },
  DraftOutput,
] } }, required: ['result'], additionalProperties: false }
const ExecutionOutput = { type: 'object' as const, properties: {
  status: { type: 'string' as const, enum: ['completed', 'blocked'] }, summary: { type: 'string' as const },
}, required: ['status', 'summary'], additionalProperties: false }
export function installDelegationTools(deps: CreativeToolsContext) {
  const { ctx, coordinator, tool, admission, projectFor, workspace, document } = deps
  tool('canvas_specialist', `按批次委派专业任务。长任务必须以workUnits声明最多12个有序小单元{id,title,task}，每单元只处理一组可独立保存的成果；省略兼容单单元。宿主用独立上下文顺序执行，同批最多自动续接2次，只继续真实缺口，不重放已保存成果或生成任务。正式shots先选视频模型，assets生成规格先选图片模型并声明imagePurposes：character-multiview/prop-multiview为16:9，scene-panorama为21:9，scene-detail/other按用途。宿主注入本批比例要求、实时能力与族Skill。modelKinds声明其他模型任务；换型/用途用新批复核。专业角色只保存成果。音色查找voice暂时禁用，参考音频由主级协调、audio准备规格。各角色Skill目录：${JSON.stringify(Object.fromEntries(ActiveSpecialistRoleSchema.options.map((role) => [role, capabilities(role).skills])))}`, CreativeTaskSchema.extend({ ...StepNote, role: ActiveSpecialistRoleSchema }), async (args, exec) => {
    admission(exec)
    const kinds = planningKinds(args.role, args.skillNames, args.modelKinds)
    if (args.role === 'assets' && kinds.includes('image') && !args.imagePurposes?.length)
      throw new CanvasError('正式资产生图规格须声明 imagePurposes：人物多视图、物品多视图、场景全景、场景细节或其他用途', 409, 'AGENT_IMAGE_PURPOSE_REQUIRED')
    if (args.imagePurposes && !kinds.includes('image')) kinds.push('image')
    const planningModels = kinds.map((kind) => coordinator.generationModels.pin(exec.agent, kind, kind === 'image' ? args.imagePurposes : []))
    const matching = matchingPromptSkills(args.role, planningModels)
    if (args.skillNames?.some((name) => Object.values(MODEL_PROMPT_SKILLS).includes(name) && !matching.includes(name)))
      throw new CanvasError('委派的提示词方法与用户已选模型不匹配', 409, 'AGENT_MODEL_SKILL_MISMATCH')
    const skillNames = taskSkills(args.role, [...args.skillNames ?? [], ...matching])
    const c = coordinator.session(exec.agent.id).canvas, project = await projectFor(exec, c)
    const root = coordinator.rootAgent(exec.agent), cwd = await workspace.root(root, exec.signal)
    const checkWorkspace = async () => {
      admission(exec)
      coordinator.generationModels.assertPlan(exec.agent, planningModels)
      if (await workspace.root(root, exec.signal) !== cwd) throw new CanvasError('成果交接期间工作区已切换', 409, 'WORKSPACE_CHANGED')
    }
    const key = `${project.id}:specialist:${args.operationId}`, baseRevision = c ? coordinator.canvas.store.state(c.canvasId).graphRevision : null
    const continuation = args.continuationTaskId ? coordinator.creative.run(project.id, args.continuationTaskId) : undefined
    if (args.continuationTaskId && (!continuation || continuation.state === 'running' || continuation.id === args.operationId ||
      continuation.role !== args.role || continuation.artifactOutputIds.some((id) => !args.artifactIds.includes(id))))
      throw new CanvasError('续接必须核对已结束的同角色原批次，并显式授权其已保存成果', 409, 'CREATIVE_CONTINUATION')
    const binding = { projectId: project.id, taskId: args.operationId, sourceIds: args.sourceIds, artifactIds: args.artifactIds,
      nodeIds: args.nodeIds, assetIds: args.assetIds, skillNames, planningModels, handoffRefs: args.handoffRefs }
    const value = await coordinator.specialist(exec.agent, key, { ...args, planningModels }, async () => {
      const state = c ? coordinator.canvas.store.state(c.canvasId) : null
      if (args.nodeIds.some((id) => !state?.graph.nodes.some((n) => n.id === id)) || args.assetIds.some((id) => !state?.assets.some((a) => a.id === id))) throw new CanvasError('专业任务引用的节点或素材不存在')
      const run = coordinator.creative.begin(project.id, args.operationId, args.role, { ...args, planningModels }, args.task, args.sourceIds, args.artifactIds)
      if (run.state !== 'running') throw new CanvasError('该批次已结束；请读取进度后以新任务 ID 继续', 409, 'SPECIALIST_INCOMPLETE')
      const execution = { units: (args.workUnits ?? [{ id: 'task', title: args.note || args.task.slice(0, 80), task: args.task }])
        .map((unit) => ({ ...unit, completed: false })), continuations: 0, attempts: [] as NonNullable<typeof run.execution>['attempts'] }
      coordinator.creative.execution(project.id, args.operationId, execution)
      await coordinator.creative.persist()
      let unitIndex = 0, noProgress = 0, pending: string[] = []
      const referenceReleases: Array<() => void> = []
      try {
        for (const ref of args.handoffRefs ?? []) referenceReleases.push(coordinator.handoffs.lease({ rootId: root.id, projectId: project.id, taskId: ref.taskId }, [ref.refId]))
        while (unitIndex < execution.units.length) {
      await checkWorkspace()
      const unit = execution.units[unitIndex], before = coordinator.creative.run(project.id, args.operationId)!
      const attemptBinding = { ...binding, artifactIds: [...new Set([...args.artifactIds, ...before.artifactOutputIds])] }
      const id = randomUUID() as typeof exec.agent.id
      coordinator.collaboration.dispatch({ id: args.operationId, rootId: exec.agent.id, projectId: project.id, canvasId: c?.canvasId,
        parentCallId: exec.callId, childId: id, role: args.role, title: args.note || args.task.slice(0, 80), task: args.task,
        sourceRefs: args.sourceIds.map((id) => { const s = coordinator.creative.source(project.id, id); return { id, title: s.name, version: s.version } }),
        inputRefs: args.artifactIds.map((id) => { const a = coordinator.creative.artifact(project.id, id); return { id, title: a.draft.title, version: a.version } }),
        nodeIds: args.nodeIds, commandCount: 0 })
      if (execution.attempts.length) coordinator.collaboration.continueTask(args.operationId, id, unit.title)
      const attempt = { childId: id, unitId: unit.id, artifactIds: [] as string[], startedAt: Date.now(),
        stopReason: undefined as string | undefined, code: undefined as string | undefined, endedAt: undefined as number | undefined }
      execution.attempts.push(attempt)
      coordinator.creative.execution(project.id, args.operationId, execution)
      await coordinator.creative.persist()
      await coordinator.collaboration.persist()
      const release = coordinator.prepareChild(id, exec.agent.id, args.role, attemptBinding)
      let child: Awaited<ReturnType<typeof ctx.subagents.startActivation>> | undefined
      let detach = () => {}
      const abort = () => { void child?.dispose().catch(() => {}) }
      try {
        child = await ctx.subagents.startActivation({ provider: 'spawn', childId: id, delivery: 'caller', signal: exec.signal, label: agentDisplayName(args.role),
          request: { parent: exec.agent, agentPreset: `canvas-${args.role}`, agentOptions: coordinator.route(exec.agent), maxDepth: 1, outputSchema: SpecialistOutput,
            prompt: [{ type: 'text', text: JSON.stringify({
              task: unit.task, overallTask: args.task, propRefs: args.propRefs, workUnit: { id: unit.id, title: unit.title, index: unitIndex + 1,
                total: execution.units.length, remaining: pending, continuation: execution.continuations,
                completedUnits: execution.units.filter((unit) => unit.completed).map(({ id, title }) => ({ id, title })),
                instruction: '只完成当前小单元；已保存部分只读取复用，不重写。续接只处理remaining和已保存成果核实的缺口。无保存时可重新处理当前小单元，但不能声称恢复隐藏推理。' },
              binding: attemptBinding, canvasId: c?.canvasId, revision: baseRevision,
              completion: { suggestedArtifactId: randomUUID(), instruction: '按自然小段，正文约4000–6000字前即保存最小完整成果；后段依赖实际前段ID。用creative_progress检查点记录已保存ID/当前单元已完成项/当前单元未完成范围，勿等到全文结束才保存。taskId仅标识批次，每份成果用独立artifactId。保存后只以{"result":{"artifactId":"实际保存回执ID","summary":"800字以内","remaining":[]}}结束；有未完成项必须写remaining，不能冒充当前单元完成。未保存才允许完整草稿交接，宿主保存后仍只回短回执。' },
              checkpoint: before.checkpoint,
              continuation: continuation ? { taskId: continuation.id, state: continuation.state,
                artifactOutputIds: continuation.artifactOutputIds, checkpoint: continuation.checkpoint, progress: continuation.progress,
                instruction: '只继续已核实缺口，复用获授成果；原readRanges不算本批已读，不重创已有内容。' } : undefined,
              sources: args.sourceIds.map((id) => { const { sections, ...s } = coordinator.creative.source(project.id, id); return { ...s, sectionCount: sections.length } }),
              artifacts: attemptBinding.artifactIds.map((id) => { const a = coordinator.creative.artifact(project.id, id); return { id, title: a.draft.title, kind: a.draft.kind, version: a.version, status: a.status, needsReview: a.needsReview } }),
              facts: { nodes: state?.graph.nodes.filter((n) => args.nodeIds.includes(n.id)) ?? [], assets: state?.assets.filter((a) => args.assetIds.includes(a.id)) ?? [] },
            }) }] } })
        const agent = ctx.agents.get(child.childId)
        if (!agent) throw new CanvasError('专业 Agent 未正确挂载')
        coordinator.register(agent, args.role, exec.agent.id); coordinator.bind(agent, attemptBinding)
        detach = coordinator.trackChild(exec.agent.id, () => child!.dispose())
        exec.signal.addEventListener('abort', abort, { once: true })
        const result = await child.result
        attempt.stopReason = result.stopReason
        attempt.endedAt = Date.now()
        attempt.artifactIds = coordinator.creative.run(project.id, args.operationId)!.artifactOutputIds.filter((id) => !before.artifactOutputIds.includes(id))
        if (result.diagnostic) Object.assign(attempt, { diagnostic: collaborationText(result.diagnostic, 2000) })
        admission(exec)
        noProgress = attempt.artifactIds.length ? 0 : noProgress + 1
        const parsedResult = SpecialistResultSchema.safeParse(result.structured)
        if (result.stopReason !== 'completed' || !parsedResult.success) {
          const progress = coordinator.creative.run(project.id, args.operationId)!
          const reason = result.stopReason === 'max-tokens' ? 'CHILD_OUTPUT_LIMIT'
            : result.stopReason === 'completed' ? 'INVALID_STRUCTURED_RESULT' : 'CHILD_INCOMPLETE'
          const summary = reason === 'CHILD_OUTPUT_LIMIT' ? '子 Agent 输出额度已用完，未完成最终交付。'
            : reason === 'INVALID_STRUCTURED_RESULT' ? '子 Agent 返回的交付格式无效。' : '子 Agent 已中断或未完成交付。'
          attempt.code = reason
          pending = progress.checkpoint?.remaining.length ? progress.checkpoint.remaining : ['当前单元未完成范围，须核对已保存成果']
          if (reason === 'CHILD_OUTPUT_LIMIT' && execution.continuations < 2 && noProgress < 2) {
            execution.continuations++
            coordinator.creative.execution(project.id, args.operationId, execution)
            coordinator.creative.update(project.id, args.operationId, 'running', '子级输出用完；保留成果并有限续接当前单元缺口')
            await coordinator.creative.persist()
            continue
          }
          const value = { taskId: args.operationId, status: 'blocked', completed: false, reason, stopReason: result.stopReason,
            summary: `${summary}${progress.artifactOutputIds.length ? '已有分段成果保留，请核对后只续接缺口。' : '没有已保存成果，无法恢复未保存的内容。'}`,
            artifactOutputIds: progress.artifactOutputIds, checkpoint: progress.checkpoint,
            remaining: [...pending, ...execution.units.slice(unitIndex + 1).map((unit) => unit.title)],
            execution,
            hint: '没有主 Agent 输入超限证据；不要重派原批次，不读取隐藏思考恢复内容。' }
          coordinator.creative.execution(project.id, args.operationId, execution)
          coordinator.creative.update(project.id, args.operationId, 'blocked', value.summary, value)
          await coordinator.creative.persist()
          coordinator.collaboration.returned(args.operationId, 'blocked', value.summary)
          await coordinator.collaboration.persist()
          return value
        }
        const parsed = parsedResult.data, completion = 'result' in parsed ? parsed.result : parsed
        const value = await coordinator.serial(async () => {
          await checkWorkspace()
          const progress = coordinator.creative.run(project.id, args.operationId)!
          let artifact: ReturnType<typeof coordinator.creative.artifact> | undefined
          if ('artifactId' in completion) {
            if (!progress.artifactOutputIds.includes(completion.artifactId)) throw new CanvasError('交接成果必须是本批次实际保存的产出', 403, 'CREATIVE_SCOPE')
            artifact = coordinator.creative.artifact(project.id, completion.artifactId)
          } else {
            // Compare canonical drafts, not Markdown footers. Legacy mixed IDs remain readable.
            artifact = progress.artifactOutputIds.map((id) => coordinator.creative.artifact(project.id, id))
              .find((saved) => hash(saved.draft) === hash(completion))
          }
          if (artifact && (artifact.taskId !== args.operationId ||
            !execution.attempts.some((item) => item.unitId === unit.id && item.artifactIds.includes(artifact!.id))))
            throw new CanvasError('交接成果不属于当前工作单元的实际产出', 403, 'CREATIVE_SCOPE')
          const draft = artifact?.draft ?? completion
          if ('artifactId' in draft) throw new CanvasError('交接成果不存在', 403, 'CREATIVE_SCOPE')
          if (draft.dependencies.some((id) => !args.artifactIds.includes(id) && !progress.artifactOutputIds.includes(id)) ||
            draft.assetIds.some((id) => !args.assetIds.includes(id))) throw new CanvasError('专业结果超出委派范围', 403, 'CREATIVE_SCOPE')
          if (artifact) await workspace.verify(root, artifact.file, exec.signal)
          else {
            const artifactId = randomUUID()
            const readRanges = coordinator.readRanges(agent)
            const file = await document(exec, artifactId, draft.title, `# ${draft.title}\n\n${draft.content}\n\n专业草稿：${args.role}；状态：待用户认可。\n来源：${JSON.stringify(readRanges)}\n依赖：${draft.dependencies.join(', ')}\n`, '其他', c ?? undefined, cwd)
            await checkWorkspace()
            artifact = coordinator.creative.saveArtifact({ id: artifactId, projectId: project.id, taskId: args.operationId,
              draft, sources: readRanges.slice(0, 100), version: 1, author: agent.id, createdAt: Date.now(), status: 'draft', file })
          }
          await checkWorkspace()
          const checkpoint = coordinator.creative.run(project.id, args.operationId)!.checkpoint
          const remaining = [...new Set([...checkpoint?.remaining ?? [], ...('remaining' in completion ? completion.remaining ?? [] : [])])]
          const value = { ...artifactReceipt(artifact, 'summary' in completion ? completion.summary : undefined), baseRevision,
            completed: remaining.length === 0, remaining, checkpoint,
            stale: !!c && coordinator.canvas.store.state(c.canvasId).graphRevision !== baseRevision,
            artifactOutputIds: coordinator.creative.run(project.id, args.operationId)!.artifactOutputIds,
            planningModels: planningModels.map(({ kind, modelId, approvalId, fingerprint }) => ({ kind, modelId, approvalId, fingerprint })) }
          return value
        })
        attempt.artifactIds = coordinator.creative.run(project.id, args.operationId)!.artifactOutputIds.filter((id) => !before.artifactOutputIds.includes(id))
        if (attempt.artifactIds.length) noProgress = 0
        if (value.completed) {
          unit.completed = true; unitIndex++; pending = []; noProgress = 0
          coordinator.creative.checkpoint(project.id, args.operationId, { artifactIds: value.artifactOutputIds.slice(-100),
            completed: execution.units.filter((unit) => unit.completed).map((unit) => unit.title), remaining: [] })
        } else {
          pending = value.remaining
          attempt.code = 'SPECIALIST_PARTIAL'
          if (attempt.artifactIds.length && execution.continuations < 2) {
            execution.continuations++
            coordinator.creative.execution(project.id, args.operationId, execution)
            await coordinator.creative.persist()
            continue
          }
        }
        coordinator.creative.execution(project.id, args.operationId, execution)
        if (value.completed && unitIndex < execution.units.length) {
          coordinator.creative.update(project.id, args.operationId, 'running', `已完成 ${unitIndex}/${execution.units.length} 个工作单元`)
          await coordinator.creative.persist()
          continue
        }
        const finalValue = { ...value, execution, remaining: [...value.remaining, ...execution.units.slice(unitIndex + (value.completed ? 0 : 1)).map((unit) => unit.title)],
          checkpoint: coordinator.creative.run(project.id, args.operationId)!.checkpoint }
        coordinator.creative.update(project.id, args.operationId, value.completed ? 'completed' : 'blocked',
          value.completed ? '本批次完成；认可状态以成果记录为准' : '已保存部分成果；自动续接已停止，仍有未完成范围', finalValue)
        await coordinator.creative.persist()
        coordinator.collaboration.returned(args.operationId, value.completed ? 'completed' : 'blocked', value.completed
          ? '专业草稿已保存并回传，等待主 Agent 处理及用户认可' : '部分成果已保存，仍有未完成范围')
        await coordinator.collaboration.persist(); return finalValue
      } catch (error) {
        attempt.code = failureCode(error)
        attempt.endedAt = Date.now()
        attempt.artifactIds = coordinator.creative.run(project.id, args.operationId)!.artifactOutputIds.filter((id) => !before.artifactOutputIds.includes(id))
        coordinator.creative.execution(project.id, args.operationId, execution)
        throw error
      } finally { release(); exec.signal.removeEventListener('abort', abort); detach(); await child?.dispose() }
        }
        throw new CanvasError('专业任务未返回最终成果', 409, 'SPECIALIST_INCOMPLETE')
      } catch (error) {
        const reason = failureCode(error)
        coordinator.creative.update(project.id, args.operationId, exec.signal.aborted ? 'interrupted' : 'blocked',
          `本批次未完整完成（${reason}）；请核对实际已保存成果后继续`, { taskId: args.operationId, reason, completed: false,
            artifactOutputIds: coordinator.creative.run(project.id, args.operationId)?.artifactOutputIds ?? [], execution })
        await coordinator.creative.persist()
        coordinator.collaboration.returned(args.operationId, exec.signal.aborted ? 'interrupted' : 'blocked', '本批次未完整完成；已有成果与公开过程保留')
        await coordinator.collaboration.persist(); throw error
      } finally { referenceReleases.forEach((release) => release()) }
    }, { signal: exec.signal, preflight: async () => {
      if (args.propRefs && (args.role !== 'assets' || !args.imagePurposes?.includes('prop-multiview')))
        throw new CanvasError('propRefs仅用于资产角色的正式物品生图规格', 403, 'CREATIVE_SCOPE')
      if (args.role === 'assets' && args.imagePurposes?.includes('prop-multiview'))
        await verifyPropSelection(coordinator, workspace, root, project.id, args.propRefs ?? [], args.artifactIds, exec.signal)
    } })
    const file = (value as { file?: Parameters<typeof workspace.verify>[1] }).file
    if (file) await workspace.verify(root, file, exec.signal)
    await checkWorkspace()
    // Old ledgers may contain full drafts. Keep their stored identities; project only a short reply.
    const legacy = value as { artifactId?: string; draft?: unknown; summary?: string }
    if (legacy.draft && legacy.artifactId) return { ...artifactReceipt(coordinator.creative.artifact(project.id, legacy.artifactId), legacy.summary),
      completed: true, baseRevision, legacyReceipt: true }
    return value
  })
  const receiptsFor = (args: ExecutionBatch, canvasId: string) => args.commands.map((command) => ({
    tool: command.tool, operationId: command.input.operationId,
    receipt: (coordinator.ledger.receipt(`${canvasId}:execution:${command.input.operationId}`, { tool: command.tool, input: executionIntent(command.input) })?.value as { result: unknown } | undefined)?.result ?? null,
  }))
  const validateBatch = (args: ExecutionBatch, canvasId: string) => {
    if (new Set(args.commands.map((command) => command.input.operationId)).size !== args.commands.length) throw new CanvasError('执行清单中的操作 ID 必须唯一')
    if (args.commands.some((command) => command.input.canvasId && command.input.canvasId !== canvasId)) throw new CanvasError('执行清单不属于受控画布', 409, 'AGENT_SESSION_BUSY')
    if (args.commands.some((command) => command.tool === 'canvas_generate') && !args.allowTts) throw new CanvasError('本批次未获得音频执行授权', 403, 'AGENT_EXECUTION_SCOPE')
    for (const command of args.commands) if ('sceneRef' in command.input && command.input.sceneRef) {
      const ref = command.input.sceneRef
      if ([ref.artifactId, ref.parentCoverageId].some((id) => id && !args.artifactIds.includes(id)))
        throw new CanvasError('精确执行批次须显式授权场景计划和父全景覆盖回执', 403, 'CREATIVE_SCOPE')
    }
    for (const command of args.commands) if ('propRef' in command.input && command.input.propRef &&
      !args.artifactIds.includes(command.input.propRef.artifactId))
      throw new CanvasError('精确执行批次须显式授权物品筛选计划', 403, 'CREATIVE_SCOPE')
  }
  const preflightBatch = async (args: ExecutionBatch, exec: Parameters<typeof admission>[0], projectId: string,
    inputRevision: number, scenes = true, inheritedPlans?: PlanningModel[]) => {
    const control = coordinator.attached(exec.agent), state = coordinator.canvas.store.state(control.canvasId)
    validateBatch(args, control.canvasId)
    if (Math.min(...args.commands.map((command) => command.input.revision)) !== inputRevision)
      throw new CanvasError('执行清单引用了旧修订，请主 Agent 先读取当前画布', 409, 'GRAPH_CONFLICT')
    coordinator.generationModels.assertPlan(exec.agent, inheritedPlans)
    coordinator.videoSound.batch(exec.agent, control, args.commands)
    const shadow = { ...state, graph: structuredClone(state.graph) }, plans: PlanningModel[] = []
    for (const [index, command] of args.commands.entries()) {
      try {
        admission(exec)
        if (command.tool === 'canvas_import_media') {
          await coordinator.canvas.mediaImports.preflight(control.canvasId, command.input, {
            signal: exec.signal, guard: () => admission(exec),
          })
          continue
        }
        if (command.tool === 'canvas_connect') {
          shadow.graph = connectAssetReference(shadow.graph, command.input.source, command.input.target, command.input.assetId,
            shadow.assets, shadow.tasks, coordinator.canvas.store.listModels(), command.input.operationId)
          continue
        }
        if (command.tool === 'canvas_generate') {
          const node = shadow.graph.nodes.find((n) => n.id === command.input.nodeId)
          if (node && isTtsParams(node.params) && node.params.service === 'seed-audio') {
            const model = coordinator.generationModels.requireAudio(exec.agent, coordinator.canvas.store.seedAudio.service().model.id)
            coordinator.audioAuthorization.require(exec.agent, control, audioSubmissionIdentity(node, shadow.graph, shadow.assets, model))
            await coordinator.canvas.prepareSeedAudio(control.canvasId, node, shadow.graph, shadow.assets, exec.signal)
            const plan = coordinator.generationModels.pin(exec.agent, 'audio')
            if (!plans.some((p) => p.kind === 'audio')) plans.push(plan)
          }
          continue
        }
        if (command.tool !== 'canvas_create_node' && command.tool !== 'canvas_update_node') continue
        const input = command.input
        const edit = prepareExecutionNode(coordinator, coordinator.rootAgent(exec.agent), control, shadow, command,
          () => randomUUID(), undefined, true)
        if (edit.creative && isTtsParams(edit.node.params) && edit.node.params.service === 'seed-audio' && !plans.some((p) => p.kind === 'audio'))
          plans.push(coordinator.generationModels.pin(exec.agent, 'audio'))
        if (edit.creative) await verifyPropNode(coordinator, workspace, coordinator.rootAgent(exec.agent), projectId,
          control.canvasId, edit.node, input.imagePurpose, input.propRef, args.artifactIds, exec.signal)
        if (edit.creative && edit.model) {
          const kind = edit.model.kind as 'image' | 'video'
          const purposes = kind === 'image' ? args.commands.flatMap((entry) =>
            'imagePurpose' in entry.input && entry.input.imagePurpose ? [entry.input.imagePurpose] : []) : []
          const plan = coordinator.generationModels.pin(exec.agent, kind, purposes)
          if (!plans.some((p) => p.kind === kind)) plans.push(plan)
        }
        if (scenes && (command.tool === 'canvas_create_node' || creativeUpdate(command)))
          await coordinator.scenes.preflight(coordinator.rootAgent(exec.agent), projectId, control.canvasId, edit.node, edit.references,
            input.sceneRef, input.imagePurpose, workspace, exec.signal, args.artifactIds)
        shadow.graph = { ...shadow.graph, nodes: shadow.graph.nodes.filter((n) => n.id !== edit.node.id).concat(edit.node),
          edges: shadow.graph.edges.concat(edit.edges) }
        admission(exec)
      } catch (error) {
        const code = error instanceof CanvasError ? error.code : 'AGENT_EXECUTION_INPUT_INVALID'
        const message = error instanceof Error ? error.message : '输入未通过校验'
        throw new CanvasError(`执行清单预检失败：第 ${index + 1} 项 ${command.input.operationId}（${code}）。${message}。请主级修正缺口后再交接，勿用换 ID/删字段重复探路`, error instanceof CanvasError ? error.status : 400, code)
      }
    }
    coordinator.generationModels.assertPlan(exec.agent, plans)
    return plans
  }
  const execute = async (args: ExecutionBatch, exec: Parameters<typeof admission>[0], inputRevision?: number, inheritedPlans?: PlanningModel[]) => {
    const c = coordinator.attached(exec.agent); coordinator.assert(exec.agent, c)
    const admittedRevision = inputRevision ?? coordinator.canvas.store.state(c.canvasId).graphRevision
    const project = await projectFor(exec, c)
    validateBatch(args, c.canvasId)
    const key = `${project.id}:execution-batch:${args.operationId}`
    let planningModels: PlanningModel[] = []
    return coordinator.specialist(exec.agent, key, args, async () => {
      coordinator.generationModels.assertPlan(exec.agent, planningModels)
      coordinator.creative.begin(project.id, args.operationId, 'executor', args, args.task, [], args.artifactIds)
      await coordinator.creative.persist()
      const id = randomUUID() as typeof exec.agent.id
      coordinator.collaboration.dispatch({ id: args.operationId, rootId: exec.agent.id, projectId: project.id, canvasId: c.canvasId,
        parentCallId: exec.callId, childId: id, role: 'executor', title: args.note || args.task.slice(0, 80), task: args.task,
        sourceRefs: [], inputRefs: args.artifactIds.map((id) => { const a = coordinator.creative.artifact(project.id, id); return { id, title: a.draft.title, version: a.version } }),
        nodeIds: args.commands.flatMap((command) => {
          const input = command.input as { nodeId?: string; source?: string; target?: string }
          return [input.nodeId, input.source, input.target].filter((id): id is string => !!id)
        }), commandCount: args.commands.length })
      await coordinator.collaboration.persist()
      const binding = { projectId: project.id, taskId: args.operationId, sourceIds: [], artifactIds: args.artifactIds, nodeIds: [], assetIds: [], handoffRefs: args.handoffRefs, planningModels }
      const release = coordinator.prepareChild(id, exec.agent.id, 'executor', binding, c, args.commands, args.allowTts, admittedRevision)
      let child: Awaited<ReturnType<typeof ctx.subagents.startActivation>> | undefined
      let detach = () => {}
      const abort = () => { void child?.dispose().catch(() => {}) }
      const referenceReleases: Array<() => void> = []
      try {
        for (const ref of args.handoffRefs ?? []) referenceReleases.push(coordinator.handoffs.lease({
          rootId: coordinator.rootAgent(exec.agent).id, projectId: project.id, taskId: ref.taskId }, [ref.refId]))
        child = await ctx.subagents.startActivation({ provider: 'spawn', childId: id, delivery: 'caller', signal: exec.signal, label: '画布执行',
          request: { parent: exec.agent, agentPreset: 'canvas-executor', agentOptions: coordinator.route(exec.agent), maxDepth: 1, outputSchema: ExecutionOutput,
            prompt: [{ type: 'text', text: JSON.stringify({ task: args.task, binding, control: c, commands: args.commands, allowTts: args.allowTts,
              modelSelections: coordinator.generationModels.selections(exec.agent) }) }] } })
        const agent = ctx.agents.get(child.childId)
        if (!agent) throw new CanvasError('画布执行 Agent 未正确挂载')
        coordinator.register(agent, 'executor', exec.agent.id); coordinator.bind(agent, binding); coordinator.grantExecution(agent, c, args.commands, args.allowTts)
        detach = coordinator.trackChild(exec.agent.id, () => child!.dispose()); exec.signal.addEventListener('abort', abort, { once: true })
        const result = await child.result
        admission(exec)
        // Structured claims are advisory. Only the host's exact operation receipts prove completion.
        const receipts = receiptsFor(args, c.canvasId)
        const completed = receipts.every((entry) => entry.receipt !== null)
        const value = { completed, receipts, failures: coordinator.executionFailures(agent), stopReason: result.stopReason, summary: result.structured,
          revision: coordinator.canvas.store.state(c.canvasId).graphRevision, taskId: args.operationId }
        coordinator.creative.update(project.id, args.operationId, completed ? 'completed' : 'blocked', completed ? '执行清单全部取得实际回执' : '执行清单部分完成；核对回执后继续，勿重提未知生成', value)
        await coordinator.creative.persist()
        coordinator.collaboration.returned(args.operationId, completed ? 'completed' : 'blocked',
          completed ? '执行清单全部取得宿主实际回执，等待主 Agent 核对' : '执行清单仍有缺失回执，等待主 Agent 处理')
        await coordinator.collaboration.persist(); return value
      } catch (error) {
        coordinator.creative.update(project.id, args.operationId, exec.signal.aborted ? 'interrupted' : 'blocked', '执行中断；实际操作回执保留，不自动重放')
        await coordinator.creative.persist()
        coordinator.collaboration.returned(args.operationId, exec.signal.aborted ? 'interrupted' : 'blocked', '执行中断；实际回执保留，不自动重放')
        await coordinator.collaboration.persist(); throw error
      } finally { referenceReleases.forEach((release) => release()); coordinator.presentation.endExecutor(id); release(); exec.signal.removeEventListener('abort', abort); detach(); await child?.dispose() }
    }, { signal: exec.signal, resources: executionResources(args.commands, coordinator.canvas.store.state(c.canvasId).graph),
      preflight: async () => { planningModels = await preflightBatch(args, exec, project.id, admittedRevision, true, inheritedPlans) } })
  }
  tool('canvas_execute', '按精确清单执行。多个独立新建节点默认分给最多4个实际画布执行实例；有本批引用、布局依赖或混合操作保持顺序。用户明确要求顺序时executionMode=serial。完成以宿主实际回执为准；其他独立任务用canvas_execute_parallel。', ExecutionBatchSchema, async (args, exec) => {
    admission(exec)
    const c = coordinator.attached(exec.agent); coordinator.assert(exec.agent, c)
    validateBatch(args, c.canvasId)
    const state = coordinator.canvas.store.state(c.canvasId), inputRevision = state.graphRevision
    const batches = independentCreateBatches(args, state.graph, coordinator.executionScheduler.capacity)
    if (!batches.length) return execute(args, exec)
    const project = await projectFor(exec, c), key = `${project.id}:execution-batch:${args.operationId}`
    const validate = () => { admission(exec); coordinator.assert(exec.agent, c) }
    let planningModels: PlanningModel[] = []
    // The original key/arguments gate replay before fan-out, including pre-upgrade receipts.
    return coordinator.specialist(exec.agent, key, args, async () => {
      coordinator.generationModels.assertPlan(exec.agent, planningModels)
      coordinator.creative.begin(project.id, args.operationId, 'executor', args, args.task, [], args.artifactIds)
      await coordinator.creative.persist()
      try {
        const group = await executionGroup(batches.map((batch) => ({ ...batch, dependsOn: [] })), exec.signal, validate, (task) => {
          const { dependsOn: _dependsOn, ...batch } = task
          return execute(batch, exec, inputRevision, planningModels)
        })
        const receipts = receiptsFor(args, c.canvasId), completed = group.completed && receipts.every((entry) => entry.receipt !== null)
        const value = { completed, receipts, revision: coordinator.canvas.store.state(c.canvasId).graphRevision, taskId: args.operationId,
          stopReason: exec.signal.aborted ? 'interrupted' : completed ? 'completed' : 'blocked',
          summary: { status: completed ? 'completed' : 'blocked', summary: completed ? '独立新建清单全部取得实际回执' : '并行清单未完整完成，请核对已有回执' },
          dispatch: { mode: 'parallel', tasks: group.tasks } }
        coordinator.creative.update(project.id, args.operationId, exec.signal.aborted ? 'interrupted' : completed ? 'completed' : 'blocked', value.summary.summary, value)
        await coordinator.creative.persist()
        return value
      } catch (error) {
        coordinator.creative.update(project.id, args.operationId, exec.signal.aborted ? 'interrupted' : 'blocked', '执行中断；实际操作回执保留，不自动重放')
        await coordinator.creative.persist(); throw error
      }
    }, { signal: exec.signal, group: true,
      preflight: async () => { planningModels = await preflightBatch(args, exec, project.id, inputRevision) } })
  })
  tool('canvas_execute_parallel', '按用户问题派发多个画布执行实例。独立节点并行，共享节点/引用排队，dependsOn 指定前置任务；每个实例只在画布内显示自身真实操作光标。不要拆分简单任务来强制并行。', ParallelExecutionSchema, async (args, exec) => {
    admission(exec)
    const c = coordinator.attached(exec.agent); coordinator.assert(exec.agent, c)
    const inputRevision = coordinator.canvas.store.state(c.canvasId).graphRevision
    const ids = args.tasks.flatMap((task) => task.commands.map((command) => command.input.operationId))
    if (new Set(ids).size !== ids.length) throw new CanvasError('不同执行任务不能共用操作 ID')
    for (const task of args.tasks) {
      if (task.commands.some((command) => command.input.canvasId && command.input.canvasId !== c.canvasId)) throw new CanvasError('执行清单不属于受控画布')
      if (!task.allowTts && task.commands.some((command) => command.tool === 'canvas_generate')) throw new CanvasError('本任务未获得音频执行授权', 403, 'AGENT_EXECUTION_SCOPE')
    }
    const validate = () => { admission(exec); coordinator.assert(exec.agent, c) }
    const project = await projectFor(exec, c)
    let planningModels: PlanningModel[] = []
    return coordinator.specialist(exec.agent, `${c.canvasId}:execution-group:${args.operationId}`, args, () =>
      executionGroup(args.tasks, exec.signal, validate, (task) => {
        const { dependsOn: _dependsOn, ...batch } = task
        return execute(batch, exec, inputRevision, planningModels)
      }), { signal: exec.signal, group: true, preflight: async () => {
        // Model decisions are global prerequisites. Scene gaps stay local to each independent branch.
        for (const task of args.tasks) planningModels.push(...await preflightBatch(task, exec, project.id, inputRevision, false))
      } })
  })
}
