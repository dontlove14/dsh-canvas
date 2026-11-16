import { useEffect, useRef, useState } from 'react'
import { CanvasApi } from './api'
import { UiActionMenu, UiButton, UiModal } from './ui'
import { SignedImage } from './SignedMedia'
import { MediaIcon } from './MediaIcon'
import { MediaImportSchema, type ImportMediaItem, type MediaImportInput, type MediaImportResult } from '../shared/mediaImports'
import type { Catalog } from '../shared/v2'
import { useCanvasTextSelectionScope } from './canvasTextSelection'

interface Picked extends ImportMediaItem { path: string }
const keyOf = (item: ImportMediaItem) => `${item.canvasId}:${item.asset.id}`
const message = (error: unknown) => error instanceof Error ? error.message : '素材引入失败，请重试'
const duration = (value?: number) => value === undefined ? '' : `${Math.floor(value / 60)}:${String(Math.floor(value % 60)).padStart(2, '0')}`
function FolderIcon() {
  return <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d="M3 7V5a1 1 0 0 1 1-1h5l2 2h9a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V7Z" /></svg>
}
export function MediaImportMenu({ disabled, onCanvas, onUpload }: { disabled: boolean; onCanvas: () => void; onUpload: () => void }) {
  return <UiActionMenu label="上传素材" disabled={disabled} side="top" gap={14} items={[
    { id: 'canvas', label: '从画布引入', onSelect: onCanvas },
    { id: 'upload', label: '自定义上传', onSelect: onUpload },
  ]}>上传素材 <span aria-hidden="true">⌃</span></UiActionMenu>
}
export function MediaImportDialog({ api, destination, disabled = false, onClose, prepare, onImported }: {
  api: CanvasApi; destination: string; disabled?: boolean; onClose: () => void
  prepare: () => Promise<{ x: number; y: number }>; onImported: (result: MediaImportResult) => Promise<void>
}) {
  const textScope = useCanvasTextSelectionScope()
  const storageKey = `dc-media-import:${api.base}:${destination}`
  const restored = useRef<{ input: MediaImportInput; selected: Picked[] } | null>(null)
  const [selected, setSelected] = useState<Picked[]>(() => {
    try {
      const value = JSON.parse(sessionStorage.getItem(storageKey) ?? 'null')
      if (value && Array.isArray(value.selected)) {
        restored.current = { input: MediaImportSchema.parse(value.input), selected: value.selected }
        return value.selected
      }
    } catch { /* Storage unavailable or old session data: start a new selection. */ }
    return []
  })
  const request = useRef<MediaImportInput | null>(restored.current?.input ?? null)
  const selectedRef = useRef(selected)
  selectedRef.current = selected
  const [catalog, setCatalog] = useState<Catalog | null>(null)
  const [folder, setFolder] = useState<string | null>(null)
  const [source, setSource] = useState('')
  const [items, setItems] = useState<ImportMediaItem[]>([])
  const [error, setError] = useState('')
  const [loadError, setLoadError] = useState('')
  const [loading, setLoading] = useState(true)
  const [refresh, setRefresh] = useState(0)
  const [busy, setBusy] = useState(false)
  const pending = useRef(false)
  const mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  useEffect(() => {
    let live = true
    setLoadError('')
    void api.catalog().then((value) => { if (live) { setCatalog(value); if (!source) setLoading(false) } })
      .catch((failure) => { if (live) { setLoadError(message(failure)); setLoading(false) } })
    return () => { live = false }
  }, [api, refresh])
  useEffect(() => {
    if (!source) { setItems([]); setLoading(!catalog); setLoadError(''); return }
    const controller = new AbortController()
    setLoading(true); setLoadError(''); setItems([])
    void api.importMediaChoices(source, controller.signal).then((value) => {
      if (!controller.signal.aborted) { setItems(value.items); setLoading(false) }
    }).catch((failure) => { if (!controller.signal.aborted) { setLoadError(message(failure)); setLoading(false) } })
    return () => controller.abort()
  }, [api, source, refresh, !!catalog])
  const choice = catalog?.canvases.find((canvas) => canvas.id === source)
  const folderName = catalog?.folders.find((item) => item.id === (choice?.folderId ?? folder))?.name ?? '未归档'
  const path = `${folderName} / ${choice?.name ?? ''}`
  const selectedKeys = new Set(selected.map(keyOf))
  const clearRequest = () => { request.current = null; try { sessionStorage.removeItem(storageKey) } catch {} }
  const change = (next: Picked[]) => { if (pending.current) return; clearRequest(); selectedRef.current = next; setSelected(next); setError('') }
  const toggle = (item: ImportMediaItem) => {
    const current = selectedRef.current
    if (current.some((pick) => keyOf(pick) === keyOf(item))) change(current.filter((pick) => keyOf(pick) !== keyOf(item)))
    else if (current.length < 100) change([...current, { ...item, path: `${path} / ${item.nodeTitle}` }])
    else setError('每次最多引入 100 份素材')
  }
  const submit = async () => {
    if (pending.current || disabled || !selected.length) return
    pending.current = true; setBusy(true); setError('')
    try {
      if (!request.current) request.current = { requestId: crypto.randomUUID(), position: await prepare(),
        items: selected.map((item) => ({ canvasId: item.canvasId, assetId: item.asset.id, sha256: item.sha256 })) }
      else await prepare()
      try { sessionStorage.setItem(storageKey, JSON.stringify({ input: request.current, selected })) } catch {}
      const result = await api.importMedia(destination, request.current)
      if (!mounted.current) return
      await onImported(result)
      clearRequest(); onClose()
    } catch (failure) { if (mounted.current) setError(message(failure)) }
    finally { pending.current = false; if (mounted.current) setBusy(false) }
  }
  return <UiModal label="从画布引入" className={`dc-media-import-modal ${textScope}`} wide onClose={() => { if (!pending.current) onClose() }}>
    <div className="dc-media-import-body" aria-busy={busy || loading}>
      <nav className="dc-import-breadcrumbs" aria-label="素材位置">
        <UiButton disabled={busy} onClick={() => { setFolder(null); setSource('') }}>全部画布</UiButton>
        {folder !== null && <><span aria-hidden="true">/</span><UiButton disabled={busy} onClick={() => setSource('')}>{folderName}</UiButton></>}
        {choice && <><span aria-hidden="true">/</span><span className="dc-import-current">{choice.name}</span></>}
      </nav>
      <div className="dc-import-content">
        {loadError ? <div className="dc-import-empty" role="alert">{loadError}<UiButton variant="outline" onClick={() => setRefresh((value) => value + 1)}>重新读取</UiButton></div>
          : loading ? <div className="dc-import-empty" role="status">正在读取素材…</div>
          : source ? items.length ? <div className="dc-import-media-grid" aria-label="可引入素材">
            {items.map((item) => <button type="button" className="dc-import-card" key={keyOf(item)} disabled={busy || disabled}
              aria-pressed={selectedKeys.has(keyOf(item))} aria-label={`${item.nodeTitle} · ${item.asset.filename}`} onClick={() => toggle(item)}>
              <span className="dc-import-thumbnail">
                {item.asset.kind === 'audio' ? <MediaIcon kind="audio" size={36} />
                  : <SignedImage api={api} canvas={source} assetId={item.asset.id} alt="" draggable={false} />}
                <span className="dc-import-kind"><MediaIcon kind={item.asset.kind} size={14} />{duration(item.asset.duration)}</span>
                <span className="dc-import-check" aria-hidden="true">{selectedKeys.has(keyOf(item)) ? '✓' : ''}</span>
              </span>
              <span className="dc-import-name" title={item.nodeTitle}>{item.nodeTitle}</span>
              <span className="dc-import-filename" title={item.asset.filename}>{item.asset.filename}</span>
            </button>)}
          </div> : <div className="dc-import-empty">这个画布还没有可引入的图片、视频或音频</div>
          : <div className="dc-import-project-grid">
            {folder === null && <>{catalog?.folders.map((item) => <UiButton key={item.id} className="dc-import-project" disabled={busy}
              onClick={() => { setFolder(item.id); setSource('') }}><FolderIcon /><span>{item.name}</span><span className="dc-import-project-count">{catalog.canvases.filter((canvas) => canvas.folderId === item.id).length} 个画布</span></UiButton>)}
              <UiButton className="dc-import-project" disabled={busy} onClick={() => setFolder('root')}><FolderIcon /><span>未归档</span></UiButton></>}
            {catalog?.canvases.filter((canvas) => folder !== null && (folder === 'root' ? !canvas.folderId : canvas.folderId === folder)).map((canvas) =>
              <UiButton key={canvas.id} className="dc-import-project" disabled={busy || canvas.id === destination}
                onClick={() => setSource(canvas.id)}><MediaIcon kind="image" size={28} /><span>{canvas.name}</span>{canvas.id === destination && <span className="dc-import-project-count">当前画布</span>}</UiButton>)}
            {folder !== null && !catalog?.canvases.some((canvas) => folder === 'root' ? !canvas.folderId : canvas.folderId === folder) && <div className="dc-import-empty">文件夹中没有画布</div>}
          </div>}
      </div>
      <div className="dc-import-selection" aria-label="待引入素材">
        <span className="dc-import-selection-label">已选 {selected.length}</span>
        <div className="dc-import-badges">
          {selected.length ? selected.map((item) => <div className="dc-import-badge" key={keyOf(item)} title={`${item.path}\n${item.asset.filename}`}>
            <MediaIcon kind={item.asset.kind} size={18} /><span><strong>{item.nodeTitle}</strong><small>{item.path}</small></span>
            <UiButton className="dc-import-remove" disabled={busy} aria-label={`取消引入 ${item.nodeTitle}`} onClick={() => change(selectedRef.current.filter((pick) => keyOf(pick) !== keyOf(item)))}>
              <svg width="12" height="12" viewBox="0 0 12 12" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d="m2 2 8 8M10 2l-8 8" /></svg>
            </UiButton>
          </div>) : <span className="dc-import-selection-empty">选择素材后会显示在这里</span>}
        </div>
      </div>
      {error && <p className="dc-import-error" role="alert">{error}</p>}
      <footer className="dc-import-footer"><UiButton variant="outline" disabled={busy} onClick={onClose}>取消</UiButton>
        <UiButton variant="primary" disabled={busy || disabled || !selected.length} onClick={() => void submit()}>{busy ? '正在引入…' : `引入（${selected.length}）`}</UiButton></footer>
    </div>
  </UiModal>
}
