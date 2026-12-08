import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { UiButton, UiPopupScope } from './ui'
import { useCanvasTextSelectionScope } from './canvasTextSelection'

export function ParameterPopover({ label, summary, disabled, resetKey, className = '', icon, children }: {
  label: string; summary: string; disabled: boolean; resetKey: string; className?: string; icon?: ReactNode; children: ReactNode
}) {
  const textScope = useCanvasTextSelectionScope()
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const popup = useRef<HTMLDivElement>(null)
  const [position, setPosition] = useState({ left: 0, top: 0 })
  const id = useId()
  const popupScope = `dc-params-menu-${id.replace(/\W/g, '')}`
  const inMenu = (target: EventTarget | null) => target instanceof Element && !!target.closest(`.${popupScope}`)
  useEffect(() => { setOpen(false) }, [resetKey, disabled])
  useEffect(() => {
    if (!open) return
    const place = () => {
      const rect = trigger.current?.getBoundingClientRect()
      const height = popup.current?.offsetHeight ?? 380
      const width = popup.current?.offsetWidth ?? 320
      if (rect) setPosition({ left: Math.max(12, Math.min(window.innerWidth - width - 12, rect.left)),
        top: Math.max(12, rect.top >= height + 20 ? rect.top - height - 10 : Math.min(window.innerHeight - height - 12, rect.bottom + 10)) })
    }
    place()
    popup.current?.querySelector<HTMLElement>('[aria-pressed="true"], input:not(:disabled), select:not(:disabled), textarea:not(:disabled)')?.focus()
    const outside = (event: PointerEvent) => {
      if (!popup.current?.contains(event.target as Node) && !trigger.current?.contains(event.target as Node) && !inMenu(event.target)) setOpen(false)
    }
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); setOpen(false); trigger.current?.focus() } }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('keydown', escape, true)
    window.addEventListener('resize', place)
    window.addEventListener('scroll', place, true)
    return () => { document.removeEventListener('pointerdown', outside); document.removeEventListener('keydown', escape, true); window.removeEventListener('resize', place); window.removeEventListener('scroll', place, true) }
  }, [open, popupScope])
  return <>
    <UiButton ref={trigger} className="dc-params-trigger" disabled={disabled} aria-label={`${label}：${summary}`} aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? id : undefined}
      onClick={() => setOpen((value) => !value)}>{icon}{summary}<span aria-hidden="true">{open ? '⌃' : '⌄'}</span></UiButton>
    {open && createPortal(<div ref={popup} id={id} role="dialog" aria-label={label} className={`dc-overlay-scope dc-generation-params nodrag nopan nowheel ${textScope} ${className}`}
      style={position} onClick={(event) => event.stopPropagation()} onPointerDown={(event) => event.stopPropagation()}
      onKeyDown={(event) => event.stopPropagation()} onBlur={(event) => { if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget) && !inMenu(event.relatedTarget)) setOpen(false) }}>
      <UiPopupScope.Provider value={popupScope}>{children}</UiPopupScope.Provider>
    </div>, document.body)}
  </>
}
