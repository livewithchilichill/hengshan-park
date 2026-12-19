import { useEffect, useMemo, useState, type ReactNode, type RefObject } from 'react';
import { ChevronLeft, ChevronRight, RefreshCw } from 'lucide-react';
import type { PostDetail as PostDetailData } from '@lwcc/contracts/comments-v2';
import type { PublicAttachment } from '@lwcc/contracts';
import type { CommunityError } from './client';
import { PostAttachments, TextCover } from './Feed';
import { PostShare } from './PostShare';
import { formatShanghaiDateTime } from '../../lib/shanghai-time';
import { useOptionalAuth } from '../../components/AuthContext';
import { MorphBlob } from './NoteFeedback';
import { LivePhotoCard } from './LivePhotoCard';
import { ExternalVideoEmbed } from './ExternalVideoEmbed';
import { isComposingKey } from './focus';

export type DetailReadStatus = 'idle' | 'loading' | 'ready' | 'error';

interface PostDetailProps {
  detail?: PostDetailData | null;
  status: DetailReadStatus;
  error?: CommunityError;
  stale?: boolean;
  active?: boolean;
  surface?: 'drawer' | 'standalone';
  scopeCrumb?: string | null;
  headingRef: RefObject<HTMLHeadingElement | null>;
  onBack: () => void;
  onRefresh: () => void;
  children?: ReactNode;
  reportSlot?: ReactNode;
  performanceLabel?: string;
}

function displayTime(value: string): string {
  return formatShanghaiDateTime(value);
}

function authorMonogram(name: string): string {
  return Array.from(name)[0] ?? '笔';
}

function MediaStageSlide({
  attachment,
  active,
}: {
  attachment: PublicAttachment;
  active: boolean;
}) {
  if (!active) return null;
  if (attachment.kind === 'image') {
    return (
      <button
        type="button"
        className="xhs-media-photo-btn"
        onClick={() => {
          const dialog = document.getElementById('xhs-lightbox') as HTMLDialogElement | null;
          const img = document.getElementById('xhs-lightbox-img') as HTMLImageElement | null;
          if (!dialog || !img) return;
          img.src = attachment.previewUrl;
          img.alt = attachment.alt || '笔记媒体';
          dialog.showModal();
        }}
      >
        <img className="xhs-media-photo" src={attachment.previewUrl} alt={attachment.alt || '笔记媒体'} />
      </button>
    );
  }
  if (attachment.kind === 'motion') {
    return <div className="xhs-media-slide-card"><LivePhotoCard attachment={attachment} /></div>;
  }
  if (attachment.kind === 'external_video') {
    return <div className="xhs-media-slide-card"><ExternalVideoEmbed attachment={attachment} /></div>;
  }
  return null;
}

function DetailMediaStage({
  attachments,
  cover,
  coverTitle,
  body,
}: {
  attachments: readonly PublicAttachment[];
  cover: PostDetailData['post']['cover'];
  coverTitle: string;
  body: string;
}) {
  const [index, setIndex] = useState(0);
  const slides = attachments;
  const hasSlides = slides.length > 0;
  const active = hasSlides ? slides[Math.min(index, slides.length - 1)]! : null;

  useEffect(() => {
    setIndex(0);
  }, [slides.map((item) => item.id).join('|')]);

  useEffect(() => {
    if (!hasSlides || slides.length < 2) return;
    if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return;
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || isComposingKey(event) || event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      if (target && (target.isContentEditable || target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')) {
        return;
      }
      if (event.key === 'ArrowLeft') {
        event.preventDefault();
        setIndex((value) => (value - 1 + slides.length) % slides.length);
      } else if (event.key === 'ArrowRight') {
        event.preventDefault();
        setIndex((value) => (value + 1) % slides.length);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [hasSlides, slides.length]);

  if (!hasSlides) {
    return (
      <div className="xhs-media-stage" data-stage-mode="cover" tabIndex={0}>
        {cover ? (
          <TextCover cover={cover} duplicateBody={!cover.subtitle && cover.title === body} />
        ) : (
          <div className="xhs-l2-cover-card">
            <div className="xhs-l2-cover-meta">文字笔记</div>
            <div>
              <h2 className="xhs-l2-cover-title">{coverTitle || '现地笔记'}</h2>
              {body ? <p className="xhs-l2-cover-sub">{body.slice(0, 120)}{body.length > 120 ? '…' : ''}</p> : null}
            </div>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="xhs-media-stage" data-stage-mode="media" tabIndex={0}>
      <div className="xhs-media-viewport">
        {slides.length > 1 && (
          <div className="xhs-stage-top-overlay">
            <span className="xhs-count-pill">{index + 1} / {slides.length}</span>
          </div>
        )}
        {slides.length > 1 && (
          <>
            <button type="button" className="xhs-stage-arrow prev" aria-label="上一张媒体"
              onClick={() => setIndex((value) => (value - 1 + slides.length) % slides.length)}>
              <ChevronLeft size={18} aria-hidden="true" />
            </button>
            <button type="button" className="xhs-stage-arrow next" aria-label="下一张媒体"
              onClick={() => setIndex((value) => (value + 1) % slides.length)}>
              <ChevronRight size={18} aria-hidden="true" />
            </button>
          </>
        )}
        <div className="xhs-slide-track">
          {active && <MediaStageSlide key={active.id} attachment={active} active />}
        </div>
        {slides.length > 1 && (
          <div className="xhs-stage-bottom-overlay">
            <div className="xhs-stage-dots" role="tablist" aria-label="媒体页码">
              {slides.map((slide, slideIndex) => (
                <button
                  key={slide.id}
                  type="button"
                  className="xhs-stage-dot"
                  aria-current={slideIndex === index ? 'true' : undefined}
                  aria-label={`第 ${slideIndex + 1} 张`}
                  onClick={() => setIndex(slideIndex)}
                />
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

export function PostDetail({
  detail,
  status,
  error,
  stale = false,
  active = true,
  surface = 'drawer',
  scopeCrumb = null,
  headingRef,
  onBack,
  onRefresh,
  children,
  reportSlot,
  performanceLabel,
}: PostDetailProps) {
  const loading = status === 'idle' || status === 'loading';
  const [failedAvatarSrc, setFailedAvatarSrc] = useState<string | null>(null);
  const auth = useOptionalAuth();
  const authorName = detail?.post.author.displayName ?? '笔记作者';
  const monogram = useMemo(() => authorMonogram(authorName), [authorName]);
  const isStandalone = surface === 'standalone';
  const rawAvatarSrc = detail && auth?.session?.user?.id === detail.post.author.id ? auth.session.user.image ?? null : null;
  const authorAvatarSrc = rawAvatarSrc && rawAvatarSrc !== failedAvatarSrc ? rawAvatarSrc : null;

  return (
    <section className={`community-detail community-detail-post xhs-detail${isStandalone ? ' xhs-detail--standalone' : ' xhs-detail--drawer'}`}
      aria-labelledby="community-detail-title"
      data-community-detail-surface={surface}>
      {isStandalone && (
        <div className="xhs-bridge-bar" aria-label="详情返回与场次上下文">
          <div className="xhs-bridge-left">
            <button type="button" className="xhs-bridge-back-pill" onClick={onBack}>
              <ChevronLeft size={16} aria-hidden="true" />
              <span>返回现地笔记</span>
            </button>
            <span className="xhs-bridge-crumb">
              <span>现地笔记</span>
              <span>/</span>
              <strong>{scopeCrumb || performanceLabel || '公开详情'}</strong>
            </span>
          </div>
          <div className="xhs-bridge-right">
            <button type="button" className="xhs-pill-btn" disabled={loading} onClick={onRefresh}>
              {loading ? '读取中…' : '刷新详情'}
            </button>
            {detail && <PostShare postId={detail.post.id} />}
          </div>
        </div>
      )}

      {!detail && (
        <div className="xhs-card xhs-card--state">
          <div className="community-detail-toolbar">
            <button className="community-detail-back" type="button" onClick={onBack}>返回公开笔记</button>
          </div>
          <div className="community-detail-state" role="status" aria-live="polite" aria-atomic="true">
            {loading ? <>{active && <MorphBlob kind="loading" label="正在读取笔记详情" />}
              <h3 id="community-detail-title" ref={headingRef} tabIndex={-1}>正在读取这篇笔记…</h3></>
              : <>{active && <MorphBlob kind="error" label="笔记详情暂时无法读取" />}
              <h3 id="community-detail-title" ref={headingRef} tabIndex={-1}>这篇笔记暂时无法读取</h3>
              {error && <p>{error.displayMessage}</p>}
                <button type="button" onClick={onRefresh}>重试读取详情</button>
                {error?.requestId && <small>请求编号：{error.requestId}</small>}</>}
          </div>
        </div>
      )}

      {detail && <div className="xhs-card">
        <h3 id="community-detail-title" ref={headingRef} tabIndex={-1} className="sr-only">
          {authorName}<span className="sr-only">的笔记</span>
        </h3>
        {stale && (
          <div className="community-detail-stale xhs-stale-banner" role="status" aria-live="polite" aria-atomic="true">
            <div className="xhs-stale-copy">
              <strong>当前显示上次成功读取的公开内容</strong>
              <span>{error?.displayMessage ?? '最新内容尚未确认，请刷新。'}</span>
              {error?.requestId && <small>请求编号：{error.requestId}</small>}
            </div>
            <button type="button" className="xhs-pill-btn xhs-pill-btn--danger" onClick={onRefresh}>重试刷新</button>
          </div>
        )}

        <header className="xhs-mobile-bar">
          <div className="xhs-author-identity">
            <button type="button" className="community-detail-back" data-variant="tonal" onClick={onBack} aria-label="返回公开笔记" title="返回公开笔记">
              <ChevronLeft size={18} aria-hidden="true" />
              <span className="sr-only">返回公开笔记</span>
            </button>
            <div className={`xhs-author-avatar${authorAvatarSrc ? ' has-avatar' : ''}`} aria-hidden="true">
              {authorAvatarSrc
                ? <img className="xhs-author-avatar-img" src={authorAvatarSrc} alt="" referrerPolicy="no-referrer" onError={() => setFailedAvatarSrc(authorAvatarSrc)} />
                : monogram}
            </div>
            <div className="xhs-author-meta">
              <strong>{authorName}</strong>
              <span>{displayTime(detail.post.publishedAt)}</span>
            </div>
          </div>
          <div className="xhs-header-actions">
            <PostShare postId={detail.post.id} />
            <button type="button" className="m3e-icon-btn" onClick={onRefresh} aria-label="刷新详情" disabled={loading}>
              <RefreshCw size={18} aria-hidden="true" />
            </button>
          </div>
        </header>

        <div className="xhs-split">
          <DetailMediaStage
            attachments={detail.post.attachments}
            cover={detail.post.cover}
            coverTitle={detail.post.cover?.title || detail.post.body.slice(0, 48)}
            body={detail.post.body}
          />

          <div className="xhs-right-col">
            <header className="xhs-right-header">
              <div className="xhs-author-identity">
                {!isStandalone && (
                  <button type="button" className="community-detail-back" data-variant="tonal" onClick={onBack} aria-label="返回公开笔记" title="返回公开笔记">
                    <ChevronLeft size={18} aria-hidden="true" />
                    <span className="sr-only">返回公开笔记</span>
                  </button>
                )}
                <div className={`xhs-author-avatar${authorAvatarSrc ? ' has-avatar' : ''}`} aria-hidden="true">
                  {authorAvatarSrc
                    ? <img className="xhs-author-avatar-img" src={authorAvatarSrc} alt="" referrerPolicy="no-referrer" onError={() => setFailedAvatarSrc(authorAvatarSrc)} />
                    : monogram}
                </div>
                <div className="xhs-author-meta">
                  <strong>{authorName}</strong>
                  <span>发布于 {displayTime(detail.post.publishedAt)}</span>
                </div>
              </div>
              {!isStandalone && (
                <div className="xhs-header-actions">
                  <PostShare postId={detail.post.id} />
                  <button type="button" className="m3e-icon-btn" onClick={onRefresh} aria-label="刷新详情" disabled={loading}>
                    <RefreshCw size={18} aria-hidden="true" />
                  </button>
                </div>
              )}
            </header>

            <div className="xhs-scroll-body">
              {detail.post.body && <p className="xhs-note-body community-post-body">{detail.post.body}</p>}
              {/* 保留兼容路径：无舞台媒体时仍展示附件列表（外链等）。 */}
              {detail.post.attachments.length > 0 && (
                <div className="xhs-inline-attachments" hidden>
                  <PostAttachments attachments={detail.post.attachments} mode="gallery" />
                </div>
              )}
              <div className="xhs-note-meta-chips">
                {performanceLabel && <span className="xhs-perf-chip">{performanceLabel}</span>}
                <span className="xhs-time-chip">{detail.counts.visibleCommentCount} 条公开评论</span>
                {reportSlot}
              </div>
              <div className="xhs-note-divider" />
              {children}
            </div>

            {/* 粘性评论栏由 CommunityPanel 的 .community-comment-writer-slot 定位承接，保持 pending identity。 */}
          </div>
        </div>

        <dialog className="xhs-lightbox" id="xhs-lightbox">
          <div className="xhs-lightbox-inner">
            <button type="button" className="m3e-icon-btn xhs-lightbox-close" aria-label="关闭大图"
              onClick={() => (document.getElementById('xhs-lightbox') as HTMLDialogElement | null)?.close()}>
              ✕
            </button>
            <img id="xhs-lightbox-img" alt="放大预览" />
          </div>
        </dialog>
      </div>}
    </section>
  );
}
