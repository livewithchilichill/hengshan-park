import { createContext, useContext, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { PostRevisionWriteReceipt } from '@lwcc/contracts/posts-edit-v2';
import type { CommunityError } from './client';
import './note-feedback.css';

const TAU = Math.PI * 2;
const BLOB_POINTS = 96;
const BLOB_RADIUS = 44;
const ANGLES = Array.from({ length: BLOB_POINTS }, (_, index) => (index / BLOB_POINTS) * TAU);

function normalizedShape(radius: (angle: number) => number): Float32Array {
  const values = ANGLES.map(radius);
  const maximum = Math.max(...values);
  return Float32Array.from(values, value => value / maximum);
}

function star(k: number, base: number, amplitude: number, power: number) {
  return (angle: number) => base + amplitude * (0.5 + 0.5 * Math.cos(k * angle)) ** power;
}

function cookie(k: number, base: number, amplitude: number) {
  return (angle: number) => base + amplitude * Math.cos(k * angle);
}

function roundedPolygon(sides: number, roundness: number) {
  return (angle: number) => {
    const segment = TAU / sides;
    const offset = ((angle % segment) + segment) % segment - segment / 2;
    const corner = Math.cos(Math.PI / sides);
    return (1 - roundness) * (corner / Math.cos(offset)) + roundness * (1 + corner) / 2;
  };
}

function superellipse(horizontal: number, vertical: number, power: number) {
  return (angle: number) => (
    Math.abs(Math.sin(angle) / horizontal) ** power
      + Math.abs(Math.cos(angle) / vertical) ** power
  ) ** (-1 / power);
}

const SHAPES = {
  circle: normalizedShape(() => 1),
  cookie4: normalizedShape(cookie(4, 0.86, 0.09)),
  cookie9: normalizedShape(cookie(9, 0.88, 0.075)),
  softBurst: normalizedShape(star(12, 0.74, 0.24, 1.5)),
  burst: normalizedShape(star(12, 0.62, 0.36, 2.6)),
  sunny: normalizedShape(star(8, 0.78, 0.2, 1.2)),
  pentagon: normalizedShape(roundedPolygon(5, 0.4)),
  pill: normalizedShape(superellipse(1, 0.62, 3)),
  oval: normalizedShape(superellipse(1, 0.74, 2)),
} as const;

const LOADING_SEQUENCE = ['softBurst', 'cookie9', 'pentagon', 'pill', 'sunny', 'cookie4', 'oval'] as const;
const RESTING_SHAPES = {
  loading: ['softBurst'],
  empty: ['cookie9', 'circle'],
  error: ['burst', 'sunny'],
} as const;

export type MorphBlobKind = keyof typeof RESTING_SHAPES;

export function blobPathData(radii: Float32Array, scale = 1): string {
  const points = Array.from(radii, (radius, index) => {
    const distance = Math.max(0.15, radius) * BLOB_RADIUS * scale;
    return [distance * Math.sin(ANGLES[index]), -distance * Math.cos(ANGLES[index])] as const;
  });
  let path = `M${points[0][0].toFixed(2)} ${points[0][1].toFixed(2)}`;
  for (let index = 0; index < points.length; index += 1) {
    const previous = points[(index + points.length - 1) % points.length];
    const current = points[index];
    const next = points[(index + 1) % points.length];
    const following = points[(index + 2) % points.length];
    path += `C${(current[0] + (next[0] - previous[0]) / 6).toFixed(2)} `
      + `${(current[1] + (next[1] - previous[1]) / 6).toFixed(2)} `
      + `${(next[0] - (following[0] - current[0]) / 6).toFixed(2)} `
      + `${(next[1] - (following[1] - current[1]) / 6).toFixed(2)} `
      + `${next[0].toFixed(2)} ${next[1].toFixed(2)}`;
  }
  return `${path}Z`;
}

export interface SpringStep {
  x: number;
  v: number;
}

export function advanceSpring(
  spring: SpringStep,
  target: number,
  stiffness = 380,
  damping = 1,
  seconds = 1 / 240,
): void {
  spring.v += (-stiffness * (spring.x - target) - 2 * damping * Math.sqrt(stiffness) * spring.v) * seconds;
  spring.x += spring.v * seconds;
}

type MotionState = 'reduced' | 'running' | 'settled';

interface BlobModel {
  kind: MorphBlobKind | null;
  from: Float32Array;
  to: Float32Array;
  current: Float32Array;
  morph: SpringStep;
  scale: SpringStep & { target: number };
  rotation: SpringStep & { target: number };
  spinning: boolean;
  hovered: boolean;
  pressed: boolean;
  cycle: number;
  cycleElapsed: number;
  raf: number;
  last: number;
}

function createBlobModel(): BlobModel {
  return {
    kind: null,
    from: Float32Array.from(SHAPES.circle),
    to: Float32Array.from(SHAPES.circle),
    current: Float32Array.from(SHAPES.circle),
    morph: { x: 1, v: 0 },
    scale: { x: 1, v: 0, target: 1 },
    rotation: { x: 0, v: 0, target: 0 },
    spinning: false,
    hovered: false,
    pressed: false,
    cycle: 0,
    cycleElapsed: 0,
    raf: 0,
    last: 0,
  };
}

export function MorphBlob({ kind, label }: { kind: MorphBlobKind; label: string }) {
  const model = useRef<BlobModel | null>(null);
  if (model.current === null) model.current = createBlobModel();
  const pathRef = useRef<SVGPathElement>(null);
  const rotationRef = useRef<SVGGElement>(null);
  const reducedMotionRef = useRef(false);
  const pointerHoveredRef = useRef(false);
  const focusedRef = useRef(false);
  const [reducedMotion, setReducedMotion] = useState(false);
  const [hovered, setHovered] = useState(false);
  const [pressed, setPressed] = useState(false);
  const [motionState, setMotionState] = useState<MotionState>('settled');

  function render() {
    const state = model.current!;
    for (let index = 0; index < BLOB_POINTS; index += 1) {
      state.current[index] = state.from[index] + (state.to[index] - state.from[index]) * state.morph.x;
    }
    pathRef.current?.setAttribute('d', blobPathData(state.current, state.scale.x));
    rotationRef.current?.setAttribute('transform', `rotate(${state.rotation.x.toFixed(2)})`);
  }

  function retarget(name: keyof typeof SHAPES) {
    const state = model.current!;
    state.from = Float32Array.from(state.current);
    state.to = Float32Array.from(SHAPES[name]);
    state.morph.x = 0;
    state.morph.v = 0;
  }

  function settle() {
    const state = model.current!;
    state.current.set(state.to);
    state.morph.x = 1;
    state.morph.v = 0;
    state.scale.x = state.scale.target;
    state.scale.v = 0;
    state.rotation.x = state.rotation.target;
    state.rotation.v = 0;
    render();
    setMotionState(reducedMotionRef.current ? 'reduced' : 'settled');
  }

  function frame(now: number) {
    const state = model.current!;
    state.raf = 0;
    const elapsed = Math.min(0.05, Math.max(0, (now - state.last) / 1000));
    state.last = now;
    const steps = Math.max(1, Math.ceil(elapsed * 240));
    const seconds = elapsed / steps;
    for (let index = 0; index < steps; index += 1) {
      advanceSpring(state.morph, 1, 380, 0.8, seconds);
      advanceSpring(state.scale, state.scale.target, state.pressed ? 800 : 380, state.pressed ? 0.6 : 0.8, seconds);
      if (state.spinning) state.rotation.x = (state.rotation.x + (360 / 4.666) * seconds) % 360;
      else advanceSpring(state.rotation, state.rotation.target, 380, 0.8, seconds);
    }
    if (state.spinning) {
      state.cycleElapsed += elapsed;
      if (state.cycleElapsed >= 0.65) {
        state.cycleElapsed = 0;
        state.cycle = (state.cycle + 1) % LOADING_SEQUENCE.length;
        retarget(LOADING_SEQUENCE[state.cycle]);
      }
    }
    render();
    const settled = !state.spinning
      && Math.abs(state.morph.x - 1) < 0.001
      && Math.abs(state.morph.v) < 0.001
      && Math.abs(state.scale.x - state.scale.target) < 0.001
      && Math.abs(state.scale.v) < 0.001
      && Math.abs(state.rotation.x - state.rotation.target) < 0.05
      && Math.abs(state.rotation.v) < 0.05;
    if (settled) {
      setMotionState(reducedMotionRef.current ? 'reduced' : 'settled');
      return;
    }
    state.raf = window.requestAnimationFrame(frame);
  }

  function wake() {
    const state = model.current!;
    if (reducedMotionRef.current) {
      settle();
      return;
    }
    if (state.raf !== 0) return;
    state.last = performance.now();
    setMotionState('running');
    state.raf = window.requestAnimationFrame(frame);
  }

  useEffect(() => {
    const media = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    if (!media) return;
    const update = () => {
      reducedMotionRef.current = media.matches;
      setReducedMotion(media.matches);
    };
    update();
    media.addEventListener?.('change', update);
    return () => media.removeEventListener?.('change', update);
  }, []);

  useEffect(() => {
    const state = model.current!;
    const entering = state.kind === null;
    const changed = state.kind !== kind;
    state.kind = kind;
    state.spinning = kind === 'loading' && !reducedMotion;
    state.scale.target = state.pressed ? 0.92 : kind === 'loading' ? 0.62 : 1;
    if (entering) {
      state.scale.x = 0.82;
      state.scale.v = 0;
      state.rotation.x = -10;
      state.rotation.v = 0;
      state.rotation.target = 0;
    }
    if (kind === 'loading') {
      state.cycle = 0;
      state.cycleElapsed = 0;
      retarget(LOADING_SEQUENCE[0]);
    } else if (changed) {
      state.rotation.target = state.rotation.x > 180 ? 360 : 0;
      retarget(RESTING_SHAPES[kind][state.hovered ? 1 : 0]);
    }
    if (reducedMotion) {
      if (state.raf !== 0) window.cancelAnimationFrame(state.raf);
      state.raf = 0;
      settle();
    } else wake();
  }, [kind, reducedMotion]);

  useEffect(() => {
    if (!pressed) return;
    const release = () => hold(false);
    window.addEventListener('pointerup', release);
    window.addEventListener('pointercancel', release);
    return () => {
      window.removeEventListener('pointerup', release);
      window.removeEventListener('pointercancel', release);
    };
  }, [pressed]);

  useEffect(() => () => {
    const state = model.current!;
    if (state.raf !== 0) window.cancelAnimationFrame(state.raf);
    state.raf = 0;
  }, []);

  function applyHover(next: boolean) {
    const state = model.current!;
    if (state.hovered === next) return;
    state.hovered = next;
    setHovered(next);
    if (state.kind === null || state.kind === 'loading') return;
    state.rotation.target = state.rotation.x > 180 ? (next ? 368 : 360) : (next ? 8 : 0);
    retarget(RESTING_SHAPES[state.kind][next ? 1 : 0]);
    wake();
  }

  function setPointerHover(next: boolean) {
    pointerHoveredRef.current = next;
    applyHover(pointerHoveredRef.current || focusedRef.current);
  }

  function setFocusHover(next: boolean) {
    focusedRef.current = next;
    applyHover(pointerHoveredRef.current || focusedRef.current);
  }

  function hold(next: boolean) {
    const state = model.current!;
    state.pressed = next;
    setPressed(next);
    state.scale.target = next ? 0.92 : state.kind === 'loading' ? 0.62 : 1;
    wake();
  }

  return <div
    className="community-morph-blob"
    data-testid="community-morph-blob"
    data-kind={kind}
    data-motion-state={motionState}
    data-hovered={hovered}
    data-pressed={pressed}
    data-scale-target={pressed ? 0.92 : kind === 'loading' ? 0.62 : 1}
    role="img"
    aria-label={label}
    tabIndex={0}
    onPointerEnter={() => setPointerHover(true)}
    onPointerLeave={() => { setPointerHover(false); hold(false); }}
    onPointerDown={() => hold(true)}
    onPointerUp={() => hold(false)}
    onPointerCancel={() => hold(false)}
    onFocus={() => setFocusHover(true)}
    onBlur={() => { setFocusHover(false); hold(false); }}
  >
    <svg viewBox="-50 -50 100 100" aria-hidden="true" focusable="false">
      <circle className="community-morph-halo" r="48" />
      <g ref={rotationRef}>
        <path ref={pathRef} className="community-morph-shape" d={blobPathData(SHAPES.circle)} />
      </g>
    </svg>
    {kind !== 'loading' && <span className="community-morph-glyph" aria-hidden="true">{kind === 'error' ? '!' : '∅'}</span>}
  </div>;
}

export type CommunityFeedFeedbackState = 'loading' | 'empty' | 'error' | 'ready';

export function CommunityFeedFeedback({
  state,
  count = 0,
  error,
  query,
  onClearSearch,
  announceSearch = false,
  stale,
  active,
  onRetry,
}: {
  state: CommunityFeedFeedbackState;
  count?: number;
  error?: CommunityError;
  query?: string | null;
  onClearSearch?: () => void;
  announceSearch?: boolean;
  stale?: boolean;
  active: boolean;
  onRetry: () => void;
}) {
  const titleId = useId();
  const visible = state !== 'ready';
  const searchQuery = query?.trim() || null;
  const blobKind: MorphBlobKind = state === 'error' ? 'error' : state === 'empty' ? 'empty' : 'loading';
  const searchAnnouncement = searchQuery && announceSearch
    ? state === 'loading'
      ? `正在读取“${searchQuery}”的搜索结果。`
      : state === 'empty'
        ? `没有找到“${searchQuery}”。`
        : state === 'error'
          ? `搜索“${searchQuery}”暂未就绪。${error?.displayMessage ?? '请稍后重试。'}`
          : `搜索“${searchQuery}”已加载 ${count} 篇匹配笔记。`
    : null;
  const announcement = searchAnnouncement ?? (state === 'loading'
    ? '正在读取公开笔记。'
    : state === 'empty'
      ? '当前范围暂无公开笔记。'
      : state === 'error'
        ? `笔记暂未就绪。${error?.displayMessage ?? '请稍后重试。'}`
        : '公开笔记已加载。');
  return <>
    <div className="community-load-status" role="status" data-state={state}
      aria-live={active && (!searchQuery || announceSearch) ? 'polite' : 'off'} aria-atomic="true">
      <span className="sr-only">{announcement}</span>
    </div>
    <section
      className={`community-feed-feedback is-${state}${state === 'empty' ? ' community-empty' : ''}${state === 'error' ? ' community-unavailable' : ''}`}
      data-testid="community-feed-feedback"
      data-state={state}
      data-community-search-empty={searchQuery ? '' : undefined}
      data-community-search-query={searchQuery ?? undefined}
      hidden={!visible}
      aria-labelledby={visible ? titleId : undefined}
    >
      {active && visible && <MorphBlob kind={blobKind}
        label={state === 'error' ? '笔记服务未就绪' : state === 'empty' ? '暂无公开笔记' : '正在加载笔记'} />}
      {state === 'loading' && <>
        <h3 id={titleId}>正在读取公开笔记…</h3>
      </>}
      {state === 'empty' && <>
        <h3 id={titleId}>{searchQuery ? `“${searchQuery}”没有匹配笔记` : '还没有公开的笔记'}</h3>
        {searchQuery && onClearSearch && <button type="button" data-community-search-clear
          aria-label={`清除搜索“${searchQuery}”并聚焦搜索框`} onClick={onClearSearch}>清除搜索</button>}
      </>}
      {state === 'error' && <>
        <h3 id={titleId}>笔记暂未就绪</h3>
        {error && <p>{error.displayMessage}</p>}
        {stale && <p>下方保留上次读取的公开内容。</p>}
        <button type="button" onClick={onRetry}>重试连接</button>
        {error?.requestId && <small>请求编号：{error.requestId}</small>}
      </>}
    </section>
  </>;
}

export interface CommunityFeedbackMessage {
  message: string;
  actionLabel?: string;
  action?: () => void | Promise<void>;
  duration?: number;
}

export interface CommunitySnackbarItem extends CommunityFeedbackMessage {
  id: number;
}

interface CommunityFeedbackApi {
  show: (message: CommunityFeedbackMessage) => void;
  dismiss: () => void;
}

const EMPTY_FEEDBACK_API: CommunityFeedbackApi = Object.freeze({
  show: () => {},
  dismiss: () => {},
});

const CommunityFeedbackContext = createContext<CommunityFeedbackApi | null>(null);

export function feedbackDuration(item: Pick<CommunityFeedbackMessage, 'actionLabel' | 'duration'> | null): number {
  return item?.duration ?? (item?.actionLabel ? 8_000 : 5_000);
}

export interface FeedbackInteractionHolds {
  hover: boolean;
  focus: boolean;
  action: boolean;
}

export function feedbackInteractionHeld(holds: FeedbackInteractionHolds): boolean {
  return holds.hover || holds.focus || holds.action;
}

export function CommunitySnackbar({
  item,
  active,
  onDismiss,
}: {
  item: CommunitySnackbarItem | null;
  active: boolean;
  onDismiss: (id: number) => void;
}) {
  const open = active && item !== null;
  const snackbarRef = useRef<HTMLDivElement>(null);
  const timerRef = useRef<number | null>(null);
  const remainingRef = useRef(0);
  const startedAtRef = useRef(0);
  const itemIdRef = useRef<number | null>(null);
  const hoverHeldRef = useRef(false);
  const focusHeldRef = useRef(false);
  const actionHeldRef = useRef(false);
  const dismissRef = useRef(onDismiss);
  itemIdRef.current = item?.id ?? null;
  dismissRef.current = onDismiss;

  function clearTimer() {
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = null;
  }

  function interactionHeld() {
    return feedbackInteractionHeld({
      hover: hoverHeldRef.current,
      focus: focusHeldRef.current,
      action: actionHeldRef.current,
    });
  }

  function holdClock() {
    if (timerRef.current === null) return;
    clearTimer();
    remainingRef.current = Math.max(0, remainingRef.current - (Date.now() - startedAtRef.current));
  }

  function scheduleClock() {
    if (interactionHeld() || remainingRef.current <= 0 || !open) return;
    const id = itemIdRef.current;
    if (id === null) return;
    clearTimer();
    startedAtRef.current = Date.now();
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      remainingRef.current = 0;
      dismissRef.current(id);
    }, remainingRef.current);
  }

  function syncClock() {
    if (interactionHeld()) holdClock();
    else scheduleClock();
  }

  function setHoverHeld(next: boolean) {
    hoverHeldRef.current = next;
    syncClock();
  }

  function setFocusHeld(next: boolean) {
    focusHeldRef.current = next;
    syncClock();
  }

  useEffect(() => {
    clearTimer();
    remainingRef.current = item ? feedbackDuration(item) : 0;
    actionHeldRef.current = false;
    if (open) syncClock();
    return clearTimer;
  }, [item?.id, open]);

  useLayoutEffect(() => {
    const snackbar = snackbarRef.current;
    if (!open || !snackbar) return;
    const panel = snackbar.closest('.community-content');
    if (!panel) return;

    let appliedForm: HTMLElement | null = null;
    let scrolledForm: HTMLElement | null = null;
    let observedActions: HTMLElement | null = null;

    const resizeObserver = typeof ResizeObserver === 'undefined'
      ? null
      : new ResizeObserver(() => syncClearance(true));

    // The drawer scrolls inside the editor; the standalone page scrolls the document.
    const syncClearance = (allowScroll: boolean) => {
      const actions = panel?.getAttribute('data-community-view') !== 'private'
        ? null
        : panel.querySelector<HTMLElement>('.community-composer-actions');
      const form = actions?.closest<HTMLElement>('.community-cover-form') ?? null;
      if (appliedForm && appliedForm !== form) {
        appliedForm.style.removeProperty('--community-receipt-space');
        appliedForm = null;
        scrolledForm = null;
      }
      if (observedActions !== actions) {
        if (observedActions) resizeObserver?.unobserve(observedActions);
        observedActions = actions;
        if (actions) resizeObserver?.observe(actions);
      }
      if (!form || !actions) return;
      const notice = snackbar.getBoundingClientRect();
      const row = actions.getBoundingClientRect();
      const overlaps = row.bottom > notice.top && row.top < notice.bottom
        && row.right > notice.left && row.left < notice.right;
      if (!overlaps) return;
      form.style.setProperty(
        '--community-receipt-space',
        `calc(${Math.ceil(notice.height)}px + var(--community-snackbar-inset) + 8px)`,
      );
      appliedForm = form;
      if (allowScroll) {
        actions.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
        scrolledForm = form;
      }
    };

    resizeObserver?.observe(snackbar);
    syncClearance(true);
    const mutationObserver = typeof MutationObserver === 'undefined'
      ? null
      : new MutationObserver(() => {
        const currentForm = panel.getAttribute('data-community-view') === 'private'
          ? panel.querySelector<HTMLElement>('.community-composer-actions')?.closest<HTMLElement>('.community-cover-form') ?? null
          : null;
        syncClearance(currentForm !== null && currentForm !== scrolledForm);
      });
    mutationObserver?.observe(panel, { attributes: true, attributeFilter: ['data-community-view'], childList: true, subtree: true });
    const onScroll = () => syncClearance(false);
    panel.addEventListener?.('scroll', onScroll, { capture: true, passive: true });
    window.addEventListener?.('scroll', onScroll, { passive: true });
    return () => {
      resizeObserver?.disconnect();
      mutationObserver?.disconnect();
      panel.removeEventListener?.('scroll', onScroll, { capture: true });
      window.removeEventListener?.('scroll', onScroll);
      appliedForm?.style.removeProperty('--community-receipt-space');
    };
  }, [item?.id, open]);

  async function runAction() {
    if (!item) return;
    actionHeldRef.current = true;
    syncClock();
    try {
      await item.action?.();
    } catch {
      // The action owns any persistent feedback; do not invent a second result.
    } finally {
      actionHeldRef.current = false;
      dismissRef.current(item.id);
    }
  }

  return <div
    ref={snackbarRef}
    className={`community-snackbar${open ? ' is-open' : ''}`}
    data-testid="community-snackbar"
    data-state={open ? 'open' : 'closed'}
    data-has-action={item?.actionLabel ? 'true' : 'false'}
    role="status"
    aria-live="polite"
    aria-atomic="true"
    aria-hidden={!open}
    onPointerEnter={() => setHoverHeld(true)}
    onPointerLeave={() => setHoverHeld(false)}
    onMouseEnter={() => setHoverHeld(true)}
    onMouseLeave={() => setHoverHeld(false)}
    onMouseOver={() => setHoverHeld(true)}
    onMouseOut={event => {
      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setHoverHeld(false);
    }}
    onFocusCapture={() => setFocusHeld(true)}
    onBlurCapture={event => {
      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setFocusHeld(false);
    }}
  >
    <span>{item?.message ?? ''}</span>
    {item?.actionLabel && <button type="button" disabled={!open} onClick={() => { void runAction(); }}>{item.actionLabel}</button>}
  </div>;
}

export function CommunityFeedbackProvider({ active, children, footer }: { active: boolean; children: ReactNode; footer?: ReactNode }) {
  const [item, setItem] = useState<CommunitySnackbarItem | null>(null);
  const sequence = useRef(0);
  function show(message: CommunityFeedbackMessage) {
    if (!message.message.trim()) return;
    setItem({ ...message, id: ++sequence.current });
  }
  function dismiss(id?: number) {
    setItem(current => id === undefined || current?.id === id ? null : current);
  }
  return <CommunityFeedbackContext.Provider value={{ show, dismiss }}>
    {children}
    <CommunitySnackbar item={item} active={active} onDismiss={dismiss} />
    {footer}
  </CommunityFeedbackContext.Provider>;
}

export function useCommunityFeedback(): CommunityFeedbackApi {
  return useContext(CommunityFeedbackContext) ?? EMPTY_FEEDBACK_API;
}

type NoteRevisionReceipt = Readonly<{
  replayed: PostRevisionWriteReceipt['replayed'];
  post: Readonly<{
    current: Readonly<Pick<PostRevisionWriteReceipt['post']['current'], 'revision' | 'reviewState'>>;
  }>;
}>;

export function noteRevisionReceiptMessage(receipt: NoteRevisionReceipt): string {
  const prefix = receipt.replayed ? '已确认历史重放' : '修订回执已确认';
  const revision = `正文第 ${receipt.post.current.revision} 版`;
  const reviewState: string = receipt.post.current.reviewState;
  if (reviewState === 'not_submitted') return `${prefix} · 草稿已保存 · ${revision}，仅本人可见。`;
  if (reviewState === 'pending_review') return `${prefix} · 修订已送交审核 · ${revision}，审核通过后替换公开版。`;
  if (reviewState === 'rejected') return `${prefix} · ${revision}仍为已驳回，需继续修订。`;
  if (reviewState === 'approved') return `${prefix} · ${revision}审核已通过；公开版仍以服务端后续读取为准。`;
  return `${prefix} · ${revision}审核状态尚未明确（${reviewState}）；请以服务端后续读取为准。`;
}
