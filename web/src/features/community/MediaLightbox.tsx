import { useEffect, useRef, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent } from 'react';
import { resolveMediaSource } from '../../lib/api-base';
import { DOCK_ESCAPE_PRIORITY, useDockEscapeLayer } from './dock-escape';
import { isComposingKey } from './focus';

export interface MediaLightboxItem {
  readonly id: string;
  readonly url: string;
  readonly fallbackUrl?: string;
  readonly alt: string;
  readonly width: number;
  readonly height: number;
  readonly dominantColor?: string | null;
}

export interface MediaLightboxProps {
  readonly items: readonly MediaLightboxItem[];
  readonly initialIndex: number;
  readonly onClose: () => void;
  readonly returnFocusTo?: HTMLElement | null;
}

export default function MediaLightbox({
  items,
  initialIndex,
  onClose,
  returnFocusTo,
}: MediaLightboxProps) {
  const safeInitial = Math.max(0, Math.min(items.length - 1, initialIndex));
  const [index, setIndex] = useState(safeInitial);
  const [fallbackIds, setFallbackIds] = useState<ReadonlySet<string>>(() => new Set());
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const returnFocusRef = useRef(returnFocusTo);
  returnFocusRef.current = returnFocusTo;

  useEffect(() => {
    setIndex(Math.max(0, Math.min(items.length - 1, initialIndex)));
  }, [initialIndex, items.length]);

  useDockEscapeLayer(true, DOCK_ESCAPE_PRIORITY.confirmation, onClose);

  useEffect(() => {
    const target = closeButtonRef.current ?? dialogRef.current;
    target?.focus({ preventScroll: true });
    return () => {
      const trigger = returnFocusRef.current;
      if (trigger && trigger.isConnected) {
        trigger.focus({ preventScroll: true });
      }
    };
  }, []);

  if (items.length === 0) return null;
  const current = items[index] ?? items[0];
  const canPrev = index > 0;
  const canNext = index + 1 < items.length;
  const displayUrl = fallbackIds.has(current.id) && current.fallbackUrl
    ? current.fallbackUrl
    : current.url;
  const displaySource = resolveMediaSource(displayUrl);

  function goPrev(): void {
    setIndex(value => (value > 0 ? value - 1 : value));
  }

  function goNext(): void {
    setIndex(value => (value + 1 < items.length ? value + 1 : value));
  }

  function handleKeyDown(event: ReactKeyboardEvent<HTMLDivElement>): void {
    if (event.defaultPrevented || isComposingKey(event.nativeEvent)) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      onClose();
      return;
    }
    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      event.stopPropagation();
      goPrev();
      return;
    }
    if (event.key === 'ArrowRight') {
      event.preventDefault();
      event.stopPropagation();
      goNext();
    }
  }

  const aspectRatio = current.width > 0 && current.height > 0
    ? `${current.width} / ${current.height}`
    : undefined;

  return (
    <div
      ref={dialogRef}
      className="community-lightbox-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="图片大图预览"
      tabIndex={-1}
      onKeyDown={handleKeyDown}
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          onClose();
        }
      }}
    >
      <div className="community-lightbox-panel">
        <header className="community-lightbox-header">
          <span className="community-lightbox-counter" aria-live="polite">
            {index + 1} / {items.length}
          </span>
          <button
            ref={closeButtonRef}
            type="button"
            className="community-lightbox-close"
            aria-label="关闭大图预览"
            onClick={onClose}
          >
            关闭
          </button>
        </header>

        <div className="community-lightbox-stage">
          {items.length > 1 && (
            <button
              type="button"
              className="community-lightbox-nav is-prev"
              aria-label="上一张图片"
              disabled={!canPrev}
              onClick={goPrev}
            >
              上一张
            </button>
          )}

          <figure
            className="community-lightbox-figure"
            style={{
              ...(aspectRatio ? { aspectRatio } : {}),
              backgroundColor: current.dominantColor ?? '#1a2332',
            }}
          >
            <img
              src={displaySource.url}
              crossOrigin={displaySource.crossOrigin}
              alt={current.alt}
              width={current.width > 0 ? current.width : undefined}
              height={current.height > 0 ? current.height : undefined}
              decoding="async"
              referrerPolicy="no-referrer"
              onError={() => {
                if (current.fallbackUrl && !fallbackIds.has(current.id)) {
                  setFallbackIds(prev => new Set(prev).add(current.id));
                }
              }}
            />
          </figure>

          {items.length > 1 && (
            <button
              type="button"
              className="community-lightbox-nav is-next"
              aria-label="下一张图片"
              disabled={!canNext}
              onClick={goNext}
            >
              下一张
            </button>
          )}
        </div>

        {current.alt && (
          <p className="community-lightbox-caption">{current.alt}</p>
        )}
      </div>
    </div>
  );
}
