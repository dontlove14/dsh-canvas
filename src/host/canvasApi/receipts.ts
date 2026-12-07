import { readFile, writeFile, rename } from 'node:fs/promises'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { PublicCommandSchema } from '../../shared/canvasApi/contracts'
import { CanvasError } from '../store'
import type { CanvasService } from '../service'

const ItemSchema = z.object({
  operationId: z.string().uuid(), tool: z.string(), status: z.enum(['not-started', 'queued', 'running', 'committed', 'no-change', 'failed', 'cancelled', 'unknown']),
  nodeIds: z.array(z.string().uuid()), assetIds: z.array(z.string().uuid()),
  committedRevision: z.number().int().optional(), mutationId: z.string().uuid().optional(), code: z.string().optional(),
  mutationHash: z.string().optional(), actualRevision: z.number().int().optional(),
}).strict()
export const ReceiptSchema = z.object({
  requestId: z.string().uuid(), sessionId: z.string(), canvasId: z.string().uuid(), inputHash: z.string(),
  status: z.enum(['queued', 'running', 'completed', 'partial', 'failed', 'cancelled', 'interrupted', 'unknown']),
  completed: z.boolean(), admittedEpoch: z.number().int(), baseRevision: z.number().int(), finalRevision: z.number().int().nullable(),
  commands: z.array(PublicCommandSchema), items: z.array(ItemSchema), presentation: z.object({ status: z.enum(['presented', 'paused', 'deferred', 'failed']) }),
}).strict()
export type Receipt = z.infer<typeof ReceiptSchema>
export type ReceiptItem = Receipt['items'][number]
const FileSchema = z.object({ version: z.literal(1), executions: z.record(z.string(), ReceiptSchema),
  actions: z.record(z.string(), z.object({ hash: z.string(), value: z.unknown() }).strict()),
}).strict()
/** New index only; the original SQL mutation IDs and the internal ledger remain unchanged. */
export class OperatorReceipts {
  private data: z.infer<typeof FileSchema> = { version: 1, executions: {}, actions: {} }
  private saving: Promise<void> = Promise.resolve()
  private operations = new Set<string>()
  disabled = false
  readonly path: string
  constructor(readonly service: CanvasService) { this.path = join(service.config.dataDir, 'canvas-api-operations.json') }
  async init() {
    try { this.data = FileSchema.parse(JSON.parse(await readFile(this.path, 'utf8'))) }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') { this.disabled = true; return }
    }
    try {
      for (const receipt of Object.values(this.data.executions)) for (const item of receipt.items) this.operations.add(item.operationId)
      for (const receipt of Object.values(this.data.executions)) if (['queued', 'running', 'unknown'].includes(receipt.status)) await this.reconcile(receipt)
      await this.persist()
    } catch { this.disabled = true }
  }
  check() { if (this.disabled) throw new CanvasError('外部画布操作记录不可用，请核对原回执', 503, 'CAPABILITY_DISABLED') }
  key(sessionId: string, requestId: string) { return JSON.stringify(['dsh-canvas/canvas-api', sessionId, requestId]) }
  get(sessionId: string, requestId: string) {
    const value = this.data.executions[this.key(sessionId, requestId)]
    if (!value) this.check()
    return value
  }
  unresolved(canvasId: string) { return Object.values(this.data.executions).some((receipt) => receipt.canvasId === canvasId && receipt.status === 'unknown') }
  usedOperation(operationId: string) { return this.operations.has(operationId) }
  add(receipt: Receipt) {
    this.check()
    if (Object.keys(this.data.executions).length >= 2000) throw new CanvasError('外部操作记录已满', 429, 'STATE_FULL')
    this.data.executions[this.key(receipt.sessionId, receipt.requestId)] = receipt
    for (const item of receipt.items) this.operations.add(item.operationId)
  }
  action(key: string, inputHash: string) {
    this.check()
    const value = this.data.actions[key]
    if (value && value.hash !== inputHash) throw new CanvasError('请求ID已绑定其他输入', 409, 'REQUEST_REUSED')
    return value
  }
  remember(key: string, inputHash: string, value: unknown) {
    this.check()
    if (!this.data.actions[key] && Object.keys(this.data.actions).length >= 10000) throw new CanvasError('外部操作记录已满', 429, 'STATE_FULL')
    this.data.actions[key] = { hash: inputHash, value }
  }
  async reconcile(receipt: Receipt) {
    for (const item of receipt.items) {
      if (item.status === 'committed' || item.status === 'no-change') continue
      if (!item.mutationHash) { item.status = 'cancelled'; continue }
      let row
      try { row = await this.service.store.db.get('SELECT request_hash,committed_revision,has_changes FROM canvas_mutations WHERE canvas_id=? AND mutation_id=?',
        [receipt.canvasId, item.operationId]) }
      catch { item.status = 'unknown'; item.code = 'COMMIT_OUTCOME_UNKNOWN'; continue }
      if (row) {
        if (row.request_hash !== item.mutationHash) { item.status = 'unknown'; item.code = 'RECEIPT_MISMATCH'; continue }
        item.status = row.has_changes ? 'committed' : 'no-change'
        item.mutationId = item.operationId; item.committedRevision = row.committed_revision
      } else item.status = 'cancelled'
    }
    this.settle(receipt, true)
  }
  settle(receipt: Receipt, interrupted = false) {
    const committed = receipt.items.filter((item) => ['committed', 'no-change'].includes(item.status)).length
    receipt.completed = committed === receipt.items.length
    receipt.status = receipt.items.some((item) => item.status === 'unknown') ? 'unknown' : receipt.completed ? 'completed'
      : committed ? 'partial' : interrupted ? 'interrupted' : receipt.items.some((item) => item.status === 'failed') ? 'failed' : 'cancelled'
    receipt.finalRevision = Math.max(receipt.baseRevision, ...receipt.items.map((item) => item.committedRevision ?? receipt.baseRevision))
  }
  persist() {
    const contents = JSON.stringify(this.data)
    if (Buffer.byteLength(contents) > 32 * 1024 * 1024) throw new CanvasError('外部操作记录容量已满', 429, 'STATE_FULL')
    const work = this.saving.then(async () => {
      const temp = `${this.path}.${randomUUID()}.tmp`
      await writeFile(temp, contents, { mode: 0o600 }); await rename(temp, this.path)
    })
    this.saving = work.catch(() => {})
    return work
  }
}
