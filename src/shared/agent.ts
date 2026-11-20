import { z } from 'zod'

export const CANVAS_PRESET = 'canvas-creator'
export const AGENT_FOLDER = 'Agent 创作'
export const StepNote = { note: z.string().trim().min(1).max(180).optional() }
export const FISH_VOICE_MANUAL_GUIDANCE = '当前 ModelLink FishTTS 仅支持参考音频，不支持音色 ID。请上传一份想参考的音频，并提供其中实际说出的文字；连接到语音节点后，再填写这次要朗读的新文字。不能用音色 ID 或音色描述代替音频，也不能猜参考原文。'
export const DocumentSchema = z.object({
  title: z.string().trim().min(1).max(160), content: z.string().min(1).max(32000),
  category: z.enum(['方案', '简报', '资产', '分镜', '镜头', '音频', '审查', '其他']).default('其他'),
}).strict()
export const SpecialistRoleSchema = z.enum(['story', 'assets', 'shots', 'audio', 'review', 'voice'])
// Keep historical role identities while omitting paused roles from new dispatches.
export const ActiveSpecialistRoleSchema = z.enum(['story', 'assets', 'shots', 'audio', 'review'])
export const AgentRoleSchema = z.union([z.literal('main'), z.literal('executor'), SpecialistRoleSchema])
export type AgentRole = z.infer<typeof AgentRoleSchema>
/** Registered for native spawn resolution, omitted from the user's preset chooser. */
export const INTERNAL_CANVAS_PRESETS: readonly string[] = [...SpecialistRoleSchema.options, 'executor'].map((role) => `canvas-${role}`)
export type SpecialistRole = z.infer<typeof SpecialistRoleSchema>
export interface CanvasControl {
  canvasId: string; sessionId: string | null; mode: 'manual' | 'agent'; epoch: number
  updatedAt: number; reason?: string
}
/** Persisted through the existing reason field; this handoff requires fresh user input. */
export const GENERATION_HANDOFF_REASON = '参数已准备，等待用户检查并点击生成'
export const GENERATION_HANDOFF_REMINDER = '参数已填好，请到对应的图片或视频节点检查提示词、参考素材、模型和参数；可以直接修改，确认后由你点击“生成”。画布已交还给你。'
export function isGenerationHandoff(control?: CanvasControl | null) {
  return control?.mode === 'manual' && control.reason === GENERATION_HANDOFF_REASON
}
export const CreativeDraftSchema = z.object({
  kind: z.enum(['brief', 'asset-spec', 'storyboard', 'shot-plan', 'audio-plan', 'review']),
  title: z.string().min(1).max(160),
  content: z.string().min(1).max(32000),
  dependencies: z.array(z.string().uuid()).max(100).default([]),
  assetIds: z.array(z.string().uuid()).max(100).default([]),
}).strict()
export type CreativeDraft = z.infer<typeof CreativeDraftSchema> & {
  id: string; canvasId: string; version: number; author: string; createdAt: number
  baseRevision: number; epoch: number
}
export const AgentControlCommandSchema = z.object({
  action: z.enum(['delegate', 'takeover']),
  sessionId: z.string().min(1).max(200).optional(),
  revision: z.number().int().nonnegative().optional(),
  epoch: z.number().int().nonnegative().optional(),
  source: z.literal('user-message').optional(),
}).strict()
export interface AgentSessionState {
  preset: boolean; canvas: CanvasControl | null
}
