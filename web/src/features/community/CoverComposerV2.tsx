import { Suspense, lazy, useEffect, useId, useRef, useState } from 'react';
import type { OwnPost, PerformancePolicy, PostWriteIntent, PostWriteResponse } from '@lwcc/contracts/v2';
import type { MediaAssetView } from '@lwcc/contracts/media-v2';
import { CommunitySessionError } from '../../lib/community-session-v2';
import type { CommunitySessionPort, CommunitySessionSnapshot } from '../../lib/community-session-v2';
import { isLivePhotoAsset } from '../../lib/community-motion-v2';
import type { CommunityExternalVideoView } from '../../lib/community-motion-v2';
import { resolveMediaSource } from '../../lib/api-base';
import { TextCover } from './Feed';
import { CoverOptionGroups } from './CoverOptionGroups';
import type { MediaWorkbenchSummary } from './MediaUploadDrawer';

const LazyMediaUploadDrawer = lazy(() => import('./MediaUploadDrawer'));
import { createPostWriterV2, ownPostEditable, ownPostLabel, postReceiptMessage, postWriteCapabilityMessage, postingPolicyMessageV2, readOwnPostForRefresh } from './own-posts-v2';
import type { PostWriterState } from './own-posts-v2';
import {
  COVER_TEMPLATES, COVER_TITLE_MAX_LENGTH,
  COVER_SUBTITLE_MAX_LENGTH, POST_BODY_MAX_LENGTH, createCoverSpecDraft, validateOptionalCoverForPost, validatePostBody, coverPreviewSeed,
} from './cover-spec';
import type { CoverSpecDraft } from './cover-spec';
import { useCommunityFeedback } from './NoteFeedback';
import { isComposingKey } from './focus';

const templateNames = { 'moon-note': '弯月便签', 'moon-orbit': '轨道回声', 'tour-ticket': '巡演票根' };

type ComposerTray = 'live' | 'video' | 'cover' | null;

const EMPTY_WORKBENCH_SUMMARY: MediaWorkbenchSummary = {
  items: [],
  imageCount: 0,
  maxAttachments: 20,
  livePhotoUsed: false,
  remainingSlots: 20,
  moveItem: () => undefined,
  removeItem: () => undefined,
  retryItem: () => undefined,
  updateAlt: async () => false,
};

export interface CoverComposerV2Props {
  port: CommunitySessionPort;
  snapshot: CommunitySessionSnapshot;
  performanceId: string;
  performanceLabel: string;
  performanceOptions?: readonly { readonly id: string; readonly label: string }[];
  onSelectPerformance?: (performanceId: string) => void;
  closeLabel?: string;
  initialDraft?: OwnPost;
  onClose: (legacyConfirmed?: boolean) => void;
  refreshToken?: number;
  onPendingChange?: (pending: boolean) => void;
  onConfirmed?: (receipt: PostWriteResponse) => void;
  onObserved?: () => void;
}

export function CoverComposerV2({ port, snapshot, performanceId, performanceLabel, performanceOptions, onSelectPerformance, closeLabel, initialDraft, onClose, refreshToken = 0, onPendingChange, onConfirmed, onObserved }: CoverComposerV2Props) {
  const feedback = useCommunityFeedback();
  const previewPaneId = useId();
  const bodyInputId = useId();
  const tileAltInputId = useId();
  const [body, setBody] = useState(initialDraft?.body ?? '');
  const [cover, setCover] = useState(() => initialDraft?.cover ?? createCoverSpecDraft(coverPreviewSeed(performanceId || 'community-draft')));
  const [coverEnabled, setCoverEnabled] = useState(() => Boolean(initialDraft?.cover?.title));
  const [activeTray, setActiveTray] = useState<ComposerTray>(null);
  const [previewHidden, setPreviewHidden] = useState(false);
  const [mobilePreview, setMobilePreview] = useState(false);
  const [selectedMediaId, setSelectedMediaId] = useState<string | null>(null);
  const [tileAltDraft, setTileAltDraft] = useState('');
  const [savingTileAlt, setSavingTileAlt] = useState(false);
  const [workbenchSummary, setWorkbenchSummary] = useState<MediaWorkbenchSummary>(EMPTY_WORKBENCH_SUMMARY);
  const pickImageRef = useRef<(() => void) | null>(null);

  const [policy, setPolicy] = useState<PerformancePolicy | null>(null);
  const [policyError, setPolicyError] = useState<Error | null>(null);
  const [error, setError] = useState<Error | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [preparing, setPreparing] = useState(false);
  const [policyAttempt, setPolicyAttempt] = useState(0);
  const [state, setState] = useState<PostWriterState>({ postId: initialDraft?.id ?? null, busy: false, unconfirmed: false, needsRefresh: false,
    readOnly: initialDraft ? !ownPostEditable(initialDraft) : false, receipt: null, error: null });
  const writerRef = useRef<ReturnType<typeof createPostWriterV2> | null>(null);
  const lifecycle = useRef<AbortController | null>(null);
  const preparingRef = useRef(false);
  const callbacks = useRef({ onPendingChange, onConfirmed, onObserved }); callbacks.current = { onPendingChange, onConfirmed, onObserved };
  const [currentPost, setCurrentPost] = useState<OwnPost | null>(initialDraft ?? null);
  const observedPost = useRef<OwnPost | null>(initialDraft ?? null);
  const [readError, setReadError] = useState<Error | null>(null);
  const [attachmentIds, setAttachmentIds] = useState<string[]>([]);
  const [hasPendingUploads, setHasPendingUploads] = useState(false);
  const [initialAssets, setInitialAssets] = useState<readonly MediaAssetView[]>([]);
  const [initialExternalVideos, setInitialExternalVideos] = useState<readonly CommunityExternalVideoView[]>([]);
  const [mediaManifestStatus, setMediaManifestStatus] = useState<'loading' | 'ready' | 'error'>(
    () => (initialDraft?.id && port.media ? 'loading' : 'ready'),
  );
  const [mediaManifestError, setMediaManifestError] = useState<string | null>(null);
  const [mediaAttempt, setMediaAttempt] = useState(0);
  const mediaDirtyRef = useRef(false);

  const authorId = snapshot.author?.id ?? '';
  const missingPerformance = performanceId.trim().length === 0;
  const backLabel = closeLabel ?? '返回我的笔记';
  const capabilityMessage = postWriteCapabilityMessage(snapshot, state.postId);
  const allowed = capabilityMessage === null;
  const busy = preparing || state.busy;
  const readOnly = state.readOnly || !!(currentPost && !ownPostEditable(currentPost));
  const writeLocked = !allowed || readOnly;
  const policyBlock = missingPerformance
    ? '请先在上方选择本篇笔记对应的公演场次。'
    : policy ? postingPolicyMessageV2(policy) : '正在读取投稿规则…';
  const showPolicyRetry = allowed && !missingPerformance && !state.unconfirmed && !state.needsRefresh && !readOnly
    && (policyError !== null || !!(policy && policyBlock));
  const reportedError = error ?? policyError;
  const confirmedReceipt = state.receipt && 'contractVersion' in state.receipt ? state.receipt : null;
  const knownPost = confirmedReceipt && (!currentPost || confirmedReceipt.stateRevision > currentPost.stateRevision)
    ? confirmedReceipt : currentPost;

  const hasAlert = Boolean(reportedError || mediaManifestError);
  const needsAttention = hasAlert || state.unconfirmed || state.needsRefresh || showPolicyRetry || mediaManifestStatus === 'error';
  const hasBanner = Boolean(
    currentPost?.authorFeedback
    || mediaManifestError
    || reportedError
    || notice
    || state.unconfirmed
    || state.needsRefresh
    || mediaManifestStatus === 'loading'
    || readError
    || capabilityMessage
    || (allowed && !readOnly && !missingPerformance && !policy && !policyError)
    || (showPolicyRetry && policyBlock),
  );

  const draftStatus = state.receipt?.status ?? currentPost?.status;
  const title = !state.postId ? '写笔记' : !allowed || readOnly ? '查看笔记'
    : draftStatus === 'rejected' ? '修订笔记' : '编辑草稿';
  const sendLocked = writeLocked || busy || state.unconfirmed || state.needsRefresh
    || !!policyBlock || mediaManifestStatus !== 'ready' || hasPendingUploads;
  const mediaLocked = writeLocked || mediaManifestStatus !== 'ready';
  const publishLabel = policy?.moderationMode === 'pre_moderation' ? '发布后先审核' : '发布';
  const bodyCount = [...body].length;
  const isCoverActive = coverEnabled || cover.title.trim().length > 0;

  const selectedItemIndex = selectedMediaId
    ? workbenchSummary.items.findIndex(item => item.localId === selectedMediaId)
    : -1;
  const selectedItem = selectedItemIndex >= 0 ? workbenchSummary.items[selectedItemIndex] : null;

  useEffect(() => {
    setTileAltDraft(selectedItem?.alt ?? '');
  }, [selectedItem?.localId, selectedItem?.alt]);

  useEffect(() => {
    if (selectedMediaId && !workbenchSummary.items.some(item => item.localId === selectedMediaId)) {
      setSelectedMediaId(null);
    }
  }, [selectedMediaId, workbenchSummary.items]);

  useEffect(() => {
    const controller = new AbortController(); lifecycle.current = controller;
    const writer = createPostWriterV2(port, { expectedAuthorId: authorId, expectedEpoch: snapshot.epoch }, initialDraft ?? null);
    writerRef.current = writer; setState(writer.getSnapshot());
    const unsubscribe = writer.subscribe(() => {
      const next = writer.getSnapshot(); setState(next);
      callbacks.current.onPendingChange?.(preparingRef.current || next.busy || next.unconfirmed);
    });
    return () => { controller.abort(); unsubscribe(); writer.dispose(); writerRef.current = null; callbacks.current.onPendingChange?.(false); };
  }, [port, authorId, snapshot.epoch, initialDraft]);

  useEffect(() => {
    if (!allowed || missingPerformance) {
      setPolicy(null); setPolicyError(null);
      return;
    }
    const controller = new AbortController();
    setPolicy(null); setPolicyError(null);
    void port.policy(performanceId, { signal: controller.signal }).then(value => {
      if (!controller.signal.aborted) setPolicy(value);
    }).catch(failure => { if (!controller.signal.aborted) setPolicyError(failure instanceof Error ? failure : new CommunitySessionError('service_unavailable')); });
    return () => controller.abort();
  }, [port, allowed, missingPerformance, performanceId, policyAttempt]);

  useEffect(() => {
    if (!state.postId || state.busy || state.unconfirmed || preparing || (!state.receipt && !initialDraft)) return;
    const controller = new AbortController(); setReadError(null);
    void readOwnPostForRefresh(port, { expectedAuthorId: authorId, expectedEpoch: snapshot.epoch, signal: controller.signal }, state.postId).then(post => {
      if (controller.signal.aborted) return;
      const previous = observedPost.current;
      observedPost.current = post; setCurrentPost(post);
      if (previous && (previous.revision !== post.revision || previous.stateRevision !== post.stateRevision || previous.authorFeedback !== post.authorFeedback)) callbacks.current.onObserved?.();
    }).catch(failure => {
      if (!controller.signal.aborted) setReadError(failure instanceof Error ? failure : new CommunitySessionError('service_unavailable'));
    });
    return () => controller.abort();
  }, [port, authorId, snapshot.epoch, state.postId, state.receipt, state.busy, state.unconfirmed, preparing, initialDraft, refreshToken]);

  useEffect(() => {
    const postId = initialDraft?.id;
    mediaDirtyRef.current = false;
    setInitialAssets([]);
    setInitialExternalVideos([]);
    setAttachmentIds([]);
    setMediaManifestError(null);
    if (!postId || !allowed || !port.media || !authorId) {
      setMediaManifestStatus('ready');
      return;
    }
    setMediaManifestStatus('loading');
    const controller = new AbortController();
    void port.media.getPostMedia(postId, {
      expectedAuthorId: authorId,
      expectedEpoch: snapshot.epoch,
      signal: controller.signal,
    }).then(manifest => {
      if (controller.signal.aborted) return;
      setInitialAssets(manifest.attachments);
      setInitialExternalVideos(manifest.externalVideos ?? []);
      if (!mediaDirtyRef.current) {
        setAttachmentIds([
          ...manifest.attachments.map(asset => asset.assetId),
          ...(manifest.externalVideos ?? []).map(video => video.id),
        ]);
      }
      setMediaManifestStatus('ready');
      setMediaManifestError(null);
    }).catch(failure => {
      if (controller.signal.aborted) return;
      setMediaManifestStatus('error');
      setMediaManifestError(
        failure instanceof Error && failure.message
          ? `原有附件清单读取失败：${failure.message} 为防止丢失原有附件，已暂停保存和提交。`
          : '原有附件清单读取失败，为防止丢失原有附件，已暂停保存和提交。',
      );
    });
    return () => controller.abort();
  }, [port, allowed, initialDraft?.id, authorId, snapshot.epoch, mediaAttempt]);

  function prepare(value: boolean) {
    preparingRef.current = value; setPreparing(value);
    const writer = writerRef.current?.getSnapshot();
    callbacks.current.onPendingChange?.(value || !!writer?.busy || !!writer?.unconfirmed);
  }

  function updateCover(update: Partial<CoverSpecDraft>) {
    setCover(value => ({ ...value, ...update }));
    setCoverEnabled(true);
    setError(null);
    setNotice(null);
  }

  async function save(intent: PostWriteIntent, retry = false) {
    const writer = writerRef.current;
    if (!writer || preparingRef.current || busy || !allowed || (!retry && sendLocked) || (retry && !state.unconfirmed)) return;
    const signal = lifecycle.current!.signal;
    prepare(true); setError(null); setNotice(null);
    try {
      let receipt;
      if (retry) receipt = await writer.retry();
      else {
        if (mediaManifestStatus !== 'ready') {
          throw new Error(mediaManifestError ?? '正在读取原有附件清单，请稍候再试。');
        }
        if (hasPendingUploads) throw new Error('图片仍在上传中，请等待上传完成后再保存或提交。');
        const validBody = validatePostBody(body); const validCover = validateOptionalCoverForPost(cover);
        const effectivePolicy = await port.policy(performanceId, { signal });
        if (signal.aborted) return;
        setPolicy(effectivePolicy); setPolicyError(null);
        const block = postingPolicyMessageV2(effectivePolicy);
        if (block) throw new Error(block);
        const uniqueAttachmentIds = [...new Set(attachmentIds)];
        receipt = await writer.write({ performanceId, body: validBody, cover: validCover, attachmentIds: uniqueAttachmentIds, intent,
          expectedPolicyRevision: effectivePolicy.revision, expectedGlobalModerationRevision: effectivePolicy.globalModerationRevision });
      }
      if (signal.aborted || !receipt) return;
      feedback.show({ message: postReceiptMessage(receipt) });
      callbacks.current.onConfirmed?.(receipt);
      if (!('contractVersion' in receipt)) onClose(true);
    } catch (failure) { if (!signal.aborted) setError(failure instanceof Error ? failure : new CommunitySessionError('service_unavailable')); }
    finally { if (!signal.aborted) prepare(false); }
  }

  async function refreshVersion() {
    if (busy || preparingRef.current || !writerRef.current || state.unconfirmed) return;
    const signal = lifecycle.current!.signal;
    prepare(true); setError(null);
    try {
      if (!state.postId) {
        const refreshed = await port.policy(performanceId, { signal });
        if (signal.aborted) return;
        setPolicy(refreshed); setPolicyError(null); writerRef.current.confirmNewPostConflict();
        setNotice('已刷新公演政策；本地正文保留，请核对后手动再次保存。');
        return;
      }
      const post = await readOwnPostForRefresh(port, { expectedAuthorId: authorId, expectedEpoch: snapshot.epoch, signal }, state.postId);
      if (signal.aborted) return;
      writerRef.current.replaceBase(post);
      observedPost.current = post; setCurrentPost(post); setReadError(null);
      setNotice(`${ownPostLabel(post)}。已读取正文第 ${post.revision} 版、状态第 ${post.stateRevision} 版；本地正文保留，请核对后手动再次保存。`);
    } catch (failure) { if (!signal.aborted) setError(failure instanceof Error ? failure : new CommunitySessionError('service_unavailable')); }
    finally { if (!signal.aborted) prepare(false); }
  }

  function toggleTray(tray: Exclude<ComposerTray, null>) {
    setActiveTray(prev => {
      const next = prev === tray ? null : tray;
      if (tray === 'cover' && next === 'cover') setCoverEnabled(true);
      return next;
    });
  }

  const policyTone = needsAttention ? 'alert' : (state.unconfirmed || draftStatus === 'pending_review') ? 'route' : 'ok';
  const policyStatusLabel = writeLocked
    ? (capabilityMessage ?? '当前笔记为只读状态')
    : missingPerformance
      ? '请先选择关联的公演场次。'
    : policy?.moderationMode === 'post_moderation'
      ? '先公开，再审核。'
      : policy?.moderationMode === 'pre_moderation'
        ? '审核通过后公开。'
        : (policyBlock ?? '正在读取投稿规则…');

  const imageItems = workbenchSummary.items.filter(item => item.refId === null);
  const firstMediaItem = workbenchSummary.items[0] ?? null;
  const firstVideoItem = workbenchSummary.items.find(item => item.refId !== null) ?? null;
  const firstMediaPreview = firstMediaItem?.previewUrl ? resolveMediaSource(firstMediaItem.previewUrl) : null;
  const firstMediaIsLive = firstMediaItem ? isLivePhotoAsset(firstMediaItem.asset) : false;

  return <section className="community-composer community-social-composer cw-workbench" aria-labelledby="community-composer-title">
    <header className="cw-header community-composer-heading">
      <button type="button" className="m3e-icon-btn community-composer-close" aria-label={backLabel} title={backLabel} onClick={() => onClose()}>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M19 12H5" />
          <path d="m11 18-6-6 6-6" />
        </svg>
      </button>
      <h3 id="community-composer-title">{title}</h3>
      <div className="cw-header-right">
        <button
          type="button"
          className="m3e-btn m3e-btn--tonal m3e-btn--compact cw-mobile-preview-btn"
          aria-pressed={mobilePreview}
          onClick={() => setMobilePreview(v => !v)}
        >
          {mobilePreview ? '返回编辑' : '预览卡片'}
        </button>
        {!initialDraft && state.postId === null && onSelectPerformance && performanceOptions && performanceOptions.length > 0 ? (
          <label className={`cw-route-chip cw-route-picker community-social-composer-chip${missingPerformance ? ' is-unselected' : ''}`}
            title={missingPerformance ? '选择本篇笔记的公演场次' : performanceLabel}>
            <b aria-hidden="true">♪</b>
            <span className="sr-only">选择公演场次</span>
            <select
              className="cw-route-select"
              aria-label="选择本篇笔记的公演场次"
              value={performanceId}
              disabled={writeLocked || busy || state.postId !== null}
              onChange={event => {
                setError(null);
                setNotice(null);
                onSelectPerformance(event.target.value);
              }}
            >
              <option value="">选择公演场次…</option>
              {performanceOptions.map(option => (
                <option key={option.id} value={option.id}>{option.label}</option>
              ))}
            </select>
          </label>
        ) : !missingPerformance ? (
          <span className="cw-route-chip community-social-composer-chip" aria-label="本场公演" title={performanceLabel}>
            <b aria-hidden="true">♪</b>
            <span className="cw-route-name">{performanceLabel}</span>
          </span>
        ) : (
          <span className="cw-route-chip community-social-composer-chip is-unselected" aria-label="本场公演" title="日程暂未就绪">
            <b aria-hidden="true">♪</b>
            <span className="cw-route-name">日程暂未就绪</span>
          </span>
        )}
      </div>
    </header>

    {!allowed && !state.postId ? <p role="status">{capabilityMessage}</p> : <>
      {hasBanner && (
        <div className="cw-alert-host">
          <div className="cw-alert" role={hasAlert || needsAttention ? 'alert' : 'status'} data-tone={hasAlert || needsAttention ? 'alert' : 'status'}>
            <div className="cw-alert-copy">
              {currentPost?.authorFeedback && <section className="cw-alert-feedback"><h4>审核反馈</h4><p>{currentPost.authorFeedback}</p></section>}
              {mediaManifestError && <p>{mediaManifestError}</p>}
              {reportedError && <p><strong>操作异常：</strong>{reportedError.message}</p>}
              {notice && <p>{notice}</p>}
              {!busy && state.unconfirmed && <p>上次操作的结果尚未确认。请先确认原操作，再继续编辑。</p>}
              {state.needsRefresh && <p>服务端版本已变化，请刷新当前版本后人工重新确认。本地正文保留。</p>}
              {mediaManifestStatus === 'loading' && <p>正在读取原有附件清单…</p>}
              {readError && <p>{backLabel === '返回公开笔记' ? '笔记状态刷新失败。正文保留，请稍后重试。' : '笔记状态刷新失败。正文保留，可返回「我的笔记」重试。'}</p>}
              {capabilityMessage && <p>{capabilityMessage}</p>}
              {allowed && !readOnly && !policy && !policyError && <p>正在读取投稿规则…</p>}
              {showPolicyRetry && policyBlock && !policyError && <p>{policyBlock}</p>}
              {(knownPost || (reportedError instanceof CommunitySessionError && reportedError.requestId)) && (
                <span className="cw-alert-meta">
                  {knownPost ? `REV ${knownPost.revision} · STATE REV ${knownPost.stateRevision}` : ''}
                  {knownPost && reportedError instanceof CommunitySessionError && reportedError.requestId ? ' · ' : ''}
                  {reportedError instanceof CommunitySessionError && reportedError.requestId ? `REQ-${reportedError.requestId}` : ''}
                </span>
              )}
            </div>
          </div>
        </div>
      )}

      <div className="cw-workspace" data-preview-hidden={String(previewHidden)} data-mobile-preview={String(mobilePreview)}>
        <div className="cw-editor-pane">
          <div className="cw-editor-inner">
            <div className="community-composer-controls community-social-composer-surface">
              <label className="community-social-composer-body" htmlFor={bodyInputId}>
                <span className="sr-only">正文</span>
                <textarea
                  id={bodyInputId}
                  className="cw-textarea"
                  value={body}
                  rows={7}
                  maxLength={POST_BODY_MAX_LENGTH * 2}
                  placeholder="有什么想和这场公演分享的？"
                  disabled={writeLocked || undefined}
                  onChange={event => { setBody(event.target.value); setError(null); setNotice(null); }}
                />
              </label>
            </div>

            {workbenchSummary.items.length > 0 && (
              <div className="cw-media-region">
                <div className="cw-media-strip" role="list" aria-label="已添加的媒体附件">
                  {workbenchSummary.items.map((item, idx) => {
                    const isExternal = item.refId !== null;
                    const livePhoto = isLivePhotoAsset(item.asset);
                    const previewSrc = item.previewUrl ? resolveMediaSource(item.previewUrl) : null;
                    const selected = selectedMediaId === item.localId;
                    return (
                      <div
                        key={item.localId}
                        className="cw-media-tile"
                        role="listitem"
                        tabIndex={0}
                        aria-selected={selected}
                        data-upload-status={item.status}
                        onClick={() => setSelectedMediaId(prev => prev === item.localId ? null : item.localId)}
                        onKeyDown={event => {
                          if (isComposingKey(event.nativeEvent)) return;
                          if (event.key === 'Enter' || event.key === ' ') {
                            event.preventDefault();
                            setSelectedMediaId(prev => prev === item.localId ? null : item.localId);
                          }
                        }}
                      >
                        <div className={`cw-tile-art${isExternal ? ' is-video' : ''}`} style={item.dominantColor ? { backgroundColor: item.dominantColor } : undefined}>
                          {isExternal ? (
                            <span aria-hidden="true">▶</span>
                          ) : previewSrc ? (
                            <img src={previewSrc.url} crossOrigin={previewSrc.crossOrigin} alt={item.alt || item.filename} loading="lazy" />
                          ) : (
                            <span className="cw-tile-fallback">{item.status === 'error' ? '!' : '…'}</span>
                          )}
                        </div>
                        {idx === 0 && !isCoverActive && !isExternal && <span className="cw-tile-cover-pill">封面</span>}
                        <span className="cw-tile-badge">
                          {item.status === 'uploading' && item.progress !== null
                            ? `${item.progress}%`
                            : item.status === 'error'
                              ? '失败'
                              : livePhoto
                                ? 'LIVE'
                                : isExternal
                                  ? (item.provider === 'youtube' ? 'YT' : 'BILI')
                                  : 'IMG'}
                        </span>
                        <button
                          type="button"
                          className="cw-tile-remove"
                          disabled={mediaLocked}
                          aria-label={`移除 ${item.filename}`}
                          onClick={event => {
                            event.stopPropagation();
                            workbenchSummary.removeItem(item.localId);
                            if (selectedMediaId === item.localId) setSelectedMediaId(null);
                          }}
                        >
                          ×
                        </button>
                      </div>
                    );
                  })}
                </div>

                {selectedItem && (
                  <div className="cw-tile-inspector">
                    {selectedItem.refId !== null ? (
                      <>
                        <label>外链视频</label>
                        <span className="cw-tile-inspector-name">
                          {selectedItem.filename}（{selectedItem.provider === 'youtube' ? 'YouTube' : '哔哩哔哩'}）
                        </span>
                      </>
                    ) : (
                      <>
                        <label htmlFor={tileAltInputId}>图片描述</label>
                        <input
                          id={tileAltInputId}
                          type="text"
                          value={tileAltDraft}
                          disabled={mediaLocked || savingTileAlt}
                          placeholder="选填：描述图片内容，便于读屏器识别"
                          onChange={event => setTileAltDraft(event.target.value)}
                        />
                        <button
                          type="button"
                          className="m3e-btn m3e-btn--outlined m3e-btn--compact"
                          disabled={mediaLocked || savingTileAlt || tileAltDraft === selectedItem.alt}
                          onClick={() => {
                            setSavingTileAlt(true);
                            void workbenchSummary.updateAlt(selectedItem.localId, tileAltDraft).finally(() => setSavingTileAlt(false));
                          }}
                        >
                          {savingTileAlt ? '保存中…' : '保存描述'}
                        </button>
                      </>
                    )}
                    {selectedItem.status === 'error' && selectedItem.retryable && (
                      <button
                        type="button"
                        className="m3e-btn m3e-btn--outlined m3e-btn--compact"
                        disabled={mediaLocked}
                        onClick={() => workbenchSummary.retryItem(selectedItem.localId)}
                      >
                        重试上传
                      </button>
                    )}
                    <button
                      type="button"
                      className="m3e-btn m3e-btn--outlined m3e-btn--compact"
                      disabled={mediaLocked || selectedItemIndex <= 0}
                      onClick={() => workbenchSummary.moveItem(selectedItem.localId, 'up')}
                    >
                      ← 前移
                    </button>
                    <button
                      type="button"
                      className="m3e-btn m3e-btn--outlined m3e-btn--compact"
                      disabled={mediaLocked || selectedItemIndex >= workbenchSummary.items.length - 1}
                      onClick={() => workbenchSummary.moveItem(selectedItem.localId, 'down')}
                    >
                      后移 →
                    </button>
                    <button
                      type="button"
                      className="m3e-btn m3e-btn--tonal m3e-btn--compact"
                      onClick={() => setSelectedMediaId(null)}
                    >
                      完成
                    </button>
                  </div>
                )}
              </div>
            )}

            <div className="cw-below-body">
              <div className="cw-tool-bar community-social-composer-toolbar" role="toolbar" aria-label="笔记附件与封面">
                <div className="cw-tool-group">
                  <button
                    type="button"
                    className="m3e-tool-pill"
                    disabled={mediaLocked || workbenchSummary.remainingSlots === 0}
                    onClick={() => pickImageRef.current?.()}
                  >
                    <span>＋ 图片</span>
                    <span className="pill-count">{workbenchSummary.imageCount}/{workbenchSummary.maxAttachments}</span>
                  </button>
                  <button
                    type="button"
                    className="m3e-tool-pill"
                    aria-pressed={activeTray === 'live'}
                    aria-expanded={activeTray === 'live'}
                    disabled={mediaLocked}
                    onClick={() => toggleTray('live')}
                  >
                    <span>◎ 实况</span>
                  </button>
                  <button
                    type="button"
                    className="m3e-tool-pill"
                    aria-pressed={activeTray === 'video'}
                    aria-expanded={activeTray === 'video'}
                    disabled={mediaLocked}
                    onClick={() => toggleTray('video')}
                  >
                    <span>▶ 外链视频</span>
                  </button>
                  <button
                    type="button"
                    className="m3e-tool-pill"
                    aria-pressed={activeTray === 'cover' || isCoverActive}
                    aria-expanded={activeTray === 'cover'}
                    disabled={writeLocked}
                    onClick={() => toggleTray('cover')}
                  >
                    <span>✦ 文字封面</span>
                    {isCoverActive && <span className="pill-dot" aria-hidden="true" />}
                  </button>
                </div>
                <small className="cw-body-counter community-social-composer-count">{bodyCount} / {POST_BODY_MAX_LENGTH}</small>
              </div>

              <div className="community-social-composer-media">
                <Suspense fallback={activeTray === 'live' || activeTray === 'video' ? <p className="community-media-upload-note" role="status">正在加载附件…</p> : null}>
                  <LazyMediaUploadDrawer
                    key={initialDraft?.id ?? 'new'}
                    layout="workbench"
                    activeTray={activeTray === 'live' || activeTray === 'video' ? activeTray : null}
                    onActiveTrayChange={tray => setActiveTray(tray)}
                    pickImageRef={pickImageRef}
                    onPreviewSummaryChange={setWorkbenchSummary}
                    mediaPort={port.media}
                    motionPort={port.motion}
                    operationContext={{ expectedAuthorId: authorId, expectedEpoch: snapshot.epoch }}
                    initialAssets={initialAssets}
                    initialExternalVideos={initialExternalVideos}
                    disabled={mediaLocked}
                    onAttachmentsChange={(ids, pending, dirty) => {
                      if (dirty) mediaDirtyRef.current = true;
                      if (dirty || mediaManifestStatus === 'ready') {
                        setAttachmentIds(ids);
                      }
                      setHasPendingUploads(pending);
                    }}
                  />
                </Suspense>
              </div>

              <div className="cw-tray community-social-composer-style" role="region" aria-label="纯文本封面样式" hidden={activeTray !== 'cover' || undefined}>
                <div className="cw-tray-head">
                  <strong>纯文本封面卡（L2 弯月标识）</strong>
                  <button
                    type="button"
                    className="m3e-btn m3e-btn--outlined m3e-btn--compact"
                    disabled={writeLocked}
                    onClick={() => {
                      if (isCoverActive) {
                        setCoverEnabled(false);
                        setCover(value => ({ ...value, title: '', subtitle: null }));
                      } else {
                        setCoverEnabled(true);
                      }
                    }}
                  >
                    {isCoverActive ? '已启用 · 点击关闭' : '点击启用封面'}
                  </button>
                </div>
                <div className="cw-tray-input-row">
                  <label className="community-social-composer-title">
                    <span className="sr-only">标题（选填）</span>
                    <input
                      className="cw-input"
                      type="text"
                      value={cover.title}
                      maxLength={COVER_TITLE_MAX_LENGTH * 2}
                      name="composer-title"
                      autoComplete="off"
                      placeholder="标题（选填）"
                      disabled={writeLocked || undefined}
                      onChange={event => updateCover({ title: event.target.value })}
                    />
                  </label>
                  <label className="community-composer-field">
                    <span className="sr-only">副文案（选填）</span>
                    <input
                      className="cw-input"
                      type="text"
                      value={cover.subtitle ?? ''}
                      maxLength={COVER_SUBTITLE_MAX_LENGTH * 2}
                      autoComplete="off"
                      placeholder="副文案（选填，显示在封面短句下方）"
                      disabled={writeLocked || undefined}
                      onChange={event => updateCover({ subtitle: event.target.value || null })}
                    />
                  </label>
                </div>
                <fieldset className="community-choice-field" disabled={writeLocked || undefined}>
                  <legend>封面模板</legend>
                  <div className="community-choice-row">
                    {COVER_TEMPLATES.map(template => <button key={template} type="button" aria-pressed={cover.template === template}
                      className={cover.template === template ? 'is-selected' : ''} disabled={writeLocked || undefined}
                      onClick={() => updateCover({ template })}>{templateNames[template]}</button>)}
                  </div>
                </fieldset>
                <CoverOptionGroups cover={cover} disabled={writeLocked} onChange={updateCover} />
              </div>

              <form className="community-cover-form community-social-composer-submit cw-action-bar" aria-busy={busy} onSubmit={event => { event.preventDefault(); void save('submit_for_review'); }}>
                <div className="cw-policy-meta">
                  <span className="cw-policy-dot" data-tone={policyTone} aria-hidden="true" />
                  {knownPost ? (
                    <span className="cw-status-badge" data-own-post-status={knownPost.status}>{ownPostLabel(knownPost)}</span>
                  ) : (
                    <span>{policyStatusLabel}</span>
                  )}
                </div>
                <div className="cw-action-buttons community-composer-actions">
                  {mediaManifestStatus === 'error' && <button type="button" className="m3e-btn m3e-btn--outlined m3e-btn--compact community-composer-secondary" disabled={busy} onClick={() => setMediaAttempt(v => v + 1)}>重试读取附件清单</button>}
                  {showPolicyRetry && <button type="button" className="m3e-btn m3e-btn--outlined m3e-btn--compact community-composer-secondary" disabled={busy} onClick={() => setPolicyAttempt(value => value + 1)}>刷新投稿规则</button>}
                  {state.needsRefresh && <button type="button" className="m3e-btn m3e-btn--outlined m3e-btn--compact" disabled={busy} onClick={() => { void refreshVersion(); }}>刷新当前版本并核对</button>}
                  {state.unconfirmed && <button type="button" className="m3e-btn m3e-btn--outlined m3e-btn--compact" disabled={busy} onClick={() => { void save('save_draft', true); }}>使用原操作标识确认结果</button>}
                  <button type="button" className="m3e-btn m3e-btn--tonal community-composer-secondary" disabled={sendLocked} onClick={() => { void save('save_draft'); }}>存草稿</button>
                  <button type="submit" className="m3e-btn m3e-btn--filled" disabled={sendLocked} onClick={event => { event.preventDefault(); void save('submit_for_review'); }}>{publishLabel}</button>
                </div>
              </form>
            </div>
          </div>
        </div>

        <div className="cw-preview-slot" inert={(!mobilePreview && previewHidden) || undefined}>
          <aside className="cw-preview-pane" id={previewPaneId} aria-label="瀑布流卡片实时预览">
            <div className="cw-preview-head">
              <div className="cw-preview-kicker">
                <span>现地笔记</span>
                <strong>瀑布流卡片预览</strong>
              </div>
              <button
                type="button"
                className="m3e-btn m3e-btn--tonal m3e-btn--compact cw-hide-preview-btn"
                aria-controls={previewPaneId}
                aria-expanded={!previewHidden}
                title="将预览卡片隐藏到右侧"
                onClick={() => setPreviewHidden(true)}
              >
                <span>收起</span>
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <rect x="3" y="4" width="18" height="16" rx="3" />
                  <path d="M15 4v16" />
                  <path d="m9 9 3 3-3 3" />
                </svg>
              </button>
            </div>

            <div className="cw-neatline-stage community-cover-preview" aria-label="封面预览">
              <i aria-hidden="true" /><i aria-hidden="true" /><i aria-hidden="true" /><i aria-hidden="true" />
              <article className="cw-live-card">
                {isCoverActive ? (
                  <TextCover cover={{ ...cover, title: cover.title || '这一晚，值得记住。' }} />
                ) : firstMediaItem && firstMediaItem.refId === null ? (
                  <div className="cw-live-card-media" style={firstMediaItem.dominantColor ? { backgroundColor: firstMediaItem.dominantColor } : undefined}>
                    {firstMediaPreview && (
                      <img src={firstMediaPreview.url} crossOrigin={firstMediaPreview.crossOrigin} alt={firstMediaItem.alt || firstMediaItem.filename} />
                    )}
                    {firstMediaIsLive && <span className="community-live-chip">LIVE</span>}
                    {imageItems.length > 1 && <span className="cw-media-count-pill">1 / {imageItems.length}</span>}
                  </div>
                ) : firstVideoItem ? (
                  <div className="cw-live-card-video">
                    <span className="cw-v-title">{firstVideoItem.filename}</span>
                    <span className="cw-v-play" aria-hidden="true">▶</span>
                    <div className="cw-v-bottom">
                      <span>播放时连接 {firstVideoItem.provider === 'youtube' ? 'YouTube' : '哔哩哔哩'}。</span>
                      <span className="cw-v-link">在 {firstVideoItem.provider === 'youtube' ? 'YouTube' : '哔哩哔哩'} 打开</span>
                    </div>
                  </div>
                ) : null}
                <div className="cw-live-card-body">
                  <p className="cw-live-card-text">{body || '你在左侧写下的文字会实时同步到这张瀑布流卡片里…'}</p>
                  <div className="cw-live-card-meta">
                    <span>{snapshot.author?.displayName || '当前作者'}</span>
                    <time>JUST NOW</time>
                  </div>
                </div>
              </article>
            </div>
            <p className="cw-preview-foot">随正文、首图、外链视频封面或 L2 弯月文字封面实时联动。</p>
          </aside>
        </div>

        <button
          type="button"
          className="cw-preview-dock-tab"
          aria-controls={previewPaneId}
          aria-expanded={!previewHidden}
          inert={!previewHidden || undefined}
          title="展开右侧实时卡片预览"
          onClick={() => setPreviewHidden(false)}
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="m15 18-6-6 6-6" />
          </svg>
          <span className="dock-dot" aria-hidden="true" />
          <span className="dock-label">预览卡片</span>
        </button>
      </div>
    </>}
  </section>;
}
