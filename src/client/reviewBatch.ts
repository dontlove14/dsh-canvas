import type { Asset } from '../shared/contracts'
import { REVIEW_BUSY, type PublicReview, type ReviewSubmit } from '../shared/seedanceReview'
import type { CanvasReviewState } from './reviewState'

export type BatchChoice = Pick<ReviewSubmit, 'provider' | 'groupType' | 'groupId'>
export interface BatchItem {
  asset: Asset
  status: 'pending' | 'sending' | 'accepted' | 'skipped' | 'error'
  message?: string
  request?: { input: ReviewSubmit; jobId?: string }
}
export function reviewSkip(job?: PublicReview): string | undefined {
  if (job?.status === 'active') return '审核已通过，已跳过'
  if (job && REVIEW_BUSY.has(job.status)) return '审核中，已跳过'
  if (job?.status === 'unknown') return '审核待确认，请先核对原任务'
}

/** Only local acceptance is sequential; official review continues in the existing worker. */
export class ReviewBatchSession {
  readonly assets: readonly Asset[]
  private items: readonly BatchItem[]
  private listeners = new Set<() => void>()
  private controller?: AbortController
  private stopped = true
  running = false
  choice?: BatchChoice
  error = ''
  constructor(readonly state: CanvasReviewState, assets: readonly Asset[]) {
    this.assets = [...new Map(assets.map((asset) => [asset.id, { ...asset }])).values()]
    this.items = this.assets.map((asset) => ({ asset, status: 'pending' }))
  }
  snapshot = () => this.items
  subscribe = (notify: () => void) => { this.listeners.add(notify); return () => { this.listeners.delete(notify) } }
  private notify() {
    this.items = [...this.items]
    for (const notify of this.listeners) notify()
  }
  private update(index: number, patch: Partial<BatchItem>) {
    this.items = this.items.map((item, i) => i === index ? { ...item, ...patch } : item)
    this.notify()
  }
  resumable() { return this.running || this.items.some((item) => item.status === 'pending' || item.status === 'error') }
  stop() { this.stopped = true; this.controller?.abort() }
  async run(choice: BatchChoice, eligible: (asset: Asset) => boolean) {
    if (this.running) return
    const frozen = this.choice ?? { ...choice }
    if (frozen.groupType === 'LivenessFace' && !frozen.groupId) return
    this.running = true; this.stopped = false; this.error = ''; this.notify()
    const { api, canvas } = this.state
    const controller = new AbortController(); this.controller = controller
    try {
      const settings = await api.reviewSettings(controller.signal)
      if (this.stopped) return
      this.state.updateSettings(settings)
      if (!settings.profiles.some((item) => item.provider === frozen.provider && item.configured))
        throw new Error('所选供应商送审未配置，请前往设置')
      // A fresh successful read is required; the display cache cannot authorize a retry.
      const page = await api.reviews(canvas, controller.signal)
      if (this.stopped) return
      const jobs = new Map(page.items.filter((job) => job.provider === frozen.provider).map((job) => [job.assetId, job]))
      for (let index = 0; index < this.items.length; index++) {
        if (this.stopped) break
        const item = this.items[index]
        if (item.status === 'accepted' || item.status === 'skipped') continue
        const job = jobs.get(item.asset.id)
        if (item.request && job?.requestId === item.request.input.requestId) {
          this.state.merge(job); this.update(index, { status: 'accepted', message: '已提交审核' }); continue
        }
        if (!eligible(item.asset)) {
          this.update(index, { status: 'skipped', message: '素材或操作权限已变化，已跳过' }); continue
        }
        const skip = reviewSkip(job)
        if (skip) { this.update(index, { status: 'skipped', message: skip }); continue }
        if (item.request && ((item.request.jobId && job?.id !== item.request.jobId)
          || (!item.request.jobId && job && job.requestId !== item.request.input.requestId))) {
          this.update(index, { status: 'error', message: '原任务已变化，请核对该素材的审核任务' }); continue
        }
        const request = item.request ?? {
          input: { requestId: crypto.randomUUID(), assetId: item.asset.id, provider: frozen.provider,
            groupType: job?.groupType ?? frozen.groupType,
            ...((job?.groupType ?? frozen.groupType) === 'LivenessFace' ? { groupId: job?.groupId ?? frozen.groupId } : {}) },
          ...(job?.status === 'failed' ? { jobId: job.id } : {}),
        }
        this.choice = frozen
        this.update(index, { status: 'sending', request, message: '正在提交' })
        try {
          const result = request.jobId ? await api.reviewAction(canvas, request.jobId, 'retry', request.input.requestId)
            : await api.submitReview(canvas, request.input)
          this.state.merge(result)
          this.update(index, { status: 'accepted', message: '已提交审核' })
        } catch (error) {
          this.update(index, { status: 'error', message: error instanceof Error ? error.message : '提交结果未收到，请重试未提交项' })
        }
      }
    } catch (error) {
      if (!this.stopped) this.error = error instanceof Error ? error.message : '审核状态读取失败，请重试'
    } finally {
      this.running = false; this.notify()
    }
  }
}
