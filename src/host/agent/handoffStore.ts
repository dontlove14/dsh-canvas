import { randomUUID, createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { mkdir, readFile, writeFile, rename, lstat, open, unlink, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { CanvasError } from '../store'
import type { CreativeArtifact } from '../../shared/creative'
import { completeCoverage } from '../../shared/scenes'

export const HANDOFF_BYTES = 8192
const DAY = 24 * 60 * 60 * 1000, GRACE = 5 * 60 * 1000
const digest = (body: Buffer) => createHash('sha256').update(body).digest('hex')
/** Bounded UTF-16 offsets, UTF-8 bytes and intact surrogate pairs. No retained page cache. */
export function textPage(content: string, start = 0, length = 2000, byteLimit = 6000) {
  if (start < 0 || start > content.length || length < 1 || length > 2000 ||
    /[\uDC00-\uDFFF]/.test(content[start] ?? '')) throw new CanvasError('分页位置无效，请使用上一页next', 400, 'HANDOFF_RANGE')
  let end = Math.min(content.length, start + length)
  if (/[\uD800-\uDBFF]/.test(content[end - 1] ?? '')) end--
  while (Buffer.byteLength(JSON.stringify(content.slice(start, end))) > byteLimit) {
    end--
    if (/[\uD800-\uDBFF]/.test(content[end - 1] ?? '')) end--
  }
  if (end === start && start < content.length) throw new CanvasError('分页长度不足以容纳字符', 400, 'HANDOFF_RANGE')
  const text = content.slice(start, end)
  return { text, start, end, next: end < content.length ? end : null, totalLength: content.length, bytes: Buffer.byteLength(text), offsetUnit: 'UTF-16' }
}
export function artifactReceipt(a: CreativeArtifact & { needsReview?: boolean }, summary?: string) {
  return { id: a.id, artifactId: a.id, projectId: a.projectId, taskId: a.taskId, title: a.draft.title, kind: a.draft.kind,
    version: a.version, status: a.status, author: a.author, needsReview: a.needsReview, file: a.file,
    summary: textPage(summary ?? a.draft.content, 0, 800, 2400).text,
    contentLength: a.draft.content.length, contentBytes: Buffer.byteLength(a.draft.content),
    dependencies: a.draft.dependencies.slice(0, 8), dependencyCount: a.draft.dependencies.length,
    sources: a.sources.slice(0, 8), sourceCount: a.sources.length,
    assetIds: a.draft.assetIds.slice(0, 8), assetCount: a.draft.assetIds.length,
    ...(a.propPlan ? { propCount: a.propPlan.props.length, independentPropCount: a.propPlan.props.filter((item) => item.treatment === 'independent').length,
      propRead: 'creative_artifact_read(propStart=0)' } : {}),
    ...(a.scenePlan ? { sceneCount: a.scenePlan.scenes.length, sceneRead: 'creative_artifact_read(sceneStart=0)' } : {}),
    ...(a.sceneCoverage ? { coverageSceneId: a.sceneCoverage.sceneId, coverageComplete: completeCoverage(a.sceneCoverage),
      sceneRead: 'creative_artifact_read(sceneStart=0)' } : {}) }
}
const EntrySchema = z.object({
  refId: z.string().uuid(), rootId: z.string(), projectId: z.string(), taskId: z.string(),
  bytes: z.number().int().nonnegative(), sha256: z.string().regex(/^[a-f0-9]{64}$/),
  createdAt: z.number(), settledAt: z.number().nullable(), failed: z.boolean(), consumed: z.boolean(),
  ranges: z.array(z.object({ start: z.number(), end: z.number() })).default([]),
  completed: z.boolean().optional(), stopReason: z.string().max(80).optional(),
})
type Entry = z.infer<typeof EntrySchema>
export type HandoffScope = { rootId: string; projectId: string; taskId: string }
/** Only host-generated references are addressable; no model-supplied paths or implicit grants. */
export class AgentHandoffStore {
  private entries: Entry[] = []
  private activeRoots = new Set<string>()
  private leases = new Map<string, number>()
  private queue: Promise<unknown> = Promise.resolve()
  private readonly dir: string
  private timer?: ReturnType<typeof setInterval>
  constructor(dataDir: string, private now = Date.now) { this.dir = join(dataDir, 'agent-handoffs') }
  private serial<T>(work: () => Promise<T>): Promise<T> {
    const pending = this.queue.then(work); this.queue = pending.catch(() => {}); return pending
  }
  private async persist() {
    const temp = join(this.dir, `${randomUUID()}.tmp`)
    await writeFile(temp, JSON.stringify({ version: 1, entries: this.entries }), { mode: 0o600, flag: 'wx' })
    await rename(temp, join(this.dir, 'index.json'))
  }
  async init() {
    await mkdir(this.dir, { recursive: true, mode: 0o700 })
    if ((await lstat(this.dir)).isSymbolicLink()) throw new CanvasError('交付目录不可为链接', 503, 'UNSAFE_PATH')
    try {
      const index = join(this.dir, 'index.json')
      if ((await lstat(index)).isSymbolicLink()) throw new Error('unsafe index')
      const state = z.object({ version: z.literal(1), entries: z.array(EntrySchema).max(10000) }).parse(JSON.parse(await readFile(index, 'utf8')))
      this.entries = state.entries.map((entry) => entry.settledAt === null ? { ...entry, failed: true, settledAt: this.now() } : entry)
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new CanvasError('交付索引无法读取，请恢复备份', 503, 'HANDOFF_STATE_INVALID') }
    await this.sweep()
    this.timer = setInterval(() => { void this.sweep().catch(() => {}) }, 60000); this.timer.unref()
  }
  activate(rootId: string) { this.activeRoots.add(rootId) }
  async settle(rootId: string, failed = false) {
    this.activeRoots.delete(rootId)
    await this.serial(async () => {
      for (const entry of this.entries) if (entry.rootId === rootId) {
        entry.settledAt = this.now(); entry.failed ||= failed
      }
      await this.persist()
    })
  }
  async put(scope: HandoffScope, value: unknown, guard: () => void = () => {}) {
    return this.serial(async () => {
      guard()
      const body = Buffer.from(JSON.stringify(value))
      const sha256 = digest(body)
      const existing = this.entries.find((entry) => entry.rootId === scope.rootId && entry.projectId === scope.projectId &&
        entry.taskId === scope.taskId && entry.sha256 === sha256)
      if (existing) return this.receipt(existing)
      if (body.length > 16 * 1024 * 1024 || this.entries.length >= 10000 ||
        this.entries.reduce((sum, entry) => sum + entry.bytes, 0) + body.length > 512 * 1024 * 1024)
        throw new CanvasError('交付暂存容量不足；已有成果保留', 413, 'HANDOFF_FULL')
      const entry: Entry = { ...scope, refId: randomUUID(), bytes: body.length, sha256,
        createdAt: this.now(), settledAt: null, failed: (value as { completed?: boolean; status?: string })?.completed === false ||
          (value as { status?: string })?.status === 'blocked', consumed: false, ranges: [],
        ...(typeof (value as { completed?: unknown })?.completed === 'boolean' ? { completed: (value as { completed: boolean }).completed } : {}),
        ...(typeof (value as { stopReason?: unknown })?.stopReason === 'string' ? { stopReason: (value as { stopReason: string }).stopReason.slice(0, 80) } : {}) }
      await writeFile(join(this.dir, `${entry.refId}.json`), body, { mode: 0o600, flag: 'wx' })
      this.entries.push(entry)
      try { guard(); await this.persist(); guard() }
      catch (error) { entry.failed = true; entry.settledAt = this.now(); await this.persist(); throw error }
      return this.receipt(entry)
    })
  }
  private receipt(entry: Entry) {
    return { refId: entry.refId, taskId: entry.taskId, bytes: entry.bytes, sha256: entry.sha256,
      ...(entry.completed === undefined ? {} : { completed: entry.completed }),
      ...(entry.stopReason === undefined ? {} : { stopReason: entry.stopReason }),
      status: 'stored', summary: '回执超过8KiB，已暂存。用creative_handoff_read按页读取；不需重新执行任务。' }
  }
  assert(scope: HandoffScope, refId: string) {
    const entry = this.entries.find((e) => e.refId === refId)
    if (!entry) throw new CanvasError('交付引用已过期或不存在；请核对正式成果，不自动重生成', 410, 'HANDOFF_EXPIRED')
    if (entry.rootId !== scope.rootId || entry.projectId !== scope.projectId || entry.taskId !== scope.taskId)
      throw new CanvasError('交付引用不属于获授根会话、项目与批次', 403, 'CREATIVE_SCOPE')
    return entry
  }
  lease(scope: HandoffScope, refIds: string[]) {
    for (const refId of refIds) this.assert(scope, refId)
    for (const refId of refIds) this.leases.set(refId, (this.leases.get(refId) ?? 0) + 1)
    return () => { for (const refId of refIds) {
      const count = (this.leases.get(refId) ?? 1) - 1
      if (count) this.leases.set(refId, count); else this.leases.delete(refId)
    } }
  }
  async page(scope: HandoffScope, refId: string, start: number, length: number, signal: AbortSignal) {
    this.assert(scope, refId)
    const release = this.lease(scope, [refId])
    try {
      const entry = this.assert(scope, refId); signal.throwIfAborted()
      const handle = await open(join(this.dir, `${refId}.json`), constants.O_RDONLY | constants.O_NOFOLLOW)
      let body: Buffer
      try {
        const stat = await handle.stat()
        if (!stat.isFile() || stat.size !== entry.bytes) throw new CanvasError('交付内容已变化', 409, 'HANDOFF_STALE')
        body = await handle.readFile()
      } finally { await handle.close() }
      if (digest(body) !== entry.sha256) throw new CanvasError('交付内容校验失败', 409, 'HANDOFF_STALE')
      signal.throwIfAborted()
      const page = textPage(body.toString('utf8'), start, length)
      // Reading a page never deletes the source; consumers and the root must finish first.
      await this.serial(async () => {
        const ranges = [...entry.ranges, { start: page.start, end: page.end }].sort((a, b) => a.start - b.start)
        entry.ranges = []
        for (const range of ranges) {
          const last = entry.ranges.at(-1)
          if (last && last.end >= range.start) last.end = Math.max(last.end, range.end)
          else entry.ranges.push(range)
        }
        entry.consumed = entry.ranges[0]?.start === 0 && entry.ranges[0]?.end === page.totalLength
        await this.persist()
      })
      return { refId, taskId: entry.taskId, sha256: entry.sha256, ...page }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new CanvasError('交付文件不存在；请核对正式成果，不自动重生成', 410, 'HANDOFF_EXPIRED')
      throw error
    } finally { release() }
  }
  async sweep() {
    await this.serial(async () => {
      for (const entry of [...this.entries]) {
        if (this.activeRoots.has(entry.rootId) || this.leases.has(entry.refId) || entry.settledAt === null) continue
        const ttl = entry.failed || !entry.consumed ? DAY : GRACE
        if (this.now() - entry.settledAt < ttl) continue
        await unlink(join(this.dir, `${entry.refId}.json`)).catch((error) => { if (error.code !== 'ENOENT') throw error })
        this.entries = this.entries.filter((e) => e !== entry)
      }
      // Crash leftovers have no model-addressable reference. Keep recent files for recovery.
      const known = new Set(this.entries.map((entry) => `${entry.refId}.json`))
      for (const name of await readdir(this.dir)) {
        if (!/^[a-f0-9-]{36}\.(?:json|tmp)$/.test(name) || known.has(name)) continue
        const file = join(this.dir, name), stat = await lstat(file)
        if (this.now() - stat.mtimeMs >= DAY) await unlink(file)
      }
      await this.persist()
    })
  }
  async close() { clearInterval(this.timer); await this.queue }
}
