export const FEED_PULL_REFRESH_THRESHOLD_PX = 56;
export const FEED_PULL_REFRESH_REST_PX = 44;
export const FEED_PULL_REFRESH_SLOP_PX = 8;
export const FEED_PULL_REFRESH_RESISTANCE = 0.42;
export const FEED_PULL_REFRESH_MAX_PX = 88;

export type FeedPullRefreshPhase = 'idle' | 'pulling' | 'armed' | 'refreshing';

export function canBeginFeedPullRefresh(scrollTop: number, refreshing: boolean): boolean {
  return !refreshing && Number.isFinite(scrollTop) && scrollTop <= 0;
}

export function resistedPullDisplacement(deltaY: number): number {
  if (!Number.isFinite(deltaY) || deltaY <= 0) return 0;
  return Math.min(FEED_PULL_REFRESH_MAX_PX, deltaY * FEED_PULL_REFRESH_RESISTANCE);
}

export function phaseForDisplacement(displacement: number, refreshing: boolean): FeedPullRefreshPhase {
  if (refreshing) return 'refreshing';
  if (displacement >= FEED_PULL_REFRESH_THRESHOLD_PX) return 'armed';
  if (displacement > 0) return 'pulling';
  return 'idle';
}

export type FeedPullMoveKind = 'pending' | 'pull' | 'cancel';

export function classifyFeedPullMove(deltaX: number, deltaY: number): FeedPullMoveKind {
  if (!Number.isFinite(deltaX) || !Number.isFinite(deltaY)) return 'cancel';
  const adx = Math.abs(deltaX);
  const ady = Math.abs(deltaY);
  if (adx <= FEED_PULL_REFRESH_SLOP_PX && ady <= FEED_PULL_REFRESH_SLOP_PX) return 'pending';
  if (ady >= adx && deltaY > 0) return 'pull';
  return 'cancel';
}

export function shouldCommitFeedPullRefresh(phase: FeedPullRefreshPhase, refreshing: boolean): boolean {
  return phase === 'armed' && !refreshing;
}

export function restDisplacementForPhase(phase: FeedPullRefreshPhase, liveDisplacement = 0): number {
  if (phase === 'refreshing') return FEED_PULL_REFRESH_REST_PX;
  if (phase === 'idle') return 0;
  return liveDisplacement;
}

export function feedPullRefreshCopy(phase: FeedPullRefreshPhase): string {
  if (phase === 'refreshing') return '正在刷新…';
  if (phase === 'armed') return '松开即可刷新';
  return '下拉刷新';
}
