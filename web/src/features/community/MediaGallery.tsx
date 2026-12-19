import { Suspense, lazy, useState } from 'react';
import type { PublicAttachment } from '@lwcc/contracts';
import type { MediaAssetView } from '@lwcc/contracts/media-v2';
import { resolveMediaSource } from '../../lib/api-base';
import type { MediaLightboxItem } from './MediaLightbox';

const LazyMediaLightbox = lazy(() => import('./MediaLightbox'));

export interface MediaGalleryItem {
  readonly id: string;
  readonly previewUrl: string;
  readonly lightboxUrl: string;
  readonly alt: string;
  readonly width: number;
  readonly height: number;
  readonly dominantColor?: string | null;
}

function toLightboxVariantUrl(cardUrl: string): string {
  const match = /^((?:https?:\/\/[^/?#]+)?\/api\/community\/media\/assets\/[^/?#]+)\/(?:thumb|card)(\?[^#]*)?(?:#.*)?$/.exec(cardUrl);
  if (match) return `${match[1]}/lightbox${match[2] ?? ''}`;
  const cdnMatch = /^(https:\/\/[^/?#]+\/assets\/[^/?#]+)\/(?:thumb|card)(\?[^#]*)?(?:#.*)?$/.exec(cardUrl);
  if (cdnMatch) return `${cdnMatch[1]}/lightbox${cdnMatch[2] ?? ''}`;
  return cardUrl;
}

export function galleryItemsFromPublicAttachments(
  attachments: readonly PublicAttachment[],
): MediaGalleryItem[] {
  return attachments
    .filter((item): item is Extract<PublicAttachment, { kind: 'image' }> => item.kind === 'image')
    .map(item => ({
      id: item.id,
      previewUrl: item.previewUrl,
      lightboxUrl: toLightboxVariantUrl(item.previewUrl),
      alt: item.alt,
      width: item.width,
      height: item.height,
      dominantColor: null,
    }));
}

export function galleryItemsFromAssetViews(
  assets: readonly MediaAssetView[],
): MediaGalleryItem[] {
  return assets.map(asset => {
    const isPublic = asset.state === 'frozen_public';
    const cardUrl = isPublic
      ? (asset.variants.find(v => v.name === 'card')?.url
        ?? asset.variants.find(v => v.name === 'thumb')?.url
        ?? asset.previewUrl
        ?? '')
      : (asset.previewUrl
        ?? asset.variants.find(v => v.name === 'card')?.url
        ?? asset.variants.find(v => v.name === 'thumb')?.url
        ?? '');
    const lightboxUrl = isPublic
      ? (asset.variants.find(v => v.name === 'lightbox')?.url
        ?? asset.previewUrl
        ?? cardUrl)
      : (asset.previewUrl ?? cardUrl);
    return {
      id: asset.assetId,
      previewUrl: cardUrl,
      lightboxUrl,
      alt: asset.alt,
      width: asset.width ?? 1,
      height: asset.height ?? 1,
      dominantColor: asset.dominantColor,
    };
  });
}

export interface MediaGalleryProps {
  readonly items: readonly MediaGalleryItem[];
  readonly mode?: 'compact' | 'gallery';
  readonly label?: string;
}

export function MediaGallery({
  items,
  mode = 'gallery',
    label = '笔记图片相册',
}: MediaGalleryProps) {
  const [failedUrls, setFailedUrls] = useState<ReadonlySet<string>>(() => new Set());
  const [lightboxState, setLightboxState] = useState<{
    index: number;
    trigger: HTMLElement | null;
  } | null>(null);

  if (items.length === 0) return null;

  const isCompact = mode === 'compact';
  const visibleItems = isCompact ? items.slice(0, 4) : items;
  const overflowCount = isCompact && items.length > 4 ? items.length - 4 : 0;

  const lightboxItems: MediaLightboxItem[] = items.map(item => ({
    id: item.id,
    url: item.lightboxUrl,
    fallbackUrl: item.previewUrl,
    alt: item.alt,
    width: item.width,
    height: item.height,
    dominantColor: item.dominantColor,
  }));

  function markFailed(url: string): void {
    setFailedUrls(prev => new Set(prev).add(url));
  }

  function clearFailed(url: string): void {
    setFailedUrls(prev => {
      if (!prev.has(url)) return prev;
      const next = new Set(prev);
      next.delete(url);
      return next;
    });
  }

  return (
    <>
      <div
        className={`community-media-gallery is-${mode} is-count-${Math.min(visibleItems.length, 4)}`}
        aria-label={label}
      >
        {visibleItems.map((item, index) => {
          const failed = !item.previewUrl || failedUrls.has(item.previewUrl);
          const previewSource = resolveMediaSource(item.previewUrl);
          const hasDimensions = item.width > 0 && item.height > 0;
          const aspectStyle = {
            ...(hasDimensions ? { aspectRatio: `${item.width} / ${item.height}` } : {}),
            backgroundColor: item.dominantColor ?? '#e1e4d5',
          };
          const showOverflowBadge = overflowCount > 0 && index === visibleItems.length - 1;

          const mediaContent = failed ? (
            <div
              className="community-media-placeholder"
              role="img"
              aria-label={item.alt || '媒体预览暂时不可用'}
              style={aspectStyle}
            >
              媒体预览暂时不可用
            </div>
          ) : (
            <img
              src={previewSource.url}
              crossOrigin={previewSource.crossOrigin}
              alt={item.alt}
              width={hasDimensions ? item.width : undefined}
              height={hasDimensions ? item.height : undefined}
              loading="lazy"
              decoding="async"
              referrerPolicy="no-referrer"
              onError={() => markFailed(item.previewUrl)}
            />
          );

          if (isCompact) {
            return (
              <figure key={item.id} className="community-media community-media-cell" style={aspectStyle}>
                {mediaContent}
                {showOverflowBadge && (
                  <span className="community-media-badge" aria-label={`共 ${items.length} 张图片`}>
                    +{overflowCount}
                  </span>
                )}
                {failed && item.previewUrl && (
                  <button
                    className="community-media-retry"
                    type="button"
                    onClick={() => clearFailed(item.previewUrl)}
                  >
                    重试预览
                  </button>
                )}
              </figure>
            );
          }

          return (
            <figure key={item.id} className="community-media community-media-cell">
              {failed ? (
                <>
                  {mediaContent}
                  {item.previewUrl && (
                    <button
                      className="community-media-retry"
                      type="button"
                      onClick={() => clearFailed(item.previewUrl)}
                    >
                      重试预览
                    </button>
                  )}
                </>
              ) : (
                <button
                  type="button"
                  className="community-media-trigger"
                  style={aspectStyle}
                  aria-label={`查看大图（第 ${index + 1} / ${items.length} 张）${item.alt ? `：${item.alt}` : ''}`}
                  onClick={(event) => {
                    setLightboxState({
                      index,
                      trigger: event.currentTarget,
                    });
                  }}
                >
                  {mediaContent}
                </button>
              )}
            </figure>
          );
        })}
      </div>

      {lightboxState !== null && (
        <Suspense fallback={<div className="community-lightbox-loading" role="status">正在加载大图预览…</div>}>
          <LazyMediaLightbox
            items={lightboxItems}
            initialIndex={lightboxState.index}
            returnFocusTo={lightboxState.trigger}
            onClose={() => setLightboxState(null)}
          />
        </Suspense>
      )}
    </>
  );
}
