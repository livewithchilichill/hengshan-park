import { useEffect, useRef, useState } from 'react';
import { useOne } from '@refinedev/core';
import { parseAdminPostMediaComparisonResponse } from '@lwcc/contracts/media-v2';
import type {
  AdminPostMediaComparisonResponse,
  ExternalVideoAttachmentView,
  LivePhotoTrackView,
  MediaAssetView,
} from '@lwcc/contracts/media-v2';
import type { AdminApiError } from './host-ports.ts';
import { stripRefineRecordId } from './admin-post-media.ts';

// S5 extensions (contract §7.3): parseAdminPostMediaComparisonResponse accepts both S4
// payloads (fields omitted) and S5-enriched payloads, so the accessors below only read
// the extension fields after parser validation. S4 payloads render exactly as before.
function livePhotoOf(asset: MediaAssetView): LivePhotoTrackView | null {
  const record = asset as unknown as Record<string, unknown>;
  if (!Object.hasOwn(record, 'livePhoto')) return null;
  const livePhoto = record.livePhoto;
  return livePhoto === null || livePhoto === undefined ? null : livePhoto as LivePhotoTrackView;
}

function externalVideosOf(value: AdminPostMediaComparisonResponse,
  key: 'publicExternalVideos' | 'currentExternalVideos'): readonly ExternalVideoAttachmentView[] {
  const record = value as unknown as Record<string, unknown>;
  if (!Object.hasOwn(record, key)) return [];
  const list = record[key];
  return Array.isArray(list) ? list as readonly ExternalVideoAttachmentView[] : [];
}

const externalProviderLabels: Record<ExternalVideoAttachmentView['provider'], string> = {
  youtube: 'YouTube（外链）',
  bilibili: '哔哩哔哩（外链）',
};

function ExternalVideoList({ eyebrow, videos }: { eyebrow: string; videos: readonly ExternalVideoAttachmentView[] }) {
  if (videos.length === 0) return null;
  return <div className="post-media-external-videos" data-motion-external-videos={eyebrow.toLowerCase()}>
    {videos.map(video => <article key={video.id} className="post-media-card" data-motion-external-video={video.id}>
      <div className="post-media-meta">
        <span className="pill" data-motion-external-provider={video.provider}>{externalProviderLabels[video.provider]}</span>
        <span className="mono">{video.videoId}</span>
      </div>
      <p className="post-media-alt" data-motion-external-title>{video.title || '（无标题）'}</p>
    </article>)}
  </div>;
}

function AttachmentColumn({
  eyebrow,
  title,
  revision,
  attachments,
  externalVideos,
  emptyLabel,
  onInspect,
  motionPreviewAssetId,
  onToggleMotion,
}: {
  eyebrow: string;
  title: string;
  revision: number | null;
  attachments: readonly MediaAssetView[];
  externalVideos: readonly ExternalVideoAttachmentView[];
  emptyLabel: string;
  onInspect: (asset: MediaAssetView, trigger: HTMLButtonElement | null) => void;
  motionPreviewAssetId: string | null;
  onToggleMotion: (assetId: string) => void;
}) {
  return <section className="post-media-column" data-media-column={eyebrow}>
    <p className="eyebrow">{eyebrow}</p>
    <h4>{title}{revision !== null ? ` · 第 ${revision} 修订` : ''}</h4>
    {attachments.length === 0
      ? <p className="fine-print" data-media-empty="true">{emptyLabel}</p>
      : <div className="post-media-grid">
        {attachments.map(asset => {
          const livePhoto = livePhotoOf(asset);
          const motionPreview = livePhoto !== null && motionPreviewAssetId === asset.assetId;
          return <article key={asset.assetId} className="post-media-card" data-media-asset={asset.assetId}
            data-motion-live={livePhoto !== null ? 'true' : undefined}>
            {asset.previewUrl !== null
              ? <button type="button" className="post-media-thumb-button"
                onClick={event => onInspect(asset, event.currentTarget)}
                aria-label={`放大预览图片 ${asset.assetId}`}>
                <img className="post-media-thumb" src={asset.previewUrl} alt={asset.alt || asset.assetId} />
              </button>
              : <div className="post-media-thumb-placeholder">暂无私有预览 URL</div>}
            <div className="post-media-meta">
              {livePhoto !== null && <span className="pill" data-motion-live-badge="true">LIVE</span>}
              {livePhoto !== null && <span className="pill" data-motion-duration>{livePhoto.durationMs} ms</span>}
              <span className="pill" data-media-dimensions>
                {asset.width !== null && asset.height !== null ? `${asset.width} × ${asset.height}` : '未知尺寸'}
              </span>
              <span className="pill" data-exif-stripped={String(asset.exifStripped)}>
                {asset.exifStripped ? 'EXIF 已剥离' : 'EXIF 未剥离'}
              </span>
              <span className="mono">{asset.state}</span>
            </div>
            <p className="post-media-alt" data-media-alt>{asset.alt || '（无 alt 描述）'}</p>
            {livePhoto !== null && <button type="button" className="button"
              data-motion-playback-toggle={asset.assetId}
              aria-expanded={motionPreview}
              onClick={() => onToggleMotion(asset.assetId)}>
              {motionPreview ? '收起实况预览' : '预览实况片段'}
            </button>}
            {motionPreview && livePhoto !== null && <video className="post-media-motion-preview" muted playsInline controls
              preload="metadata" src={livePhoto.playbackUrl} data-motion-playback={asset.assetId} />}
            {asset.previewUrl !== null && <button type="button" className="button"
              data-media-zoom={asset.assetId} onClick={event => onInspect(asset, event.currentTarget)}>放大查看</button>}
          </article>;
        })}
      </div>}
    <ExternalVideoList eyebrow={eyebrow} videos={externalVideos} />
  </section>;
}

export function PostMediaComparisonPanel({ postId }: { postId: string }) {
  const [inspected, setInspected] = useState<{ postId: string; asset: MediaAssetView } | null>(null);
  const [motionPreviewAssetId, setMotionPreviewAssetId] = useState<string | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);
  const wasOpenRef = useRef(false);
  const { query, result } = useOne<AdminPostMediaComparisonResponse & { id: string }, AdminApiError>({
    resource: 'admin-post-media',
    id: postId,
    queryOptions: { retry: false, enabled: Boolean(postId) },
    errorNotification: false,
  });

  useEffect(() => {
    wasOpenRef.current = false;
    triggerRef.current = null;
    setInspected(null);
    setMotionPreviewAssetId(null);
  }, [postId]);

  const parsed = result ? parseAdminPostMediaComparisonResponse(stripRefineRecordId(result)) : null;
  const comparison = parsed && parsed.postId === postId ? parsed : null;
  const activeInspected = inspected && inspected.postId === postId && inspected.asset.previewUrl !== null
    ? inspected.asset
    : null;

  function openLightbox(asset: MediaAssetView, trigger: HTMLButtonElement | null) {
    triggerRef.current = trigger;
    setInspected({ postId, asset });
  }

  function closeLightbox() {
    setInspected(null);
  }

  function toggleMotion(assetId: string) {
    setMotionPreviewAssetId(current => current === assetId ? null : assetId);
  }

  useEffect(() => {
    if (activeInspected) {
      wasOpenRef.current = true;
      closeButtonRef.current?.focus();
      if (typeof window === 'undefined') return undefined;
      const handleKeyDown = (event: KeyboardEvent) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          closeLightbox();
        }
      };
      window.addEventListener('keydown', handleKeyDown);
      return () => window.removeEventListener('keydown', handleKeyDown);
    }
    if (wasOpenRef.current) {
      wasOpenRef.current = false;
      triggerRef.current?.focus();
    }
    return undefined;
  }, [activeInspected]);

  return <section className="post-media-comparison" data-post-media-comparison={postId} aria-label="私有图片对比预览">
    <div className="card-meta">
      <span className="pill">MEDIA / 私有图片对比</span>
      <span className="mono">POST {postId}</span>
    </div>
    {query.isFetching && <p className="fine-print" role="status">正在读取私有图片附件清单...</p>}
    {query.error && <div className="review-error" role="alert">
      <p>私有图片清单读取失败：{query.error.message}</p>
      <button type="button" className="button" onClick={() => { void query.refetch(); }}>重新读取图片</button>
    </div>}
    {comparison && <div className="post-media-columns">
      <AttachmentColumn
        eyebrow="PUBLIC ATTACHMENTS"
        title="当前公开版本"
        revision={comparison.publicRevision}
        attachments={comparison.publicAttachments}
        externalVideos={externalVideosOf(comparison, 'publicExternalVideos')}
        emptyLabel={comparison.publicRevision === null ? '当前无公开版本或未公开附件。' : '公开版本无图片附件。'}
        onInspect={openLightbox}
        motionPreviewAssetId={motionPreviewAssetId}
        onToggleMotion={toggleMotion}
      />
      <AttachmentColumn
        eyebrow="CURRENT ATTACHMENTS"
        title="待审 / 目标修订"
        revision={comparison.currentRevision}
        attachments={comparison.currentAttachments}
        externalVideos={externalVideosOf(comparison, 'currentExternalVideos')}
        emptyLabel="当前修订无图片附件。"
        onInspect={openLightbox}
        motionPreviewAssetId={motionPreviewAssetId}
        onToggleMotion={toggleMotion}
      />
    </div>}
    {activeInspected && activeInspected.previewUrl !== null && <dialog className="post-media-lightbox" open
      aria-label={`放大预览 ${activeInspected.assetId}`} data-media-lightbox={activeInspected.assetId}
      onKeyDown={event => {
        if (event.key === 'Escape') {
          event.preventDefault();
          closeLightbox();
        }
      }}>
      <div className="post-media-lightbox-body">
        <img src={activeInspected.previewUrl} alt={activeInspected.alt || activeInspected.assetId} />
        <dl className="record-details compact">
          <div><dt>资产 ID</dt><dd>{activeInspected.assetId}</dd></div>
          <div><dt>尺寸</dt><dd>{activeInspected.width !== null && activeInspected.height !== null ? `${activeInspected.width} × ${activeInspected.height}` : '未知'}</dd></div>
          <div><dt>EXIF</dt><dd>{activeInspected.exifStripped ? '已剥离' : '未剥离'}</dd></div>
          <div><dt>替代文本</dt><dd>{activeInspected.alt || '（无 alt 描述）'}</dd></div>
        </dl>
        <div className="actions">
          <button ref={closeButtonRef} type="button" className="button primary" onClick={closeLightbox}>关闭预览</button>
        </div>
      </div>
    </dialog>}
  </section>;
}
