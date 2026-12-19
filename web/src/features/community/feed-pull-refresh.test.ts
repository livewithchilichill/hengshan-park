import { describe, expect, it } from 'vitest';
import {
  FEED_PULL_REFRESH_MAX_PX,
  FEED_PULL_REFRESH_REST_PX,
  FEED_PULL_REFRESH_SLOP_PX,
  FEED_PULL_REFRESH_THRESHOLD_PX,
  canBeginFeedPullRefresh,
  classifyFeedPullMove,
  feedPullRefreshCopy,
  phaseForDisplacement,
  resistedPullDisplacement,
  restDisplacementForPhase,
  shouldCommitFeedPullRefresh,
} from './feed-pull-refresh';

describe('feed pull-to-refresh', () => {
  it('starts only at the top of a settled feed', () => {
    expect(canBeginFeedPullRefresh(0, false)).toBe(true);
    expect(canBeginFeedPullRefresh(-1, false)).toBe(true);
    expect(canBeginFeedPullRefresh(1, false)).toBe(false);
    expect(canBeginFeedPullRefresh(0, true)).toBe(false);
    expect(canBeginFeedPullRefresh(Number.NaN, false)).toBe(false);
  });

  it('applies resistance, ignores upward movement, and caps displacement', () => {
    expect(resistedPullDisplacement(0)).toBe(0);
    expect(resistedPullDisplacement(-20)).toBe(0);
    expect(resistedPullDisplacement(Number.NaN)).toBe(0);
    expect(resistedPullDisplacement(FEED_PULL_REFRESH_THRESHOLD_PX / 0.42)).toBeGreaterThanOrEqual(FEED_PULL_REFRESH_THRESHOLD_PX);
    expect(resistedPullDisplacement(10_000)).toBe(FEED_PULL_REFRESH_MAX_PX);
  });

  it('arms only after the threshold and stays refreshing until the load settles', () => {
    expect(phaseForDisplacement(0, false)).toBe('idle');
    expect(phaseForDisplacement(12, false)).toBe('pulling');
    expect(phaseForDisplacement(FEED_PULL_REFRESH_THRESHOLD_PX, false)).toBe('armed');
    expect(phaseForDisplacement(12, true)).toBe('refreshing');
    expect(shouldCommitFeedPullRefresh('armed', false)).toBe(true);
    expect(shouldCommitFeedPullRefresh('pulling', false)).toBe(false);
    expect(shouldCommitFeedPullRefresh('armed', true)).toBe(false);
    expect(restDisplacementForPhase('refreshing')).toBe(FEED_PULL_REFRESH_REST_PX);
    expect(restDisplacementForPhase('idle', 40)).toBe(0);
    expect(restDisplacementForPhase('pulling', 24)).toBe(24);
  });

  it('cancels horizontal or upward moves after the slop, and keeps early movement pending', () => {
    expect(classifyFeedPullMove(0, 0)).toBe('pending');
    expect(classifyFeedPullMove(FEED_PULL_REFRESH_SLOP_PX, FEED_PULL_REFRESH_SLOP_PX)).toBe('pending');
    expect(classifyFeedPullMove(0, FEED_PULL_REFRESH_SLOP_PX + 1)).toBe('pull');
    expect(classifyFeedPullMove(20, 40)).toBe('pull');
    expect(classifyFeedPullMove(40, 10)).toBe('cancel');
    expect(classifyFeedPullMove(0, -12)).toBe('cancel');
    expect(classifyFeedPullMove(Number.NaN, 20)).toBe('cancel');
  });

  it('uses short Chinese status copy that matches the visible phases', () => {
    expect(feedPullRefreshCopy('idle')).toBe('下拉刷新');
    expect(feedPullRefreshCopy('pulling')).toBe('下拉刷新');
    expect(feedPullRefreshCopy('armed')).toBe('松开即可刷新');
    expect(feedPullRefreshCopy('refreshing')).toBe('正在刷新…');
  });
});
