import { z } from 'zod'

export const StageFileSchema = z.object({
  path: z.string(), relativePath: z.string(), bytes: z.number().nonnegative(), sha256: z.string().regex(/^[a-f0-9]{64}$/),
})
export const StageItemSchema = z.object({
  id: z.string(), operationId: z.string(), title: z.string(), version: z.number(), file: StageFileSchema.optional(),
  canvasId: z.string().optional(), nodeIds: z.array(z.string()).default([]),
})
export const StageCardSchema = z.object({
  stageId: z.string().uuid(), rootId: z.string(), operationId: z.string(),
  status: z.enum(['working', 'awaiting-user', 'continued', 'revise', 'stopped']),
  title: z.string(), items: z.array(StageItemSchema.omit({ file: true }).extend({
    relativePath: z.string().optional(), bytes: z.number().optional(),
  })), next: z.number().nullable(), total: z.number(),
})
export type StageItem = z.infer<typeof StageItemSchema>
export type StageCard = z.infer<typeof StageCardSchema>
export const STAGE_TOOLS = ['canvas_specialist', 'canvas_execute', 'canvas_execute_parallel', 'canvas_draft', 'canvas_document', 'canvas_review_plan']
