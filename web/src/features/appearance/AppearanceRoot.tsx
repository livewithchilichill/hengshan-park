import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { useOptionalAuth } from '../../components/AuthContext'
import { useGlassPreference } from './glass-preference'
import { startGlassRefraction, supportsGlassRefraction } from './glass-capability'
import { applyPalettePreferenceToDocument, paletteTheme, usePalettePreference } from './palette-preference'
import './glass-material.css'

const transparencyQuery = '(prefers-reduced-transparency: reduce), (forced-colors: active), (prefers-contrast: more)'
const motionQuery = '(prefers-reduced-motion: reduce)'
const useBrowserLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect
function subscribeSystemAppearance(listener: () => void) {
  const queries = [window.matchMedia(transparencyQuery), window.matchMedia(motionQuery)]
  for (const query of queries) query.addEventListener('change', listener)
  return () => { for (const query of queries) query.removeEventListener('change', listener) }
}
function systemAppearance() {
  if (typeof window === 'undefined') return 'standard'
  if (window.matchMedia(transparencyQuery).matches) return 'opaque'
  return window.matchMedia(motionQuery).matches ? 'reduced-motion' : 'standard'
}

export default function AppearanceRoot({ children }: { children: ReactNode }) {
  const { style } = useGlassPreference()
  const { palette, syncFromAccount, setAccountSyncEnabled } = usePalettePreference()
  const auth = useOptionalAuth()
  const userId = auth?.session?.user?.id
  const theme = paletteTheme(palette)
  useBrowserLayoutEffect(() => {
    if (auth?.loading) {
      setAccountSyncEnabled(false, true)
      return
    }
    const hasLocalChoice = setAccountSyncEnabled(Boolean(userId), false, userId ?? null)
    if (!userId) return
    if (!hasLocalChoice) void syncFromAccount()
  }, [auth?.loading, userId, syncFromAccount, setAccountSyncEnabled])
  const system = useSyncExternalStore(subscribeSystemAppearance, systemAppearance, () => 'standard')
  const root = useRef<HTMLDivElement>(null)
  const defs = useRef<SVGDefsElement>(null)
  const [enhancementFailed, setEnhancementFailed] = useState(false)
  const capable = typeof navigator !== 'undefined' && typeof CSS !== 'undefined' && supportsGlassRefraction({ userAgent: navigator.userAgent, supports: CSS.supports.bind(CSS) })
  const renderer = system === 'opaque' ? 'opaque' : system === 'reduced-motion' ? 'soft' : capable && !enhancementFailed ? 'refraction' : 'soft'
  useBrowserLayoutEffect(() => {
    applyPalettePreferenceToDocument(palette)
    const rootElement = root.current
    if (!rootElement) return
    const syncShells = () => {
      for (const shell of rootElement.querySelectorAll<HTMLElement>('.app-shell')) {
        if (shell.getAttribute('data-palette') !== palette) shell.setAttribute('data-palette', palette)
        if (shell.getAttribute('data-theme') !== theme) shell.setAttribute('data-theme', theme)
      }
    }
    syncShells()
    if (typeof MutationObserver === 'undefined') return
    const observer = new MutationObserver(syncShells)
    observer.observe(rootElement, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['class', 'data-theme'],
    })
    return () => observer.disconnect()
  }, [palette, theme])
  useEffect(() => {
    if (style !== 'liquid' || renderer !== 'refraction' || !root.current || !defs.current) return
    return startGlassRefraction(root.current, defs.current, () => setEnhancementFailed(true))
  }, [style, renderer])
  return <div ref={root} className="appearance-root" data-glass-style={style} data-glass-renderer={renderer} data-palette={palette} data-theme={theme}>
    <svg className="glass-filter-definitions" aria-hidden="true" focusable="false" width="0" height="0"><defs ref={defs} /></svg>
    {children}
  </div>
}
