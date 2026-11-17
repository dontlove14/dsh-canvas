import { afterEach, expect, it } from 'vitest'
import { mkdtemp, rm, readFile, writeFile, symlink, stat, readdir, utimes } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { AgentHandoffStore, textPage, HANDOFF_BYTES } from '../src/host/agent/handoffStore'

const cleanup: Array<() => Promise<unknown>> = []
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close() })
async function fixture() {
  const dir = await mkdtemp(join(tmpdir(), 'canvas-handoff-test-'))
  cleanup.push(() => rm(dir, { recursive: true, force: true }))
  let now = Date.now()
  const store = new AgentHandoffStore(dir, () => now)
  await store.init(); cleanup.push(() => store.close())
  return { dir, store, scope: { rootId: randomUUID(), projectId: randomUUID(), taskId: randomUUID() },
    advance: (ms: number) => { now += ms } }
}
it('pages escaped Unicode without cutting characters or exceeding the response budget', () => {
  const text = ('场景😀\n"\\\t').repeat(1600), pages: string[] = []
  let start: number | null = 0
  while (start !== null) {
    const page = textPage(text, start)
    expect(page.text.length).toBeLessThanOrEqual(2000)
    expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThan(HANDOFF_BYTES)
    expect(page.text).not.toMatch(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/)
    pages.push(page.text); start = page.next
  }
  expect(pages.join('')).toBe(text)
  expect(() => textPage('😀', 1)).toThrow()
})
it('binds opaque references to exact root/project/batch and reuses the same payload identity', async () => {
  const f = await fixture(), payload = { receipts: '内容😀'.repeat(8000) }
  const receipt = await f.store.put(f.scope, payload)
  expect(await f.store.put(f.scope, payload)).toEqual(receipt)
  expect(Buffer.byteLength(JSON.stringify(receipt))).toBeLessThan(1024)
  expect((await stat(join(f.dir, 'agent-handoffs', `${receipt.refId}.json`))).mode & 0o777).toBe(0o600)
  for (const key of ['rootId', 'projectId', 'taskId'] as const)
    await expect(f.store.page({ ...f.scope, [key]: randomUUID() }, receipt.refId, 0, 2000, new AbortController().signal)).rejects.toMatchObject({ code: 'CREATIVE_SCOPE' })
  const abort = new AbortController(); abort.abort()
  await expect(f.store.page(f.scope, receipt.refId, 0, 2000, abort.signal)).rejects.toThrow()
  expect((await f.store.page(f.scope, receipt.refId, 0, 2000, new AbortController().signal)).next).not.toBeNull()
  const path = join(f.dir, 'agent-handoffs', `${receipt.refId}.json`)
  await writeFile(path, 'changed')
  await expect(f.store.page(f.scope, receipt.refId, 0, 2000, new AbortController().signal)).rejects.toMatchObject({ code: 'HANDOFF_STALE' })
})
it('rejects cancelled admission and retains late cancelled payloads as failed recovery records', async () => {
  const f = await fixture(), payload = { text: '已保存的交付'.repeat(2000) }
  await expect(f.store.put(f.scope, payload, () => { throw new Error('cancelled') })).rejects.toThrow('cancelled')
  expect(await readdir(join(f.dir, 'agent-handoffs'))).toEqual(['index.json'])
  for (const cancelledAt of [2, 3]) {
    const scope = { ...f.scope, taskId: randomUUID() }
    let checks = 0
    await expect(f.store.put(scope, payload, () => {
      if (++checks === cancelledAt) throw new Error('cancelled')
    })).rejects.toThrow('cancelled')
    const state = JSON.parse(await readFile(join(f.dir, 'agent-handoffs/index.json'), 'utf8'))
    const entry = state.entries.find((item: { taskId: string }) => item.taskId === scope.taskId)
    expect(entry).toMatchObject({ failed: true, consumed: false })
    expect(entry.settledAt).toEqual(expect.any(Number))
    expect(f.store.assert(scope, entry.refId)).toMatchObject({ failed: true })
    f.advance(6 * 60 * 1000); await f.store.sweep()
    expect(f.store.assert(scope, entry.refId)).toBeDefined()
    f.advance(24 * 60 * 60 * 1000); await f.store.sweep()
    expect(() => f.store.assert(scope, entry.refId)).toThrow(/过期/)
  }
})
it('keeps sources for every active consumer, releases pages, and cleans only after completion grace', async () => {
  const f = await fixture(), receipt = await f.store.put(f.scope, { text: 'a'.repeat(10000) })
  let start: number | null = 0
  while (start !== null) start = (await f.store.page(f.scope, receipt.refId, start, 2000, new AbortController().signal)).next
  f.store.activate(f.scope.rootId)
  await f.store.settle(f.scope.rootId)
  const releaseA = f.store.lease(f.scope, [receipt.refId]), releaseB = f.store.lease(f.scope, [receipt.refId])
  f.advance(25 * 60 * 60 * 1000)
  await f.store.sweep(); releaseA(); await f.store.sweep()
  expect(f.store.assert(f.scope, receipt.refId)).toBeDefined()
  releaseB(); await f.store.sweep()
  expect(() => f.store.assert(f.scope, receipt.refId)).toThrow(/过期/)
})
it('retains failed, unread and interrupted deliveries for 24 hours and recovers restart state', async () => {
  const f = await fixture(), failed = await f.store.put(f.scope, { completed: false, text: 'b'.repeat(10000) })
  await f.store.page(f.scope, failed.refId, 10000, 2000, new AbortController().signal)
  await f.store.settle(f.scope.rootId, true)
  f.advance(6 * 60 * 1000); await f.store.sweep()
  expect(f.store.assert(f.scope, failed.refId).consumed).toBe(false)
  f.advance(24 * 60 * 60 * 1000); await f.store.sweep()
  expect(() => f.store.assert(f.scope, failed.refId)).toThrow(/过期/)
  const pending = await f.store.put(f.scope, { text: 'retained' })
  await f.store.close()
  const restored = new AgentHandoffStore(f.dir); await restored.init(); cleanup.push(() => restored.close())
  expect(restored.assert(f.scope, pending.refId)).toMatchObject({ failed: true })
})
it('never expires live roots and refuses symlink files and directories', async () => {
  const f = await fixture(), receipt = await f.store.put(f.scope, { text: 'live' })
  f.store.activate(f.scope.rootId); f.advance(48 * 60 * 60 * 1000); await f.store.sweep()
  expect(f.store.assert(f.scope, receipt.refId)).toBeDefined()
  const path = join(f.dir, 'agent-handoffs', `${receipt.refId}.json`)
  await rm(path); await symlink(join(f.dir, 'private.txt'), path)
  await expect(f.store.page(f.scope, receipt.refId, 0, 2000, new AbortController().signal)).rejects.toThrow()
  await f.store.close()
  const other = await mkdtemp(join(tmpdir(), 'canvas-handoff-link-')); cleanup.push(() => rm(other, { recursive: true, force: true }))
  await symlink(join(f.dir, 'agent-handoffs'), join(other, 'agent-handoffs'))
  await expect(new AgentHandoffStore(other).init()).rejects.toMatchObject({ code: 'UNSAFE_PATH' })
})
it('collects old orphan payloads on startup without touching permanent artifacts', async () => {
  const f = await fixture()
  await f.store.close()
  const permanent = join(f.dir, 'permanent.md'), orphan = join(f.dir, 'agent-handoffs', `${randomUUID()}.json`)
  await writeFile(permanent, 'formal'); await writeFile(orphan, 'orphan')
  const old = new Date(Date.now() - 25 * 60 * 60 * 1000); await utimes(orphan, old, old)
  const restored = new AgentHandoffStore(f.dir); await restored.init(); cleanup.push(() => restored.close())
  expect(await readdir(join(f.dir, 'agent-handoffs'))).not.toContain(orphan.split('/').at(-1))
  expect((await stat(permanent)).size).toBe(6)
})
