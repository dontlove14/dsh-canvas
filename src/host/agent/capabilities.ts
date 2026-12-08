import type { AgentRole } from '../../shared/agent'
import { CanvasError } from '../store'
import { API_TOOLS, PUBLIC_PERMISSIONS } from '../../shared/canvasApi/contracts'

/** ADR-0127/0129: owner-opened read and native edit cards stay local; tools and execution permissions share one registry. */
export const EXTERNAL_OPERATOR_CAPABILITIES = {
  actor: 'native-root', tools: API_TOOLS, permissions: PUBLIC_PERMISSIONS,
  skills: ['canvas-api-operation'], required: ['canvas-api-operation'],
} as const

const C1 = 'canvas-creative-source-reading', C2 = 'canvas-model-aware-references'
const C3 = 'canvas-generation-prompt-craft', C4 = 'canvas-saved-artifact-handoff'
export const IMAGE_PROMPT_SKILLS = ['canvas-gpt-image-prompt', 'canvas-banana-image-prompt', 'canvas-seedream-image-prompt']
export const VIDEO_PROMPT_SKILLS = ['canvas-seedance-video-prompt', 'canvas-minimax-video-prompt', 'canvas-wan-video-prompt', 'canvas-kling-video-prompt']
const sharedTools = ['canvas_inspect', 'canvas_method', 'canvas_skill', 'canvas_skill_resource', 'canvas_view_image', 'canvas_task',
  'creative_project', 'creative_source_index', 'creative_source_read', 'creative_artifact_read', 'creative_handoff_read', 'creative_progress']
const specialistTools = [...sharedTools, 'creative_artifact_save']
const professionalRuntime = { compaction: 'isolated-basic', reasoning: 'root-current', continuation: 'saved-professional-units' } as const
type ChildRuntime = { compaction: 'isolated-basic'; reasoning: 'root-current'; continuation: 'saved-professional-units' | 'none' }
/** ADR-0104/0122: only main controls goal stages; recording evidence never extends child or canvas permissions. */
export const AGENT_CAPABILITIES: Record<AgentRole, { disabled?: boolean; skills: string[]; required: string[]; tools: string[]; childRuntime?: ChildRuntime; sceneArtifacts?: readonly ('plan' | 'coverage')[]; propArtifacts?: readonly ['plan'] }> = {
  main: {
    skills: [C1, C2, C3, C4, ...IMAGE_PROMPT_SKILLS, ...VIDEO_PROMPT_SKILLS, 'canvas-production-orchestration', 'canvas-plan-review-and-handoff', 'canvas-execution-manifest-planning', 'canvas-voice-choice-and-audition', 'canvas-task-failure-diagnosis', 'canvas-stage-user-review', 'canvas-tts-specification', 'canvas-seed-audio-prompt'],
    required: ['canvas-stage-user-review'],
    tools: [...sharedTools, 'canvas_catalog', 'canvas_media_catalog', 'canvas_open', 'canvas_update', 'canvas_read_reference', 'canvas_select_model', 'canvas_review_plan', 'canvas_specialist',
      'canvas_execute', 'canvas_execute_parallel', 'creative_artifact_decide', 'canvas_handoff_generation', 'canvas_show_audio',
      'canvas_confirm_video_mute', 'canvas_confirm_audio', 'canvas_draft', 'canvas_document', 'canvas_export_media', 'creative_source_import', 'ask_user_question', 'canvas_task_diagnose', 'creative_stage_reply', 'canvas_stage'],
  },
  story: { childRuntime: professionalRuntime, skills: [C1, C2, C4, 'canvas-narrative-structure', 'canvas-long-source-adaptation', 'canvas-script-writing'],
    required: ['canvas-narrative-structure', C4], tools: [...specialistTools, 'structured_output'] },
  assets: { childRuntime: professionalRuntime, skills: [C1, C2, C3, C4, ...IMAGE_PROMPT_SKILLS, 'canvas-visual-asset-design', 'canvas-asset-consistency', 'canvas-asset-generation-spec'],
    sceneArtifacts: ['plan', 'coverage'],
    propArtifacts: ['plan'],
    required: ['canvas-visual-asset-design', C4], tools: [...specialistTools, 'structured_output'] },
  shots: { childRuntime: professionalRuntime, skills: [C1, C2, C3, C4, ...VIDEO_PROMPT_SKILLS, 'canvas-director-intent', 'canvas-shot-sequence-design', 'canvas-shot-composition', 'canvas-video-shot-prompt'],
    required: ['canvas-shot-composition', C4], tools: [...specialistTools, 'structured_output'] },
  audio: { childRuntime: professionalRuntime, skills: [C1, C2, C4, 'canvas-shot-sound-design', 'canvas-dialogue-and-narration', 'canvas-tts-specification', 'canvas-seed-audio-prompt'],
    required: ['canvas-shot-sound-design', C4], tools: [...specialistTools, 'structured_output'] },
  voice: { disabled: true, childRuntime: professionalRuntime, skills: [C1, C4, 'canvas-fish-voice-discovery', 'canvas-fish-voice-evidence'],
    required: [], tools: [] },
  review: { childRuntime: professionalRuntime, skills: [C1, C2, C4, ...IMAGE_PROMPT_SKILLS, ...VIDEO_PROMPT_SKILLS, 'canvas-production-review', 'canvas-reference-continuity-review', 'canvas-sound-and-delivery-review', 'canvas-seed-audio-prompt'],
    sceneArtifacts: ['coverage'],
    required: ['canvas-production-review', C4], tools: [...specialistTools, 'structured_output'] },
  executor: { skills: [C4, 'canvas-execution-procedure', 'canvas-execution-receipts'],
    childRuntime: { compaction: 'isolated-basic', reasoning: 'root-current', continuation: 'none' },
    required: ['canvas-execution-procedure', 'canvas-execution-receipts', C4],
    tools: ['canvas_inspect', 'canvas_method', 'canvas_skill', 'canvas_skill_resource', 'canvas_view_image', 'canvas_task',
      'creative_artifact_read', 'creative_handoff_read', 'canvas_create_node', 'canvas_update_node', 'canvas_connect', 'canvas_import_attachment', 'canvas_import_media', 'canvas_generate', 'structured_output'] },
}
export function capabilities(role: AgentRole) {
  const policy = AGENT_CAPABILITIES[role]
  if (!policy) throw new CanvasError('Agent 未声明角色、Skill 与权限策略', 403, 'AGENT_CAPABILITY_MISSING')
  return policy
}
export function taskSkills(role: AgentRole, chosen?: string[]) {
  const policy = capabilities(role)
  if (policy.disabled) throw new CanvasError('音色查找子 Agent 已暂停，请由主级协调参考音频，audio 准备语音规格', 403, 'AGENT_ROLE_DISABLED')
  if (chosen?.some((name) => !policy.skills.includes(name)))
    throw new CanvasError('Skill 超出该角色的方法范围', 403, 'AGENT_SKILL_FORBIDDEN')
  return [...new Set([...policy.required, ...chosen ?? []])]
}
