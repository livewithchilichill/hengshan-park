import { useEffect, useRef, useState } from 'react';
import type { PublicAttachment } from '@lwcc/contracts';
import { parseExternalVideoUrl } from '@lwcc/contracts/motion-v2';
import { externalVideoCoverUrl, externalVideoHref } from './client';
import { acquireMediaPlayback } from './media-playback-mutex';

export type ExternalVideoAttachment = Extract<PublicAttachment, { kind: 'external_video' }>;

export interface ExternalVideoEmbedProps {
  readonly attachment: ExternalVideoAttachment;
}

const PROVIDER_LABELS = { youtube: 'YouTube', bilibili: '哔哩哔哩' } as const;

function resolveEmbedUrl(attachment: ExternalVideoAttachment): string | null {
  // §6.1: the frozen parseExternalVideoUrl is the single source of the canonical
  // embedUrl; it runs on the canonical same-page URL, never on user input.
  return parseExternalVideoUrl(externalVideoHref(attachment))?.embedUrl ?? null;
}

// S5 §9.1 external video click-to-embed: the facade performs zero third-party
// network requests (poster is served first-party by /api/community/external-video/cover,
// no preconnect, no player script) and mounts the privacy-enhanced sandboxed iframe
// only on an explicit user click, one active player at a time through the global
// media playback mutex.
export function ExternalVideoEmbed({ attachment }: ExternalVideoEmbedProps) {
  const embedUrl = resolveEmbedUrl(attachment);
  const coverUrl = externalVideoCoverUrl(attachment);
  const releaseRef = useRef<(() => void) | null>(null);
  const [mounted, setMounted] = useState(false);
  const [coverFailed, setCoverFailed] = useState(false);

  // The mutex claim starts synchronously in the explicit click handler (stealing
  // from the previous owner inside the same event batch) and the effect below
  // re-asserts it after every mounted-state commit, so exactly one player is
  // ever active and unmount/dock-collapse releases always run.
  function claimPlayback(): void {
    releaseRef.current = acquireMediaPlayback(`external-video:${attachment.id}`, () => {
      releaseRef.current = null;
      // Mutex steal or dock collapse unmounts the active iframe and returns to
      // the zero-network facade.
      setMounted(false);
    });
  }

  useEffect(() => {
    if (mounted) claimPlayback();
    return () => {
      releaseRef.current?.();
      releaseRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mounted, attachment.id]);

  function mountPlayer(): void {
    claimPlayback();
    setMounted(true);
  }

  const provider = PROVIDER_LABELS[attachment.provider];
  const originalLink = <a href={externalVideoHref(attachment)} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer">
    在 {provider} 打开<span className="sr-only">（新窗口）</span>
  </a>;
  if (embedUrl === null) {
    return (
      <div className="community-external">
        {attachment.title && <p>{attachment.title}</p>}
        {originalLink}
      </div>
    );
  }

  if (mounted) {
    return (
      <figure className="community-external-embed">
        <iframe
          data-testid="external-video-iframe"
          src={embedUrl}
          title={attachment.title || `${provider} 视频`}
          sandbox="allow-scripts allow-same-origin allow-presentation"
          referrerPolicy="strict-origin-when-cross-origin"
          allow="autoplay; encrypted-media; picture-in-picture; fullscreen"
          loading="lazy"
        />
        <figcaption className="community-external-meta">{originalLink}</figcaption>
      </figure>
    );
  }

  return (
    <div className="community-external">
      <div className="community-external-stage">
        {!coverFailed && (
          <img
            className="community-external-poster"
            src={coverUrl}
            alt=""
            loading="lazy"
            decoding="async"
            onError={() => setCoverFailed(true)}
          />
        )}
        {attachment.title && <p className="community-external-title">{attachment.title}</p>}
        <button
          type="button"
          className="community-external-play"
          data-testid="external-video-play-btn"
          aria-label={`站内播放 ${provider} 视频：${attachment.title || attachment.videoId}`}
          onClick={mountPlayer}
        >
          <span className="community-external-play-mark" aria-hidden="true">▶</span>
          <span className="sr-only">站内播放</span>
        </button>
        <div className="community-external-bottom">
          <small className="community-external-notice">播放时连接 {provider}。</small>
          {originalLink}
        </div>
      </div>
    </div>
  );
}
