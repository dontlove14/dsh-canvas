import { useMemo, useRef } from 'react'
import { PerspectiveCamera, Vector3 } from 'three'
import type { CameraPose } from '../shared/multiangleCamera'
import { SignedImage } from './SignedMedia'
import type { CanvasApi } from './api'
import { UiButton } from './ui'

const radians = (degrees: number) => degrees * Math.PI / 180
const sphere = Array.from({ length: 7 }, (_, latitude) => Array.from({ length: 49 }, (_, step) => {
  const y = radians(-75 + latitude * 25), a = step / 48 * Math.PI * 2
  return new Vector3(Math.cos(y) * Math.sin(a), Math.sin(y), Math.cos(y) * Math.cos(a))
})).concat(Array.from({ length: 12 }, (_, longitude) => Array.from({ length: 49 }, (_, step) => {
  const y = -Math.PI / 2 + step / 48 * Math.PI, a = longitude / 12 * Math.PI * 2
  return new Vector3(Math.cos(y) * Math.sin(a), Math.sin(y), Math.cos(y) * Math.cos(a))
})))

/** The wireframe shows camera placement; it does not pretend to reconstruct unseen pixels. */
export default function CameraPreview({ pose, onChange, api, workspace, assetId, disabled }: {
  pose: CameraPose; onChange: (pose: CameraPose) => void; api: CanvasApi; workspace: string; assetId: string; disabled: boolean
}) {
  const scene = useMemo(() => {
    const camera = new PerspectiveCamera(42, 1, 0.1, 100)
    camera.position.set(2.6, 1.8, 3.7); camera.lookAt(0, 0, 0); camera.updateMatrixWorld()
    const project = (point: Vector3) => { const p = point.clone().project(camera); return { x: 120 + p.x * 120, y: 120 - p.y * 120 } }
    return { paths: sphere.map((line) => line.map((point, i) => {
      const p = project(point); return `${i ? 'L' : 'M'}${p.x.toFixed(1)},${p.y.toFixed(1)}`
    }).join(' ')), project }
  }, [])
  const a = radians(pose.azimuth), e = radians(pose.elevation), radius = 0.75 + pose.distance * 0.075
  const point = scene.project(new Vector3(Math.sin(a) * Math.cos(e) * radius, Math.sin(e) * radius, Math.cos(a) * Math.cos(e) * radius))
  const origin = scene.project(new Vector3())
  const drag = useRef<{ pointer: number; x: number; y: number; pose: CameraPose }>()
  return <div className="dc-camera-preview" role="group" aria-label="相机位置预览，拖动调整水平和俯仰"
    onPointerDown={(event) => {
      if (disabled || event.button !== 0) return
      event.preventDefault(); event.currentTarget.setPointerCapture(event.pointerId)
      drag.current = { pointer: event.pointerId, x: event.clientX, y: event.clientY, pose }
    }}
    onPointerMove={(event) => {
      const start = drag.current
      if (!start || start.pointer !== event.pointerId || disabled) return
      onChange({ ...start.pose, azimuth: Math.round((start.pose.azimuth + (event.clientX - start.x) * 1.5 % 360 + 360) % 360),
        elevation: Math.round(Math.max(-90, Math.min(90, start.pose.elevation - (event.clientY - start.y)))) })
    }}
    onPointerUp={() => { drag.current = undefined }} onPointerCancel={() => { drag.current = undefined }} onLostPointerCapture={() => { drag.current = undefined }}>
    <svg viewBox="0 0 240 240" aria-hidden="true">
      <ellipse cx="120" cy="181" rx="84" ry="14" fill="currentColor" opacity=".035" />
      <g fill="none" stroke="currentColor" strokeWidth=".6" opacity=".18">{scene.paths.map((path, i) => <path key={i} d={path} />)}</g>
      <path d={`M${origin.x},${origin.y} L${point.x},${point.y}`} stroke="var(--dc-accent)" strokeDasharray="3 3" opacity=".7" />
      <g transform={`translate(${point.x - 10},${point.y - 8})`} stroke="var(--dc-accent)" strokeWidth="1.5" fill="var(--dc-surface)">
        <rect width="20" height="16" rx="3" /><circle cx="10" cy="8" r="4" /><path d="M5 0v-3h8v3" />
      </g>
    </svg>
    <div className="dc-camera-source"><SignedImage api={api} canvas={workspace} assetId={assetId} variant="original" alt="本次多角度编辑的原图" draggable={false} trackLoading={false} /></div>
    {([{ direction: 'left', label: '向左环绕', delta: -15 }, { direction: 'right', label: '向右环绕', delta: 15 },
      { direction: 'up', label: '提高机位', delta: 15 }, { direction: 'down', label: '降低机位', delta: -15 }] as const).map((item) =>
      <UiButton key={item.direction} className={`dc-camera-nudge ${item.direction}`} disabled={disabled} aria-label={item.label} title={item.label}
        onPointerDown={(event) => event.stopPropagation()} onClick={() => onChange(item.direction === 'left' || item.direction === 'right'
          ? { ...pose, azimuth: (pose.azimuth + item.delta + 360) % 360 }
          : { ...pose, elevation: Math.max(-90, Math.min(90, pose.elevation + item.delta)) })}>
        <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.2"><path d="m4 2 4 4-4 4" /></svg>
      </UiButton>)}
    <span className="dc-camera-preview-caption">拖动调整机位</span>
  </div>
}
