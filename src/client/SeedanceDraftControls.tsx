import { createContext, useContext, useEffect, useState } from 'react'
import type { Asset } from '../shared/contracts'
import type { SeedanceFinalize, TaskSummary } from '../shared/v2'
import { draftExpiryLabel } from '../shared/seedanceDraft'
import { CanvasSelectionContext } from './CanvasSelection'
import { UiButton, UiModal, UiSelect } from './ui'

export const SeedanceDraftContext = createContext<{
  submitting: boolean; finalize: (task: TaskSummary, input: SeedanceFinalize) => Promise<void>
  open?: (task: TaskSummary, asset: Asset) => void
}>({ submitting: false, finalize: async () => {} })

export function useSeedanceDraftState(task?: TaskSummary, asset?: Asset) {
  // Final videos and imported files never acquire draft actions from node parameters.
  const info = asset?.kind === 'video' && task?.resultIds.includes(asset.id) ? task.seedanceDraft : undefined
  const { readOnly } = useContext(CanvasSelectionContext)
  const { submitting } = useContext(SeedanceDraftContext)
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (!info) return
    const update = () => { if (!document.hidden) setNow(Date.now()) }
    update()
    const timer = setInterval(update, 30000)
    const expiry = info.expiresAt !== undefined && info.expiresAt > Date.now()
      ? setTimeout(update, Math.min(2147483647, info.expiresAt - Date.now())) : undefined
    document.addEventListener('visibilitychange', update)
    return () => { clearInterval(timer); clearTimeout(expiry); document.removeEventListener('visibilitychange', update) }
  }, [info])
  const expired = info?.expiresAt !== undefined && info.expiresAt <= now
  const disabled = submitting || !!readOnly || task?.status !== 'completed' || info?.expiresAt === undefined || expired
  const title = info?.expiresAt ? `样片到期时间：${new Date(info.expiresAt).toLocaleString()}` : '正在核对供应商任务的创建时间'
  return { info, now, expired, disabled, title }
}

export function SeedanceDraftControls({ task, asset }: { task?: TaskSummary; asset: Asset }) {
  const { info, now, title } = useSeedanceDraftState(task, asset)
  return info ? <span className="dc-draft-badge" title={title}>样片 · {draftExpiryLabel(info.expiresAt, now)}</span> : null
}

export function SeedanceFinalizeIcon() {
  return <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7"
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="3" y="4" width="18" height="16" rx="2" />
    <path d="M7 4v16M17 4v16M3 9h4m10 0h4M3 15h4m10 0h4m-11-5 4 2-4 2v-4Z" />
  </svg>
}

export function SeedanceFinalizeButton({ task, asset }: { task?: TaskSummary; asset: Asset }) {
  const { open } = useContext(SeedanceDraftContext)
  const { info, expired, disabled, title } = useSeedanceDraftState(task, asset)
  return info && !expired ? <UiButton className="dc-draft-finalize" disabled={disabled || !open} aria-label="生成成片" title={`生成成片 · ${title}`}
    onClick={() => { if (info.expiresAt !== undefined && info.expiresAt > Date.now()) open?.(task!, asset) }}><SeedanceFinalizeIcon /></UiButton> : null
}

/** The dialog outlives a dismissed context menu and stays bound to its exact output. */
export function SeedanceFinalizeDialog({ target, readOnly, onClose }: {
  target: { task: TaskSummary; asset: Asset } | null; readOnly?: boolean; onClose: () => void
}) {
  const { submitting, finalize } = useContext(SeedanceDraftContext)
  const { info, expired, disabled } = useSeedanceDraftState(target?.task, target?.asset)
  const [resolution, setResolution] = useState('1080p')
  useEffect(() => { setResolution('1080p') }, [target?.task.id, target?.asset.id])
  useEffect(() => { if (target && (readOnly || !info || expired)) onClose() }, [target, readOnly, info, expired, onClose])
  if (!target || !info || expired || readOnly) return null
  const { task, asset } = target
  return <UiModal label="基于样片生成成片" onClose={onClose} className="dc-draft-dialog">
      <h2>生成成片</h2>
      <p>{asset.filename}</p>
      <p className="dc-muted">沿用这条样片的提示词、参考素材、时长、比例和声音。成片单独计费。</p>
      <UiSelect label="成片分辨率" value={resolution} disabled={submitting}
        options={info.finalResolutions.map((value) => ({ value, label: value === '4k' ? '4K' : value }))}
        onChange={setResolution} />
      <div className="dc-dialog-actions">
        <UiButton disabled={submitting} onClick={onClose}>取消</UiButton>
        <UiButton variant="primary" disabled={disabled || !info.finalResolutions.includes(resolution)}
          onClick={() => {
            onClose()
            if (info.expiresAt === undefined || info.expiresAt <= Date.now()) return
            void finalize(task, { taskId: task.id, assetId: asset.id, resolution: resolution as SeedanceFinalize['resolution'] })
          }}>生成成片</UiButton>
      </div>
    </UiModal>
}
