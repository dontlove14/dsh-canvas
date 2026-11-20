import { z } from 'zod'

export const StageDeliverableSchema = z.object({
  id: z.string().trim().min(1).max(80), title: z.string().trim().min(1).max(160),
  kind: z.enum(['document', 'nodes']), count: z.number().int().min(1).max(100).default(1),
}).strict()
export const StageBindingSchema = z.object({
  deliverableId: z.string().trim().min(1).max(80), itemIds: z.array(z.string().min(1)).min(1).max(100),
}).strict()
export const StageGoalSchema = z.object({
  operationId: z.string().uuid(), title: z.string().trim().min(1).max(160),
  goal: z.string().trim().min(1).max(1200), kind: z.enum(['planning', 'preparation', 'review', 'task']),
  deliverables: z.array(StageDeliverableSchema).min(1).max(100),
}).strict()
export const StageBoundarySchema = z.object({
  outcome: z.enum(['completed', 'needs-user', 'blocked', 'paused']),
  reason: z.string().trim().min(1).max(800), remaining: z.array(z.string()), seq: z.number(),
})
// Keep the provider-facing root an object; action-specific validation stays in the host.
export const StageControlSchema = z.object({
  action: z.enum(['start', 'inspect', 'record', 'finish']),
  operationId: z.string().uuid().optional(), stageId: z.string().uuid().optional(),
  title: z.string().optional(), goal: z.string().optional(),
  kind: z.enum(['planning', 'preparation', 'review', 'task']).optional(),
  deliverables: z.array(StageDeliverableSchema).optional(), bindings: z.array(StageBindingSchema).min(1).max(100).optional(),
  outcome: StageBoundarySchema.shape.outcome.optional(), reason: z.string().trim().min(1).max(800).optional(),
}).strict().superRefine((args, ctx) => {
  const fields: string[] = {
    start: ['operationId', 'title', 'goal', 'kind', 'deliverables'],
    inspect: [], record: ['stageId', 'bindings'], finish: ['stageId', 'outcome', 'reason', 'bindings'],
  }[args.action]
  const required = args.action === 'finish' ? ['stageId', 'outcome', 'reason'] : fields
  for (const field of required) if (args[field as keyof typeof args] === undefined)
    ctx.addIssue({ code: 'custom', path: [field], message: '本动作缺少必要字段' })
  for (const field of Object.keys(args)) if (field !== 'action' && !fields.includes(field))
    ctx.addIssue({ code: 'custom', path: [field], message: '字段不适用于本动作' })
})
export type StageGoal = z.infer<typeof StageGoalSchema>
export type StageBinding = z.infer<typeof StageBindingSchema>
export type StageBoundary = z.infer<typeof StageBoundarySchema>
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
  boundary: StageBoundarySchema.optional(),
})
export type StageItem = z.infer<typeof StageItemSchema>
export type StageCard = z.infer<typeof StageCardSchema>
export const STAGE_TOOLS = ['canvas_specialist', 'canvas_execute', 'canvas_execute_parallel', 'canvas_draft', 'canvas_document', 'canvas_review_plan']
