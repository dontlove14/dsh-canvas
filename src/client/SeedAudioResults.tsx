import { useEffect, useState } from 'react'
import type { Asset } from '../shared/contracts'
import type { SeedAudioResults as Result } from '../shared/seedAudio'
import type { TaskSummary } from '../shared/v2'
import type { CanvasApi } from './api'
import { UiButton } from './ui'
import { AudioPlayer } from './AudioPlayer'
import { ActionIcon } from './ResourceNode'

export function SeedAudioResults({ api, workspace, task, assets, selectedResultId, onResult, onOpen, onAddAsset }: {
  api: CanvasApi; workspace: string; task: Pick<TaskSummary, 'id' | 'updatedAt' | 'resultIds'>; assets: readonly Asset[]; selectedResultId?: string | null
  onResult?: (id: string) => void; onOpen?: (asset: Asset) => void; onAddAsset?: (asset: Asset) => void
}) {
  const [result, setResult] = useState<Result>()
  const [error, setError] = useState('')
  const [playing, setPlaying] = useState<string>()
  useEffect(() => {
    const controller = new AbortController()
    setResult(undefined); setError(''); setPlaying(undefined)
    void api.seedAudioResults(workspace, task.id, controller.signal).then((value) => { if (!controller.signal.aborted) setResult(value) })
      .catch(() => { if (!controller.signal.aborted) setError('音频附件读取失败，请重新打开面板') })
    return () => controller.abort()
  }, [api, workspace, task.id, task.updatedAt])
  const media = task.resultIds.flatMap((id) => { const asset = assets.find((a) => a.id === id); return asset ? [asset] : [] })
  if (!result && !error || result && !media.length && !result.files.length) return null
  return <section className="dc-audio-results" aria-label="本次音频成果"><h4>本次成果</h4>
    {error && <p role="alert">{error}</p>}
    {media.filter((a) => a.kind === 'audio').map((a, index) => {
      const track = result?.tracks.find((t) => t.assetId === a.id)
      return <div className="dc-audio-result-track" key={a.id}><strong>{track?.description || track?.type || `音轨 ${index + 1}`}</strong>
        <AudioPlayer asset={a} api={api} workspace={workspace} label={track?.description || a.filename} active={playing === a.id}
          onPlay={() => setPlaying(a.id)} onStop={() => setPlaying((id) => id === a.id ? undefined : id)} />
        <div className="dc-audio-row">{onResult && <UiButton disabled={selectedResultId === a.id || !selectedResultId && index === 0} onClick={() => onResult(a.id)}>选为输出音轨</UiButton>}
          {onAddAsset && <UiButton onClick={() => onAddAsset(a)}>放入画布</UiButton>}
          <a href={api.media(workspace, a.id, true)} download={a.filename}><ActionIcon action="download" />下载音轨</a></div></div>
    })}
    {media.filter((a) => a.kind === 'video').map((a) => <div className="dc-audio-row" key={a.id}><span>配音视频</span>
      <UiButton disabled={!onOpen} onClick={() => onOpen?.(a)}><ActionIcon action="expand" />预览</UiButton>
      {onAddAsset && <UiButton onClick={() => onAddAsset(a)}>放入画布</UiButton>}
      <a href={api.media(workspace, a.id, true)} download={a.filename}><ActionIcon action="download" />下载</a></div>)}
    {result?.files.map((file) => <div className="dc-audio-row" key={file.id}><span>{file.role === 'input' ? '使用的目标字幕' : file.role === 'source' ? '原文字幕' : '生成字幕'} · {file.filename.endsWith('.srt') ? 'SRT' : 'JSONL'}</span>
      <UiButton onClick={() => void api.seedAudioFile(workspace, task.id, file.id).then(({ url }) => { const a = document.createElement('a'); a.href = url; a.download = file.filename; a.click() }).catch(() => setError('字幕下载失败，请重新打开面板'))}><ActionIcon action="download" />下载</UiButton></div>)}
    {result?.usageMs !== undefined && <small className="dc-muted">本次计费用量：{(result.usageMs / 1000).toFixed(1)} 秒</small>}
  </section>
}
