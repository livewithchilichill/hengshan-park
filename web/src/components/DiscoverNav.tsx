import { useEffect, useId, useRef, useState, type Ref } from 'react'
import { ChevronDown, Compass, IdCard, KeyRound, MapPin, MessageCircle } from 'lucide-react'
import type { FeedScope } from '@lwcc/contracts'
import { PaletteStyleSwitch } from '../features/appearance/PaletteStyleSwitch'
import { buildSiteDirectory, type SiteDirectoryLink } from '../lib/site-directory'
import './discover-nav.css'

interface DiscoverNavProps {
  scope: FeedScope
  navigationRef?: Ref<HTMLButtonElement>
  includeMap?: boolean
  showAppearance?: boolean
  label?: string
  open?: boolean
  onOpenChange?: (isOpen: boolean) => void
}

const LINK_ICONS = {
  map: MapPin,
  community: MessageCircle,
  cards: IdCard,
  passport: KeyRound,
} satisfies Record<SiteDirectoryLink['id'], typeof Compass>

function assignRef<T>(ref: Ref<T> | undefined, value: T | null): void {
  if (typeof ref === 'function') ref(value)
  else if (ref) ref.current = value
}

export function isComposingKeyEvent(event: Pick<KeyboardEvent, 'isComposing' | 'keyCode'>): boolean {
  return event.isComposing || event.keyCode === 229
}

export function DiscoverNav({
  scope,
  navigationRef,
  includeMap = false,
  showAppearance = false,
  label = '发现',
  open: controlledOpen,
  onOpenChange,
}: DiscoverNavProps) {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const panelId = `${useId()}-site-directory`
  const links = buildSiteDirectory(scope, { includeMap })
  const controlled = controlledOpen !== undefined
  const open = controlled ? controlledOpen : uncontrolledOpen

  function setOpen(next: boolean | ((current: boolean) => boolean)): void {
    const resolved = typeof next === 'function' ? next(open) : next
    if (!controlled) setUncontrolledOpen(resolved)
    if (resolved !== open) onOpenChange?.(resolved)
  }

  function setTrigger(node: HTMLButtonElement | null): void {
    triggerRef.current = node
    assignRef(navigationRef, node)
  }

  useEffect(() => {
    if (!open) return
    const dismissOnEscape = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.key !== 'Escape' || isComposingKeyEvent(event)) return
      event.preventDefault()
      const focusInside = document.activeElement instanceof Node
        && rootRef.current?.contains(document.activeElement)
      setOpen(false)
      if (focusInside) triggerRef.current?.focus()
    }
    const dismiss = (event: PointerEvent) => {
      const target = event.target
      if (target instanceof Node && !rootRef.current?.contains(target)) setOpen(false)
    }
    document.addEventListener('keydown', dismissOnEscape)
    document.addEventListener('pointerdown', dismiss)
    return () => {
      document.removeEventListener('keydown', dismissOnEscape)
      document.removeEventListener('pointerdown', dismiss)
    }
  }, [open])

  return <div
    ref={rootRef}
    className="discover-nav"
    onBlur={event => {
      const next = event.relatedTarget
      if (open && next instanceof Node && !event.currentTarget.contains(next)) setOpen(false)
    }}
  >
    <button
      ref={setTrigger}
      type="button"
      className={`nav-discover${open ? ' is-active' : ''}`}
      aria-label={label}
      aria-expanded={open}
      aria-controls={panelId}
      onClick={() => setOpen(current => !current)}
    >
      <Compass size={20} aria-hidden="true" />
      <span className="discover-label">{label}</span>
      <ChevronDown className="discover-chevron" size={16} aria-hidden="true" />
    </button>

    <section id={panelId} className="discover-panel" hidden={!open} aria-label="网群站点">
      <ul className="discover-links" role="list">
        {links.map(link => {
          const Icon = LINK_ICONS[link.id]
          return <li key={link.id}>
            <a href={link.href}>
              <span className="discover-link-icon" aria-hidden="true"><Icon size={19} /></span>
              <span className="discover-link-copy"><strong>{link.label}</strong>{link.scopeHint && <small>{link.scopeHint}</small>}</span>
            </a>
          </li>
        })}
      </ul>
      {showAppearance && <div className="discover-appearance"><PaletteStyleSwitch /></div>}
    </section>
  </div>
}
