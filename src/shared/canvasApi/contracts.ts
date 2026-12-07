import { z } from 'zod'
import { EXECUTION_SCHEMAS } from '../execution'
import { IdSchema } from '../contracts'

export const API_VERSION = '1.0' as const
export const API_LIMITS = { commandsPerBatch: 100, maxRequestBytes: 256000, maxOutputBytes: 8192, snapshotsPerSession: 16,
  approvalsPerSession: 32, maxReadStateBytes: 32 * 1024 * 1024, pageSize: 50, maxPageSize: 100 } as const
// Field projections share the native command source. Adding an internal field never publishes it.
const create = EXECUTION_SCHEMAS.canvas_create_node.pick({
  operationId: true, kind: true, title: true, prompt: true, position: true, references: true,
}).extend({ kind: z.enum(['image-generation', 'video-generation', 'tts-generation']), prompt: EXECUTION_SCHEMAS.canvas_create_node.shape.prompt.default('') }).strict()
const update = EXECUTION_SCHEMAS.canvas_update_node.pick({ operationId: true, nodeId: true, references: true }).extend({
  patch: EXECUTION_SCHEMAS.canvas_update_node.shape.patch.pick({ title: true, position: true, prompt: true }).strict()
    .refine((patch) => Object.keys(patch).length > 0, 'patch不能为空'),
}).strict()
export const PUBLIC_COMMANDS = { canvas_create_node: create, canvas_update_node: update }
export const PublicCommandSchema = z.discriminatedUnion('tool', [
  z.object({ tool: z.literal('canvas_create_node'), input: create }).strict(),
  z.object({ tool: z.literal('canvas_update_node'), input: update }).strict(),
])
export type PublicCommand = z.infer<typeof PublicCommandSchema>
const limit = z.number().int().min(1).max(API_LIMITS.maxPageSize).default(API_LIMITS.pageSize)
const opaque = z.string().uuid()
const request = { requestId: IdSchema }
const canvas = { canvasId: IdSchema }
export const API_SCHEMAS = {
  canvas_api_capabilities: z.object({}).strict(),
  canvas_api_session: z.object({}).strict(),
  canvas_api_catalog: z.object({ query: z.string().max(1000).default(''), cursor: opaque.optional(), limit }).strict(),
  canvas_api_access: z.object({ ...request, ...canvas, mode: z.enum(['read', 'edit']), reason: z.string().max(500).optional() }).strict(),
  canvas_api_open: z.object({ ...request, ...canvas }).strict(),
  canvas_api_inspect: z.object({ ...canvas, view: z.enum(['list', 'detail', 'content']),
    nodeIds: z.array(IdSchema).min(1).max(100).optional(), assetIds: z.array(IdSchema).min(1).max(100).optional(),
    cursor: opaque.optional(), limit, bodyRef: opaque.optional(), start: z.number().int().nonnegative().optional(),
  }).strict().superRefine((v, ctx) => {
    const invalid = v.view === 'list' ? v.nodeIds || v.assetIds || v.bodyRef || v.start !== undefined
      : v.view === 'detail' ? (!v.nodeIds && !v.assetIds && !v.cursor) || v.bodyRef || v.start !== undefined
      : !v.bodyRef || v.start === undefined || v.nodeIds || v.assetIds || v.cursor
    if (invalid) ctx.addIssue({ code: 'custom', message: 'view字段组合不合法' })
  }),
  canvas_api_execute: z.object({ ...request, ...canvas, expectedEpoch: z.number().int().nonnegative(),
    snapshotId: opaque, baseRevision: z.number().int().nonnegative(), action: z.enum(['preflight', 'commit']),
    commands: z.array(PublicCommandSchema).min(1).max(API_LIMITS.commandsPerBatch), executionMode: z.enum(['auto', 'serial']).default('auto'),
  }).strict(),
  canvas_api_operation: z.object({ ...request, action: z.enum(['get', 'cancel']), cursor: opaque.optional(), limit }).strict(),
  canvas_api_release: z.object({ ...request, ...canvas, expectedEpoch: z.number().int().nonnegative() }).strict(),
}
export const API_TOOLS = Object.keys(API_SCHEMAS) as Array<keyof typeof API_SCHEMAS>
export const PUBLIC_PERMISSIONS = ['capability.read', 'session.read', 'canvas.read', 'receipt.read',
  'node.create-draft', 'node.update-layout', 'node.update-draft', 'reference.attach', 'canvas.present'] as const
export const SESSION_STATE_SEMANTICS = {
  authorization: '按approvals中具体canvasId的read/edit判断权限；当前会话真实打开的画布自动只读，编辑仍需用户点击canvas_api_access原生授权卡片。明确撤销后同一打开状态不自动恢复。',
  activeOperationCanvasId: '仅表示本会话正在排队、执行或提交的画布批次；null表示没有活动批次，不表示未授权或页面未打开。',
  activeCanvasId: 'activeOperationCanvasId的兼容别名，语义相同。',
  presentation: 'openedCanvas来自用户界面真实打开且已载入的画布报告；null时提示用户打开需要协同的画布，不从activeOperationCanvasId推断。canvas_api_open的deferred仅表示展示延迟。',
  idle: '正常结算释放control并保留批准；人工接管暂停edit，撤销或挂载失效停止对应访问。',
  effectivePermissions: '当前会话的能力摘要；画布权限表示至少一张画布已批准，具体调用仍须核验目标canvasId、授权版本和精确资源。',
} as const
export const OperatorControlSchema = z.object({
  requestId: IdSchema, action: z.enum(['approve', 'takeover', 'revoke']), canvasId: IdSchema,
  sessionId: z.string().min(1).max(200).optional(), mode: z.enum(['read', 'edit']).optional(),
  expectedEpoch: z.number().int().nonnegative().optional(), revision: z.number().int().nonnegative().optional(),
  authorityVersion: z.number().int().nonnegative().optional(),
}).strict().superRefine((v, ctx) => {
  if (v.action === 'approve' ? !v.sessionId || !v.mode || v.expectedEpoch === undefined || v.revision === undefined
    : v.action === 'takeover' ? v.expectedEpoch === undefined : !v.sessionId || v.authorityVersion === undefined)
    ctx.addIssue({ code: 'custom', message: '控制操作缺少精确版本或会话' })
})
export interface OperatorSession {
  eligible: boolean
  presetName?: string
  openedCanvas?: { canvasId: string; name: string } | null
  approvals: Array<{ canvasId: string; read: 'granted' | 'revoked'; edit: 'not-granted' | 'granted' | 'suspended' | 'revoked'; authorityVersion: number }>
  /** First in-flight canvas batch, independent of approvals and GUI visibility. */
  activeOperationCanvasId: string | null
  /** @deprecated Compatibility alias of activeOperationCanvasId. */
  activeCanvasId: string | null
  activity: { queued: number; executing: number; committing: number; lastRequestId: string | null }
}
