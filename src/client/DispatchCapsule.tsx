import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type CSSProperties } from 'react'
import { ThinkingOrb } from 'thinking-orbs'
import { collaborationRole, type CollaborationTask } from '../shared/collaboration'
import { agentSpaceAction, agentSpaceRate, agentSpaceRole, type AgentSpaceAction } from '../shared/agentSpace'
import type { Dispatch } from './collaborationView'
import type { AgentSpaceResources } from './agentSpaceResources'
import { useNodeLoadingEnvironment } from './NodeLoading'
import { observeVisibility } from './observeVisibility'

type State = 'running' | 'completed' | 'blocked' | 'interrupted' | 'unknown'
const stateLabels: Record<State, string> = {
  running: '正在工作', completed: '已完成', blocked: '受阻', interrupted: '已中断', unknown: '状态待核对',
}
export function dispatchState(dispatch: Dispatch, tasks: CollaborationTask[]): State {
  // The parent result closes even a partial/older page of parallel children.
  if (dispatch.phase !== 'running') return ({
    returned: 'completed', failed: 'blocked', blocked: 'blocked', interrupted: 'interrupted', unknown: 'unknown',
  } as const)[dispatch.phase]
  if (tasks.some((task) => task.state === 'running' || task.state === 'dispatched')) return 'running'
  if (tasks.some((task) => task.state === 'blocked')) return 'blocked'
  if (tasks.some((task) => task.state === 'interrupted')) return 'interrupted'
  if (tasks.length === 1 && tasks[0].id === dispatch.id && tasks[0].state === 'completed') return 'completed'
  // During parallel dispatch, more children may still be admitted by the host.
  return 'running'
}
const noSubscribe = () => () => {}
export function DispatchCapsule({ dispatch, tasks, resources }: {
  dispatch: Dispatch; tasks: CollaborationTask[]; resources?: AgentSpaceResources
}) {
  const frame = useRef<HTMLDivElement>(null)
  const [visible, setVisible] = useState(false)
  const environment = useNodeLoadingEnvironment(frame, visible)
  // Download byte updates belong to the existing gate, not each historical message.
  const ready = useSyncExternalStore(resources?.subscribe ?? noSubscribe, () => resources?.getSnapshot().status === 'ready')
  useEffect(() => {
    let intersecting = false
    const refresh = () => setVisible(intersecting && !document.hidden)
    const off = observeVisibility(frame.current, (value) => { intersecting = value; refresh() })
    document.addEventListener('visibilitychange', refresh); refresh()
    return () => { off(); document.removeEventListener('visibilitychange', refresh) }
  }, [])
  useEffect(() => {
    // The suspended office gate no longer prepares these clips. Load only visible capsules' frontal assets.
    if (resources && visible && !environment.paused && ['idle', 'error'].includes(resources.getSnapshot().status))
      void resources.loadDispatch?.().catch(() => {})
  }, [visible, environment.paused, resources])
  const role = dispatch.role || tasks[0]?.role
  const name = collaborationRole[role] ?? '子 Agent'
  const state = dispatchState(dispatch, tasks)
  const action = ready && resources?.manifest &&
    agentSpaceAction(resources.manifest, agentSpaceRole[role], 'work-front')
  return <div ref={frame} className="dc-dispatch-capsule" data-dc-dispatch={state} data-loading-paused={environment.paused ? '' : undefined}
    role="status" aria-label={`${name}：${stateLabels[state]}`} aria-live="polite" aria-atomic="true">
    <span className="dc-dispatch-avatar" aria-hidden="true">
      {action && resources ? <DispatchAvatar key={action.video} action={action} resources={resources} paused={environment.paused} /> :
        <span className="dc-dispatch-avatar-fallback">{name.slice(0, 1)}</span>}
    </span>
    <span className="dc-dispatch-name">{name}</span>
    <span className="dc-dispatch-state" aria-hidden="true">
      {state === 'running' ? <ThinkingOrb state="weaving" size={20} theme={environment.theme} color={environment.ink} paused={environment.paused} aria-label="Agent planning…" /> :
        <svg width="18" height="18" viewBox="0 0 20 20" fill="none">
          {state === 'completed' ? <><circle cx="10" cy="10" r="9" fill="#2d9157" /><path d="m5.8 10 2.7 2.7 5.7-5.7" stroke="white" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></> :
            <><circle cx="10" cy="10" r="8.2" stroke="currentColor" strokeWidth="1.6" /><path d={state === 'interrupted' ? 'M7.4 6.5v7m5.2-7v7' : 'M10 5.5v5.2m0 3v.1'} stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" /></>}
        </svg>}
    </span>
  </div>
}
function DispatchAvatar({ action, resources, paused }: { action: AgentSpaceAction; resources: AgentSpaceResources; paused: boolean }) {
  const video = useRef<HTMLVideoElement>(null)
  // Crop the delivered frontal clip to its head and working hands, using asset geometry.
  const scale = 28 / (action.bodyHeight * .42)
  const style = {
    width: action.size[0] * scale, height: action.size[1] * scale,
    left: 14 - action.foot[0] * scale, top: -(action.foot[1] - action.bodyHeight) * scale,
  } satisfies CSSProperties
  useLayoutEffect(() => {
    const element = video.current
    if (!element) return
    element.playbackRate = agentSpaceRate(resources.manifest!, action)
    return () => { element.pause() }
  }, [action, resources])
  useEffect(() => {
    const element = video.current
    if (!element) return
    if (paused) element.pause()
    else void element.play().catch(() => {})
  }, [paused, action.video])
  return <video ref={video} className="dc-dispatch-avatar-video" style={style} src={resources.url(action.video)}
    poster={resources.url(action.poster)} muted playsInline loop preload="auto" tabIndex={-1} disablePictureInPicture />
}
