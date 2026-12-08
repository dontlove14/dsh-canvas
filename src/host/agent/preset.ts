import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-system-prompt'
import type {} from '@deepseek-ai/dsh-subagent'
import type {} from '@deepseek-ai/dsh-attachment'
import type {} from '@deepseek-ai/dsh-agent-preset-registry'
import type {} from '@deepseek-ai/dsh-user-questions'
import type {} from '@deepseek-ai/dsh-working-directory'
import { Readable } from 'node:stream'
import type { ToolRunContext } from '@deepseek-ai/dsh-tools'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { MessageId } from '@deepseek-ai/dsh-llm'
import { z } from 'zod'
import { AgentRoleSchema, CreativeDraftSchema, SpecialistRoleSchema, StepNote, DocumentSchema, GENERATION_HANDOFF_REMINDER, isGenerationHandoff, type CanvasControl } from '../../shared/agent'
import { type PresentationIntent } from '../../shared/presentation'
import { CanvasNodeSchema, IdSchema, type Asset } from '../../shared/contracts'
import { connectAssetReference } from '../../shared/referenceConnection'
import { hash } from '../persistence/database'
import { CanvasError, detectMedia } from '../store'
import { submittedReferences } from './chatReferences'
import { MAIN_PROMPT, EXECUTOR_PROMPT, specialistPrompt } from './methods'
import { capabilities, taskSkills } from './capabilities'
import { CanvasSkills } from './skillLoader'
import { renderSkillContent } from '@deepseek-ai/dsh-skill'
import { EXECUTION_SCHEMAS, ReferenceExclusionsSchema, executionIntent, type ExecutionCommand } from '../../shared/execution'
import { installCreativeTools } from './creativeTools'
import { verifyPropNode } from './props'
import { installDelegationTools } from './delegation'
import { HANDOFF_BYTES } from './handoffStore'
import { ChatAudioHandleSchema } from '../../shared/chatAudio'
import type { AgentMember } from './coordinator'
import type {} from './coordinator'
import { attachmentCatalog, readUserAttachment, verifiedAttachmentStream } from './attachments'
import { AgentWorkspace, type WorkspaceFile } from './workspace'
import { createAgentCanvas } from './catalog'
import { safeName, documentName, extension } from '../media/files'
import { choiceFor } from './modelSelection'
import { ReferenceCatalog } from '../../shared/referenceCatalog'
import { WorkspaceIdSchema } from '../../shared/contracts'
import { promptReference, promptReferenceCatalog, referenceDependencyCatalog, validateAgentGeneration } from './references'
import { isMultimodalVideo } from '../../shared/modelCatalog'
import { isTtsParams, validateGraph } from '../../shared/contracts'
import { videoGenerationParams } from '../../shared/video'
import { readTaskDiagnosis, taskDiagnosisTurn, isTaskDiagnosisText } from './taskDiagnosis'
import { eventSeq, latestStageUser } from './stages'
import { STAGE_TOOLS, StageControlSchema, type StageGoal, type StageItem } from '../../shared/creativeStage'
import { ImagePurposesSchema, imageRequirements } from '../../shared/imageAssets'
import { prepareExecutionNode, executionNodeIds } from './executionPreparation'
import { commitCanvasNode, nodeMutation } from '../canvasApi/kernel'
import { audioSubmissionIdentity } from './audioAuthorization'

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap { 'canvas-agent': { kind: 'canvas-agent' } }
}
export const name = 'dsh-canvas-agent-preset'
export const inject = ['canvasAgent', 'tools', 'skills', 'systemPrompt', 'agents', 'llm', 'subagents', 'attachments', 'userQuestions', 'workingDirectory']
export const Config = z.object({ role: AgentRoleSchema.default('main') })
const Empty = z.object({}).strict()
const Operation = { operationId: IdSchema, revision: z.number().int().nonnegative(),
  canvasId: WorkspaceIdSchema.optional(), referenceId: z.string().regex(/^[a-f0-9]{64}$/).optional(), ...StepNote }
const uuid = (input: unknown) => {
  const h = hash(input).slice(0, 32)
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20)}`
}
const source = { kind: 'canvas-agent' as const }
type BoundExec = ToolRunContext & { readonly agent: Agent }

export function apply(ctx: Context, input: { role?: AgentMember['role'] } = {}) {
  const { role } = Config.parse(input), coordinator = ctx.canvasAgent, service = coordinator.canvas
  const policy = capabilities(role)
  if (policy.disabled) {
    const unavailable = async () => { throw new CanvasError('音色查找子 Agent 已暂停', 403, 'AGENT_ROLE_DISABLED') }
    ctx.on('agent/created', ({ agent }) => {
      const release = agent.ctx.tools.restrict({ allow: [] })
      ctx.effect(() => release)
      return undefined
    })
    ctx.on('agent/pre-step', unavailable)
    ctx.on('agent/request', unavailable)
    return
  }
  const skills = new CanvasSkills(ctx, coordinator, role)
  const workspace = new AgentWorkspace(ctx)
  const rootAgent = (exec: BoundExec) => coordinator.rootAgent(exec.agent)
  const admission = (exec: BoundExec) => {
    exec.signal.throwIfAborted(); coordinator.member(exec.agent)
    if (role !== 'main') coordinator.binding(exec.agent)
    const c = coordinator.session(rootAgent(exec).id).canvas
    if (c) coordinator.assert(exec.agent, c, role === 'main')
  }
  const projectFor = async (exec: BoundExec, control: ReturnType<typeof read> | null) => {
    const canvas = control && (await service.store.catalog()).canvases.find((item) => item.id === control.canvasId)
    const project = coordinator.creative.project(rootAgent(exec).id, await workspace.root(rootAgent(exec), exec.signal), canvas?.id, canvas?.name)
    await coordinator.creative.persist()
    return project
  }
  const document = async (exec: BoundExec, id: string, title: string, content: string, category: string, control?: ReturnType<typeof read>, workspaceRoot?: string) => {
    const c = control ?? coordinator.session(rootAgent(exec).id).canvas
    const project = await projectFor(exec, c)
    return workspace.publish(rootAgent(exec), project, ['文档', category], documentName(title, id),
      Readable.from([Buffer.from(content)]), 1024 * 1024, exec.signal, () => {
        admission(exec)
        if (c) coordinator.assert(exec.agent, c, role === 'main' || role === 'executor')
        else if (coordinator.session(rootAgent(exec).id).canvas) throw new CanvasError('保存期间画布状态已变化，请核对方案', 409, 'AGENT_REVIEW_STALE')
      }, undefined, workspaceRoot)
  }
  const checkFileReceipt = async (exec: BoundExec, value: unknown) => {
    const file = (value as { file?: WorkspaceFile })?.file
    if (file) await workspace.verify(rootAgent(exec), file, exec.signal)
  }
  const tools: string[] = []
  const configured = new WeakMap<Agent, () => void>()
  const configure = (agent: Agent) => {
    if (configured.has(agent)) return
    // SDK structured_output is a child-owned tool, not an inherited global name.
    const restriction = agent.ctx.tools.restrict({ allow: [...tools, ...(role === 'main' ? ['ask_user_question'] : [])] })
    const dispose = () => { restriction(); configured.delete(agent) }
    configured.set(agent, dispose)
    coordinator.trackRestriction(agent, role === 'main' ? 'canvas-creator' : `canvas-${role}`, dispose)
    ctx.effect(() => dispose)
  }
  const tool = <T extends z.ZodType>(name: string, description: string, schema: T, run: (args: z.infer<T>, exec: BoundExec) => Promise<unknown>) => {
    if (!policy.tools.includes(name)) throw new CanvasError(`工具未声明角色权限：${role}/${name}`, 403, 'AGENT_CAPABILITY_MISSING')
    // Providers require an explicit object root, even when all union branches are objects.
    const parameters = JSON.parse(JSON.stringify(z.toJSONSchema(schema)))
    if (parameters.type !== 'object') throw new CanvasError(`工具参数必须是对象：${name}`, 409, 'AGENT_TOOL_SCHEMA_INVALID')
    tools.push(name)
    ctx.tools.register({
      // Zod attaches non-enumerable ~standard metadata; Harness requires plain lossless JSON.
      name, description, parameters,
      output: { schema: { type: 'object', properties: {}, additionalProperties: true }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
      execute: async (raw, exec) => {
        if (!exec.agent) throw new CanvasError('画布工具需要真实 Agent 身份', 403, 'AGENT_FORBIDDEN')
        coordinator.session(exec.agent.id)
        if (coordinator.member(exec.agent).role !== role) throw new CanvasError('工具与真实角色不匹配', 403, 'AGENT_FORBIDDEN')
        exec.signal.throwIfAborted()
        let parsed = schema.parse(raw)
        if (parsed && typeof parsed === 'object') Reflect.deleteProperty(parsed, 'note')
        if (role === 'executor' && Object.hasOwn(EXECUTION_SCHEMAS, name)) {
          try { parsed = coordinator.executionInput(exec.agent, name, parsed) }
          catch (error) { coordinator.executionFailed(exec.agent, name, parsed, error); throw error }
        }
        const blocked = role === 'main' && !STAGE_TOOLS.includes(name) && coordinator.stages.blocked(exec.agent.id, name)
        if (blocked) throw new CanvasError(blocked, 409, 'CREATIVE_STAGE_AWAITING_USER')
        const ticket = role === 'main' ? coordinator.stages.begin(exec.agent.id, name, parsed as Record<string, any>, exec.callId,
          eventSeq(exec.agent), [latestStageUser(exec.agent)?.id].flatMap((id) => id ? [String(id)] : [])) : undefined
        let stageProject: { id: string } | undefined, succeeded = false
        try {
        if (ticket && !ticket.replay) {
          await coordinator.stages.persist()
          stageProject = await projectFor(exec as BoundExec, coordinator.session(exec.agent.id).canvas)
        }
        if (role === 'main') {
          await skills.required(exec.agent, exec.signal)
          const required = { creative_handoff_read: 'canvas-saved-artifact-handoff', creative_artifact_read: 'canvas-saved-artifact-handoff',
            canvas_catalog: 'canvas-production-orchestration', canvas_media_catalog: 'canvas-execution-manifest-planning',
            canvas_open: 'canvas-production-orchestration', canvas_update: 'canvas-production-orchestration',
            canvas_execute: 'canvas-execution-manifest-planning', canvas_execute_parallel: 'canvas-execution-manifest-planning',
            canvas_specialist: 'canvas-production-orchestration', canvas_review_plan: 'canvas-plan-review-and-handoff',
            canvas_handoff_generation: 'canvas-plan-review-and-handoff', canvas_show_audio: 'canvas-voice-choice-and-audition',
            canvas_task_diagnose: 'canvas-task-failure-diagnosis' }[name as string]
          if (required) await skills.load(exec.agent, required, exec.signal)
        } else if (name !== 'canvas_inspect') {
          await skills.required(exec.agent, exec.signal)
          if (name === 'creative_artifact_save' && (parsed as { sceneCoverage?: unknown }).sceneCoverage && (role === 'assets' || role === 'review'))
            await skills.load(exec.agent, role === 'assets' ? 'canvas-asset-consistency' : 'canvas-reference-continuity-review', exec.signal)
        }
        // Optional domain fields must be omitted, not returned as undefined to the native JSON contract.
        const value = JSON.parse(JSON.stringify(await run(parsed, exec as BoundExec)))
        succeeded = value.completed !== false
        if (ticket && !ticket.replay) {
          const args = parsed as any, items: StageItem[] = []
          if (value.file && name !== 'canvas_specialist') items.push({ id: args.operationId ?? ticket.operationId,
            operationId: ticket.operationId, title: args.document?.title ?? args.draft?.title ?? args.title ?? '创作文档',
            version: value.draft?.version ?? 1, file: value.file, nodeIds: [] })
          coordinator.stages.add(ticket.stageId, items)
        }
        // Bound the entire tool response, including execution fan-out and replayed legacy receipts.
        if (['canvas_specialist', 'canvas_execute', 'canvas_execute_parallel', 'creative_project', 'canvas_draft', 'canvas_stage'].includes(name) &&
          Buffer.byteLength(JSON.stringify(value)) > HANDOFF_BYTES) {
          const root = rootAgent(exec as BoundExec), project = await projectFor(exec as BoundExec, coordinator.session(root.id).canvas)
          admission(exec as BoundExec)
          coordinator.handoffs.activate(root.id)
          return coordinator.handoffs.put({ rootId: root.id, projectId: project.id,
            taskId: (parsed as { operationId?: string }).operationId ??
              uuid({ rootId: root.id, projectId: project.id, tool: name, callId: exec.callId }) }, value, () => admission(exec as BoundExec))
        }
        return value
        } catch (error) {
          if (role === 'executor' && Object.hasOwn(EXECUTION_SCHEMAS, name))
            coordinator.executionFailed(exec.agent, name, parsed, error)
          throw error
        } finally {
          if (ticket && !ticket.replay) {
            // Even a failed/cancelled final handoff may have saved real partial artifacts.
            try {
              if (name.startsWith('canvas_execute')) {
                const c = coordinator.session(exec.agent.id).canvas, args = parsed as any
                if (c) {
                  const snapshot = service.store.state(c.canvasId)
                  const nodeIds = executionNodeIds(coordinator, c.canvasId, args.commands ?? args.tasks.flatMap((t: any) => t.commands))
                    .filter((id) => snapshot.graph.nodes.some((node) => node.id === id))
                  if (nodeIds.length) coordinator.stages.add(ticket.stageId, [{ id: ticket.operationId, operationId: ticket.operationId,
                    title: args.task?.slice(0, 100) ?? '画布节点', version: snapshot.graphRevision, canvasId: c.canvasId, nodeIds }])
                }
              }
              if (stageProject && name === 'canvas_specialist') {
                const run = coordinator.creative.run(stageProject.id, ticket.operationId)
                coordinator.stages.add(ticket.stageId, (run?.artifactOutputIds ?? []).map((id) => {
                  const a = coordinator.creative.artifact(stageProject!.id, id)
                  return { id: a.id, operationId: ticket.operationId, title: a.draft.title, version: a.version, file: a.file, nodeIds: [] }
                }))
              }
            } finally { await coordinator.stages.finish(ticket, eventSeq(exec.agent), succeeded) }
          }
        }
      },
    })
  }
  const read = (agent: Agent) => { const c = coordinator.attached(agent); coordinator.assert(agent, c, false); return c }
  const referenceTarget = (exec: BoundExec, c: CanvasControl, args: { canvasId?: string; referenceId?: string }, targets: string[]) => {
    if (args.canvasId && args.canvasId !== c.canvasId) throw new CanvasError('引用目标不在当前受控画布，请先完成画布委托', 409, 'AGENT_SESSION_BUSY')
    const refs = submittedReferences(rootAgent(exec))
    if (args.referenceId) {
      const entry = refs.find((entry) => entry.referenceId === args.referenceId)
      if (!entry || entry.ref.kind !== 'node' || !targets.includes(entry.ref.nodeId))
        throw new CanvasError('操作目标与已提交节点引用不一致', 403, 'REFERENCE_FORBIDDEN')
      if (entry.ref.canvasId !== c.canvasId) throw new CanvasError('请先委托引用所在画布，再修改该节点', 409, 'AGENT_SESSION_BUSY')
    }
    for (const id of targets) {
      const matching = refs.filter((entry) => entry.ref.kind === 'node' && entry.ref.nodeId === id)
      if (matching.length && !matching.some((entry) => entry.ref.kind === 'node' && entry.ref.canvasId === c.canvasId))
        throw new CanvasError('节点引用属于其他画布，请先完成委托', 409, 'AGENT_SESSION_BUSY')
      if (!args.referenceId && matching.some((entry) => entry.ref.kind === 'node' && entry.ref.canvasId !== c.canvasId) &&
        matching.some((entry) => entry.ref.kind === 'node' && entry.ref.canvasId === c.canvasId))
        throw new CanvasError('同名身份在多个画布出现，请提供目标 referenceId', 403, 'REFERENCE_FORBIDDEN')
    }
  }
  const write = async (exec: BoundExec, args: { operationId: string; revision?: number; nodeId?: string; target?: string; source?: string; canvasId?: string; referenceId?: string; references?: { source: string; assetId: string }[] }, run: (control: ReturnType<typeof read>) => Promise<unknown>, action?: PresentationIntent['action'], explicitTool?: string) => {
    const c = read(exec.agent)
    const executionTool = explicitTool ?? {
      create: 'canvas_create_node', update: 'canvas_update_node', connect: 'canvas_connect',
      import: 'canvas_import_attachment', generate: 'canvas_generate',
    }[action as 'create' | 'update' | 'connect' | 'import' | 'generate'] ?? ''
    const executionKey = `${c.canvasId}:execution:${args.operationId}`, commandIntent = { tool: executionTool, input: executionIntent(args) }
    if (role === 'executor') coordinator.assertExecution(exec.agent, executionTool, args)
    const targets = [args.nodeId, args.target, args.source, ...args.references?.map((ref) => ref.source) ?? []].filter((id): id is string => !!id)
    referenceTarget(exec, c, args, targets)
    const operation = async () => {
      exec.signal.throwIfAborted(); coordinator.assert(exec.agent, c)
      if (role === 'executor') {
        coordinator.assertExecution(exec.agent, executionTool, args)
        const replay = coordinator.ledger.receipt(executionKey, commandIntent)
        if (replay) {
          const saved = replay.value as { result: Record<string, unknown>; inputRevision: number }
          if (executionTool === 'canvas_generate' && saved.inputRevision !== args.revision) throw new CanvasError('生成操作 ID 绑定原始任务快照，不能改变修订', 409, 'REQUEST_REUSED')
          return saved.result
        }
      }
      if (role === 'executor' && action !== 'import') {
        const revision = coordinator.executionRevision(exec.agent, executionTool, args)
        if (action !== 'generate') args.revision = revision
      }
      referenceTarget(exec, c, args, targets)
      const key = `${c.canvasId}:${args.operationId}`, receipt = coordinator.ledger.receipt(key, args)
      if (receipt) { await checkFileReceipt(exec, receipt.value); return receipt.value }
      coordinator.ledger.reserveReceipts([key, `${key}:input`, ...(role === 'executor' ? [executionKey] : [])])
      coordinator.ledger.receipt(`${key}:input`, args)
      coordinator.ledger.remember(`${key}:input`, args, { reserved: true })
      await coordinator.ledger.persist()
      exec.signal.throwIfAborted(); coordinator.assert(exec.agent, c)
      const target = args.nodeId ?? args.target
      const cursor = (phase: 'started' | 'committed' | 'failed', result?: Record<string, unknown>) => {
        if (role !== 'executor' || !action || action === 'open') return
        const state = service.store.state(c.canvasId), nodeId = target ?? result?.nodeId as string | undefined
        const nodeIds = Array.isArray(result?.nodeIds) ? result.nodeIds as string[] : [nodeId].filter((id): id is string => !!id)
        const node = state.graph.nodes.find((node) => node.id === nodeId)
        const raw = args as unknown as { patch?: { position?: { x: number; y: number }; prompt?: string; title?: string }; position?: { x: number; y: number } }
        const placement = result?.placement as { position?: { x: number; y: number } } | undefined
        const point = raw.patch?.position ?? node?.position ?? placement?.position ?? raw.position
        if (!point) return
        const source = state.graph.nodes.find((node) => node.id === args.source)
        coordinator.presentation.operation(exec.agent.id, { operationId: args.operationId, action, phase,
          point: { x: point.x + (action === 'connect' ? 0 : 36), y: point.y + (action === 'connect' ? 90 : 28) },
          ...(source ? { from: { x: source.position.x + 320, y: source.position.y + 90 } } :
            raw.patch?.position && node ? { from: { x: node.position.x + 36, y: node.position.y + 28 } } : {}),
          text: action === 'update' && (raw.patch?.prompt !== undefined || raw.patch?.title !== undefined),
          nodeIds, graphRevision: state.graphRevision })
      }
      if (action !== 'create' && action !== 'import') cursor('started')
      if (action && target && service.store.state(c.canvasId).graph.nodes.some((node) => node.id === target)) {
        if (role !== 'executor' || coordinator.presentation.followsExecutor(c.canvasId, exec.agent.id)) await coordinator.presentation.publish(c, `${args.operationId}:working`, action,
          service.store.state(c.canvasId).graphRevision, [target])
      }
      let result: Record<string, unknown>
      try { result = await run(c) as Record<string, unknown> }
      catch (error) { cursor('failed'); throw error }
      cursor('committed', result)
      if (action && (role !== 'executor' || coordinator.presentation.followsExecutor(c.canvasId, exec.agent.id))) {
        const intent = await coordinator.presentation.publish(c, args.operationId, action, service.store.state(c.canvasId).graphRevision,
          Array.isArray(result.nodeIds) ? result.nodeIds as string[] :
            [args.nodeId ?? args.target ?? (result.nodeId as string | undefined) ?? (action === 'create' ? args.operationId : '')].filter(Boolean), result.taskId as string | undefined)
        result.presentationId = intent.id
      }
      coordinator.ledger.remember(key, args, result)
      if (role === 'executor') {
        coordinator.executionCommitted(exec.agent, { tool: executionTool, input: args } as ExecutionCommand)
        coordinator.ledger.remember(executionKey, commandIntent, { result, inputRevision: args.revision })
        const binding = coordinator.binding(exec.agent)
        coordinator.creative.update(binding.projectId, binding.taskId, 'running', `已完成 ${executionTool} ${args.operationId}`)
        await coordinator.creative.persist()
      }
      await coordinator.ledger.persist()
      if (role === 'executor') {
        coordinator.collaboration.receipt(exec.agent.id, args.operationId, executionTool, result)
        await coordinator.collaboration.persist()
      }
      exec.signal.throwIfAborted(); coordinator.assert(exec.agent, c)
      return result
    }
    // Uploads own guarded Store transactions; network reads never occupy the
    // graph queue. Their executor lease conservatively owns the whole graph.
    const value = await (action === 'import' ? operation() : coordinator.serial(operation)) as Record<string, unknown>
    if (!action) return value
    const intent = coordinator.presentation.current(c.canvasId)
    const presentation = intent && intent.id === value.presentationId
      ? await coordinator.presentation.wait(intent, exec.signal)
      : { id: String(value.presentationId ?? `${c.epoch}:${args.operationId}`), status: 'deferred', reason: '已由更新的操作替代，不重放旧操作' }
    return { ...value, presentation }
  }
  const register = (agent: Agent) => {
    const parent = role !== 'main' ? ctx.agents.list().find((candidate) => ctx.agents.isOwnedBy(agent.id, candidate)) : undefined
    if (role !== 'main' && !parent) throw new CanvasError('专业预设只能由主 Agent 调用', 403, 'AGENT_DRAFT_ONLY')
    if (parent && coordinator.member(parent).role !== 'main') throw new CanvasError('专业 Agent 不可再次委派', 403, 'AGENT_DRAFT_ONLY')
    coordinator.register(agent, role, parent?.id ?? agent.id)
    configure(agent)
  }
  ctx.on('agent/created', async ({ agent }) => {
    register(agent)
    if (role !== 'main') {
      let bound = false
      try { coordinator.binding(agent); bound = true } catch {}
      if (bound) await skills.required(agent, new AbortController().signal)
    }
    return undefined
  })
  ctx.on('agent/disposed', ({ agent }) => { coordinator.unregister(agent) })
  ctx.on('agent/request', async ({ agent, signal }, next) => {
    const config = await next()
    if (role !== 'main') coordinator.syncReasoning(agent, config)
    await coordinator.qualified(config.provider, config.model, signal)
    coordinator.setRoute(agent, config)
    if (role === 'main' && !taskDiagnosisTurn(agent) && coordinator.session(agent.id).canvas) read(agent)
    await skills.required(agent, signal)
    return config
  })
  ctx.on('agent/pre-step', async ({ agent, messages, signal }, next) => {
    register(agent)
    coordinator.scenes.beginStep(agent)
    if (role === 'main') await coordinator.stages.resumeTurn(agent, messages)
    // A fresh root-user message is a new delegation, not a replay of the
    // cancelled step. Restore before assembly/request guards inspect control.
    const diagnosing = role === 'main' && (taskDiagnosisTurn(agent) || messages.some((message) => message.source.kind === 'user' &&
      isTaskDiagnosisText(message.content.filter((part) => part.type === 'text').map((part) => part.text).join('\n'))))
    if (role === 'main' && !diagnosing) await coordinator.resumeForUserInput(agent, messages, signal)
    if (role === 'main' && !diagnosing && coordinator.session(agent.id).canvas) read(agent)
    await skills.required(agent, signal)
    if (diagnosing) await skills.load(agent, 'canvas-task-failure-diagnosis', signal)
    return next()
  })
  ctx.systemPrompt.suppressRuntimeContext()
  ctx.systemPrompt.section({
    name: 'deployment:persona-prefix', order: 0, interpolate: false,
    text: role === 'main' ? MAIN_PROMPT : role === 'executor' ? EXECUTOR_PROMPT : specialistPrompt(role),
  })
  ctx.systemPrompt.section({ name: 'canvas:skill-catalog', order: 5, interpolate: false,
    text: `当前角色可用方法：${policy.skills.join('、')}。完整方法用canvas_skill加载，专业任务必备方法由宿主注入。` })
  ctx.systemPrompt.context({ name: 'canvas:skills', order: 45, required: true, interpolate: false,
    text: ({ agent }) => agent ? skills.context(agent) : '' })
  ctx.systemPrompt.context({ name: 'canvas:stage', order: 48, required: true, interpolate: false,
    text: ({ agent }) => {
      if (!agent || role !== 'main') return ''
      const stage = coordinator.stages.current(agent.id), user = latestStageUser(agent)
      const progress = coordinator.stages.progress(agent.id)
      return JSON.stringify({ stage: stage ? { id: stage.id, status: stage.status, kind: stage.kind, title: stage.title,
        plan: stage.plan, remaining: 'remaining' in progress ? progress.remaining : [], boundary: stage.boundary,
        items: stage.items.slice(-12).map(({ id, title, version }) => ({ id, title, version })), total: stage.items.length } : null,
        latestUserMessageId: user?.id, instruction: stage?.status === 'awaiting-user'
          ? '本阶段已结束。只读核对，简短展示实际成果与缺口，然后final结束本轮回复；不要用ask_user_question阻塞等待。下一条用户消息按正常对话处理，无需阶段确认工具或特定措辞。' : undefined })
    } })
  ctx.systemPrompt.context({
    name: 'canvas:control', order: 50, required: true, interpolate: false,
    text: ({ agent }) => {
      if (!agent) return ''
      const modelContext = { models: coordinator.generationModels.catalog(),
        modelSelections: coordinator.generationModels.selections(coordinator.rootAgent(agent)),
        ...(role !== 'main' ? { planningModels: coordinator.binding(agent).planningModels ?? [] } : {}) }
      try {
        const c = coordinator.attached(agent), snapshot = service.store.state(c.canvasId)
        return JSON.stringify({ ...modelContext, control: c, revision: snapshot.graphRevision, handoff: coordinator.ledger.handoff(c.canvasId)?.summary,
          ...(role === 'main' ? { userMedia: attachmentCatalog(agent), userReferences: submittedReferences(agent), workspace: ctx.workingDirectory.get(agent.session),
            videoSound: { defaultEnabled: true, latestUserMessageId: coordinator.videoSound.latestUserMessageId(agent) } } : {}),
          ...(role === 'main' ? { drafts: coordinator.ledger.drafts(c.canvasId).slice(-12).map(({ id, kind, title, version }) => ({ id, kind, title, version })) } : { binding: coordinator.binding(agent) }) })
      } catch { return JSON.stringify({ ...modelContext, hint: '尚未打开画布，请使用 canvas_open。',
        ...(role === 'main' ? { userMedia: attachmentCatalog(agent), userReferences: submittedReferences(agent), workspace: ctx.workingDirectory.get(agent.session) } : {}) }) }
    },
  })
  tool('canvas_inspect', '只读当前画布；可用 nodeIds/assetIds 限定读取。referenceDependencies 是成果当时实际参考，不以当前连线或最新输出代替；首次打开前返回项目列表。', z.object({
    nodeIds: z.array(IdSchema).min(1).max(100).optional(), assetIds: z.array(IdSchema).min(1).max(100).optional(),
  }).strict(), async (args, exec) => {
    const root = coordinator.member(exec.agent).rootId
    const userMedia = role === 'main' ? attachmentCatalog(exec.agent) : []
    const userReferences = role === 'main' ? submittedReferences(exec.agent) : []
    const cwd = role === 'main' ? await workspace.root(exec.agent, exec.signal) : undefined
    const binding = role !== 'main' ? coordinator.bindingSnapshot(exec.agent) : undefined
    let modelPlanValid = true
    try { coordinator.generationModels.assertPlan(rootAgent(exec), binding?.planningModels) } catch { modelPlanValid = false }
    const modelContext = { models: coordinator.generationModels.catalog(),
      modelSelections: coordinator.generationModels.selections(rootAgent(exec)),
      ...(binding ? { planningModels: binding.planningModels ?? [], modelPlanValid,
        ...(modelPlanValid ? {} : { hint: '模型确认或能力已变化，请交主 Agent 复核；读取不会更新本批授权。' }) } : {}) }
    if (!coordinator.session(root).canvas) return { catalog: await service.store.catalog(), ...modelContext, userMedia, userReferences, ...(cwd ? { workspace: cwd } : {}) }
    const c = read(exec.agent), state = await service.store.snapshot(c.canvasId)
    const raw = service.store.state(c.canvasId)
    if (raw.graphRevision !== state.graphRevision) throw new CanvasError('读取期间画布已变化，请重新读取', 409, 'GRAPH_CONFLICT')
    const references = promptReferenceCatalog(raw), dependencies = referenceDependencyCatalog(raw)
    if (role !== 'main' && role !== 'executor') {
      const binding = coordinator.bindingSnapshot(exec.agent)
      if (args.nodeIds?.some((id) => !binding.nodeIds.includes(id)) || args.assetIds?.some((id) => !binding.assetIds.includes(id)))
        throw new CanvasError('读取目标不在专业任务范围', 403, 'CREATIVE_SCOPE')
      const nodeIds = args.nodeIds ?? binding.nodeIds, assetIds = args.assetIds ?? binding.assetIds
      return { canvasId: c.canvasId, revision: state.graphRevision, control: c, ...modelContext,
        nodes: state.graph.nodes.filter((node) => nodeIds.includes(node.id)),
        assets: state.assets.filter((asset) => assetIds.includes(asset.id)),
        promptReferences: references.filter((ref) => assetIds.includes(ref.assetId)),
        referenceDependencies: dependencies.filter((row) => assetIds.includes(row.assetId)).map((row) => ({ ...row,
          dependencies: row.dependencies.filter((ref) => binding.assetIds.includes(ref.assetId)),
          outOfScopeCount: row.dependencies.filter((ref) => !binding.assetIds.includes(ref.assetId)).length })), binding }
    }
    if (args.nodeIds?.some((id) => !state.graph.nodes.some((node) => node.id === id)) || args.assetIds?.some((id) => !state.assets.some((asset) => asset.id === id)))
      throw new CanvasError('读取节点或素材不存在', 404)
    const scoped = args.nodeIds !== undefined || args.assetIds !== undefined, nodeIds = new Set(args.nodeIds ?? [])
    const assetIds = new Set([...(args.assetIds ?? []), ...state.graph.nodes.filter((node) => nodeIds.has(node.id)).flatMap((node) => node.assetId ? [node.assetId] : []),
      ...state.tasks.filter((task) => nodeIds.has(task.nodeId)).flatMap((task) => task.resultIds),
      ...state.graph.edges.filter((edge) => nodeIds.has(edge.target)).map((edge) => edge.assetId)])
    const selected = scoped ? { graphRevision: state.graphRevision, canvasId: c.canvasId,
      graph: { ...state.graph, nodes: state.graph.nodes.filter((node) => nodeIds.has(node.id)), edges: state.graph.edges.filter((edge) => nodeIds.has(edge.target)) },
      assets: state.assets.filter((asset) => assetIds.has(asset.id)), tasks: state.tasks.filter((task) => nodeIds.has(task.nodeId)) } : state
    return { ...selected, promptReferences: references.filter((ref) => !scoped || assetIds.has(ref.assetId)),
      referenceDependencies: dependencies.filter((row) => !scoped || assetIds.has(row.assetId)),
      control: c, presentation: coordinator.presentation.current(c.canvasId) ?? null, view: coordinator.presentation.view(c) ?? null,
      ...modelContext, tts: service.store.ttsSettings(), drafts: coordinator.ledger.drafts(c.canvasId).slice(-30), userMedia, userReferences, ...(cwd ? { workspace: cwd } : {}) }
  })
  tool('canvas_skill', '列出或加载真实角色的随包Skill。只提供专业方法，不增加工具/资源权限；加载后的正文进入当前实例上下文。', z.object({
    action: z.enum(['list', 'load']),
    name: z.string().min(1).max(100).optional().describe('action=load时必填；action=list时省略'),
  }).strict().superRefine((args, context) => {
    // Keep the original per-action contract in host validation without a root oneOf on the wire.
    if (args.action === 'load' && args.name === undefined)
      context.addIssue({ code: 'custom', path: ['name'], message: '加载Skill必须提供name' })
    if (args.action === 'list' && args.name !== undefined)
      context.addIssue({ code: 'custom', path: ['name'], message: '列出Skill不接受name' })
  }), async (args, exec) => {
    admission(exec)
    if (args.action === 'list') return skills.list(exec.agent, exec.signal)
    const skill = await skills.load(exec.agent, args.name!, exec.signal)
    return { name: skill.name, ...skill.metadata, content: renderSkillContent(skill) }
  })
  tool('canvas_skill_resource', '只读该角色Skill已列入清单的随包辅助文本。拒绝任意路径/URL、目录穿越与可执行资源。', z.object({
    name: z.string().min(1).max(100), path: z.string().min(1).max(200),
  }).strict(), async (args, exec) => { admission(exec); return skills.resource(exec.agent, args.name, args.path, exec.signal) })
  tool('canvas_method', '兼容方法查询，仅本角色默认Skill；主级不可查询其他角色正文，请canvas_specialist委派。', z.object({ role: SpecialistRoleSchema }).strict(), async (args, exec) => {
    if (args.role !== role) throw new CanvasError('兼容查询不能跨角色加载', 403, 'AGENT_SKILL_FORBIDDEN')
    const definitions = []
    for (const name of taskSkills(role)) definitions.push(await skills.load(exec.agent, name, exec.signal))
    return { role, method: definitions.map(renderSkillContent).join('\n\n'), skills: definitions.map((skill) => ({ name: skill.name, ...skill.metadata })) }
  })
  const admitImage = async (canvasId: string, asset: Asset | undefined, exec: BoundExec, valid: () => Promise<void>, present?: () => Promise<unknown>) => {
    if (!asset || asset.kind !== 'image' || !['image/png', 'image/jpeg', 'image/webp'].includes(asset.mime)) throw new CanvasError('请选择 PNG、JPEG 或 WebP 图片')
    exec.signal.throwIfAborted()
    await valid()
    const locator = await service.store.locator(canvasId, asset.id)
    if (locator.bytes > service.config.maxReferenceBytes) throw new CanvasError('图片超过理解输入大小限制', 413)
    await present?.()
    const stream = await (await service.store.objects.adapter(locator.providerId, locator.credentialRef)).openRead(locator)
    const abort = () => stream.destroy(new Error('图片读取已取消'))
    exec.signal.addEventListener('abort', abort, { once: true })
    const chunks: Buffer[] = []; let bytes = 0
    try { for await (const chunk of stream) { exec.signal.throwIfAborted(); bytes += chunk.length; if (bytes > service.config.maxReferenceBytes) throw new CanvasError('图片过大', 413); chunks.push(Buffer.from(chunk)) } }
    finally { exec.signal.removeEventListener('abort', abort); stream.destroy() }
    await valid(); exec.signal.throwIfAborted()
    const data = Buffer.concat(chunks)
    const sha256 = (await import('node:crypto')).createHash('sha256').update(data).digest('hex')
    if (sha256 !== locator.sha256) throw new CanvasError('图片原文件内容校验失败', 409, 'MEDIA_STALE')
    const attachment = await ctx.attachments.saveImage({ data, mediaType: asset.mime as 'image/png', name: asset.filename })
    await valid(); exec.signal.throwIfAborted()
    exec.deferContext({ id: MessageId(crypto.randomUUID()), role: 'user', source, content: [{ type: 'text', text: `画布图片 canvasId=${canvasId} assetId=${asset.id}` }, { type: 'image', attachment }] })
    if (role === 'assets' || role === 'review') coordinator.scenes.observed(exec.agent, canvasId, coordinator.binding(exec.agent).taskId, asset.id, sha256)
    return { assetId: asset.id, admitted: true }
  }
  const viewImage = async (assetId: string, exec: BoundExec) => {
    if (role !== 'main' && role !== 'executor' && !coordinator.binding(exec.agent).assetIds.includes(assetId)) throw new CanvasError('图片不在专业任务范围', 403, 'CREATIVE_SCOPE')
    const c = read(exec.agent), asset = service.store.state(c.canvasId).assets.find((a) => a.id === assetId)
    return admitImage(c.canvasId, asset, exec, async () => { coordinator.assert(exec.agent, c, false) }, async () => {
      if (role === 'main' && asset?.nodeId) await coordinator.presentation.publish(c, `view:${crypto.randomUUID()}`, 'open',
        service.store.state(c.canvasId).graphRevision, [asset.nodeId])
    })
  }
  tool('canvas_view_image', '把当前画布的真实图片作为原生多模态附件提供给下一次模型请求；视频与音频不可用此工具理解。', z.object({ assetId: IdSchema }).strict(), async ({ assetId }, exec) => viewImage(assetId, exec))
  tool('canvas_task', '查询原有持久任务的当前状态和结果；不会重新提交生成请求。', z.object({ taskId: IdSchema }).strict(), async ({ taskId }, exec) => {
    const c = read(exec.agent), detail = await service.store.taskDetail(c.canvasId, taskId)
    if (role !== 'main' && role !== 'executor' && detail.task && !coordinator.binding(exec.agent).nodeIds.includes(detail.task.nodeId)) throw new CanvasError('任务不在专业委派范围', 403, 'CREATIVE_SCOPE')
    if (role === 'main' && detail.task) await coordinator.presentation.publish(c, `task:${taskId}:${detail.task.updatedAt}`, 'generate',
      service.store.state(c.canvasId).graphRevision, [detail.task.nodeId], taskId)
    const { snapshot: _snapshot, providerTaskId: _providerTaskId, ...task } = detail.task ?? {} as any
    return { kind: detail.kind, phase: detail.phase, failureCode: detail.failureCode, task }
  })
  const creativeTools = { ctx, coordinator, workspace, role, tool, admission, projectFor, document }
  installCreativeTools(creativeTools)
  if (role === 'main') installDelegationTools(creativeTools)
  if (role === 'main') {
    tool('canvas_stage', '主级阶段目标管理。start声明用户目标和整阶段必交清单；record用本阶段真实成果ID更新进度；inspect只读；finish仅在齐全时completed，真正缺用户输入/受阻/暂停分别needs-user/blocked/paused。分批保存、专业返回、换角色和建部分节点不结束阶段。无画布写入或生成授权。', StageControlSchema, async (args, exec) => {
      if (args.action === 'inspect') return coordinator.stages.progress(exec.agent.id)
      admission(exec)
      if (args.action === 'start') {
        const { action: _action, ...plan } = args
        return coordinator.stages.startGoal(exec.agent.id, plan as StageGoal,
          [latestStageUser(exec.agent)?.id].flatMap((id) => id ? [String(id)] : []))
      }
      if (args.bindings) await coordinator.stages.record(exec.agent.id, args.stageId!, args.bindings)
      if (args.action === 'record') return coordinator.stages.progress(exec.agent.id)
      // Stored IDs prove provenance; verify the original files and current nodes before declaring completion.
      if (args.outcome === 'completed') {
        for (const item of coordinator.stages.evidence(exec.agent.id, args.stageId!)) {
          if (item.file) await workspace.verify(exec.agent, item.file, exec.signal)
          if (item.nodeIds.length) {
            const c = read(exec.agent)
            if (item.canvasId !== c.canvasId || item.nodeIds.some((id) => !service.store.state(c.canvasId).graph.nodes.some((n) => n.id === id)))
              throw new CanvasError('阶段节点已变化或不在当前画布', 409, 'CREATIVE_STAGE_EVIDENCE')
          }
        }
      }
      admission(exec)
      return coordinator.stages.close(exec.agent.id, args.stageId!, args.outcome!, args.reason!, eventSeq(exec.agent))
    })
    tool('creative_stage_reply', '旧阶段确认工具的兼容入口，已无需调用。不校验同意措辞、不改变阶段或成果认可；下一条用户消息由宿主正常接续。', z.object({
      stageId: z.string().uuid(), userMessageId: z.string().min(1).max(200), action: z.enum(['continue', 'revise', 'stop']),
      artifactIds: z.array(z.string()).max(100).default([]),
    }).strict(), async (args, exec) => {
      const updated = await coordinator.stages.reply(exec.agent, args.stageId, args.userMessageId, args.action, args.artifactIds)
      return { ...(updated ? { stageId: updated.id, status: updated.status } : {}), deprecated: true,
        approvedArtifacts: false, instruction: '无需阶段确认。展示成果后结束本轮，下一条用户消息按正常对话处理。' }
    })
    tool('canvas_task_diagnose', '只读诊断用户本轮指定的完整失败任务ID；无需接管画布。返回脱敏证据和三类结论，不读密钥/提示词、不联网、不重试或改任务。', z.object({
      taskId: IdSchema,
    }).strict(), async ({ taskId }, exec) => readTaskDiagnosis(coordinator, exec.agent, taskId, exec.signal))
    tool('canvas_confirm_video_mute', '仅在用户明确要求无声时绑定精确节点/新建operationId。messageId可复用最新原始用户的明确要求；无法核验时显示原生确认卡。不会写图或生成。', z.object({
      targets: z.array(IdSchema).min(1).max(100), messageId: z.string().min(1).max(200).optional(),
    }).strict(), async (args, exec) => {
      const c = read(exec.agent), targets = [...new Set(args.targets)]
      const valid = () => { exec.signal.throwIfAborted(); coordinator.assert(exec.agent, c) }
      if (args.messageId) {
        if (!coordinator.videoSound.fromUser(exec.agent, c, targets, args.messageId))
          throw new CanvasError('无法将该依据核验为最新用户对这些目标的明确无声要求', 403, 'AGENT_VIDEO_MUTE_EVIDENCE')
        return { approved: true, targets, canvasId: c.canvasId, epoch: c.epoch, source: 'user-message' }
      }
      coordinator.videoSound.revoke(exec.agent, targets)
      const titles = targets.map((id) => service.store.state(c.canvasId).graph.nodes.find((node) => node.id === id)?.title ?? `待创建视频 ${id}`)
      const id = 'canvas-video-mute', label = '这些视频生成无声'
      const result = await ctx.userQuestions.ask({ agent: exec.agent, signal: exec.signal, wait: { callId: exec.callId },
        questions: [{ id, header: '视频声音', question: `这些视频是否需要无声？${titles.join('、')}。默认生成声音；缺音色或独立配音不会关闭原生声音。`,
          multiSelect: false, options: [{ label: '保持有声', description: '按镜头生成环境声、动作音效等适用声音' },
            { label, description: '明确仅上述目标关闭声音生成' }] }] })
      valid()
      const answer = result.answers.find((answer) => answer.id === id)
      if (result.answers.length !== 1 || answer?.custom?.trim() || answer?.selected.length !== 1 || answer.selected[0] !== label)
        return { approved: false, targets }
      coordinator.videoSound.confirm(exec.agent, c, targets)
      return { approved: true, targets, canvasId: c.canvasId, epoch: c.epoch, source: 'native-answer' }
    })
    tool('canvas_show_audio', '将当前画布的实际音频成果或已提交音频任务展示为对话内播放器；只读，不生成、不下载官网样例、不自动播放。未完成任务的卡片只跟踪原任务。', z.object({
      taskId: IdSchema.optional(), assetId: IdSchema.optional(), title: z.string().min(1).max(160), ...StepNote,
    }).strict().refine((value) => !!value.taskId || !!value.assetId, '需要实际任务或音频素材ID'), async (args, exec) => {
      const c = read(exec.agent)
      service.chatAudioResult(c.canvasId, args)
      return { audio: ChatAudioHandleSchema.parse({ ...args, canvasId: c.canvasId }), submitted: false, autoplay: false }
    })
    tool('canvas_confirm_audio', '用原生确认卡绑定 Doubao 已准备节点的用途、精确输入、音轨和附属输出，每节点一次收费任务；不写图、不提交、不注册音色。旧 allowTts 不授予分轨或翻配。', z.object({
      nodeIds: z.array(IdSchema).min(1).max(100),
    }).strict(), async ({ nodeIds }, exec) => {
      const c = read(exec.agent), model = coordinator.generationModels.requireAudio(exec.agent, service.store.seedAudio.service().model.id)
      const inspect = () => {
        exec.signal.throwIfAborted(); coordinator.assert(exec.agent, c)
        coordinator.generationModels.requireAudio(exec.agent, model.id)
        const state = service.store.state(c.canvasId)
        return [...new Set(nodeIds)].map((id) => {
          const node = state.graph.nodes.find((n) => n.id === id)
          if (!node) throw new CanvasError('请先准备真实音频节点再确认生成范围', 404)
          return audioSubmissionIdentity(node, state.graph, state.assets, model)
        })
      }
      const targets = inspect(), token = coordinator.audioAuthorization.begin(exec.agent, targets)
      const state = service.store.state(c.canvasId)
      for (const target of targets) {
        const node = state.graph.nodes.find((n) => n.id === target.nodeId)!
        await service.prepareSeedAudio(c.canvasId, node, state.graph, state.assets, exec.signal)
      }
      inspect()
      const id = 'canvas-audio-generation', label = '允许上述音频任务'
      const result = await ctx.userQuestions.ask({ agent: exec.agent, signal: exec.signal, wait: { callId: exec.callId },
        questions: [{ id, header: '音频生成', question: `使用 ${model.name}，每节点提交一次收费任务：${targets.map((t) =>
          `${t.title}（${t.purposeName}，${t.voiceDescriptions.length ? t.voiceDescriptions.join('、') + '，' : ''}${t.inputAssetIds.length}份素材，最多${t.maxTracks}条WAV音轨，不输出字幕${t.outputs.video ? '，配音视频' : ''}）`).join('；')}`,
          multiSelect: false, options: [{ label, description: '仅授权当前这些节点的真实输入和输出范围' }, { label: '暂不生成', description: '保留已准备节点' }] }] })
      const current = inspect()
      if (hash(targets) !== hash(current)) throw new CanvasError('音频输入或参数在确认期间已变化', 409, 'AGENT_AUDIO_AUTHORIZATION_STALE')
      const answer = result.answers.find((a) => a.id === id)
      if (result.answers.length !== 1 || answer?.custom?.trim() || answer?.selected.length !== 1 || answer.selected[0] !== label) return { approved: false }
      coordinator.audioAuthorization.confirm(exec.agent, c, current, token)
      return { approved: true, canvasId: c.canvasId, epoch: c.epoch, targets: current, count: current.length }
    })
    tool('canvas_select_model', '通过原生单选卡片确认当前已配置模型与供应商。资产图填写 imagePurposes：character-multiview/prop-multiview 默认16:9，scene-panorama必须21:9，scene-detail/other按用途；混合批次列全用途，只提供满足全部比例的模型。有效选择可复用，更换用change=true；不提交生成。', z.object({
      kind: z.enum(['image', 'video', 'audio']), change: z.boolean().default(false), imagePurposes: ImagePurposesSchema.optional(), ...StepNote,
    }).strict(), async ({ kind, change, imagePurposes = [] }, exec) => {
      const control = coordinator.session(exec.agent.id).canvas
      admission(exec)
      if (kind !== 'image' && imagePurposes.length) throw new CanvasError('imagePurposes 只用于图片模型', 400, 'AGENT_IMAGE_PURPOSE_INVALID')
      const requirements = imageRequirements(imagePurposes)
      const current = !change && coordinator.generationModels.reuse(exec.agent, kind, imagePurposes)
      if (current) return { approved: true, selection: current, reused: true, imageRequirements: requirements }
      const token = coordinator.generationModels.begin(exec.agent, kind)
      if (kind === 'audio') {
        const models = coordinator.generationModels.audioModels(), id = 'canvas-model-audio'
        if (!models.length) return { approved: false, needsConfiguration: true, hint: '请先配置音频服务，再选择已配置模型' }
        const options = models.map((m) => ({ label: `${m.name} · ${m.providerName}`, description: m.purposes.map((p) => p.label).join('、') }))
        const result = await ctx.userQuestions.ask({ agent: exec.agent, signal: exec.signal, wait: { callId: exec.callId },
          questions: [{ id, header: '音频模型', question: '本次音频任务使用哪个模型和供应商？', multiSelect: false, options }] })
        admission(exec)
        if (control) coordinator.assert(exec.agent, control)
        else if (coordinator.session(exec.agent.id).canvas) throw new CanvasError('选择期间画布已变化', 409, 'AGENT_MODEL_SELECTION_STALE')
        const answer = result.answers.find((a) => a.id === id)
        const index = answer?.selected.length === 1 ? options.findIndex((o) => o.label === answer.selected[0]) : -1
        if (result.answers.length !== 1 || index < 0 || answer?.custom?.trim()) return { approved: false, answers: result.answers }
        return { approved: true, selection: coordinator.generationModels.confirmAudio(exec.agent, token, models[index]), reused: false }
      }
      const models = coordinator.generationModels.models(kind, imagePurposes)
      if (!models.length) return { approved: false, needsConfiguration: true, models: [],
        imageRequirements: requirements,
        hint: `当前没有已配置且满足${requirements.map((item) => item.aspectRatio).filter(Boolean).join(' / ') || '本次要求'}的${kind === 'image' ? '图片' : '视频'}模型，请让用户配置后再选择；不要指定未配置项。` }
      const id = `canvas-model-${kind}`
      const options = models.map((model) => {
        const choice = choiceFor(model)
        return { label: `${choice.name} · ${choice.providerName}`, description: `使用 ${choice.providerName} 的 ${choice.model}${requirements.some((item) => item.aspectRatio) ? `；支持 ${[...new Set(requirements.map((item) => item.aspectRatio).filter(Boolean))].join(' / ')}` : ''}` }
      })
      const result = await ctx.userQuestions.ask({
        agent: exec.agent, signal: exec.signal, wait: { callId: exec.callId },
        questions: [{ id, header: kind === 'image' ? '图片模型' : '视频模型',
          question: `你打算使用哪个${kind === 'image' ? '图片' : '视频'}模型和供应商？${requirements.some((item) => item.aspectRatio) ? '仅列出支持本次资产比例的模型。' : ''}`, multiSelect: false, options }],
      })
      admission(exec)
      if (control) coordinator.assert(exec.agent, control)
      else if (coordinator.session(exec.agent.id).canvas) throw new CanvasError('选择期间画布已变化，请重新询问用户', 409, 'AGENT_MODEL_SELECTION_STALE')
      const answer = result.answers.find((answer) => answer.id === id)
      const index = answer?.selected.length === 1 ? options.findIndex((option) => option.label === answer.selected[0]) : -1
      if (result.answers.length !== 1 || index < 0 || answer?.custom?.trim())
        return { approved: false, answers: result.answers }
      return { approved: true, selection: coordinator.generationModels.confirm(exec.agent, kind, token, models[index], imagePurposes), reused: false, imageRequirements: requirements }
    })
    tool('canvas_read_reference', '读取本会话已提交的 # 节点、精确素材或旧文件引用。节点返回当前配置、修订、直接上下游与输出摘要；节点下可用 assetId 按需读取自身或直接输入素材。图片进入真实多模态上下文，视频/音频仅元数据，不获得写权限。', z.object({
      referenceId: z.string().regex(/^[a-f0-9]{64}$/), assetId: IdSchema.optional(),
    }).strict(), async ({ referenceId, assetId }, exec) => {
      const entry = submittedReferences(exec.agent).find((entry) => entry.referenceId === referenceId)
      if (!entry) throw new CanvasError('请从本会话 canvas_inspect 的 userReferences 选择', 403, 'REFERENCE_FORBIDDEN')
      const c = coordinator.session(exec.agent.id).canvas
      const valid = () => {
        exec.signal.throwIfAborted(); coordinator.member(exec.agent)
        if (c) coordinator.assert(exec.agent, c, false)
        else if (coordinator.session(exec.agent.id).canvas) throw new CanvasError('读取期间会话画布已变化，请重试', 409, 'REFERENCE_STALE')
      }
      valid()
      const ref = await coordinator.chatReferences.resolve(exec.agent.id, entry.ref, exec.signal)
      valid()
      if (assetId && ref.kind !== 'node') throw new CanvasError('素材或文件引用不能用 assetId 切换对象', 403, 'REFERENCE_FORBIDDEN')
      if (ref.kind === 'node') {
        const snapshot = await service.store.snapshot(ref.canvasId), index = new ReferenceCatalog(snapshot), node = index.nodes.get(ref.nodeId)
        if (!node) throw new CanvasError('节点已移除，请重新选择', 409, 'REFERENCE_STALE')
        valid()
        if (!assetId) return { referenceId, ref, ...index.context(node),
          model: service.store.listModels().find((model) => model.id === node.modelId) ?? null,
          hint: '节点引用明确对象，动作以用户文字为准。直接上下游是理解范围；修改前核对 canvasId、nodeId 和 graphRevision。' }
        const asset = index.related(node, assetId)
        if (!asset) throw new CanvasError('素材不属于该节点或当前直接上游', 403, 'REFERENCE_FORBIDDEN')
        const relatedValid = async () => {
          valid()
          await coordinator.chatReferences.resolve(exec.agent.id, ref, exec.signal)
          const current = new ReferenceCatalog(await service.store.snapshot(ref.canvasId)), target = current.nodes.get(ref.nodeId)
          if (!target || current.snapshot.graphRevision !== snapshot.graphRevision || hash(current.related(target, assetId)) !== hash(asset))
            throw new CanvasError('节点或输入关系已变化，请重新读取引用', 409, 'REFERENCE_STALE')
          valid()
        }
        await relatedValid()
        if (asset.kind === 'image') return { referenceId, ref, graphRevision: snapshot.graphRevision,
          ...await admitImage(ref.canvasId, asset, exec, relatedValid) }
        await service.store.locator(ref.canvasId, asset.id); await relatedValid()
        return { referenceId, ref, asset, graphRevision: snapshot.graphRevision, understood: false,
          hint: '仅这份原素材的元数据；视频与音频内容请结合用户反馈，不声称已观看或聆听。' }
      }
      if (ref.kind === 'media') {
        const asset = service.store.state(ref.canvasId).assets.find((item) => item.id === ref.assetId)!
        if (asset.kind === 'image') return { referenceId, ref, ...await admitImage(ref.canvasId, asset, exec, async () => {
          await coordinator.chatReferences.resolve(exec.agent.id, ref, exec.signal); valid()
        }) }
        return { referenceId, ref, asset, understood: false, hint: '已定位这份原素材；视频与音频内容请结合用户反馈，不声称已观看或聆听。' }
      }
      const file = await coordinator.chatReferences.file(exec.agent, ref, exec.signal, true)
      valid()
      const media = file.data && detectMedia(file.data.subarray(0, 512))
      if (file.data && media?.kind === 'image' && ['image/png', 'image/jpeg', 'image/webp'].includes(media.mime)) {
        const attachment = await ctx.attachments.saveImage({ data: file.data, mediaType: media.mime as 'image/png', name: ref.label })
        await coordinator.chatReferences.file(exec.agent, ref, exec.signal, false)
        valid()
        exec.signal.throwIfAborted()
        exec.deferContext({ id: MessageId(crypto.randomUUID()), role: 'user', source, content: [
          { type: 'text', text: `用户 # 工作区图片：${ref.label}` }, { type: 'image', attachment },
        ] })
        return { referenceId, ref, admitted: true }
      }
      let text: string | undefined
      if (file.data && !media && !file.data.includes(0)) try { text = new TextDecoder('utf-8', { fatal: true }).decode(file.data) } catch { /* Binary files retain honest metadata. */ }
      return { referenceId, ref, bytes: file.pin.bytes, ...(text !== undefined ? { text, understood: true } : {
        understood: false, hint: '仅文件元数据；文件超过读取限制或不是受支持的文本/图片，不声称已理解其内容。',
      }) }
    })
    tool('canvas_review_plan', '保存完整待审方案并展示原文件。已声明阶段时作为真实阶段成果，齐全后用canvas_stage finish交审；未声明阶段的独立方案直接交用户检查。中间稿用canvas_document保存，不逐份停顿。', z.object({
      ...StepNote,
      plan: z.string().trim().min(1).max(32000),
      title: z.string().trim().min(1).max(160).default('创作方案'),
      question: z.string().trim().min(1).max(500).default('请审阅方案，确认后我会按方案继续。'),
    }).strict(), async ({ plan, title, question }, exec) => {
      const control = coordinator.session(exec.agent.id).canvas
      if (control) coordinator.assert(exec.agent, control)
      const file = await document(exec, uuid({ callId: exec.callId, plan, title }), title, plan, '方案', control ?? undefined)
      exec.signal.throwIfAborted()
      coordinator.member(exec.agent)
      if (control) coordinator.assert(exec.agent, control)
      else if (coordinator.session(exec.agent.id).canvas) throw new CanvasError('审阅期间画布状态已变化，请核对方案', 409, 'AGENT_REVIEW_STALE')
      return { approved: false, status: coordinator.stages.current(exec.agent.id)?.plan ? 'working' : 'awaiting-user', question, file }
    })
    tool('canvas_media_catalog', '按源画布真实ID分页只读可引入的图片、视频、音频，包括节点当前素材及实际任务历史输出。仅返回选取所需元数据与sha256，不读取提示词、凭据或存储路径；无需打开源画布。主级选定对象和用途后交executor的canvas_import_media。', z.object({
      canvasId: WorkspaceIdSchema, query: z.string().trim().max(160).optional(), kind: z.enum(['image', 'video', 'audio']).optional(),
      start: z.number().int().nonnegative().default(0), limit: z.number().int().min(1).max(50).default(50), ...StepNote,
    }).strict(), async ({ canvasId, query, kind, start, limit }, exec) => {
      admission(exec)
      const items = (await service.mediaImports.browse(canvasId)).items.filter((item) =>
        (!kind || item.asset.kind === kind) && (!query || `${item.nodeTitle} ${item.asset.filename}`.toLocaleLowerCase().includes(query.toLocaleLowerCase())))
      admission(exec)
      return { canvasId, items: items.slice(start, start + limit).map((item) => ({
        canvasId, nodeId: item.nodeId, nodeTitle: item.nodeTitle, assetId: item.asset.id, sha256: item.sha256,
        kind: item.asset.kind, filename: item.asset.filename, mime: item.asset.mime, bytes: item.asset.bytes,
        width: item.asset.width, height: item.asset.height, duration: item.asset.duration,
      })), total: items.length, next: start + limit < items.length ? start + limit : null }
    })
    tool('canvas_catalog', '分页只读当前用户的画布/文件夹目录，返回真实ID、名称、归档和目录revision。先查找已有项目再按ID打开；不读取其他画布正文、素材或凭据。', z.object({
      query: z.string().trim().max(160).optional(), start: z.number().int().nonnegative().default(0),
      limit: z.number().int().min(1).max(50).default(50), ...StepNote,
    }).strict(), async ({ query, start, limit }, exec) => {
      exec.signal.throwIfAborted(); coordinator.member(exec.agent)
      const catalog = await service.store.catalog()
      exec.signal.throwIfAborted(); coordinator.member(exec.agent)
      const entries = [
        ...catalog.folders.map(({ id, name, revision }) => ({ kind: 'folder' as const, id, name, revision })),
        ...catalog.canvases.map(({ id, name, revision, folderId, moving }) => ({ kind: 'canvas' as const, id, name, revision, folderId,
          folderName: catalog.folders.find((folder) => folder.id === folderId)?.name ?? '未归档', moving: !!moving })),
      ].filter((entry) => !query || entry.name.toLocaleLowerCase().includes(query.toLocaleLowerCase()))
      return { entries: entries.slice(start, start + limit), total: entries.length, next: start + limit < entries.length ? start + limit : null,
        currentCanvasId: coordinator.session(exec.agent.id).canvas?.canvasId ?? null }
    })
    tool('canvas_update', '修改已打开受控画布的名称或移动到真实目录（folderId=null为未归档）。使用目录revision与原operationId；只能rename/move，不删除画布或修改节点。', z.object({
      operationId: IdSchema, canvasId: WorkspaceIdSchema, revision: z.number().int().nonnegative(),
      action: z.enum(['rename', 'move']), name: z.string().trim().min(1).max(160).optional(), folderId: WorkspaceIdSchema.nullable().optional(), ...StepNote,
    }).strict().refine((args) => args.action === 'rename' ? !!args.name && args.folderId === undefined : args.name === undefined && args.folderId !== undefined,
      'rename只提供name，move只提供folderId'), async (args, exec) => {
      admission(exec)
      const control = coordinator.attached(exec.agent)
      if (args.canvasId !== control.canvasId) throw new CanvasError('请先按真实ID打开需要修改的画布', 403, 'AGENT_CANVAS_SCOPE')
      const guard = () => { exec.signal.throwIfAborted(); coordinator.assert(exec.agent, control) }
      return coordinator.serial(async () => {
        guard()
        const result = await service.store.catalogCommand({ requestId: args.operationId, operation: `canvas-${args.action}`, id: args.canvasId,
          revision: args.revision, ...(args.action === 'rename' ? { name: args.name } : { folderId: args.folderId }) }, guard)
        guard()
        const row = (await service.store.catalog()).canvases.find((canvas) => canvas.id === result.id)
        return { ...result, canvas: row && { id: row.id, name: row.name, revision: row.revision, folderId: row.folderId }, graphChanged: false }
      })
    })
    tool('canvas_open', '按真实canvasId打开/切换已有项目，或用name新建并获得控制权。先canvas_catalog查重；同会话自动释放旧画布并撤旧子级写授权，其他会话的受控画布仍拒绝。control.mode=agent表示已接管；presentation.deferred仅是界面延迟，不能因此重建或索要手动切换。', z.object({
      canvasId: WorkspaceIdSchema.optional(), name: z.string().trim().min(1).max(160).optional(), operationId: IdSchema, ...StepNote,
    }).strict().refine((a) => !!a.canvasId !== !!a.name, '提供 canvasId 或 name 之一'), async (args, exec) => {
      admission(exec)
      const { result, control } = await coordinator.openCanvas<{ id: string; folderName?: string; folderCreated?: boolean }>(exec.agent, exec.signal, (guard) => args.canvasId
        ? Promise.resolve({ id: args.canvasId })
        : createAgentCanvas(service.store, coordinator.ledger, args.operationId, args.name!, guard))
      const id = result.id
      exec.signal.throwIfAborted(); coordinator.assert(exec.agent, control)
      const intent = await coordinator.presentation.publish(control, `open:${args.operationId}`, 'open', service.store.state(id).graphRevision, [])
      const presentation = await coordinator.presentation.wait(intent, exec.signal)
      coordinator.assert(exec.agent, control)
      return { control, ...result, opened: true, presentation,
        ...(presentation.status === 'deferred' ? { hint: '画布已成功接管，只有界面显示延迟；可继续读取和准备，不重复新建项目。' } : {}) }
    })
  }
  if (role === 'executor') {
    tool('canvas_import_media', '按本批精确items{canvasId,assetId,sha256}、position和purpose引入其他画布素材，复用原复制与审核继承。只写当前受控目标，不自由查源或改清单；完成返回目标nodeIds/assetIds，后续引用必须使用这些新ID。不创建生成任务。', EXECUTION_SCHEMAS.canvas_import_media, (args, exec) => write(exec, args, async (c) => {
      const requestId = uuid({ namespace: 'canvas-agent-media-import', canvas: c.canvasId, id: args.operationId })
      const input = { requestId, items: args.items, position: args.position }
      // Durable copy receipts survive a lost Agent reply. Never create a second copy for a saved import.
      const saved = await service.store.db.get('SELECT result_json FROM catalog_mutations WHERE owner_id=? AND request_id=?', [service.store.owner, requestId])
      const completed = saved && JSON.parse(saved.result_json).completed === true
      const revision = service.store.state(c.canvasId).graphRevision
      const guard = () => {
        exec.signal.throwIfAborted(); coordinator.assert(exec.agent, c)
        coordinator.assertExecution(exec.agent, 'canvas_import_media', args)
        if (!completed) {
          coordinator.executionRevision(exec.agent, 'canvas_import_media', args)
          if (service.store.state(c.canvasId).graphRevision !== revision)
            throw new CanvasError('素材复制期间目标画布已变化，请核对原批次回执', 409, 'GRAPH_CONFLICT')
        }
      }
      guard()
      const result = await service.mediaImports.copy(c.canvasId, input, { signal: exec.signal, guard })
      return { ...result, purpose: args.purpose, referenceReady: true }
    }, 'import', 'canvas_import_media'))
    tool('canvas_import_attachment', '将主 Agent 清单中的用户原始媒体导入画布，成功后才能引用真实 assetId。', EXECUTION_SCHEMAS.canvas_import_attachment, (args, exec) => write(exec, args, async (c) => {
      const requestId = uuid({ namespace: 'canvas-user-attachment', canvas: c.canvasId, id: args.operationId })
      const guard = () => { exec.signal.throwIfAborted(); coordinator.assert(exec.agent, c) }
      const input = await readUserAttachment(ctx, rootAgent(exec), args.attachmentId, service.config.maxMediaBytes, exec.signal)
      try {
        const body = await verifiedAttachmentStream(input.body, args.kind, exec.signal)
        const placement = await coordinator.presentation.position(c, service.store.state(c.canvasId).graph, `${args.kind}-asset`, { group: 'assets' }, exec.signal)
        const key = `${c.canvasId}:attachment-input:${args.operationId}`, pinned = coordinator.ledger.receipt(key, args)?.value as { requestId: string; filename: string; kind: 'image' | 'video' | 'audio'; position: { x: number; y: number } } | undefined
        const startInput = pinned ?? { requestId, filename: input.filename, kind: args.kind, position: placement.position }
        coordinator.ledger.remember(key, args, startInput); await coordinator.ledger.persist()
        const started = await service.runtime.uploads.start(c.canvasId, startInput, guard)
        guard()
        coordinator.presentation.operation(exec.agent.id, { operationId: args.operationId, action: 'import', phase: 'started',
          point: { x: startInput.position.x + 36, y: startInput.position.y + 28 }, text: false,
          nodeIds: [started.nodeId], graphRevision: service.store.state(c.canvasId).graphRevision })
        if (coordinator.presentation.followsExecutor(c.canvasId, exec.agent.id)) await coordinator.presentation.publish(c, `${args.operationId}:working`, 'import',
          service.store.state(c.canvasId).graphRevision, [started.nodeId])
        const accepted = await service.runtime.uploads.accept(c.canvasId, started.id, body, args.kind, input.filename, exec.signal, guard)
        return { ...accepted, status: 'queued', purpose: args.purpose, referenceReady: false }
      } finally { input.body.destroy() }
    }, 'import'))
  }
  if (role === 'main') {
    tool('canvas_document', '把额外创作 Markdown 文档保存到当前工作区的项目文档分类目录；不接受任意路径、不覆盖用户文件。', z.object({
      operationId: IdSchema, document: DocumentSchema, ...StepNote,
    }).strict(), (args, exec) => write(exec, args, async (c) => ({
      file: await document(exec, args.operationId, args.document.title, args.document.content, args.document.category, c),
    })))
    tool('canvas_export_media', '仅当用户明确要求下载时，把当前画布真实素材下载到当前工作区项目的媒体分类目录。不会生成新任务或默认下载所有媒体。', z.object({
      operationId: IdSchema, assetId: IdSchema, userRequest: z.string().trim().min(1).max(500), ...StepNote,
    }).strict(), (args, exec) => write(exec, args, async (c) => {
      const asset = service.store.state(c.canvasId).assets.find((a) => a.id === args.assetId)
      if (!asset) throw new CanvasError('素材不存在', 404)
      const project = await projectFor(exec, c)
      const locator = await service.store.locator(c.canvasId, args.assetId)
      if (locator.bytes > service.config.maxMediaBytes) throw new CanvasError('媒体超过下载大小限制', 413, 'MEDIA_TOO_LARGE')
      const body = await (await service.store.objects.adapter(locator.providerId, locator.credentialRef)).openRead(locator)
      const file = await workspace.publish(exec.agent, project, ['媒体', { image: '图片', video: '视频', audio: '音频' }[asset.kind]],
        `${safeName(asset.filename.replace(/\.[^.]+$/, ''))}-${asset.id}${extension(asset.mime)}`, body, service.config.maxMediaBytes, exec.signal,
        () => { exec.signal.throwIfAborted(); coordinator.assert(exec.agent, c) }, locator)
      return { assetId: asset.id, file }
    }))
  }
  if (role === 'executor') {
    tool('canvas_create_node', '执行授权清单中的节点创建；references 为真实 source/assetId，prompt 使用 inspect 返回的 token 表示 @ 标签，节点与引用同次保存。不能改变创作参数。', EXECUTION_SCHEMAS.canvas_create_node, async (args, exec) => {
      coordinator.assertExecution(exec.agent, 'canvas_create_node', args)
      const control = read(exec.agent)
      let placement = args.position ? { position: args.position, source: 'explicit' }
        : await coordinator.presentation.position(control, service.store.state(control.canvasId).graph, args.kind, args.placement ?? { group: args.kind === 'video-generation' ? 'shots' : args.kind === 'tts-generation' ? 'audio' : 'assets' }, exec.signal)
      return write(exec, args, async (c) => {
      const replay = await service.store.db.get('SELECT committed_revision FROM canvas_mutations WHERE canvas_id=? AND mutation_id=?', [c.canvasId, args.operationId])
      if (replay) return { nodeId: args.operationId, revision: replay.committed_revision }
      const state = service.store.state(c.canvasId)
      if (!args.position && state.graph.nodes.length) placement = await coordinator.presentation.position(c, state.graph, args.kind,
        args.placement ?? { group: args.kind === 'video-generation' ? 'shots' : args.kind === 'tts-generation' ? 'audio' : 'assets' }, exec.signal, false)
      const { node, model, edges, references, referenceCoverage } = prepareExecutionNode(coordinator, rootAgent(exec), c, state,
        { tool: 'canvas_create_node', input: args }, (index) => uuid({ operationId: args.operationId, reference: index }), placement.position)
      await verifyPropNode(coordinator, workspace, rootAgent(exec), coordinator.binding(exec.agent).projectId,
        c.canvasId, node, args.imagePurpose, args.propRef, coordinator.binding(exec.agent).artifactIds, exec.signal)
      const scene = await coordinator.scenes.prepare(rootAgent(exec), coordinator.binding(exec.agent).projectId, c.canvasId, node, references,
        args.sceneRef, args.imagePurpose, workspace, exec.signal, coordinator.binding(exec.agent).artifactIds)
      coordinator.generationModels.imageNode(rootAgent(exec), c.canvasId, node, model, scene?.purpose ?? args.imagePurpose, references)
      await scene?.saveIntent()
      coordinator.presentation.operation(exec.agent.id, { operationId: args.operationId, action: 'create', phase: 'started',
        point: { x: node.position.x + 36, y: node.position.y + 28 }, text: false, nodeIds: [node.id], graphRevision: state.graphRevision })
      await commitCanvasNode(service, c.canvasId, nodeMutation(args.operationId, args.revision, { node, edges }), () => {
        exec.signal.throwIfAborted(); coordinator.assert(exec.agent, c)
        coordinator.executionRevision(exec.agent, 'canvas_create_node', args)
        coordinator.videoSound.node(rootAgent(exec), c, node, model, true)
        if (model) coordinator.generationModels.require(rootAgent(exec), model.kind as 'image' | 'video', model.id)
        coordinator.generationModels.imageNode(rootAgent(exec), c.canvasId, node, model, args.imagePurpose, references)
        scene?.guard()
      })
      coordinator.generationModels.rememberImage(rootAgent(exec), c.canvasId, node.id, args.imagePurpose)
      return { nodeId: node.id, revision: service.store.state(c.canvasId).graphRevision, placement, references, referenceCoverage }
    }, 'create')
    })
    tool('canvas_update_node', '执行明确节点修改；可用 references 同次补充真实连线，patch.prompt 用 @ token 说明用途，不改变旧素材身份。', EXECUTION_SCHEMAS.canvas_update_node, (args, exec) => write(exec, args, async (c) => {
      const replay = await service.store.db.get('SELECT committed_revision FROM canvas_mutations WHERE canvas_id=? AND mutation_id=?', [c.canvasId, args.operationId])
      if (replay) return { nodeId: args.nodeId, revision: replay.committed_revision }
      const state = service.store.state(c.canvasId), current = state.graph.nodes.find((n) => n.id === args.nodeId)
      if (!current) throw new CanvasError('节点不存在')
      const edit = prepareExecutionNode(coordinator, rootAgent(exec), c, state, { tool: 'canvas_update_node', input: args },
        (index) => uuid({ operationId: args.operationId, reference: index }))
      const node = edit.node
      const checkModel = () => {
        if (args.patch.modelId) {
          if (!['image-generation', 'video-generation'].includes(node.kind)) throw new CanvasError('只能为图片或视频生成节点选择模型')
          coordinator.generationModels.require(rootAgent(exec), node.kind === 'video-generation' ? 'video' : 'image', node.modelId)
        }
      }
      checkModel()
      const soundModel = service.store.listModels().find((model) => model.id === node.modelId)
      const checkImage = (references?: readonly { kind: string }[]) => {
        if (args.patch.prompt !== undefined || args.patch.params !== undefined || args.patch.modelId !== undefined || args.imagePurpose !== undefined)
          coordinator.generationModels.imageNode(rootAgent(exec), c.canvasId, node, soundModel, args.imagePurpose, references)
      }
      checkImage()
      checkImage(edit.references)
      const creativeEdit = args.patch.prompt !== undefined || args.patch.params !== undefined || args.patch.modelId !== undefined ||
        args.references !== undefined || args.sceneRef !== undefined || args.propRef !== undefined || args.imagePurpose !== undefined || args.referenceExclusions !== undefined
      if (creativeEdit) await verifyPropNode(coordinator, workspace, rootAgent(exec), coordinator.binding(exec.agent).projectId,
        c.canvasId, node, args.imagePurpose, args.propRef, coordinator.binding(exec.agent).artifactIds, exec.signal)
      const scene = creativeEdit ? await coordinator.scenes.prepare(rootAgent(exec), coordinator.binding(exec.agent).projectId, c.canvasId, node, edit.references,
        args.sceneRef, args.imagePurpose, workspace, exec.signal, coordinator.binding(exec.agent).artifactIds) : undefined
      if (scene) coordinator.generationModels.imageNode(rootAgent(exec), c.canvasId, node, soundModel, scene.purpose, edit.references)
      await scene?.saveIntent()
      await commitCanvasNode(service, c.canvasId, nodeMutation(args.operationId, args.revision, { node, edges: edit.edges }), () => {
        exec.signal.throwIfAborted(); coordinator.assert(exec.agent, c); coordinator.executionRevision(exec.agent, 'canvas_update_node', args); checkModel()
        if (edit.creative && edit.model) coordinator.generationModels.require(rootAgent(exec), edit.model.kind as 'image' | 'video', edit.model.id)
        if (args.patch.params !== undefined || args.patch.modelId !== undefined) coordinator.videoSound.node(rootAgent(exec), c, node, soundModel, true)
        checkImage(edit.references)
        scene?.guard()
      })
      coordinator.generationModels.rememberImage(rootAgent(exec), c.canvasId, node.id, args.imagePurpose)
      return { nodeId: node.id, revision: service.store.state(c.canvasId).graphRevision, references: edit.references, referenceCoverage: edit.referenceCoverage }
    }, 'update'))
    tool('canvas_connect', '按授权清单连接真实 assetId，保留现有图约束。', EXECUTION_SCHEMAS.canvas_connect, (args, exec) => write(exec, args, async (c) => {
      const edge = { id: args.operationId, source: args.source, target: args.target, assetId: args.assetId }
      const state = service.store.state(c.canvasId)
      const graph = !state.graph.edges.some((e) => e.id === edge.id)
        ? connectAssetReference(state.graph, args.source, args.target, args.assetId, state.assets, state.tasks, service.store.listModels(), edge.id) : state.graph
      const target = graph.nodes.find((node) => node.id === args.target)!, model = service.store.listModels().find((model) => model.id === target.modelId)
      const node = model && isMultimodalVideo(model) && target.params && !isTtsParams(target.params)
        ? { ...target, params: videoGenerationParams(target.params, graph.edges.filter((edge) => edge.target === target.id).map((edge) => edge.assetId), model) } : target
      const refs = graph.edges.filter((edge) => edge.target === node.id).map((edge) => promptReference(state, edge))
      const scene = await coordinator.scenes.prepare(rootAgent(exec), coordinator.binding(exec.agent).projectId, c.canvasId, node, refs,
        undefined, undefined, workspace, exec.signal, coordinator.binding(exec.agent).artifactIds)
      if (scene) coordinator.generationModels.imageNode(rootAgent(exec), c.canvasId, node, model, scene.purpose, refs)
      await scene?.saveIntent()
      await service.mutateGraph(c.canvasId, { mutationId: args.operationId, baseRevision: args.revision,
        nodes: node === target ? [] : [{ value: node, hash: hash(node) }], edges: [{ value: edge, hash: hash(edge) }], deleteNodes: [], deleteEdges: [] }, () => {
          exec.signal.throwIfAborted(); coordinator.assert(exec.agent, c); coordinator.executionRevision(exec.agent, 'canvas_connect', args)
          scene?.guard()
          if (scene) coordinator.generationModels.imageNode(rootAgent(exec), c.canvasId, node, model, scene.purpose, refs)
        })
      return { edgeId: edge.id, revision: service.store.state(c.canvasId).graphRevision, reference: promptReference(state, edge) }
    }, 'connect'))
  }
  if (role === 'main') {
    tool('canvas_handoff_generation', '图片或视频参数和引用填写完成后必须调用：定位对应节点，提醒用户检查或修改参数并亲自点击生成，立即交还画布。不会提交任务；回执后简短转告 reminder 并结束本轮操作。', z.object({
      ...Operation, nodeIds: z.array(IdSchema).min(1).max(100),
      referenceExclusions: z.array(z.object({ nodeId: IdSchema, exclusions: ReferenceExclusionsSchema.min(1) }).strict()).max(100).optional(),
    }).strict(), async (args, exec) => {
      const c = coordinator.attached(exec.agent), key = `${c.canvasId}:generation-handoff:${args.operationId}`
      referenceTarget(exec, c, args, args.nodeIds)
      const prepared = await coordinator.serial(async () => {
        exec.signal.throwIfAborted()
        const receipt = coordinator.ledger.receipt(key, args)
        if (receipt) {
          const value = receipt.value as { control: CanvasControl }
          const current = coordinator.control(c.canvasId)
          if (!isGenerationHandoff(current) || current.sessionId !== exec.agent.id || current.epoch !== value.control.epoch)
            throw new CanvasError('该交接已结束，请读取当前画布，不重放旧交接', 409, 'AGENT_CONTROL_REVOKED')
          return { replay: receipt.value }
        }
        coordinator.assert(exec.agent, c)
        coordinator.stages.assertHandoff(exec.agent.id, args.nodeIds)
        const state = service.store.state(c.canvasId)
        if (state.graphRevision !== args.revision) throw new CanvasError('画布已变化，请重新核对参数', 409, 'GRAPH_CONFLICT')
        if (new Set(args.nodeIds).size !== args.nodeIds.length) throw new CanvasError('交接节点不得重复')
        const exclusions = new Map<string, { assetId: string; reason: string }[]>()
        for (const item of args.referenceExclusions ?? []) {
          if (!args.nodeIds.includes(item.nodeId) || exclusions.has(item.nodeId)) throw new CanvasError('排除清单须对应本次交接节点且不得重复', 409, 'AGENT_REFERENCE_INVALID')
          exclusions.set(item.nodeId, item.exclusions)
        }
        validateGraph(state.graph, state.assets, state.tasks)
        const project = await projectFor(exec, c)
        const nodes = []
        for (const id of args.nodeIds) {
          const node = state.graph.nodes.find((node) => node.id === id)
          if (!node || !['image-generation', 'video-generation'].includes(node.kind)) throw new CanvasError('请选择已填写参数的图片或视频生成节点')
          const model = coordinator.generationModels.require(exec.agent, node.kind === 'video-generation' ? 'video' : 'image', node.modelId)
          const prepared = validateAgentGeneration(state, node, model, exclusions.get(node.id))
          coordinator.generationModels.imageNode(exec.agent, c.canvasId, node, model, undefined, prepared.references)
          const scene = await coordinator.scenes.prepare(exec.agent, project.id, c.canvasId, node, prepared.references, undefined, undefined, workspace, exec.signal)
          if (scene) coordinator.generationModels.imageNode(exec.agent, c.canvasId, node, model, scene.purpose, prepared.references)
          await scene?.saveIntent()
          nodes.push({ nodeId: node.id, title: node.title, kind: node.kind, modelId: model.id, ...prepared })
        }
        coordinator.ledger.reserveReceipts([key, `${key}:input`])
        coordinator.ledger.receipt(`${key}:input`, args)
        coordinator.ledger.remember(`${key}:input`, args, { reserved: true })
        await coordinator.ledger.persist()
        coordinator.assert(exec.agent, c); exec.signal.throwIfAborted()
        const intent = await coordinator.presentation.publish(c, args.operationId, 'update', args.revision, args.nodeIds)
        return { nodes, intent }
      })
      if ('replay' in prepared) return prepared.replay
      const presentation = await coordinator.presentation.wait(prepared.intent!, exec.signal)
      return coordinator.serial(async () => {
        exec.signal.throwIfAborted(); coordinator.assert(exec.agent, c)
        const state = service.store.state(c.canvasId)
        if (state.graphRevision !== args.revision) throw new CanvasError('画布已变化，请重新核对参数', 409, 'GRAPH_CONFLICT')
        for (const node of prepared.nodes!) {
          const model = coordinator.generationModels.require(exec.agent, node.kind === 'video-generation' ? 'video' : 'image', node.modelId)
          coordinator.generationModels.imageNode(exec.agent, c.canvasId, state.graph.nodes.find((item) => item.id === node.nodeId)!, model)
          const project = await projectFor(exec, c), current = state.graph.nodes.find((item) => item.id === node.nodeId)!
          const scene = await coordinator.scenes.prepare(exec.agent, project.id, c.canvasId, current,
            validateAgentGeneration(state, current, model, args.referenceExclusions?.find((item) => item.nodeId === current.id)?.exclusions).references,
            undefined, undefined, workspace, exec.signal)
          if (scene) coordinator.generationModels.imageNode(exec.agent, c.canvasId, current, model, scene.purpose)
          scene?.guard()
        }
        const reminder = `请检查${prepared.nodes!.map((node) => `「${node.title}」`).join('、')}。${GENERATION_HANDOFF_REMINDER}`
        coordinator.stages.assertHandoff(exec.agent.id, args.nodeIds)
        const control = coordinator.handoffGeneration(exec.agent, c, reminder, state.graph)
        const result = { handedOff: true, submitted: false, nodes: prepared.nodes, revision: args.revision, reminder, control, presentation }
        coordinator.ledger.remember(key, args, result)
        await coordinator.ledger.persist()
        await coordinator.stages.handoff(exec.agent.id, args.nodeIds, eventSeq(exec.agent))
        return result
      })
    })
  }
  if (role === 'executor') {
    tool('canvas_generate', '仅执行清单中明确授权的音频任务；Doubao 另核原生用途、输入及每节点一次授权。图片和视频必须交给用户点击；不得重提未知任务。', EXECUTION_SCHEMAS.canvas_generate, (args, exec) => write(exec, args, async (c) => {
      // Isolate generated request identities from manual requests and other canvases.
      const hex = hash({ namespace: 'canvas-agent-generation', canvasId: c.canvasId, operationId: args.operationId }).slice(0, 32)
      const requestId = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20)}`
      // Recover an accepted task even if the final tool receipt was interrupted.
      // This is a lookup, not a new model decision or paid submission.
      const replay = await service.store.db.get('SELECT task_id,request_hash FROM task_details WHERE request_id=?', [requestId])
      if (replay) {
        const task = service.store.state(c.canvasId).tasks.find((task) => task.id === replay.task_id)
        const tts = task?.snapshot.model.kind === 'audio'
        if (!task || replay.request_hash !== hash({ canvas: c.canvasId, nodeId: args.nodeId, revision: args.revision, ...(tts ? { tts: true } : {}) }))
          throw new CanvasError('请求 ID 已用于其他内容', 409, 'REQUEST_REUSED')
        return { taskId: task.id, status: task.status }
      }
      const node = service.store.state(c.canvasId).graph.nodes.find((n) => n.id === args.nodeId)
      if (!node || !['image-generation', 'video-generation', 'tts-generation'].includes(node.kind)) throw new CanvasError('请选择生成节点')
      if (node.kind !== 'tts-generation')
        throw new CanvasError('图片和视频请调用 canvas_handoff_generation，提醒用户检查参数并亲自点击生成；Agent 不提交任务', 409, 'AGENT_MANUAL_GENERATION_REQUIRED')
      const checkModel = () => {
        if (node.kind !== 'tts-generation') coordinator.generationModels.require(rootAgent(exec), node.kind === 'video-generation' ? 'video' : 'image', node.modelId)
        if (isTtsParams(node.params) && node.params.service === 'seed-audio') {
          const model = coordinator.generationModels.requireAudio(rootAgent(exec), service.store.seedAudio.service().model.id)
          const state = service.store.state(c.canvasId)
          const current = state.graph.nodes.find((n) => n.id === node.id)
          if (!current) throw new CanvasError('音频节点已变化', 409, 'AGENT_AUDIO_AUTHORIZATION_STALE')
          coordinator.audioAuthorization.require(rootAgent(exec), c, audioSubmissionIdentity(current, state.graph, state.assets, model), args.operationId)
        }
      }
      checkModel()
      coordinator.ledger.pinSubmission(requestId, c); await coordinator.ledger.persist()
      coordinator.assert(exec.agent, c); exec.signal.throwIfAborted()
      const task = await service.generate(c.canvasId, args.nodeId, args.revision, requestId, false, node.kind === 'tts-generation', () => {
        exec.signal.throwIfAborted(); coordinator.assert(exec.agent, c); checkModel()
      })
      return { taskId: task.id, status: task.status }
    }, 'generate'))
  }
  if (role === 'main') {
    tool('canvas_draft', '持久保存简报、资产规格及版本、分镜板、镜头依赖、音频计划或审查记录。依赖指向实际草稿 ID，保持旧画布数据结构。', z.object({
      operationId: IdSchema, draft: CreativeDraftSchema, ...StepNote,
    }).strict(), (args, exec) => write(exec, args, async (c) => {
      const state = service.store.state(c.canvasId)
      if (args.draft.assetIds.some((id) => !state.assets.some((a) => a.id === id))) throw new CanvasError('创作记录引用了不存在的素材')
      const draft = coordinator.ledger.draft(args.draft, c, state.graphRevision, exec.agent.id, args.operationId)
      await coordinator.ledger.persist()
      const category = { brief: '简报', 'asset-spec': '资产', storyboard: '分镜', 'shot-plan': '镜头', 'audio-plan': '音频', review: '审查' }[draft.kind]
      const file = await document(exec, draft.id, draft.title, `# ${draft.title}\n\n${draft.content}\n\n版本：${draft.version}\n记录 ID：${draft.id}\n素材：${draft.assetIds.join(', ')}\n依赖：${draft.dependencies.join(', ')}\n`, category, c)
      return { draft, file }
    }))
  }
  // A preset's own tools are exempt from inherited restrictions, so execution guards also enforce the same list.
  const allowed = new Set([...tools, ...(role === 'main' ? ['ask_user_question'] : ['structured_output'])])
  ctx.tools.guard((exec) => {
    if (!allowed.has(exec.name)) return '当前创作预设不开放此能力'
    if (role === 'main' && exec.agent && !STAGE_TOOLS.includes(exec.name)) return coordinator.stages.blocked(exec.agent.id, exec.name)
  })
}
export { CanvasSkills }
