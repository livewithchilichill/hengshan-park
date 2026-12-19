import { useEffect, useRef, useState } from 'react';
import type { PublicAttachment } from '@lwcc/contracts';
import { resolveMediaSource } from '../../lib/api-base';
import { acquireMediaPlayback } from './media-playback-mutex';

export type MotionAttachment = Extract<PublicAttachment, { kind: 'motion' }>;

export interface LivePhotoCardProps {
  readonly attachment: MotionAttachment;
}

const LONG_PRESS_MS = 500;

function prefersReducedMotion(): boolean {
  try {
    return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}

// S5 §9.1 Live Photo card: a zero-motion poster with a LIVE badge; inline muted
// playback starts on hover/focus, long-press or explicit LIVE click, one player
// at a time through the global media playback mutex. Under
// `prefers-reduced-motion: reduce` hover never auto-plays (explicit click only).
export function LivePhotoCard({ attachment }: LivePhotoCardProps) {
  const { posterUrl, playbackUrl, width, height, durationMs } = attachment;
  const posterSource = resolveMediaSource(posterUrl);
  const playbackSource = resolveMediaSource(playbackUrl);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const releaseRef = useRef<(() => void) | null>(null);
  const longPressTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const reducedMotionRef = useRef<boolean | null>(null);
  const [hoverPlaying, setHoverPlaying] = useState(false);
  const [explicitPlaying, setExplicitPlaying] = useState(false);
  const playing = hoverPlaying || explicitPlaying;
  const owner = `live-photo:${attachment.id}`;

  // The mutex claim starts synchronously in the play-intent handlers (stealing
  // from the previous owner inside the same event batch) and the effect below
  // re-asserts it after every playing-state commit, so exactly one player is
  // ever active and unmount/dock-collapse releases always run.
  function claimPlayback(): void {
    releaseRef.current = acquireMediaPlayback(owner, () => {
      releaseRef.current = null;
      setHoverPlaying(false);
      setExplicitPlaying(false);
      const media = videoRef.current;
      if (media && typeof media.pause === 'function') media.pause();
    });
  }

  useEffect(() => {
    if (playing) claimPlayback();
    return () => {
      releaseRef.current?.();
      releaseRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing, owner]);

  useEffect(() => () => {
    if (longPressTimer.current !== null) clearTimeout(longPressTimer.current);
  }, []);

  if (width <= 0 || height <= 0) return null;

  function toggleExplicit(): void {
    if (explicitPlaying) {
      const release = releaseRef.current;
      releaseRef.current = null;
      release?.();
      setExplicitPlaying(false);
      setHoverPlaying(false);
      return;
    }
    claimPlayback();
    setExplicitPlaying(true);
  }

  function startHover(): void {
    claimPlayback();
    setHoverPlaying(true);
  }

  function stopHover(): void {
    setHoverPlaying(false);
  }

  function beginLongPress(): void {
    if (longPressTimer.current !== null) clearTimeout(longPressTimer.current);
    longPressTimer.current = setTimeout(() => {
      longPressTimer.current = null;
      setExplicitPlaying(true);
    }, LONG_PRESS_MS);
  }

  function cancelLongPress(): void {
    if (longPressTimer.current !== null) {
      clearTimeout(longPressTimer.current);
      longPressTimer.current = null;
    }
  }

  function hoverAllowed(): boolean {
    if (reducedMotionRef.current === null) reducedMotionRef.current = prefersReducedMotion();
    return !reducedMotionRef.current;
  }

  return (
    <figure
      className="community-live-photo"
      data-live-photo-playing={playing || undefined}
      style={{ aspectRatio: `${width} / ${height}` }}
      onMouseEnter={() => { if (hoverAllowed()) startHover(); }}
      onMouseLeave={stopHover}
      onTouchStart={beginLongPress}
      onTouchEnd={() => { cancelLongPress(); if (explicitPlaying) setExplicitPlaying(false); }}
      onTouchMove={cancelLongPress}
      onTouchCancel={cancelLongPress}
      onContextMenu={(event) => {
        if (longPressTimer.current !== null || explicitPlaying) event.preventDefault();
      }}
    >
      {playing ? (
        <video
          ref={videoRef}
          data-testid="live-photo-video"
          src={playbackSource.url}
          poster={posterSource.url}
          crossOrigin={playbackSource.crossOrigin}
          muted
          autoPlay
          playsInline
          loop
          preload="none"
          width={width}
          height={height}
          aria-label="动态照片"
        />
      ) : (
        <img
          src={posterSource.url}
          crossOrigin={posterSource.crossOrigin}
          alt="动态照片封面"
          width={width}
          height={height}
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
        />
      )}
      <button
        type="button"
        className="community-live-photo-badge"
        data-testid="live-photo-badge"
        aria-pressed={explicitPlaying}
        aria-label={explicitPlaying
          ? `停止播放动态照片（${(durationMs / 1000).toFixed(1)} 秒）`
          : `播放动态照片（${(durationMs / 1000).toFixed(1)} 秒）`}
        onFocus={() => { if (hoverAllowed()) startHover(); }}
        onBlur={stopHover}
        onClick={toggleExplicit}
      >
        LIVE
      </button>
      <figcaption className="community-live-photo-meta">
        实况 · {(durationMs / 1000).toFixed(1)} 秒
      </figcaption>
    </figure>
  );
}
