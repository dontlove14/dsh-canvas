import { createContext, useContext, type ReactNode } from 'react'
import type { Asset } from '../shared/contracts'
import { UiButton } from './ui'

export interface CameraAnchor { position: { x: number; y: number }; size: { width: number; height: number } }
const CameraContext = createContext<{ disabled: boolean; open: (nodeId: string, asset: Asset, anchor?: CameraAnchor) => void } | null>(null)
export function MultiangleProvider({ value, children }: { value: NonNullable<React.ContextType<typeof CameraContext>>; children: ReactNode }) {
  return <CameraContext.Provider value={value}>{children}</CameraContext.Provider>
}
export function CameraIcon() {
  return <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M4 8h4l2-3h4l2 3h4v11H4z" /><circle cx="12" cy="13" r="3" /><path d="M2 5V2h3m14 0h3v3M2 20v2h3m14 0h3v-2" />
  </svg>
}
export function MultiangleButton({ nodeId, asset, anchor }: { nodeId: string; asset: Asset; anchor?: CameraAnchor }) {
  const camera = useContext(CameraContext)
  if (asset.kind !== 'image' || !camera) return null
  return <UiButton title="多角度" aria-label="多角度" disabled={camera.disabled}
    onClick={() => camera.open(nodeId, asset, anchor)}><CameraIcon /></UiButton>
}
