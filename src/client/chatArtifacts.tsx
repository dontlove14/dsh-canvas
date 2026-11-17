import { useEffect, useRef, useState } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import type { ConversationNodeDefinition } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { ChatNodeViewProps, ChatConversationViewNode } from '@deepseek-ai/dsh-client-ui-chat/client'
import { STAGE_TOOLS, type StageCard } from '../shared/creativeStage'
import { CanvasApi } from './api'
import { openCanvasTab } from './nativeCanvasNavigation'

interface ArtifactAnchor { operationId: string; returned: boolean }
declare module '@deepseek-ai/dsh-client-ui-chat/client' {
  interface ChatNodeDataMap { 'canvas-artifacts': ArtifactAnchor }
}
/** Handles come from the producer call; paths and content only come from host-verified records. */
export const canvasArtifactDefinition: ConversationNodeDefinition<ArtifactAnchor | null> = {
  kind: 'canvas-artifacts', target: 'chat',
  match: (event) => event.type === 'tool/call' && STAGE_TOOLS.includes(event.data.name)
    ? { id: event.data.callId, role: 'start' }
    : event.type === 'tool/result' ? { id: event.data.message.toolCallId, role: 'update' } : null,
  start: (_ctx, match) => {
    if (match.event.type !== 'tool/call') return null
    try {
      const args = JSON.parse(match.event.data.arguments)
      return { operationId: typeof args.operationId === 'string' ? args.operationId : match.event.data.callId, returned: false }
    } catch { return null }
  },
  update: (ctx, match) => ctx.state && match.event.type === 'tool/result' ? { ...ctx.state, returned: true } : ctx.state,
  publication: () => 'immediate',
  buildViewNode: (ctx) => !ctx.state || !ctx.start ? null : ({
    key: ctx.key, id: ctx.id, kind: 'canvas-artifacts', target: 'chat', data: ctx.state,
    anchorSeq: ctx.start.event.seq, location: ctx.start.location, visibility: 'visible', groupTree: 'turn',
  } satisfies ChatConversationViewNode),
}
export function ChatArtifactCard({ node, sessionId, api, open }: Pick<ChatNodeViewProps<'canvas-artifacts'>, 'node' | 'sessionId'> &
  { api: CanvasApi; open: (sessionId: string, result: { address?: string; canvasId?: string; nodeId?: string }) => void }) {
  const operationId = node.data.operationId, key = `${sessionId}:${operationId}`
  const [loaded, setLoaded] = useState<{ key: string; card: StageCard } | null>(null)
  const card = loaded?.key === key ? loaded.card : null
  const [error, setError] = useState(''), [busy, setBusy] = useState(''), [retry, setRetry] = useState(0)
  const liveKey = useRef(key); liveKey.current = key
  const opening = useRef<AbortController | null>(null)
  useEffect(() => {
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    setError('')
    const update = async () => {
      try {
        const result = await api.stageCard(sessionId, operationId, controller.signal)
        if (controller.signal.aborted) return
        setLoaded({ key, card: result })
        if (result.status === 'working') timer = setTimeout(update, 2000)
      } catch (cause) {
        if (cause instanceof Error && 'code' in cause && cause.code === 'CREATIVE_STAGE_NOT_FOUND') return
        if (!controller.signal.aborted && node.data.returned) setError(cause instanceof Error ? cause.message : '成果读取失败')
      }
    }
    void update()
    return () => { controller.abort(); clearTimeout(timer); opening.current?.abort() }
  }, [api, sessionId, operationId, node.data.returned, key, retry])
  const show = async (id: string) => {
    opening.current?.abort()
    const controller = new AbortController(); opening.current = controller
    setBusy(id); setError('')
    try {
      const result = await api.stageOpen(sessionId, operationId, id, controller.signal)
      if (!controller.signal.aborted && liveKey.current === key) open(sessionId, result)
    } catch (cause) {
      if (!controller.signal.aborted && liveKey.current === key) setError(cause instanceof Error ? cause.message : '原文件无法打开')
    } finally { if (!controller.signal.aborted && liveKey.current === key) setBusy('') }
  }
  if (!card?.items.length && !error) return null
  return <article className="dc-chat-artifacts" aria-label="阶段成果">
    <header><strong>阶段成果</strong><span>{card?.status === 'working' ? '本阶段处理中' : '点击查看原成果'}</span></header>
    {card?.items.map((item) => <button key={item.id} type="button" className="dc-chat-artifact-file" disabled={!!busy} onClick={() => void show(item.id)}>
      <svg viewBox="0 0 24 24" width="24" height="24" fill="none" aria-hidden="true"><path d="M6 3h8l4 4v14H6zM14 3v5h4M9 12h6M9 16h6" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" /></svg>
      <span><strong>{item.title}</strong><small>{item.relativePath ? `文档 · v${item.version}` : '画布节点'}{busy === item.id ? ' · 正在打开' : ' · 在右侧工作区查看'}</small></span>
      <span aria-hidden="true">↗</span>
    </button>)}
    {card?.next !== null && card?.next !== undefined && <button type="button" className="dc-chat-artifact-more" onClick={() => {
      const controller = new AbortController(); opening.current = controller
      void api.stageCard(sessionId, operationId, controller.signal, card.next!).then((next) => {
        if (!controller.signal.aborted && liveKey.current === key) setLoaded({ key, card: { ...next, items: [...card.items, ...next.items] } })
      }).catch((cause) => { if (!controller.signal.aborted) setError(cause.message) })
    }}>更多成果（{card.total}）</button>}
    {error && <p role="alert">{error}<button type="button" onClick={() => setRetry((value) => value + 1)}>重新读取</button></p>}
  </article>
}
export function installChatArtifacts(ctx: Context, api: CanvasApi) {
  ctx.inject(['uiConversation', 'sidebarRight'], (scope) => {
    scope.effect(() => scope.uiConversation.events.register(canvasArtifactDefinition))
    scope.slots.inject('conversation.chat.node', () => scope.slots.register({ name: 'conversation.chat.node', key: 'canvas-artifacts' },
      (props) => <ChatArtifactCard {...props} api={api} open={(sessionId, result) => {
        if (scope.sidebarRight.mounted.getSnapshot() !== sessionId) return
        if (result.address) scope.sidebarRight.openResourceIn(sessionId as Parameters<typeof scope.sidebarRight.openResourceIn>[0], result.address)
        else if (result.canvasId) openCanvasTab(scope.sidebarRight, result.canvasId, result.nodeId)
      }} />))
  })
}
