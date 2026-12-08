import { useContext, type ReactNode } from 'react'
import type { Asset, CanvasGraph } from '../shared/contracts'
import { REVIEW_BUSY, REVIEW_PROVIDERS } from '../shared/seedanceReview'
import { ReviewContext, useAssetReviews, useReviewProviders } from './reviewState'
import { ReviewIcon } from './ReviewControls'
import { ActionIcon } from './ResourceNode'
import { ExpandGlyph } from './GenerationNode'
import { UiPointMenu, type UiAction } from './ui'
import { nodeMenuState } from './nodeMenuTarget'
import type { NodeCreationEnvironment } from './nodeCreation'
import type { NodeMenuTarget } from './useCanvasNodeClipboard'
import { selectionDownloads } from './selectionOutputs'
import { SeedanceDraftContext, SeedanceFinalizeIcon, useSeedanceDraftState } from './SeedanceDraftControls'
import { AudioActionsContext } from './AudioActions'
import { TtsIcon } from './TtsIcon'

export function NodeContextMenu({ menu, graph, environment, bounds, copyIcon, copyShortcut, onCopy, onClose, onDownload, onOpen, onRotate, onExpand, onResult }: {
  menu: { screen: { x: number; y: number }; ids: string[]; target?: NodeMenuTarget }
  graph: CanvasGraph; environment: NodeCreationEnvironment; bounds: () => DOMRect | undefined
  copyIcon: ReactNode; copyShortcut: ReactNode; onCopy: () => void; onClose: () => void
  onDownload: (asset?: Asset) => void; onOpen: (asset: Asset) => void
  onRotate: (nodeId: string, assetId: string) => void; onExpand: (nodeId: string) => void; onResult: (nodeId: string, assetId: string) => void
}) {
  const review = useContext(ReviewContext), providers = useReviewProviders()
  const audioActions = useContext(AudioActionsContext)
  const state = menu.target ? nodeMenuState(graph, environment, menu.target) : undefined
  const asset = state?.asset, jobs = useAssetReviews(asset?.id)
  const draft = useContext(SeedanceDraftContext)
  const draftTask = asset && state && environment.tasks.find((task) => task.nodeId === state.node.id && task.resultIds.includes(asset.id))
  const draftState = useSeedanceDraftState(draftTask || undefined, asset)
  const items: UiAction[] = [{ id: 'copy', label: '复制', icon: copyIcon, onSelect: onCopy }]
  const add = (item: UiAction) => items.push({ ...item, onSelect: () => { onClose(); item.onSelect() } })
  if (!menu.target) add({ id: 'download-selection', label: '下载所选素材', icon: <ActionIcon action="download" />,
    disabled: !selectionDownloads(graph, menu.ids, environment).length, onSelect: () => onDownload() })
  if (asset && state) {
    if (audioActions && asset.kind !== 'image') for (const purpose of asset.kind === 'audio' ? ['separate'] as const : ['video-sound', 'dub'] as const)
      add({ id: `audio-${purpose}`, label: purpose === 'separate' ? '音频分轨' : purpose === 'dub' ? '视频翻配' : '视频配声', icon: <TtsIcon size={18} />,
        disabled: audioActions.disabled, onSelect: () => audioActions.open(state.node.id, asset, purpose) })
    if (draftState.info && !draftState.expired) add({ id: 'finalize', label: '生成成片', icon: <SeedanceFinalizeIcon />,
      disabled: draftState.disabled || !draft.open, onSelect: () => draft.open?.(draftTask!, asset) })
    add({ id: 'download', label: '下载原文件', icon: <ActionIcon action="download" />, onSelect: () => onDownload(asset) })
    if (asset.kind !== 'audio') add({ id: 'view', label: '放大查看', icon: <ActionIcon action="expand" />, onSelect: () => onOpen(asset) })
    if (state.node.kind === 'image-asset' && !state.history) add({ id: 'rotate', label: '顺时针旋转 90°', icon: <ActionIcon action="rotate" />,
      onSelect: () => onRotate(state.node.id, asset.id) })
    if (state.expanded && !state.history && state.stacked && asset.id !== state.main?.id)
      add({ id: 'main', label: '设为主图', onSelect: () => onResult(state.node.id, asset.id) })
    for (const provider of providers) {
      const job = jobs.find((item) => item.provider === provider)
      const label = job?.status === 'active' ? '审核已通过' : job && REVIEW_BUSY.has(job.status) ? '审核中'
        : job?.status === 'failed' || job?.status === 'abandoned' ? '重新送审' : job?.status === 'unknown' ? '审核待确认' : 'Seedance 送审'
      add({ id: `review-${provider}`, label: `${providers.length > 1 ? `${REVIEW_PROVIDERS.find((item) => item.id === provider)!.label} · ` : ''}${label}`,
        disabled: job?.status === 'active' || !!job && REVIEW_BUSY.has(job.status),
        icon: <ReviewIcon result={job?.status === 'active' || job?.status === 'failed' || job?.status === 'unknown' ? job.status : undefined} />,
        onSelect: () => review?.open(asset, provider) })
    }
  }
  if (state?.stacked) add({ id: 'stack', label: state.expanded ? '收起' : state.history ? '展开提交记录' : '展开生成结果',
    icon: <ExpandGlyph collapse={state.expanded} />, onSelect: () => onExpand(state.node.id) })
  return <UiPointMenu label="节点操作" point={menu.screen} bounds={bounds} onClose={onClose}
    items={items.map((item) => item.id === 'copy' ? { ...item, shortcut: copyShortcut } : item)}
    onSelect={(id) => items.find((item) => item.id === id && !item.disabled)?.onSelect()} />
}
