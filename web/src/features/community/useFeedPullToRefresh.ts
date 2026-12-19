import { useEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';
import {
  canBeginFeedPullRefresh,
  classifyFeedPullMove,
  feedPullRefreshCopy,
  phaseForDisplacement,
  resistedPullDisplacement,
  restDisplacementForPhase,
  shouldCommitFeedPullRefresh,
  type FeedPullRefreshPhase,
} from './feed-pull-refresh';

export interface FeedPullRefreshView {
  phase: FeedPullRefreshPhase;
  displacement: number;
  label: string;
}

interface FeedPullRefreshOptions {
  enabled: boolean;
  refreshing: boolean;
  onRefresh: () => void;
}

interface PullGesture {
  pointerId: number;
  startX: number;
  startY: number;
  recognized: boolean;
}

export function useFeedPullToRefresh(
  viewportRef: RefObject<HTMLElement | null>,
  { enabled, refreshing, onRefresh }: FeedPullRefreshOptions,
): FeedPullRefreshView {
  const [phase, setPhase] = useState<FeedPullRefreshPhase>(refreshing && enabled ? 'refreshing' : 'idle');
  const [displacement, setDisplacement] = useState(refreshing && enabled ? restDisplacementForPhase('refreshing') : 0);
  const phaseRef = useRef(phase);
  const displacementRef = useRef(displacement);
  const enabledRef = useRef(enabled);
  const refreshingRef = useRef(refreshing);
  const onRefreshRef = useRef(onRefresh);
  const gestureRef = useRef<PullGesture | null>(null);
  const frameRef = useRef<number | null>(null);
  phaseRef.current = phase;
  displacementRef.current = displacement;
  enabledRef.current = enabled;
  refreshingRef.current = refreshing;
  onRefreshRef.current = onRefresh;

  useEffect(() => {
    if (!enabled) {
      gestureRef.current = null;
      setPhase('idle');
      setDisplacement(0);
      return;
    }
    if (refreshing) {
      setPhase('refreshing');
      setDisplacement(restDisplacementForPhase('refreshing'));
      return;
    }
    if (phaseRef.current === 'refreshing') {
      setPhase('idle');
      setDisplacement(0);
    }
  }, [enabled, refreshing]);

  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport || !enabled) return;

    const publish = (nextPhase: FeedPullRefreshPhase, nextDisplacement: number) => {
      if (phaseRef.current === nextPhase && displacementRef.current === nextDisplacement) return;
      const commit = () => {
        frameRef.current = null;
        setPhase(nextPhase);
        setDisplacement(nextDisplacement);
      };
      if (frameRef.current !== null) window.cancelAnimationFrame(frameRef.current);
      if (nextPhase === 'refreshing' || nextPhase === 'idle') commit();
      else frameRef.current = window.requestAnimationFrame(commit);
    };

    const clearGesture = (pointerId?: number) => {
      const gesture = gestureRef.current;
      if (!gesture || (pointerId !== undefined && gesture.pointerId !== pointerId)) return;
      if (gesture.recognized) {
        try { viewport.releasePointerCapture(gesture.pointerId); } catch { /* already released */ }
      }
      gestureRef.current = null;
    };

    const endGesture = (event: PointerEvent) => {
      const gesture = gestureRef.current;
      if (!gesture || gesture.pointerId !== event.pointerId) return;
      const nextPhase = phaseRef.current;
      const shouldRefresh = shouldCommitFeedPullRefresh(nextPhase, refreshingRef.current);
      clearGesture(event.pointerId);
      if (shouldRefresh) {
        publish('refreshing', restDisplacementForPhase('refreshing'));
        onRefreshRef.current();
        return;
      }
      if (!refreshingRef.current) publish('idle', 0);
    };

    const onPointerDown = (event: PointerEvent) => {
      if (!enabledRef.current || event.isPrimary === false || event.button !== 0) return;
      if (!canBeginFeedPullRefresh(viewport.scrollTop, refreshingRef.current)) return;
      gestureRef.current = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        recognized: false,
      };
    };

    const onPointerMove = (event: PointerEvent) => {
      const gesture = gestureRef.current;
      if (!gesture || gesture.pointerId !== event.pointerId) return;
      if (!enabledRef.current || refreshingRef.current) {
        clearGesture(event.pointerId);
        if (!refreshingRef.current) publish('idle', 0);
        return;
      }
      const deltaX = event.clientX - gesture.startX;
      const deltaY = event.clientY - gesture.startY;
      const kind = classifyFeedPullMove(deltaX, deltaY);
      if (kind === 'pending') return;
      if (kind === 'cancel' || (!gesture.recognized && viewport.scrollTop > 0)) {
        clearGesture(event.pointerId);
        publish('idle', 0);
        return;
      }
      if (!gesture.recognized) {
        gesture.recognized = true;
        try { viewport.setPointerCapture(event.pointerId); } catch { /* capture is optional */ }
      }
      if (event.cancelable) event.preventDefault();
      const nextDisplacement = resistedPullDisplacement(deltaY);
      publish(phaseForDisplacement(nextDisplacement, false), nextDisplacement);
    };

    const onPointerUp = (event: PointerEvent) => endGesture(event);
    const onPointerCancel = (event: PointerEvent) => {
      const gesture = gestureRef.current;
      if (!gesture || gesture.pointerId !== event.pointerId) return;
      clearGesture(event.pointerId);
      if (!refreshingRef.current) publish('idle', 0);
    };

    viewport.addEventListener('pointerdown', onPointerDown);
    viewport.addEventListener('pointermove', onPointerMove, { passive: false });
    viewport.addEventListener('pointerup', onPointerUp);
    viewport.addEventListener('pointercancel', onPointerCancel);
    return () => {
      if (frameRef.current !== null) window.cancelAnimationFrame(frameRef.current);
      viewport.removeEventListener('pointerdown', onPointerDown);
      viewport.removeEventListener('pointermove', onPointerMove);
      viewport.removeEventListener('pointerup', onPointerUp);
      viewport.removeEventListener('pointercancel', onPointerCancel);
    };
  }, [enabled, viewportRef]);

  const visiblePhase = enabled ? phase : 'idle';
  const visibleDisplacement = enabled ? displacement : 0;
  return {
    phase: visiblePhase,
    displacement: visibleDisplacement,
    label: feedPullRefreshCopy(visiblePhase),
  };
}
