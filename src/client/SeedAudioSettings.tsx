import { useEffect, useState } from 'react'
import { SEED_AUDIO_BASE, SEED_AUDIO_MODEL, type PublicSeedAudioSettings } from '../shared/seedAudio'
import type { CanvasApi } from './api'
import { UiButton, UiCheckbox, UiInput } from './ui'
import { SecretInput } from './SecretField'
import { TtsIcon } from './TtsIcon'

export function SeedAudioSettings({ api, onChanged }: { api: CanvasApi; onChanged?: () => void }) {
  const [settings, setSettings] = useState<PublicSeedAudioSettings>()
  const [key, setKey] = useState(''), [endpoint, setEndpoint] = useState(''), [clear, setClear] = useState(false)
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [message, setMessage] = useState('')
  useEffect(() => {
    const controller = new AbortController()
    void api.seedAudioSettings(controller.signal).then((value) => { if (!controller.signal.aborted) { setSettings(value); setEndpoint(value.endpoint_id ?? '') } })
      .catch(() => { if (!controller.signal.aborted) setError('Doubao 配置读取失败') })
    return () => controller.abort()
  }, [api])
  const save = async () => {
    if (!settings || busy) return
    setBusy(true); setError(''); setMessage('')
    try {
      const value = await api.saveSeedAudioSettings({ revision: settings.revision, api_base: SEED_AUDIO_BASE, model_id: SEED_AUDIO_MODEL,
        ...(endpoint.trim() ? { endpoint_id: endpoint.trim() } : {}), api_key: clear ? '' : key.trim() || (settings.configured ? undefined : '') })
      setSettings(value); setKey(''); setClear(false); setMessage('Doubao 音频服务已保存在本机'); onChanged?.()
    } catch (e) { setError(e instanceof Error ? e.message : '保存失败') } finally { setBusy(false) }
  }
  return <form className="dc-tts-settings dc-model-form" aria-label="Doubao 音频服务设置" onSubmit={(e) => { e.preventDefault(); void save() }}>
    <h3><TtsIcon size={24} />Doubao Seed Audio 1.5</h3><p className="dc-muted">ByteDance / 火山方舟 · 独立配置凭据</p>
    <p className="dc-muted">{SEED_AUDIO_BASE}<br />{SEED_AUDIO_MODEL}</p>
    <label>Endpoint ID（可选）<UiInput aria-label="Doubao Endpoint ID" value={endpoint} disabled={!settings || busy} placeholder="留空使用 Model ID" onChange={(e) => setEndpoint(e.target.value)} /></label>
    <label>API Key<SecretInput key={settings?.revision} label="Doubao API Key" aria-label="Doubao API Key" value={key} disabled={!settings || busy || clear}
      savedMask={settings?.api_key_mask} load={settings?.has_api_key ? (signal) => api.settingSecret({ scope: 'seed-audio', field: 'api_key' }, signal) : undefined}
      placeholder={settings?.has_api_key ? `${settings.api_key_mask} · 留空保留原密钥` : '输入火山方舟 API Key'} onChange={(e) => setKey(e.target.value)} /></label>
    {settings?.has_api_key && <UiCheckbox label="清除 Doubao 已有密钥" checked={clear} disabled={busy} onChange={setClear} />}
    <div className="dc-form-actions"><UiButton variant="primary" type="submit" disabled={!settings || busy}>{busy ? '保存中…' : '保存音频服务'}</UiButton></div>
    {error && <p className="dc-error" role="alert">{error}</p>}{message && <p className="dc-success" role="status">{message}</p>}
  </form>
}
