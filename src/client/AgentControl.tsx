import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type ComponentType } from 'react'
import type { ModelSelectInjected, ModelDirectoryState, ModelLabelOwner } from '@deepseek-ai/dsh-client-ui-model-selection/client'
import type { PropsRenderSlots } from '@deepseek-ai/dsh-client-ui-slots'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { CanvasApi } from './api'
import { UiButton } from './ui'
import type { CanvasControl } from '../shared/agent'
import type { OperatorSession } from '../shared/canvasApi/contracts'
import { MODEL_CAPABILITY_FAILED_HINT, MODEL_CAPABILITY_PENDING_HINT, NON_MULTIMODAL_MODEL_HINT, NativeModelOptionRestriction, modelRouteKey } from './nativeModelRestrictions'

export function AgentControlBar({ api, canvasId, sessionId, control, flush, refresh, report, disabled }: {
  api: CanvasApi; canvasId: string; sessionId?: string; control?: CanvasControl
  flush: () => Promise<number>; refresh: () => Promise<void>; report: (error: unknown) => void; disabled: boolean
}) {
  const [busy, setBusy] = useState(false)
  const [operator, setOperator] = useState<OperatorSession>()
  const external = !!operator?.eligible
  const approval = operator?.approvals.find((item) => item.canvasId === canvasId)
  useEffect(() => {
    let alive = true, fetching = false
    const refresh = async () => {
      if (!sessionId || fetching || document.hidden) return
      fetching = true
      try { const state = await api.operatorSession(sessionId); if (alive) setOperator(state) }
      catch { if (alive) setOperator(undefined) }
      finally { fetching = false }
    }
    setOperator(undefined); void refresh()
    const timer = setInterval(() => { void refresh() }, 1000)
    return () => { alive = false; clearInterval(timer) }
  }, [api, sessionId, canvasId, control?.epoch, busy])
  const act = async () => {
    setBusy(true)
    try {
      if (control?.mode === 'agent') await api.takeover(canvasId)
      else {
        if (!sessionId) throw new Error('请在已启用画布能力的会话侧栏中委托')
        const revision = await flush()
        if (external) await api.approveOperator(canvasId, sessionId, revision, control?.epoch ?? 0)
        else await api.delegate(canvasId, sessionId, revision)
      }
      await refresh()
    } catch (error) { report(error) }
    finally { setBusy(false) }
  }
  const revoke = async () => {
    if (!sessionId || !approval) return
    setBusy(true)
    try { await api.revokeOperator(canvasId, sessionId, approval.authorityVersion); await refresh() }
    catch (error) { report(error) }
    finally { setBusy(false) }
  }
  return <div className="dc-agent-control">
    <span>{control?.mode === 'agent' ? 'Agent 协作 · 画布只读' : approval?.edit === 'granted' ? '人工手动 · Agent 已授权' : '人工手动'}</span>
    <UiButton variant={control?.mode === 'agent' ? 'primary' : 'outline'} disabled={busy || disabled || (!sessionId && control?.mode !== 'agent')} onClick={() => void act()}>
      {control?.mode === 'agent' ? '人工接管' : '交给 Agent'}
    </UiButton>
    {external && approval?.read === 'granted' && <UiButton variant="outline" disabled={busy || disabled} onClick={() => void revoke()}>撤销授权</UiButton>}
  </div>
}

type ModelProps = ModelSelectInjected & { sessionId: SessionId } & PropsRenderSlots<'conversation.input.model.label'>
export function AgentModelPicker(props: ModelProps & {
  api: CanvasApi; Original: ComponentType<any>
}) {
  const { api, Original, sessionId, directory } = props
  const state = useSyncExternalStore<ModelDirectoryState>(directory.subscribe, directory.getSnapshot, directory.getSnapshot)
  const [preset, setPreset] = useState(false)
  const [capabilities, setCapabilities] = useState<{ sessionId: string; models: Map<string, boolean> | null; failed: boolean }>({ sessionId, models: null, failed: false })
  const refreshModels = useRef<() => void>(() => {})
  const refreshQueued = useRef(false)
  const requestRefresh = useCallback(() => {
    if (refreshQueued.current) return
    refreshQueued.current = true
    queueMicrotask(() => { refreshQueued.current = false; refreshModels.current() })
  }, [])
  const routes = JSON.stringify(state.groups.map((group) => [group.id, group.models.map((model) => [model.id, model.name])]))
  useEffect(() => {
    let alive = true, fetching = false
    const refresh = async () => {
      if (fetching) return
      fetching = true
      try {
        const session = await api.agentSession(sessionId)
        if (!alive) return
        setPreset(session.preset)
      } catch {}
      finally { fetching = false }
    }
    void refresh()
    const timer = setInterval(() => { if (!document.hidden) void refresh() }, 1000)
    return () => { alive = false; clearInterval(timer) }
  }, [api, sessionId])
  useEffect(() => {
    let alive = true, fetching = false
    setCapabilities({ sessionId, models: null, failed: false })
    const refresh = () => {
      if (!alive || !preset || fetching) return
      fetching = true
      void api.agentModels().then(({ models }) => {
        if (alive) setCapabilities({ sessionId, models: new Map(models.map((model) => [modelRouteKey(model.provider, model.model), model.eligible])), failed: false })
      }).catch(() => { if (alive) setCapabilities({ sessionId, models: null, failed: true }) })
        .finally(() => { fetching = false })
    }
    refreshModels.current = refresh
    refresh()
    return () => { alive = false; refreshModels.current = () => {} }
  }, [api, preset, sessionId])
  useEffect(() => { refreshModels.current() }, [routes])
  const renderSlot: ModelProps['renderSlot'] = (key, owner, options) => {
    const label = props.renderSlot(key, owner, options)
    if (!preset || key !== 'conversation.input.model.label') return label
    const modelOwner = owner as unknown as ModelLabelOwner
    if (modelOwner.placement !== 'option') return label
    const known = capabilities.sessionId === sessionId ? capabilities.models?.get(modelRouteKey(modelOwner.provider.id, modelOwner.model.id)) : undefined
    const hint = known === true ? null : known === false ? NON_MULTIMODAL_MODEL_HINT
      : capabilities.failed ? MODEL_CAPABILITY_FAILED_HINT : MODEL_CAPABILITY_PENDING_HINT
    return <>{label}<NativeModelOptionRestriction hint={hint} modelName={modelOwner.model.name} directory={directory} refresh={requestRefresh} /></>
  }
  return <Original {...props} renderSlot={preset ? renderSlot : props.renderSlot} />
}
