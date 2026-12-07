import type { ReactNode } from 'react'
import { NodeToolbar, Position, useViewport } from '@xyflow/react'
import { NODE_OVERLAY_STYLE } from './nodeOverlayLayout'

/** Expanded outputs use their existing canvas geometry, without measuring or changing the graph. */
export function ResultToolbar({ nodeId, assetId, visible, anchor, children }: {
  nodeId: string; assetId?: string; visible: boolean; children: ReactNode
  anchor?: { position: { x: number; y: number }; size: { width: number; height: number } }
}) {
  const viewport = useViewport()
  const style = anchor ? { ...NODE_OVERLAY_STYLE,
    transform: `translate(${viewport.x + (anchor.position.x + anchor.size.width) * viewport.zoom}px, ${viewport.y + anchor.position.y * viewport.zoom - 42}px) translate(-100%, -100%)`,
  } : NODE_OVERLAY_STYLE
  return <NodeToolbar nodeId={nodeId} position={Position.Top} align="end" offset={42} isVisible={visible}
    style={style} className="dc-result-toolbar" data-asset-id={assetId}>
    <div className="dc-resource-toolbar nodrag nopan nowheel" role="toolbar" aria-label="生成结果操作"
      onClick={(event) => event.stopPropagation()} onDoubleClick={(event) => event.stopPropagation()}>
      {children}
    </div>
  </NodeToolbar>
}
