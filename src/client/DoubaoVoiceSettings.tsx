import { useEffect, useRef, useState } from 'react'
import { DOUBAO_VOICE_SOURCE, DOUBAO_VOICE_FAMILIES, DoubaoVoiceCatalogSchema, type DoubaoVoiceCatalog, type DoubaoVoiceEntry } from '../shared/doubaoVoiceCatalog'
import type { CanvasApi } from './api'
import { UiButton, UiInput, UiSelect, UiPagination } from './ui'

export function DoubaoVoiceSettings({ api, onChanged }: { api: CanvasApi; onChanged?: () => void }) {
  const [catalog, setCatalog] = useState<DoubaoVoiceCatalog>()
  const [draft, setDraft] = useState<DoubaoVoiceEntry>()
  const [query, setQuery] = useState(''), [family, setFamily] = useState('')
  const [page, setPage] = useState(1), [pageSize, setPageSize] = useState(20)
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [message, setMessage] = useState('')
  const [reload, setReload] = useState(0), [removing, setRemoving] = useState('')
  const lifetime = useRef<AbortController>()
  const saving = useRef(false)
  const input = useRef<HTMLInputElement>(null)
  const add = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    const controller = new AbortController(); lifetime.current = controller
    setCatalog(undefined); setError('')
    void api.doubaoVoiceCatalog(controller.signal).then((value) => {
      if (!controller.signal.aborted) setCatalog(value)
    }).catch((e) => { if (!controller.signal.aborted) setError(e instanceof Error ? e.message : '音色列表读取失败') })
    return () => controller.abort()
  }, [api, reload])
  useEffect(() => { if (draft) input.current?.focus() }, [draft?.id])
  const save = async (voices: DoubaoVoiceEntry[]) => {
    const signal = lifetime.current?.signal
    if (!catalog || !signal || signal.aborted || saving.current) return
    const parsed = DoubaoVoiceCatalogSchema.safeParse({ revision: catalog.revision, voices })
    if (!parsed.success) { setError(parsed.error.issues[0]?.message ?? '请检查音色名称和 voice_type'); return }
    saving.current = true; setBusy(true); setError(''); setMessage('')
    try {
      const value = await api.saveDoubaoVoiceCatalog(parsed.data, signal)
      if (signal.aborted) return
      setCatalog(value); setDraft(undefined); setRemoving('')
      setMessage('音色列表已保存在本机'); onChanged?.(); add.current?.focus()
    } catch (e) { if (!signal.aborted) setError(e instanceof Error ? e.message : '音色保存失败') }
    finally { saving.current = false; if (!signal.aborted) setBusy(false) }
  }
  const search = query.trim().toLocaleLowerCase()
  const filtered = (catalog?.voices ?? []).filter((voice) => (!family || voice.modelFamily === family) &&
    (!search || `${voice.name} ${voice.voiceType}`.toLocaleLowerCase().includes(search)))
  const currentPage = Math.min(page, Math.max(1, Math.ceil(filtered.length / pageSize)))
  const visible = filtered.slice((currentPage - 1) * pageSize, currentPage * pageSize)
  const start = (voice?: DoubaoVoiceEntry) => {
    setDraft(voice ? { ...voice } : { id: crypto.randomUUID(), name: '', voiceType: '', modelFamily: 'tts-2.0' })
    setError(''); setMessage(''); setRemoving('')
  }
  return <section className="dc-settings dc-doubao-voices" aria-label="Doubao 音色列表">
    <div className="dc-settings-heading"><h3>Doubao 音色列表</h3>
      <UiButton ref={add} variant="outline" disabled={!catalog || busy} onClick={() => start()}>＋ 添加音色</UiButton></div>
    <p className="dc-muted">按音色名称或 voice_type 搜索。手动新增默认用于语音合成 2.0；Seed Audio 的官方音色选择读取这一组。</p>
    <p className="dc-muted"><a href={DOUBAO_VOICE_SOURCE} target="_blank" rel="noreferrer">官方音色目录</a> · 内置目录核对日期：2026-12-08</p>
    {draft && <form className="dc-model-form" aria-label="编辑 Doubao 音色" onSubmit={(e) => {
      e.preventDefault()
      if (catalog) void save(catalog.voices.some((voice) => voice.id === draft.id)
        ? catalog.voices.map((voice) => voice.id === draft.id ? draft : voice) : [...catalog.voices, draft])
    }}>
      <div className="dc-form-columns">
        <label>音色名称<UiInput ref={input} aria-label="音色名称" value={draft.name} maxLength={120} disabled={busy}
          onChange={(e) => setDraft({ ...draft, name: e.target.value })} /></label>
        <label>voice_type<UiInput aria-label="voice_type" value={draft.voiceType} maxLength={200} disabled={busy}
          onChange={(e) => setDraft({ ...draft, voiceType: e.target.value })} /></label>
      </div>
      <label>目录版本<UiSelect label="音色目录版本" options={DOUBAO_VOICE_FAMILIES} value={draft.modelFamily} disabled={busy}
        onChange={(value) => setDraft({ ...draft, modelFamily: value as DoubaoVoiceEntry['modelFamily'] })} /></label>
      <div className="dc-form-actions"><UiButton type="submit" variant="primary" disabled={busy || !draft.name.trim() || !draft.voiceType.trim()}>保存音色</UiButton>
        <UiButton disabled={busy} onClick={() => { setDraft(undefined); setError(''); add.current?.focus() }}>取消</UiButton></div>
    </form>}
    <div className="dc-voice-search"><UiInput aria-label="搜索 Doubao 音色" placeholder="音色名称 / voice_type" value={query}
      onChange={(e) => { setQuery(e.target.value); setPage(1) }} />
      <UiSelect label="筛选音色目录版本" value={family} options={[{ value: '', label: '全部版本' }, ...DOUBAO_VOICE_FAMILIES]}
        onChange={(value) => { setFamily(value); setPage(1) }} /></div>
    <div className="dc-voice-table-scroll" tabIndex={0} aria-label="音色列表表格">
      <table className="dc-voice-table"><thead><tr><th>音色名称</th><th>voice_type</th><th>目录版本</th><th>操作</th></tr></thead>
        <tbody>{visible.map((voice) => <tr key={voice.id}>
          <td>{voice.name}</td><td data-dc-text-selectable="true">{voice.voiceType}</td>
          <td>{DOUBAO_VOICE_FAMILIES.find((item) => item.value === voice.modelFamily)?.label}</td>
          <td>{removing === voice.id ? <><UiButton disabled={busy} onClick={() => void save(catalog!.voices.filter((item) => item.id !== voice.id))}>确认删除</UiButton>
            <UiButton disabled={busy} onClick={() => setRemoving('')}>取消</UiButton></> : <>
            <UiButton aria-label={`编辑音色 ${voice.name}`} disabled={busy} onClick={() => start(voice)}>编辑</UiButton>
            <UiButton aria-label={`删除音色 ${voice.name}`} disabled={busy} onClick={() => { setRemoving(voice.id); setError(''); setMessage('') }}>删除</UiButton></>}</td>
        </tr>)}
        {!visible.length && <tr><td colSpan={4}>{catalog ? '没有匹配的音色' : error ? '音色列表读取失败' : '正在读取音色列表…'}</td></tr>}
        </tbody></table></div>
    <UiPagination label="音色分页" total={filtered.length} page={currentPage} pageSize={pageSize} onPage={setPage}
      onPageSize={(size) => { setPageSize(size); setPage(1) }} disabled={!catalog || busy} />
    {error && <div role="alert" className="dc-error">{error} <UiButton disabled={busy} onClick={() => { setDraft(undefined); setRemoving(''); setReload((v) => v + 1) }}>重新读取</UiButton></div>}
    {message && <p role="status" className="dc-success">{message}</p>}
  </section>
}
