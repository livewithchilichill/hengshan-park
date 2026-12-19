import type { CoverSpec, FeedPage, PublicAttachment, PublicPost } from '@lwcc/contracts';
import { ArrowRight } from 'lucide-react';
import type { CommunityError } from './client';
import { MasonryList } from './MasonryList';
import { MediaGallery, galleryItemsFromPublicAttachments } from './MediaGallery';
import { LivePhotoCard } from './LivePhotoCard';
import { ExternalVideoEmbed } from './ExternalVideoEmbed';
import { formatShanghaiDateTime } from '../../lib/shanghai-time';
import { MorphBlob } from './NoteFeedback';

export function TextCover({ cover, duplicateBody = false }: { cover: CoverSpec; duplicateBody?: boolean }) {
  return <div className={`community-cover is-${cover.palette} is-template-${cover.template} align-${cover.align}`} data-aspect={cover.aspect} aria-hidden={duplicateBody || undefined}>
    <span className="community-cover-motif" aria-hidden="true" />
    <span className="community-cover-label" aria-hidden="true">LIVE WITH CHILICHILL</span>
    <div className="community-cover-copy">
      <p className="community-cover-title">{cover.title}</p>
      {cover.subtitle && <p className="community-cover-subtitle">{cover.subtitle}</p>}
    </div>
  </div>;
}

function Attachment({ attachment }: { attachment: Exclude<PublicAttachment, { kind: 'image' }> }) {
  if (attachment.kind === 'external_video') {
    // S5 §9.1: zero-network facade; the sandboxed iframe mounts only on click.
    return <ExternalVideoEmbed attachment={attachment} />;
  }
  if (attachment.kind === 'motion') {
    // S5 §9.1: poster + LIVE badge with mutex-bound muted inline playback.
    return <LivePhotoCard attachment={attachment} />;
  }
  return null;
}

export function PostAttachments({ attachments, mode = 'compact' }: {
  attachments: readonly PublicAttachment[];
  mode?: 'compact' | 'gallery';
}) {
  if (attachments.length === 0) return null;
  const imageItems = galleryItemsFromPublicAttachments(attachments);
  const nonImages = attachments.filter(item => item.kind !== 'image');
  return (
    <div className="community-attachments">
      {imageItems.length > 0 && <MediaGallery items={imageItems} mode={mode} />}
      {nonImages.map((attachment) => <Attachment key={attachment.id} attachment={attachment} />)}
    </div>
  );
}

export function PostCard({ post, performanceLabel, onOpen }: {
  post: PublicPost;
  performanceLabel?: string;
  onOpen?: (post: PublicPost, trigger: HTMLButtonElement) => void;
}) {
  const hasVisualLead = Boolean(post.cover || post.attachments.length > 0);
  return <article className={`community-post${hasVisualLead ? ' has-media' : ' is-text-only'}`} aria-label={`${post.author.displayName}的笔记`}>
    {post.cover && <TextCover cover={post.cover} duplicateBody={!post.cover.subtitle && post.cover.title === post.body} />}
    <PostAttachments attachments={post.attachments} />
    <div className="community-post-content">
      {post.body && <p className="community-post-body">{post.body}</p>}
      <header className="community-post-header">
        <span className="community-author">{post.author.displayName}</span>
        <time dateTime={post.publishedAt} title={post.publishedAt}>{formatShanghaiDateTime(post.publishedAt)}</time>
      </header>
      <footer className="community-post-footer">
        {performanceLabel && <span>{performanceLabel}</span>}
        {post.commentCount > 0 && <span>{post.commentCount} 条评论</span>}
        {onOpen && <button className="community-post-open" type="button" onClick={(event) => onOpen(post, event.currentTarget)}>
          打开笔记<span className="sr-only">：{post.author.displayName}</span><ArrowRight size={14} aria-hidden="true" />
        </button>}
      </footer>
    </div>
  </article>;
}

interface FeedPaginationProps {
  status: 'idle' | 'loading' | 'error';
  error?: CommunityError;
  disabled?: boolean;
  expired?: boolean;
  onLoadMore: () => void;
  onRefresh?: () => void;
}

export function CommunityFeed({ page, performanceLabels, pagination, onOpenPost }: {
  page: FeedPage;
  performanceLabels?: ReadonlyMap<string, string>;
  pagination?: FeedPaginationProps;
  onOpenPost?: (post: PublicPost, trigger: HTMLButtonElement) => void;
}) {
  const refreshRequired = pagination?.expired || ['invalid_response', 'validation_failed', 'conflict'].includes(pagination?.error?.code ?? '');
  return <section aria-label="已公开的笔记">
    {page.items.length ? <MasonryList>{page.items.map((post) => <li key={post.id} data-masonry-id={post.id}>
      <PostCard post={post} performanceLabel={performanceLabels?.get(post.performanceId)} onOpen={onOpenPost} />
    </li>)}</MasonryList>
      : <div className="community-empty">
        <MorphBlob kind="empty" label="暂无公开笔记" />
        <h3>还没有公开的笔记</h3>
      </div>}
    {page.nextCursor && pagination && <div className="community-pagination">
      <p className="community-page-note" role="status" aria-live="polite" aria-atomic="true">
        {pagination.status === 'loading' ? '正在加载更多笔记…' : pagination.expired
          ? '列表已过期，刷新后可继续浏览。' : pagination.status === 'error'
          ? pagination.error?.displayMessage ?? '加载失败，请重试。' : null}
      </p>
      <button type="button" disabled={pagination.disabled || pagination.status === 'loading'} onClick={refreshRequired ? pagination.onRefresh : pagination.onLoadMore}>
        {pagination.status === 'loading' ? '加载中…' : refreshRequired ? '刷新最新内容' : pagination.status === 'error' ? '重试加载更多' : '加载更多'}
      </button>
      {pagination.status === 'error' && pagination.error?.requestId && <small>请求编号：{pagination.error.requestId}</small>}
    </div>}
  </section>;
}
