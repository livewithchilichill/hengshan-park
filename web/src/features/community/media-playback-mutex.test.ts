import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  acquireMediaPlayback, activeMediaPlaybackOwner, releaseAllMediaPlaybacks, releaseMediaPlayback,
} from './media-playback-mutex';

beforeEach(() => {
  releaseAllMediaPlaybacks();
});

describe('S5 global single-active-player media playback mutex', () => {
  it('steals from the previous owner on acquire and stops it exactly once', () => {
    const stopA = vi.fn(() => releaseMediaPlayback('live-photo:a'));
    const stopB = vi.fn(() => releaseMediaPlayback('external-video:b'));

    const releaseA = acquireMediaPlayback('live-photo:a', stopA);
    expect(activeMediaPlaybackOwner()).toBe('live-photo:a');

    acquireMediaPlayback('external-video:b', stopB);
    expect(stopA).toHaveBeenCalledTimes(1);
    expect(activeMediaPlaybackOwner()).toBe('external-video:b');

    // B's own stop is not invoked by the steal; A releasing afterwards is a no-op.
    stopB();
    releaseA();
    expect(stopB).toHaveBeenCalledTimes(1);
    expect(activeMediaPlaybackOwner()).toBeNull();
  });

  it('re-acquiring by the same owner refreshes the stop callback without stealing', () => {
    const stopA1 = vi.fn();
    const stopA2 = vi.fn();
    const release = acquireMediaPlayback('live-photo:a', stopA1);
    acquireMediaPlayback('live-photo:a', stopA2);
    expect(stopA1).not.toHaveBeenCalled();
    expect(activeMediaPlaybackOwner()).toBe('live-photo:a');
    release();
    expect(activeMediaPlaybackOwner()).toBeNull();
    release();
    expect(stopA2).not.toHaveBeenCalled();
  });

  it('releaseMediaPlayback only releases the active owner it belongs to', () => {
    acquireMediaPlayback('live-photo:a', () => releaseMediaPlayback('live-photo:a'));
    releaseMediaPlayback('external-video:b');
    expect(activeMediaPlaybackOwner()).toBe('live-photo:a');
    releaseMediaPlayback('live-photo:a');
    expect(activeMediaPlaybackOwner()).toBeNull();
  });

  it('releaseAllMediaPlaybacks stops the dock-collapse owner exactly once', () => {
    const stop = vi.fn(() => releaseMediaPlayback('external-video:iframe-1'));
    acquireMediaPlayback('external-video:iframe-1', stop);
    releaseAllMediaPlaybacks();
    expect(stop).toHaveBeenCalledTimes(1);
    expect(activeMediaPlaybackOwner()).toBeNull();
    releaseAllMediaPlaybacks();
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it('a stop callback that synchronously releases leaves the mutex free for the next acquire', () => {
    const stop = vi.fn(() => releaseMediaPlayback('live-photo:a'));
    acquireMediaPlayback('live-photo:a', stop);
    acquireMediaPlayback('live-photo:b', () => releaseMediaPlayback('live-photo:b'));
    expect(stop).toHaveBeenCalledTimes(1);
    expect(activeMediaPlaybackOwner()).toBe('live-photo:b');
  });
});
