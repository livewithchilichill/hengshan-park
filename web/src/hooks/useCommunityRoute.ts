import { useEffect, useRef, useState } from 'react'
import type { FeedScope } from '@lwcc/contracts'
import {
  communityUrl,
  readCommunityLocation,
  readCommunityMine,
  readCommunityPostId,
  readCommunityScope,
  type CommunityDrawerState,
} from '../lib/community-route'

const COMMUNITY_HISTORY_MARKER = 'lwcc.community.route.v2'

interface CommunityHistoryState {
  marker: typeof COMMUNITY_HISTORY_MARKER
  drawer: CommunityDrawerState
  kind: 'route' | 'post'
  role: 'root' | 'gallery' | 'post'
  hasRoot: boolean
  layers: number
}

interface MarkerOptions {
  role?: CommunityHistoryState['role']
  hasRoot?: boolean
  layers?: number
}

export interface CommunityRouteController {
  drawerState: CommunityDrawerState
  requestedPostId: string | null
  requestedScope: FeedScope | null
  openDrawer(): void
  collapseDrawer(): void
  setDrawerState(state: CommunityDrawerState): void
  replaceScope(scope: FeedScope): void
  openPost(postId: string): void
  closePost(options?: { replace?: boolean; mine?: boolean }): void
}

function historyMarker(
  drawer: CommunityDrawerState,
  kind: CommunityHistoryState['kind'],
  options: MarkerOptions = {},
): CommunityHistoryState {
  return {
    marker: COMMUNITY_HISTORY_MARKER,
    drawer,
    kind,
    role: options.role ?? (kind === 'post' ? 'post' : drawer === 'expanded' ? 'gallery' : 'root'),
    hasRoot: options.hasRoot ?? true,
    layers: options.layers ?? 0,
  }
}

function readMarker(value: unknown): CommunityHistoryState | null {
  if (typeof value !== 'object' || value === null) return null
  const marker = value as Partial<CommunityHistoryState>
  if (marker.marker !== COMMUNITY_HISTORY_MARKER
    || (marker.drawer !== 'collapsed' && marker.drawer !== 'peek' && marker.drawer !== 'expanded')
    || (marker.kind !== 'route' && marker.kind !== 'post')
    || (marker.role !== 'root' && marker.role !== 'gallery' && marker.role !== 'post')
    || typeof marker.hasRoot !== 'boolean'
    || typeof marker.layers !== 'number' || !Number.isSafeInteger(marker.layers) || marker.layers < 0) return null
  return marker as CommunityHistoryState
}

export function useCommunityRoute({
  mode,
  scope,
}: {
  mode: 'drawer' | 'standalone'
  scope: FeedScope
}): CommunityRouteController {
  const currentPath = () => window.location.pathname || '/'
  const currentSearch = () => window.location.search || ''
  const initialLocation = readCommunityLocation(currentPath(), currentSearch())
  const [drawerState, setDrawerStateState] = useState<CommunityDrawerState>(
    mode === 'standalone'
      ? 'expanded'
      : initialLocation.drawer === 'expanded' ? 'expanded' : initialLocation.postId ? 'peek' : 'collapsed',
  )
  const [requestedPostId, setRequestedPostId] = useState<string | null>(initialLocation.postId)
  const [requestedScope, setRequestedScope] = useState<FeedScope | null>(() => readCommunityScope(currentSearch()))
  // Keep an inbound scoped map URL reusable without adding query parameters to ordinary map visits.
  const preserveRootScope = useRef(mode === 'drawer' && initialLocation.drawer !== 'expanded'
    && requestedScope !== null)
  const drawerRef = useRef(drawerState)
  const scopeRef = useRef(scope)
  const postRef = useRef(requestedPostId)
  const forceDrawerOnPopRef = useRef<CommunityDrawerState | null>(null)
  const discardPostAtRootRef = useRef(false)
  const pendingExpandedCloseRef = useRef(false)
  const pendingHistoryBackRef = useRef(false)
  const [finalizeExpandedClose, setFinalizeExpandedClose] = useState(0)
  scopeRef.current = scope
  drawerRef.current = drawerState
  postRef.current = requestedPostId

  function pathFor(state: CommunityDrawerState): '/' | '/community' {
    return mode === 'standalone' || state === 'expanded' ? '/community' : '/'
  }

  function routeUrl(
    state: CommunityDrawerState,
    postId: string | null = null,
    mine: boolean = mode === 'standalone' && postId === null && readCommunityMine(currentSearch()),
  ): string {
    const path = mode === 'standalone' ? '/' : pathFor(state)
    // Drawer peek/collapsed stays on `/`. Community post/mine query belongs on `/community` only.
    const urlPost = mode === 'drawer' && state !== 'expanded' ? null : postId
    const urlMine = mode === 'drawer' && state !== 'expanded' ? false : mine
    return communityUrl(path, currentSearch(), scopeRef.current, urlPost,
      mode === 'standalone' || state === 'expanded' || preserveRootScope.current,
      urlMine)
  }

  function currentMarker(): CommunityHistoryState {
    return readMarker(window.history.state)
      ?? historyMarker(drawerRef.current, postRef.current ? 'post' : 'route')
  }

  useEffect(() => {
    const path = currentPath().replace(/\/+$/, '')
    const initialHasRoot = mode === 'drawer' && path !== '/community'
    const initialRole: CommunityHistoryState['role'] = mode === 'drawer' && path === '/community'
      ? 'gallery'
      : initialLocation.postId ? 'post' : 'root'
    window.history.replaceState(
      historyMarker(
        mode === 'standalone' ? 'expanded' : drawerRef.current,
        initialLocation.postId ? 'post' : 'route',
        { role: initialRole, hasRoot: mode === 'standalone' || initialHasRoot, layers: 0 },
      ),
      '',
      routeUrl(drawerRef.current, initialLocation.postId),
    )

    const onPopState = () => {
      pendingHistoryBackRef.current = false
      const marker = readMarker(window.history.state)
      const next = readCommunityLocation(currentPath(), currentSearch())
      if (pendingExpandedCloseRef.current) {
        pendingExpandedCloseRef.current = false
        forceDrawerOnPopRef.current = null
        discardPostAtRootRef.current = false
        window.history.replaceState(
          historyMarker('collapsed', 'route', { role: 'root', hasRoot: true, layers: 0 }),
          '',
          communityUrl('/', currentSearch(), scopeRef.current, null, preserveRootScope.current),
        )
        drawerRef.current = 'expanded'
        postRef.current = null
        setDrawerStateState('expanded')
        setRequestedPostId(null)
        setRequestedScope(scopeRef.current)
        setFinalizeExpandedClose(value => value + 1)
        return
      }
      const nextDrawer = forceDrawerOnPopRef.current
        ? forceDrawerOnPopRef.current
        : mode === 'standalone'
          ? 'expanded'
          : next.drawer === 'expanded'
            ? 'expanded'
            : marker?.drawer === 'peek' ? 'peek' : 'collapsed'
      forceDrawerOnPopRef.current = null
      let nextPostId = next.postId
      if (discardPostAtRootRef.current && nextPostId) {
        discardPostAtRootRef.current = false
        nextPostId = null
        window.history.replaceState(
          historyMarker(nextDrawer, 'route', {
            role: nextDrawer === 'expanded' ? 'gallery' : 'root',
            hasRoot: marker?.hasRoot ?? false,
            layers: marker?.layers ?? 0,
          }),
          '',
          routeUrl(nextDrawer, null),
        )
      } else if (preserveRootScope.current && next.drawer !== 'expanded' && nextDrawer !== 'expanded') {
        const url = routeUrl(nextDrawer, nextPostId)
        if (url !== `${currentPath()}${currentSearch()}`) window.history.replaceState(window.history.state, '', url)
      }
      drawerRef.current = nextDrawer
      postRef.current = nextPostId
      setDrawerStateState(nextDrawer)
      setRequestedPostId(nextPostId)
      setRequestedScope(
        mode === 'standalone' || nextDrawer === 'expanded'
          ? readCommunityScope(currentSearch()) ?? { kind: 'all' }
          : null,
      )
    }
    window.addEventListener('popstate', onPopState)
    return () => window.removeEventListener('popstate', onPopState)
  }, [mode])

  useEffect(() => {
    if (finalizeExpandedClose === 0) return
    window.history.pushState(
      historyMarker('expanded', 'route', { role: 'gallery', hasRoot: true, layers: 1 }),
      '',
      routeUrl('expanded', null),
    )
  }, [finalizeExpandedClose])

  function setDrawerState(next: CommunityDrawerState): void {
    const current = drawerRef.current
    if (next === current || mode === 'standalone') return
    const marker = currentMarker()

    if (next === 'expanded') {
      const postId = postRef.current
      const parentDrawer = postId ? current : 'collapsed'
      window.history.replaceState(
        historyMarker(parentDrawer, postId ? 'post' : 'route', {
          role: postId ? 'post' : 'root',
          hasRoot: marker.hasRoot,
          layers: marker.layers,
        }),
        '',
        routeUrl(current, postId),
      )
      window.history.pushState(
        historyMarker('expanded', postId ? 'post' : 'route', {
          role: 'gallery',
          hasRoot: marker.hasRoot,
          layers: marker.layers + 1,
        }),
        '',
        routeUrl('expanded', postId),
      )
      drawerRef.current = next
      setDrawerStateState(next)
      return
    }

    if (current === 'expanded' && marker.hasRoot && marker.layers > 0) {
      forceDrawerOnPopRef.current = next
      drawerRef.current = next
      setDrawerStateState(next)
      window.history.go(-marker.layers)
      return
    }

    window.history.replaceState(
      historyMarker(next, postRef.current ? 'post' : 'route', {
        role: postRef.current ? 'post' : 'root',
        hasRoot: marker.hasRoot,
        layers: 0,
      }),
      '',
      routeUrl(next, postRef.current),
    )
    drawerRef.current = next
    setDrawerStateState(next)
  }

  function replaceScope(nextScope: FeedScope): void {
    const marker = currentMarker()
    pendingHistoryBackRef.current = false
    discardPostAtRootRef.current = marker.kind === 'post' && marker.layers > 0
    // A deliberate city or performance selection is shareable on the map root.
    // Clearing the scope also drops the query so ordinary visits stay clean.
    preserveRootScope.current = mode === 'drawer' && nextScope.kind !== 'all'
    scopeRef.current = nextScope
    postRef.current = null
    setRequestedPostId(null)
    setRequestedScope(nextScope)
    window.history.replaceState(
      historyMarker(drawerRef.current, 'route', {
        role: marker.role,
        hasRoot: marker.hasRoot,
        layers: marker.layers,
      }),
      '',
      routeUrl(drawerRef.current, null, false),
    )
  }

  function openPost(postId: string): void {
    if (postRef.current === postId) return
    const marker = currentMarker()
    pendingHistoryBackRef.current = false
    discardPostAtRootRef.current = false
    // Peek/collapsed must not pollute `/` with `?post=`; promote to `/community` first.
    const nextDrawer: CommunityDrawerState = mode === 'drawer' && drawerRef.current !== 'expanded'
      ? 'expanded'
      : drawerRef.current
    if (nextDrawer === 'expanded' && drawerRef.current !== 'expanded') {
      window.history.replaceState(
        historyMarker(drawerRef.current, 'route', {
          role: 'root',
          hasRoot: marker.hasRoot,
          layers: marker.layers,
        }),
        '',
        routeUrl(drawerRef.current, null),
      )
      window.history.pushState(
        historyMarker('expanded', 'route', {
          role: 'gallery',
          hasRoot: marker.hasRoot,
          layers: marker.layers + 1,
        }),
        '',
        routeUrl('expanded', null),
      )
      postRef.current = postId
      drawerRef.current = nextDrawer
      setRequestedPostId(postId)
      setDrawerStateState(nextDrawer)
      window.history.pushState(
        historyMarker('expanded', 'post', {
          role: 'post',
          hasRoot: marker.hasRoot,
          layers: marker.layers + 2,
        }),
        '',
        routeUrl('expanded', postId),
      )
      return
    }
    postRef.current = postId
    setRequestedPostId(postId)
    window.history.pushState(
      historyMarker(drawerRef.current, 'post', {
        role: 'post',
        hasRoot: marker.hasRoot,
        layers: marker.layers + 1,
      }),
      '',
      routeUrl(drawerRef.current, postId),
    )
  }

  function closePost(options?: { replace?: boolean; mine?: boolean }): void {
    const marker = currentMarker()
    discardPostAtRootRef.current = false
    postRef.current = null
    setRequestedPostId(null)
    if (options?.replace) {
      pendingHistoryBackRef.current = false
      window.history.replaceState(
        historyMarker(drawerRef.current, 'route', {
          role: drawerRef.current === 'expanded' ? 'gallery' : marker.role === 'post' ? 'root' : marker.role,
          hasRoot: marker.hasRoot,
          layers: 0,
        }),
        '',
        routeUrl(drawerRef.current, null, options.mine ?? false),
      )
      return
    }
    if (mode !== 'standalone'
      && drawerRef.current === 'expanded'
      && marker.role === 'gallery'
      && marker.kind === 'post'
      && marker.hasRoot
      && marker.layers > 0) {
      pendingExpandedCloseRef.current = true
      window.history.go(-marker.layers)
      return
    }
    if (marker.kind === 'post' && marker.layers > 0) {
      if (pendingHistoryBackRef.current) return
      pendingHistoryBackRef.current = true
      window.history.back()
      return
    }
    window.history.replaceState(
      historyMarker(drawerRef.current, 'route', {
        role: drawerRef.current === 'expanded' ? 'gallery' : marker.role === 'post' ? 'root' : marker.role,
        hasRoot: marker.hasRoot,
        layers: marker.layers,
      }),
      '',
      routeUrl(drawerRef.current, null, options?.mine ?? false),
    )
  }

  return {
    drawerState,
    requestedPostId,
    requestedScope,
    openDrawer: () => setDrawerState('peek'),
    collapseDrawer: () => setDrawerState('collapsed'),
    setDrawerState,
    replaceScope,
    openPost,
    closePost,
  }
}

export function currentCommunityPostId(): string | null {
  return readCommunityPostId(window.location.search)
}
