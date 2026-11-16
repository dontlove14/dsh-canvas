import { expect, it, vi } from 'vitest'
import { CanvasApi } from '../src/client/api'
import { CanvasReviewState } from '../src/client/reviewState'
import { ReviewBatchSession } from '../src/client/reviewBatch'
import type { Asset } from '../src/shared/contracts'
import type { PublicReview } from '../src/shared/seedanceReview'

function fixture() {
  const api = new CanvasApi(), state = new CanvasReviewState(api, 'w')
  const assets: Asset[] = ['image', 'video', 'audio', 'image', 'image'].map((kind, index) => ({
    id: crypto.randomUUID(), nodeId: crypto.randomUUID(), kind: kind as Asset['kind'],
    bytes: 1, filename: `素材${index}`, mime: `${kind}/test`, createdAt: 1,
  }))
  const settings = vi.spyOn(api, 'reviewSettings').mockResolvedValue({ profiles: [
    { id: 'p', provider: 'bytedance', configured: true, revision: 1, projectNameMask: '', accessKeyIdMask: '', accessKeySecretMask: '' },
  ] })
  const jobs: PublicReview[] = []
  const read = vi.spyOn(api, 'reviews').mockImplementation(async () => ({ items: [...jobs], revision: 1, busy: false }))
  function job(asset: Asset, status: PublicReview['status'] = 'processing'): PublicReview {
    return { id: crypto.randomUUID(), requestId: crypto.randomUUID(), assetId: asset.id, canvasId: 'w',
      provider: 'bytedance', profileId: 'p', status, groupType: 'AIGC', stage: '', createdAt: 1, updatedAt: 1 }
  }
  const submit = vi.spyOn(api, 'submitReview').mockImplementation(async (_canvas, input) => ({ ...job(assets.find((a) => a.id === input.assetId)!), ...input }))
  const retry = vi.spyOn(api, 'reviewAction').mockImplementation(async (_canvas, id, _action, requestId) => ({ ...jobs.find((j) => j.id === id)!, requestId: requestId!, status: 'queued' }))
  const batch = new ReviewBatchSession(state, [...assets, assets[0]])
  const choice = { provider: 'bytedance' as const, groupType: 'AIGC' as const }
  return { api, state, assets, jobs, settings, read, job, submit, retry, batch, choice }
}
it('deduplicates mixed media, skips passed/busy/unknown, and retries the exact failed job/group', async () => {
  const f = fixture()
  f.jobs.push(f.job(f.assets[0], 'active'), f.job(f.assets[1], 'processing'), f.job(f.assets[2], 'unknown'),
    { ...f.job(f.assets[3], 'failed'), groupType: 'LivenessFace', groupId: 'group-original' },
    { ...f.job(f.assets[4], 'active'), provider: 'byteplus' })
  await f.batch.run(f.choice, () => true)
  expect(f.batch.assets).toHaveLength(5)
  expect(f.retry).toHaveBeenCalledExactlyOnceWith('w', f.jobs[3].id, 'retry', expect.any(String))
  expect(f.submit.mock.calls[0][1]).toMatchObject({ assetId: f.assets[4].id, provider: 'bytedance', groupType: 'AIGC' })
  expect(f.batch.snapshot()[3].request?.input.groupId).toBe('group-original')
  expect(f.batch.snapshot().map((item) => item.status)).toEqual(['skipped', 'skipped', 'skipped', 'accepted', 'accepted'])
  expect(f.state.snapshot(f.assets[3].id)[0].groupId).toBe('group-original')
})
it.each(['configuration', 'state', 'unconfigured'] as const)('fails closed on %s without using cached approval', async (boundary) => {
  const f = fixture()
  f.state.merge(f.job(f.assets[0], 'failed'))
  if (boundary === 'configuration') f.settings.mockRejectedValue(new Error('配置读取失败'))
  if (boundary === 'state') f.read.mockRejectedValue(new Error('状态读取失败'))
  if (boundary === 'unconfigured') f.settings.mockResolvedValue({ profiles: [] })
  await f.batch.run(f.choice, () => true)
  expect(f.submit).not.toHaveBeenCalled(); expect(f.retry).not.toHaveBeenCalled()
  expect(f.batch.error).toBeTruthy(); expect(f.batch.running).toBe(false)
})
it('keeps partial acceptance, exact lost-response requests and chosen group on explicit continuation', async () => {
  const f = fixture()
  f.submit.mockRejectedValueOnce(new Error('回执丢失'))
  await f.batch.run({ ...f.choice, groupType: 'LivenessFace', groupId: 'group-original' }, () => true)
  const original = structuredClone(f.submit.mock.calls[0][1])
  expect(f.submit).toHaveBeenCalledTimes(5)
  expect(f.batch.snapshot()[0].status).toBe('error')
  await f.batch.run(f.choice, () => true)
  expect(f.submit).toHaveBeenCalledTimes(6)
  expect(f.submit.mock.calls[5][1]).toEqual(original)
  expect(f.batch.snapshot().every((item) => item.status === 'accepted')).toBe(true)
  await f.batch.run(f.choice, () => true)
  expect(f.submit).toHaveBeenCalledTimes(6)
})
it('recognizes a lost-response acceptance even when the original task has since failed', async () => {
  const f = fixture()
  f.submit.mockImplementationOnce(async (_canvas, input) => {
    f.jobs.push({ ...f.job(f.assets[0], 'failed'), ...input })
    throw new Error('结果未收到')
  })
  await f.batch.run(f.choice, () => true)
  await f.batch.run(f.choice, () => true)
  expect(f.submit).toHaveBeenCalledTimes(5); expect(f.retry).not.toHaveBeenCalled()
  expect(f.batch.snapshot()[0].status).toBe('accepted')
})
it('does not retarget an unresolved retry after its original task changes', async () => {
  const f = fixture()
  f.jobs.push(f.job(f.assets[0], 'failed'))
  f.retry.mockRejectedValueOnce(new Error('回执丢失'))
  await f.batch.run(f.choice, () => true)
  f.jobs[0] = f.job(f.assets[0], 'failed')
  await f.batch.run(f.choice, () => true)
  expect(f.retry).toHaveBeenCalledOnce()
  expect(f.batch.snapshot()[0]).toMatchObject({ status: 'error', message: '原任务已变化，请核对该素材的审核任务' })
})
it.each(['close', 'permission'] as const)('gates double clicks and stops undispatched items on %s', async (boundary) => {
  const f = fixture()
  let resolve!: (job: PublicReview) => void, enabled = true
  f.submit.mockImplementationOnce(() => new Promise((done) => { resolve = done }))
  const running = f.batch.run(f.choice, () => enabled)
  await vi.waitFor(() => expect(f.submit).toHaveBeenCalledOnce())
  await f.batch.run(f.choice, () => enabled)
  if (boundary === 'close') f.batch.stop()
  else enabled = false
  resolve(f.job(f.assets[0])); await running
  expect(f.submit).toHaveBeenCalledOnce()
  expect(f.batch.snapshot()[0].status).toBe('accepted')
  expect(f.batch.snapshot().slice(1).every((item) => item.status === (boundary === 'close' ? 'pending' : 'skipped'))).toBe(true)
  if (boundary === 'close') {
    await f.batch.run(f.choice, () => true)
    expect(f.submit).toHaveBeenCalledTimes(5)
  }
})
it('stops a late preflight after close without accepting anything', async () => {
  const f = fixture()
  let resolve!: (value: Awaited<ReturnType<CanvasApi['reviews']>>) => void
  f.read.mockImplementationOnce(() => new Promise((done) => { resolve = done }))
  const running = f.batch.run(f.choice, () => true)
  await vi.waitFor(() => expect(f.read).toHaveBeenCalledOnce())
  f.batch.stop(); resolve({ items: [], revision: 1, busy: false }); await running
  expect(f.submit).not.toHaveBeenCalled(); expect(f.batch.running).toBe(false)
})
it('rejects stale media per item and handles empty selection without submissions', async () => {
  const f = fixture()
  await f.batch.run(f.choice, (asset) => asset.id !== f.assets[2].id)
  expect(f.submit).toHaveBeenCalledTimes(4)
  expect(f.batch.snapshot()[2].status).toBe('skipped')
  const empty = new ReviewBatchSession(f.state, [])
  await empty.run(f.choice, () => true)
  expect(empty.snapshot()).toEqual([])
})
