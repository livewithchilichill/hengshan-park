import { Suspense, lazy, useEffect, useId, useRef, useState } from 'react';
import type {
  CoverSpec,
  ModerationPolicySnapshot,
  PerformancePolicy,
  PostWriteIntent,
  ReviewState,
} from '@lwcc/contracts/v2';
import type {
  OwnPostRevisionView,
  PostRevisionWriteReceipt,
  SavePostRevisionCommand,
} from '@lwcc/contracts/posts-edit-v2';
import type { MediaAssetView } from '@lwcc/contracts/media-v2';
import { CommunitySessionError } from '../../lib/community-session-v2';
import type { CommunitySessionPort, CommunitySessionSnapshot } from '../../lib/community-session-v2';
import type { CommunityExternalVideoView } from '../../lib/community-motion-v2';
import { TextCover } from './Feed';
import { CoverOptionGroups } from './CoverOptionGroups';
import { MediaGallery, galleryItemsFromAssetViews } from './MediaGallery';

const LazyMediaUploadDrawer = lazy(() => import('./MediaUploadDrawer'));
import { createPostRevisionWriter } from './post-revisions';
import { postingPolicyMessageV2 } from './own-posts-v2';
import { DOCK_ESCAPE_PRIORITY, useDockEscapeLayer } from './dock-escape';
import { noteRevisionReceiptMessage, useCommunityFeedback } from './NoteFeedback';
import {
  COVER_SUBTITLE_MAX_LENGTH,
  COVER_TEMPLATES,
  COVER_TITLE_MAX_LENGTH,
  POST_BODY_MAX_LENGTH,
  coverPreviewSeed,
  createCoverSpecDraft,
  validateCoverForPost,
  validatePostBody,
} from './cover-spec';
import type {
  CoverAlignment,
  CoverAspect,
  CoverPalette,
  CoverSpecDraft,
  CoverTemplate,
} from './cover-spec';

const templateNames: Record<CoverTemplate, string> = {
  'moon-note': '弯月便签',
  'moon-orbit': '轨道回声',
  'tour-ticket': '巡演票根',
};
const paletteNames: Record<CoverPalette, string> = {
  'cream-moss': '奶油苔绿',
  'night-ink': '夜航墨绿',
  'chili-rust': '辣椒锈红',
};
const alignmentNames: Record<CoverAlignment, string> = {
  start: '左对齐',
  center: '居中',
};
const aspectNames: Record<CoverAspect, string> = {
  '4:5': '4:5 竖版',
  '1:1': '1:1 方形',
};

type RevisionWriter = ReturnType<typeof createPostRevisionWriter>;
type RevisionWriterState = ReturnType<RevisionWriter['getSnapshot']>;

function asError(value: unknown): Error {
  return value instanceof Error ? value : new Error('修订服务暂未就绪，请稍后重试。');
}

function initialWriterState(view: OwnPostRevisionView): RevisionWriterState {
  return {
    view,
    busy: false,
    unconfirmed: false,
    needsRefresh: false,
    refreshing: false,
    receipt: null,
    error: null,
    readError: null,
  };
}

function initialCover(cover: CoverSpec | null): CoverSpecDraft | null {
  return cover ? { ...cover } : null;
}

function characters(value: string | null): number {
  return value === null ? 0 : Array.from(value).length;
}

function reviewStateName(state: ReviewState): string {
  if (state === 'not_submitted') return '草稿 · 尚未提交';
  if (state === 'pending_review') return '待人工审核';
  if (state === 'rejected') return '已驳回 · 可修订';
  return '审核通过';
}

function policyStatus(policy: ModerationPolicySnapshot | null): string {
  if (policy === null) return '尚未提交，未绑定审核政策';
  const mode = policy.mode === 'pre_moderation' ? '发布前审核' : '发布后审核';
  return `${mode} · 公演政策第 ${policy.performancePolicyRevision} 版 · 全局审核第 ${policy.globalModerationRevision} 版`;
}

function publicationStatus(basis: 'human_approved' | 'post_moderation_policy'): string {
  return basis === 'human_approved' ? '人工审核通过后公开' : '依发布后审核政策公开';
}

function revisionEditBlock(view: OwnPostRevisionView, snapshot: CommunitySessionSnapshot): string | null {
  if (!snapshot.isAuthenticated || !snapshot.author || snapshot.author.id !== view.authorId) {
    return '当前账号身份或修订权限已变化，私稿编辑内容已清理。';
  }
  if (view.status === 'hidden') return '这篇笔记已隐藏，当前记录和公开状态均只读。';
  if (view.current.reviewState === 'pending_review') return '当前记录正在人工审核，待审核完成前只读。';
  if (view.current.revision >= Number.MAX_SAFE_INTEGER || view.stateRevision >= Number.MAX_SAFE_INTEGER) {
    return '当前版本已达到可修订上限，只读。';
  }
  if (!view.capabilities.editPublishedRevisions) return '当前账号没有修订已公开笔记的权限，只读。';
  return null;
}

function observationSignature(view: OwnPostRevisionView | null): string {
  if (view === null) return '';
  return JSON.stringify([
    view.status,
    view.stateRevision,
    view.current.revision,
    view.current.reviewState,
    view.current.body,
    view.current.cover,
    view.current.attachmentIds,
    view.current.submittedAt,
    view.current.reviewedAt,
    view.current.submittedPolicy,
    view.current.authorFeedback,
    view.publicationRule,
    view.public?.revision ?? null,
    view.public?.body ?? null,
    view.public?.cover ?? null,
    view.public?.attachmentIds ?? null,
    view.public?.publicationRule ?? null,
    view.public?.publicationBasis ?? null,
    view.public?.submittedPolicy ?? null,
  ]);
}

function requestIdOf(error: Error | null): string | undefined {
  return error instanceof CommunitySessionError ? error.requestId : undefined;
}

function RevisionContent({ body, cover }: { body: string; cover: CoverSpec | null }) {
  return <>
    <div className="community-cover-preview" aria-label="版本封面">
      {cover ? <TextCover cover={cover} /> : <p>此版本没有封面。</p>}
    </div>
    {cover && <p className="community-post-body">
      封面：{templateNames[cover.template]} · {paletteNames[cover.palette]} · {alignmentNames[cover.align]} · {aspectNames[cover.aspect]} · 标识 {cover.seed}
    </p>}
    <p className="community-post-body">{body}</p>
  </>;
}

export interface PostRevisionEditorProps {
  port: CommunitySessionPort;
  snapshot: CommunitySessionSnapshot;
  initialView: OwnPostRevisionView;
  performanceLabel: string;
  active: boolean;
  refreshToken: number;
  onClose: () => void;
  onPendingChange?: (pending: boolean) => void;
  onConfirmed?: (receipt: PostRevisionWriteReceipt) => void;
  onObserved?: () => void;
}

export function PostRevisionEditor({
  port,
  snapshot,
  initialView,
  performanceLabel,
  active,
  refreshToken,
  onClose,
  onPendingChange,
  onConfirmed,
  onObserved,
}: PostRevisionEditorProps) {
  const feedback = useCommunityFeedback();
  const idPrefix = useId().replace(/[^A-Za-z0-9_-]/g, '') || 'post-revision';
  const titleId = `${idPrefix}-title`;
  const statusId = `${idPrefix}-status`;
  const titleRef = useRef<HTMLHeadingElement>(null);
  const initialViewRef = useRef(initialView);
  initialViewRef.current = initialView;
  const callbacks = useRef({ onPendingChange, onConfirmed, onObserved });
  callbacks.current = { onPendingChange, onConfirmed, onObserved };

  const authorId = snapshot.author?.id ?? '';
  const identityValid = snapshot.isAuthenticated
    && authorId !== ''
    && authorId === initialView.authorId;
  const contextKey = identityValid
    ? `${authorId}:${snapshot.epoch}:${initialView.postId}`
    : '';
  const [writerState, setWriterState] = useState<{
    contextKey: string;
    value: RevisionWriterState;
  }>(() => ({
    contextKey,
    value: initialWriterState(initialView),
  }));
  const writerRef = useRef<RevisionWriter | null>(null);
  const writerContextRef = useRef('');
  const reportedPendingRef = useRef(false);
  const observedViewRef = useRef<OwnPostRevisionView | null>(initialView);
  const [body, setBody] = useState(initialView.current.body);
  const [cover, setCover] = useState<CoverSpecDraft | null>(() => initialCover(initialView.current.cover));
  const [attachmentIds, setAttachmentIds] = useState<string[]>(() => [...initialView.current.attachmentIds]);
  const [hasPendingUploads, setHasPendingUploads] = useState(false);
  const [currentAssets, setCurrentAssets] = useState<readonly MediaAssetView[]>([]);
  const [currentExternalVideos, setCurrentExternalVideos] = useState<readonly CommunityExternalVideoView[]>([]);
  const [mediaManifestStatus, setMediaManifestStatus] = useState<'loading' | 'ready' | 'error'>(
    () => (identityValid && port.media ? 'loading' : 'ready'),
  );
  const [mediaManifestError, setMediaManifestError] = useState<string | null>(null);
  const [mediaAttempt, setMediaAttempt] = useState(0);
  const mediaDirtyRef = useRef(false);
  const [editorError, setEditorError] = useState<Error | null>(null);

  const policyContextKey = identityValid
    ? `${contextKey}:${initialView.performanceId}`
    : '';
  const [policyState, setPolicyState] = useState<{
    contextKey: string;
    loading: boolean;
    value: PerformancePolicy | null;
    error: Error | null;
  }>(() => ({
    contextKey: policyContextKey,
    loading: identityValid,
    value: null,
    error: null,
  }));
  const [policyAttempt, setPolicyAttempt] = useState(0);
  const currentPolicyKey = identityValid
    ? `${policyContextKey}:${policyAttempt}`
    : '';
  const policyEntry = policyState.contextKey === currentPolicyKey ? policyState : null;
  const policy = policyEntry?.value ?? null;
  const policyLoading = policyEntry?.loading ?? identityValid;
  const policyError = policyEntry?.error ?? null;
  const lastRefreshToken = useRef(refreshToken);

  useDockEscapeLayer(active, DOCK_ESCAPE_PRIORITY.editor, onClose);

  useEffect(() => {
    if (!active) return;
    titleRef.current?.focus({ preventScroll: true });
  }, [active, contextKey]);

  useEffect(() => {
    if (!identityValid || contextKey === '') return;
    const writer = createPostRevisionWriter(
      port,
      {
        expectedAuthorId: authorId,
        expectedEpoch: snapshot.epoch,
      },
      initialViewRef.current,
    );
    writerRef.current = writer;
    writerContextRef.current = contextKey;
    reportedPendingRef.current = false;
    observedViewRef.current = initialViewRef.current;
    setWriterState({ contextKey, value: writer.getSnapshot() });
    setBody(initialViewRef.current.current.body);
    setCover(initialCover(initialViewRef.current.current.cover));
    setAttachmentIds([...initialViewRef.current.current.attachmentIds]);
    setEditorError(null);
    try {
      callbacks.current.onPendingChange?.(false);
    } catch {
      // Parent navigation state cannot alter editor completion.
    }

    const unsubscribe = writer.subscribe(() => {
      if (writerRef.current !== writer || writerContextRef.current !== contextKey) return;
      const next = writer.getSnapshot();
      setWriterState({ contextKey, value: next });
      const pending = next.busy || next.unconfirmed || next.needsRefresh;
      if (reportedPendingRef.current !== pending) {
        reportedPendingRef.current = pending;
        try {
          callbacks.current.onPendingChange?.(pending);
        } catch {
          // Parent navigation state cannot alter writer state.
        }
      }
      const previousSignature = observationSignature(observedViewRef.current);
      const nextSignature = observationSignature(next.view);
      if (previousSignature !== nextSignature) {
        observedViewRef.current = next.view;
        try {
          callbacks.current.onObserved?.();
        } catch {
          // Observation callbacks cannot alter trusted state.
        }
      }
    });

    return () => {
      unsubscribe();
      writer.dispose();
      if (writerRef.current === writer) writerRef.current = null;
      if (writerContextRef.current === contextKey) writerContextRef.current = '';
      reportedPendingRef.current = false;
      try {
        callbacks.current.onPendingChange?.(false);
      } catch {
        // Cleanup still completes even when the parent has already gone away.
      }
    };
  }, [authorId, contextKey, identityValid, port, snapshot.epoch]);

  useEffect(() => {
    if (identityValid) return;
    setBody('');
    setAttachmentIds([]);
    setCurrentAssets([]);
    setCurrentExternalVideos([]);
    setEditorError(null);
  }, [identityValid]);

  const currentRevisionNumber = writerState.contextKey === contextKey
    ? (writerState.value.view?.current.revision ?? initialView.current.revision)
    : initialView.current.revision;

  useEffect(() => {
    mediaDirtyRef.current = false;
    setCurrentAssets([]);
    setCurrentExternalVideos([]);
    setMediaManifestError(null);
    if (!identityValid || !port.media || !authorId) {
      setMediaManifestStatus('ready');
      return;
    }
    setMediaManifestStatus('loading');
    const controller = new AbortController();
    void port.media.getPostMedia(initialViewRef.current.postId, {
      expectedAuthorId: authorId,
      expectedEpoch: snapshot.epoch,
      signal: controller.signal,
    }).then(manifest => {
      if (controller.signal.aborted) return;
      setCurrentAssets(manifest.attachments);
      setCurrentExternalVideos(manifest.externalVideos ?? []);
      if (!mediaDirtyRef.current) {
        // S5 §6.2: the outbound attachmentIds preserve the manifest order — media
        // assets first, then the extv_ refs bound to this revision.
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
          ? `当前修订附件清单读取失败：${failure.message} 为防止丢失原有附件，已暂停保存和提交。`
          : '当前修订附件清单读取失败，为防止丢失原有附件，已暂停保存和提交。',
      );
    });
    return () => controller.abort();
  }, [authorId, identityValid, port, snapshot.epoch, initialView.postId, currentRevisionNumber, mediaAttempt]);

  useEffect(() => {
    if (!identityValid || currentPolicyKey === '') return;
    const controller = new AbortController();
    setPolicyState({ contextKey: currentPolicyKey, loading: true, value: null, error: null });
    void port.policy(initialViewRef.current.performanceId, { signal: controller.signal }).then(value => {
      if (!controller.signal.aborted) {
        setPolicyState({ contextKey: currentPolicyKey, loading: false, value, error: null });
      }
    }).catch(failure => {
      if (!controller.signal.aborted) {
        setPolicyState({
          contextKey: currentPolicyKey,
          loading: false,
          value: null,
          error: asError(failure),
        });
      }
    });
    return () => controller.abort();
  }, [currentPolicyKey, identityValid, port]);

  useEffect(() => {
    if (!active || lastRefreshToken.current === refreshToken) return;
    lastRefreshToken.current = refreshToken;
    const writer = writerRef.current;
    if (!writer || writerContextRef.current !== contextKey) return;
    const next = writer.getSnapshot();
    if (next.busy || next.unconfirmed || next.needsRefresh || next.refreshing) return;
    void writer.refreshCurrent().catch(() => {
      // The writer keeps read failures separate from confirmed write receipts.
    });
  }, [active, contextKey, refreshToken]);

  const state = writerState.contextKey === contextKey ? writerState.value : null;
  const view = state?.view ?? initialView;
  const readOnlyReason = !port.postRevisions
    ? '笔记修订服务尚未接通，当前记录只读。'
    : identityValid
      ? revisionEditBlock(view, snapshot)
      : '当前账号身份或修订权限已变化，私稿编辑内容已清理。';
  const canEdit = readOnlyReason === null;
  const policyBlock = policy ? postingPolicyMessageV2(policy) : null;
  const policyGate = policyLoading
    ? '正在读取这场公演的投稿政策。'
    : policyError
      ? `投稿政策读取失败：${policyError.message}`
      : policyBlock;
  const controlsDisabled = !canEdit
    || !!policyGate
    || state?.busy === true
    || state?.unconfirmed === true
    || state?.needsRefresh === true
    || state?.refreshing === true;
  const displayedError = editorError ?? state?.error ?? null;
  const displayedRequestId = requestIdOf(displayedError)
    ?? requestIdOf(policyError)
    ?? requestIdOf(state?.readError ?? null);
  function currentWriter(): RevisionWriter | null {
    const writer = writerRef.current;
    return writer && writerContextRef.current === contextKey ? writer : null;
  }

  function isCurrentWriter(writer: RevisionWriter): boolean {
    return writerRef.current === writer && writerContextRef.current === contextKey;
  }

  function clearEditorError() {
    setEditorError(null);
  }

  function updateCover(update: Partial<CoverSpecDraft>) {
    setCover(value => value ? { ...value, ...update } : value);
    clearEditorError();
  }

  function addCover() {
    setCover(createCoverSpecDraft(coverPreviewSeed(initialViewRef.current.performanceId)));
    clearEditorError();
  }

  function removeCover() {
    setCover(null);
    clearEditorError();
  }

  function refreshAfterReceipt(writer: RevisionWriter) {
    void writer.refreshCurrent().then(view => {
      if (view && isCurrentWriter(writer)) writer.replaceCurrent(view);
    }).catch(() => {
      // A failed current GET does not invalidate the already confirmed write receipt.
    });
  }

  function write(intent: PostWriteIntent) {
    const writer = currentWriter();
    if (!writer || controlsDisabled) return;
    const latest = writer.getSnapshot();
    if (latest.busy || latest.unconfirmed || latest.needsRefresh || latest.refreshing || !latest.view) return;
    if (revisionEditBlock(latest.view, snapshot) !== null || policy === null) return;
    const blocked = postingPolicyMessageV2(policy);
    if (blocked) {
      setEditorError(new Error(blocked));
      return;
    }

    if (mediaManifestStatus !== 'ready') {
      setEditorError(new Error(mediaManifestError ?? '正在读取当前修订附件清单，请稍候再试。'));
      return;
    }
    if (hasPendingUploads) {
      setEditorError(new Error('图片仍在上传中，请等待上传完成后再保存或提交。'));
      return;
    }

    let command: SavePostRevisionCommand;
    try {
      const validBody = validatePostBody(body);
      const validCover = cover === null ? null : validateCoverForPost(cover);
      const uniqueAttachmentIds = [...new Set(attachmentIds)];
      command = {
        body: validBody,
        cover: validCover,
        attachmentIds: uniqueAttachmentIds,
        intent,
        expectedRevision: latest.view.current.revision,
        expectedStateRevision: latest.view.stateRevision,
        expectedPolicyRevision: policy.revision,
        expectedGlobalModerationRevision: policy.globalModerationRevision,
      };
    } catch (failure) {
      setEditorError(asError(failure));
      return;
    }

    setEditorError(null);
    const pending = writer.write(command);
    void pending.then(receipt => {
      if (!receipt || !isCurrentWriter(writer)) return;
      refreshAfterReceipt(writer);
      feedback.show({ message: noteRevisionReceiptMessage(receipt) });
      try {
        callbacks.current.onConfirmed?.(receipt);
      } catch {
        // The confirmed transport receipt remains successful if a parent callback throws.
      }
    }).catch(failure => {
      if (isCurrentWriter(writer)) setEditorError(asError(failure));
    });
  }

  function confirmOriginal() {
    const writer = currentWriter();
    if (!writer || writer.getSnapshot().busy || !writer.getSnapshot().unconfirmed) return;
    setEditorError(null);
    void writer.confirmOriginal().then(receipt => {
      if (!receipt || !isCurrentWriter(writer)) return;
      refreshAfterReceipt(writer);
      feedback.show({ message: noteRevisionReceiptMessage(receipt) });
      try {
        callbacks.current.onConfirmed?.(receipt);
      } catch {
        // The confirmed transport receipt remains successful if a parent callback throws.
      }
    }).catch(failure => {
      if (isCurrentWriter(writer)) setEditorError(asError(failure));
    });
  }

  function refreshCurrent() {
    const writer = currentWriter();
    if (!writer) return;
    const latest = writer.getSnapshot();
    if (latest.busy || latest.unconfirmed || latest.refreshing) return;
    const refreshPolicy = latest.needsRefresh;
    setEditorError(null);
    void writer.refreshCurrent().then(view => {
      if (view && isCurrentWriter(writer)) {
        writer.replaceCurrent(view);
        if (refreshPolicy) setPolicyAttempt(value => value + 1);
      }
    }).catch(() => {
      // The writer exposes GET failures through readError, separate from write errors.
    });
  }

  if (!identityValid || state === null || state.view === null) {
    return <section className="community-composer" aria-labelledby={titleId}>
      <header className="community-composer-heading">
        <div>
          <h3 id={titleId} ref={titleRef} tabIndex={-1}>修订编辑状态已清理</h3>
          <p>账号或权限已变化。请在「我的笔记」重新打开可编辑的记录。</p>
        </div>
        <button type="button" className="community-composer-close" onClick={onClose}>返回我的笔记</button>
      </header>
    </section>;
  }

  const activeState = state;
  const actionMessage = displayedError?.message ?? readOnlyReason ?? policyGate
    ?? (activeState.busy ? '正在保存修订稿…' : null);

  return <section className="community-composer" aria-labelledby={titleId} aria-busy={activeState.busy || activeState.refreshing}>
    <header className="community-composer-heading">
      <div>
        <h3 id={titleId} ref={titleRef} tabIndex={-1}>修订笔记</h3>
        <p>{performanceLabel}</p>
      </div>
      <button type="button" className="community-composer-close" onClick={onClose}>返回我的笔记</button>
    </header>

    <div className="community-composer-identity" role="status">
      当前账号：{snapshot.author!.displayName}
    </div>

    <section className="community-own-post" aria-labelledby={`${idPrefix}-current`} style={{ marginBottom: 18 }}>
      <header>
        <h4 id={`${idPrefix}-current`}>当前记录</h4>
        <span>正文第 {view.current.revision} 版 · {reviewStateName(view.current.reviewState)}</span>
      </header>
      <RevisionContent body={view.current.body} cover={view.current.cover} />
      {currentAssets.length > 0 && (
        <MediaGallery items={galleryItemsFromAssetViews(currentAssets)} mode="gallery" label="当前记录图片" />
      )}
      {view.current.authorFeedback && <section aria-label="作者审核反馈">
        <h5>审核反馈</h5>
        <p className="community-post-body">{view.current.authorFeedback}</p>
      </section>}
      <details className="community-revision-disclosure">
        <summary>版本与审核详情</summary>
        <p>状态第 {view.stateRevision} 版</p>
        <p>提交时政策：{policyStatus(view.current.submittedPolicy)}</p>
        {view.current.reviewedAt && <p><time dateTime={view.current.reviewedAt}>{view.current.reviewedAt}</time> 审核</p>}
        {view.public && <>
          <p>公开依据：{publicationStatus(view.public.publicationBasis)}</p>
          <p>公开版本政策：{policyStatus(view.public.submittedPolicy)}</p>
        </>}
      </details>
    </section>

    <section className="community-cover-editor-grid" aria-label="当前公开版与修改稿对照">
      <article className="community-own-post" aria-labelledby={`${idPrefix}-public`}>
        <header>
          <h4 id={`${idPrefix}-public`}>当前公开版</h4>
          {view.public && <span>正文第 {view.public.revision} 版</span>}
        </header>
        {view.public
          ? <RevisionContent body={view.public.body} cover={view.public.cover} />
          : <p role="status">当前没有公开版。</p>}
      </article>

      <form className="community-own-post community-cover-form" aria-label="修改稿编辑器" noValidate
        onKeyDown={event => {
          if (event.key === 'Enter' && (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229)) {
            event.preventDefault();
          }
        }}
        onSubmit={event => { event.preventDefault(); write('submit_for_review'); }}>
        <header>
          <h4>修改稿</h4>
          <span>{canEdit ? viewerStateLabel(view.current.reviewState) : '只读'}</span>
        </header>

        <fieldset className="community-composer-controls" disabled={controlsDisabled}>
          <div className="community-cover-fields">
            {cover ? <>
              <div className="community-cover-editor-toolbar">
                <span>封面文字与版式</span>
                <button type="button" className="community-composer-secondary" onClick={removeCover}>
                  移除封面
                </button>
              </div>

              <fieldset className="community-choice-field">
                <legend>封面模板</legend>
                <div className="community-choice-row" role="group" aria-label="封面模板">
                  {COVER_TEMPLATES.map(template => <button
                    key={template}
                    type="button"
                    style={{ minHeight: 44 }}
                    aria-pressed={cover.template === template}
                    className={cover.template === template ? 'is-selected' : ''}
                    onClick={() => updateCover({ template })}
                  >{templateNames[template]}</button>)}
                </div>
              </fieldset>

              <label className="community-composer-field">
                <span>封面短句 <small>{characters(cover.title)}/{COVER_TITLE_MAX_LENGTH}</small></span>
                <input
                  value={cover.title}
                  maxLength={COVER_TITLE_MAX_LENGTH * 2}
                  autoComplete="off"
                  aria-describedby={statusId}
                  placeholder="例如：最后一首歌之后"
                  onChange={event => {
                    updateCover({ title: event.target.value });
                  }}
                />
              </label>

              <label className="community-composer-field">
                <span>副文案 <small>{characters(cover.subtitle)}/{COVER_SUBTITLE_MAX_LENGTH}</small></span>
                <input
                  value={cover.subtitle ?? ''}
                  maxLength={COVER_SUBTITLE_MAX_LENGTH * 2}
                  autoComplete="off"
                  placeholder="可留空"
                  onChange={event => {
                    updateCover({ subtitle: event.target.value });
                  }}
                />
              </label>
            </> : <section className="community-cover-null-editor" aria-label="修改稿没有封面">
              <div>
                <h5>此版本没有封面</h5>
              </div>
              <button type="button" onClick={addCover}>添加封面</button>
            </section>}

            <label className="community-composer-field">
              <span>正文 <small>{characters(body)}/{POST_BODY_MAX_LENGTH}</small></span>
              <textarea
                value={body}
                rows={7}
                maxLength={POST_BODY_MAX_LENGTH * 2}
                aria-describedby={statusId}
                placeholder="写下修改后的笔记…"
                onChange={event => {
                  setBody(event.target.value);
                  clearEditorError();
                }}
              />
            </label>

            {cover && <CoverOptionGroups cover={cover} disabled={controlsDisabled} onChange={updateCover} />}
          </div>

          {cover && <aside className="community-cover-preview" aria-label="修改稿封面预览">
            <span>封面预览</span>
            <TextCover cover={{ ...cover, title: cover.title || '这一晚，值得记住。' }} />
          </aside>}

          <Suspense fallback={<p className="community-media-upload-note" role="status">正在加载图片上传组件…</p>}>
            <LazyMediaUploadDrawer
              key={view.postId}
              mediaPort={port.media}
              motionPort={port.motion}
              operationContext={{ expectedAuthorId: authorId, expectedEpoch: snapshot.epoch }}
              initialAssets={currentAssets}
              initialExternalVideos={currentExternalVideos}
              disabled={controlsDisabled || mediaManifestStatus !== 'ready'}
              onAttachmentsChange={(ids, pending, dirty) => {
                if (dirty) mediaDirtyRef.current = true;
                if (dirty || mediaManifestStatus === 'ready') {
                  setAttachmentIds(ids);
                }
                setHasPendingUploads(pending);
              }}
            />
          </Suspense>
        </fieldset>

        <div id={statusId} className="community-composer-status community-revision-status" role={displayedError || mediaManifestError ? 'alert' : 'status'}
          aria-live="polite" aria-atomic="true">
          {mediaManifestError && <p>{mediaManifestError}</p>}
          {mediaManifestStatus === 'loading' && <p>正在读取当前修订附件清单…</p>}
          {actionMessage && <p>{actionMessage}</p>}
          {activeState.unconfirmed && <p>上次操作的结果尚未确认。请先确认原操作，再继续编辑。</p>}
          {activeState.needsRefresh && <p>服务端版本已变化。本地正文和封面均保留；请先显式读取最新版本，再由你手动重新提交。</p>}
          {activeState.refreshing && <p>正在读取最新当前状态…</p>}
          {activeState.readError && <p>
            {activeState.receipt ? '写入回执已经确认；' : ''}当前状态读取失败：{activeState.readError.message} 历史回执和本地修改稿仍保留。
          </p>}
          {displayedRequestId && <small>请求编号：{displayedRequestId}</small>}
        </div>

        <div className="community-composer-actions">
          {canEdit && !policyLoading && policyGate && !activeState.unconfirmed && !activeState.needsRefresh && <button
            type="button"
            className="community-composer-secondary"
            disabled={activeState.busy || activeState.refreshing}
            onClick={() => {
              clearEditorError();
              setPolicyAttempt(value => value + 1);
            }}
          >{policyError ? '重试读取公演政策' : '刷新公演政策'}</button>}

          {activeState.unconfirmed ? <button
            type="button"
            disabled={activeState.busy}
            onClick={confirmOriginal}
          >使用原操作标识确认结果</button> : activeState.needsRefresh ? <button
            type="button"
            disabled={activeState.busy || activeState.refreshing}
            onClick={refreshCurrent}
          >读取最新版本并核对</button> : <>
            <button
              type="button"
              className="community-composer-secondary"
              disabled={activeState.busy || activeState.refreshing}
              onClick={refreshCurrent}
            >刷新版本</button>
            {canEdit && <>
              {mediaManifestStatus === 'error' && <button
                type="button"
                className="community-composer-secondary"
                disabled={activeState.busy || activeState.refreshing}
                onClick={() => setMediaAttempt(v => v + 1)}
              >重试读取附件清单</button>}
              <button
                type="button"
                className="community-composer-secondary"
                disabled={controlsDisabled || mediaManifestStatus !== 'ready'}
                onClick={() => write('save_draft')}
              >{activeState.busy ? '正在保存…' : '保存草稿'}</button>
              <button
                type="submit"
                disabled={controlsDisabled || mediaManifestStatus !== 'ready'}
              >提交审核</button>
            </>}
          </>}
        </div>
      </form>
    </section>

    {activeState.receipt && <section className="community-own-post" aria-labelledby={`${idPrefix}-receipt`}
      style={{ marginTop: 18 }}>
      <header>
        <h4 id={`${idPrefix}-receipt`}>历史操作回执</h4>
      </header>
      <details className="community-revision-disclosure">
        <summary>版本与操作编号</summary>
        <p>{activeState.receipt.replayed ? '已确认历史重放' : '已确认本次写入'}</p>
        <p>正文第 {activeState.receipt.post.current.revision} 版 · 状态第 {activeState.receipt.post.stateRevision} 版 · {reviewStateName(activeState.receipt.post.current.reviewState)}</p>
        <p>提交时政策：{policyStatus(activeState.receipt.post.current.submittedPolicy)}</p>
        <small>操作编号：{activeState.receipt.operationId}</small>
      </details>
    </section>}
  </section>;
}

function viewerStateLabel(state: ReviewState): string {
  if (state === 'not_submitted') return '继续完善';
  if (state === 'rejected') return '按反馈修订';
  return '创建新版本';
}
