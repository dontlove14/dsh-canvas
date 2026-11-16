import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { Asset } from '../shared/contracts'
import { REVIEW_PROVIDERS, type PublicReviewGroup, type ReviewGroupType, type ReviewProvider, type ReviewSettings } from '../shared/seedanceReview'
import { UiButton, UiHelp, UiModal, UiSelect } from './ui'
import { MediaIcon } from './MediaIcon'
import { useAssetReviews } from './reviewState'
import { MATERIAL_PATH_HELP } from './SeedanceReviewDialog'
import { ReviewBatchSession, reviewSkip, type BatchItem } from './reviewBatch'

function ReviewRow({ item, provider }: { item: BatchItem; provider: ReviewProvider | '' }) {
  const jobs = useAssetReviews(item.asset.id), job = jobs.find((job) => job.provider === provider)
  const text = item.status === 'pending' ? reviewSkip(job) ?? (job?.status === 'failed' ? '将重新送审' : '待送审') : item.message
  return <li className={`dc-batch-review-row ${item.status}`}>
    <MediaIcon kind={item.asset.kind} size={18} /><span title={item.asset.filename}>{item.asset.filename}</span>
    <small>{text}</small>
  </li>
}

export function SeedanceBatchReviewDialog({ session, eligible, enabled, onClose, onSettings }: {
  session: ReviewBatchSession; eligible: (asset: Asset) => boolean; enabled: boolean; onClose: () => void; onSettings: () => void
}) {
  const items = useSyncExternalStore(session.subscribe, session.snapshot, session.snapshot)
  const { api, canvas } = session.state
  const [settings, setSettings] = useState<ReviewSettings>()
  const [provider, setProvider] = useState<ReviewProvider | ''>(session.choice?.provider ?? '')
  const [groupType, setGroupType] = useState<ReviewGroupType>(session.choice?.groupType ?? 'AIGC')
  const [groupId, setGroupId] = useState(session.choice?.groupId ?? '')
  const [groups, setGroups] = useState<PublicReviewGroup[]>([])
  const [nextToken, setNextToken] = useState<string>()
  const [loadingGroups, setLoadingGroups] = useState(false)
  const [error, setError] = useState('')
  const groupRequest = useRef<AbortController>()
  const locked = session.running || !!session.choice
  const configured = settings?.profiles.some((item) => item.provider === provider && item.configured)
  useEffect(() => {
    const controller = new AbortController()
    void api.reviewSettings(controller.signal).then((value) => {
      if (controller.signal.aborted) return
      setSettings(value); session.state.updateSettings(value)
      setProvider((current) => current || REVIEW_PROVIDERS.find((p) => value.profiles.some((item) => item.provider === p.id && item.configured))?.id || '')
    }).catch(() => { if (!controller.signal.aborted) setError('预审配置读取失败，请关闭后重试') })
    void session.state.refresh()
    return () => { controller.abort(); groupRequest.current?.abort(); session.stop() }
  }, [api, session])
  useEffect(() => { if (!enabled) session.stop() }, [enabled, session])
  const loadGroups = async (append = false) => {
    if (!provider || !configured || locked) return
    groupRequest.current?.abort()
    const controller = new AbortController(); groupRequest.current = controller
    setLoadingGroups(true); setError('')
    try {
      const result = await api.reviewGroups(canvas, provider, append ? nextToken : undefined, controller.signal)
      if (controller.signal.aborted) return
      setGroups((current) => [...new Map([...(append ? current : []), ...result.items].filter((item) => item.groupType === 'LivenessFace').map((item) => [item.id, item])).values()])
      setNextToken(result.nextToken)
    } catch (error) { if (!controller.signal.aborted) setError(error instanceof Error ? error.message : '人物组读取失败') }
    finally { if (!controller.signal.aborted) setLoadingGroups(false) }
  }
  useEffect(() => {
    if (locked) return
    setGroups([]); setNextToken(undefined); setGroupId('')
    if (groupType === 'LivenessFace' && configured) void loadGroups()
    else setLoadingGroups(false)
    return () => groupRequest.current?.abort()
  }, [provider, groupType, configured, locked])
  const close = () => { session.stop(); onClose() }
  const accepted = items.filter((item) => item.status === 'accepted').length
  const skipped = items.filter((item) => item.status === 'skipped').length
  const remaining = items.filter((item) => item.status === 'pending' || item.status === 'error').length
  return <UiModal label="Seedance 批量送审" onClose={close} className="dc-review-dialog">
    <section className="dc-review-panel" aria-label="批量素材预审">
      <label>供应商<UiSelect label="批量预审供应商" value={provider} disabled={locked || !settings || !enabled}
        placeholder="暂无可送审供应商" options={REVIEW_PROVIDERS.map((p) => ({ value: p.id, label: p.label,
          disabled: !settings?.profiles.some((item) => item.provider === p.id && item.configured), disabledReason: '当前供应商送审未配置' }))}
        onChange={(value) => { setProvider(value as ReviewProvider); setGroupType('AIGC'); setError('') }} /></label>
      {settings && !settings.profiles.some((item) => item.configured) && <p><UiButton onClick={() => { close(); onSettings() }}>前往设置</UiButton></p>}
      {configured && <>
        <div className="dc-review-field"><div className="dc-review-field-label"><span>新送审素材路径</span><UiHelp label="查看批量素材路径说明" description={MATERIAL_PATH_HELP} /></div>
          <UiSelect label="批量预审素材路径" value={groupType} disabled={locked || !enabled}
            options={[{ value: 'AIGC', label: '虚拟素材 · 本画布组' }, { value: 'LivenessFace', label: '已认证真人素材 · 人物组' }]}
            onChange={(value) => setGroupType(value as ReviewGroupType)} /></div>
        {groupType === 'LivenessFace' && <>
          <label>人物组<UiSelect label="批量预审人物组" value={groupId} disabled={locked || loadingGroups || !enabled}
            options={[{ value: '', label: loadingGroups ? '读取人物组…' : '请选择已认证的人物组' },
              ...(locked && groupId ? [{ value: groupId, label: '原选定人物组' }] : groups.map((item) => ({ value: item.id, label: item.name })))]}
            onChange={setGroupId} /></label>
          <div className="dc-review-group-actions"><UiButton disabled={locked || loadingGroups || !enabled} onClick={() => void loadGroups()}>刷新人物组</UiButton>
            {nextToken && <UiButton disabled={locked || loadingGroups || !enabled} onClick={() => void loadGroups(true)}>加载更多</UiButton>}
            <a href={REVIEW_PROVIDERS.find((item) => item.id === provider)!.consoleUrl} target="_blank" rel="noreferrer">官方控制台 ↗</a></div>
        </>}
      </>}
      <p className="dc-muted">已通过、审核中和待确认的素材会跳过；失败素材按原任务和原素材组重新送审。</p>
      <ul className="dc-batch-review-list" aria-label="选中送审素材">{items.map((item) => <ReviewRow key={item.asset.id} item={item} provider={provider} />)}</ul>
      <p role="status">共 {items.length} 份 · 已提交 {accepted} · 已跳过 {skipped} · 未提交 {remaining}</p>
      {(error || session.error) && <p role="alert" className="dc-error">{error || session.error}</p>}
      <div className="dc-form-actions"><UiButton variant="outline" onClick={close}>关闭</UiButton>
        <UiButton variant="primary" disabled={!enabled || session.running || !configured || !provider || !remaining
          || (groupType === 'LivenessFace' && !groupId) || loadingGroups}
          onClick={() => { if (provider) void session.run({ provider, groupType, ...(groupType === 'LivenessFace' ? { groupId } : {}) }, eligible) }}>
          {session.running ? '正在提交' : session.choice ? '继续送审未提交项' : '批量送审'}
        </UiButton>
      </div>
    </section>
  </UiModal>
}
