import { z } from 'zod'
import { CanvasNodeSchema, IdSchema } from './contracts'
import { AutoPlacementSchema } from './presentation'
import { StepNote } from './agent'
import { ImagePurposeSchema } from './imageAssets'
import { SceneRefSchema } from './scenes'
import { PropRefSchema } from './props'
import { MediaImportSchema } from './mediaImports'

const operation = {
  operationId: IdSchema, revision: z.number().int().nonnegative(),
  canvasId: z.string().uuid().optional(), referenceId: z.string().regex(/^[a-f0-9]{64}$/).optional(), ...StepNote,
}
const references = z.array(z.object({ source: IdSchema, assetId: IdSchema }).strict()).max(100).optional()
export const ReferenceExclusionsSchema = z.array(z.object({
  assetId: IdSchema, reason: z.string().trim().min(1).max(500),
}).strict()).max(100)
/** One schema owns both the callable tools and the root's exact delegation manifest. */
export const EXECUTION_SCHEMAS = {
  canvas_create_node: z.object({
    ...operation, kind: z.enum(['image-generation', 'video-generation', 'tts-generation']),
    title: z.string().min(1).max(160), prompt: z.string().max(32000), modelId: IdSchema.optional(),
    position: z.object({ x: z.number().finite(), y: z.number().finite() }).strict().optional(),
    placement: AutoPlacementSchema.optional(), params: CanvasNodeSchema.shape.params.removeDefault().optional(), references,
    referenceExclusions: ReferenceExclusionsSchema.optional(),
    imagePurpose: ImagePurposeSchema.optional(),
    sceneRef: SceneRefSchema.optional(),
    propRef: PropRefSchema.optional(),
  }).strict(),
  canvas_update_node: z.object({
    ...operation, nodeId: IdSchema, patch: z.object({
      title: CanvasNodeSchema.shape.title.optional(), prompt: CanvasNodeSchema.shape.prompt.removeDefault().optional(),
      params: CanvasNodeSchema.shape.params.removeDefault().optional(), modelId: CanvasNodeSchema.shape.modelId.removeDefault().optional(),
      position: CanvasNodeSchema.shape.position.optional(), selectedResultId: CanvasNodeSchema.shape.selectedResultId.removeDefault().optional(),
    }).strict(), references, referenceExclusions: ReferenceExclusionsSchema.optional(), imagePurpose: ImagePurposeSchema.optional(), sceneRef: SceneRefSchema.optional(),
    propRef: PropRefSchema.optional(),
  }).strict(),
  canvas_connect: z.object({ ...operation, source: IdSchema, target: IdSchema, assetId: IdSchema }).strict(),
  canvas_import_attachment: z.object({
    ...operation, attachmentId: z.string().min(1).max(200), kind: z.enum(['image', 'video', 'audio']),
    purpose: z.string().trim().min(1).max(500),
  }).strict(),
  canvas_import_media: z.object({
    ...operation, items: MediaImportSchema.shape.items, position: MediaImportSchema.shape.position,
    purpose: z.string().trim().min(1).max(500),
  }).strict(),
  canvas_generate: z.object({ ...operation, nodeId: IdSchema }).strict(),
}
export const ExecutionCommandSchema = z.discriminatedUnion('tool', [
  z.object({ tool: z.literal('canvas_create_node'), input: EXECUTION_SCHEMAS.canvas_create_node }).strict(),
  z.object({ tool: z.literal('canvas_update_node'), input: EXECUTION_SCHEMAS.canvas_update_node }).strict(),
  z.object({ tool: z.literal('canvas_connect'), input: EXECUTION_SCHEMAS.canvas_connect }).strict(),
  z.object({ tool: z.literal('canvas_import_attachment'), input: EXECUTION_SCHEMAS.canvas_import_attachment }).strict(),
  z.object({ tool: z.literal('canvas_import_media'), input: EXECUTION_SCHEMAS.canvas_import_media }).strict(),
  z.object({ tool: z.literal('canvas_generate'), input: EXECUTION_SCHEMAS.canvas_generate }).strict(),
])
export type ExecutionCommand = z.infer<typeof ExecutionCommandSchema>
export const ExecutionBatchSchema = z.object({
  operationId: IdSchema, task: z.string().trim().min(1).max(24000),
  commands: z.array(ExecutionCommandSchema).min(1).max(100),
  executionMode: z.enum(['auto', 'serial']).optional(),
  allowTts: z.boolean().default(false), artifactIds: z.array(IdSchema).max(100).default([]),
  handoffRefs: z.array(z.object({ refId: IdSchema, taskId: IdSchema }).strict()).max(8).optional(), ...StepNote,
}).strict().refine((args) => JSON.stringify(args).length <= 256000, '执行批次过大，请拆分')
export const ParallelExecutionSchema = z.object({
  operationId: IdSchema,
  tasks: z.array(ExecutionBatchSchema.safeExtend({ dependsOn: z.array(IdSchema).max(16).default([]) })).min(2).max(16),
  ...StepNote,
}).strict().refine((args) => JSON.stringify(args).length <= 512000, '并行任务组过大，请拆分')
export type ExecutionBatch = z.infer<typeof ExecutionBatchSchema>
/** Narration and the sequential CAS revision may change; creative intent may not. */
export function executionIntent(input: unknown) {
  const value = structuredClone(input) as Record<string, unknown>
  delete value.note; delete value.revision
  return value
}
