import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { MutableRefObject } from 'react';
import { MEDIA_IMAGE_CONSTRAINTS } from '@lwcc/contracts/media-v2';
import type { MediaAssetView } from '@lwcc/contracts/media-v2';
import { LIVE_PHOTO_POLICY, parseExternalVideoUrl } from '@lwcc/contracts/motion-v2';
import type { CommunityMediaPort, CommunityMotionPort, CommunityOperationOptions } from '../../lib/community-session-v2';
import type { CommunityExternalVideoView } from '../../lib/community-motion-v2';
import { formatQuotaReset, isLivePhotoAsset } from '../../lib/community-motion-v2';
import { resolveMediaSource } from '../../lib/api-base';
import { createMediaUploadManager } from './media-upload';
import type { MediaUploadItem, MediaUploadStatus } from './media-upload';
import { createMotionUploadManager } from './motion-upload';
import type { MotionManagerState } from './motion-upload';
import { isComposingKey } from './focus';

export interface MediaWorkbenchSummary {
  readonly items: readonly MediaUploadItem[];
  readonly imageCount: number;
  readonly maxAttachments: number;
  readonly livePhotoUsed: boolean;
  readonly remainingSlots: number;
  readonly moveItem: (localId: string, direction: 'up' | 'down') => void;
  readonly removeItem: (localId: string) => void;
  readonly retryItem: (localId: string) => void;
  readonly updateAlt: (localId: string, alt: string) => Promise<boolean>;
}

export interface MediaUploadDrawerProps {
  readonly mediaPort?: CommunityMediaPort | null;
  // S5 §9.1: Live Photo pipeline + quota + external video registration.
  readonly motionPort?: CommunityMotionPort | null;
  readonly operationContext: CommunityOperationOptions;
  readonly initialAssets: readonly MediaAssetView[];
  // S5 §6.2: extv_ refs bound to the edited revision hydrate after the assets.
  readonly initialExternalVideos?: readonly CommunityExternalVideoView[];
  readonly disabled?: boolean;
  readonly onAttachmentsChange: (attachmentIds: string[], hasPending: boolean, dirty: boolean) => void;
  readonly layout?: 'standalone' | 'workbench';
  readonly activeTray?: 'live' | 'video' | null;
  readonly onActiveTrayChange?: (tray: 'live' | 'video' | null) => void;
  readonly pickImageRef?: MutableRefObject<(() => void) | null>;
  readonly onPreviewSummaryChange?: (summary: MediaWorkbenchSummary) => void;
}

const STATUS_LABELS: Record<MediaUploadStatus, string> = {
  queued: '排队中',
  preparing: '申请上传凭证…',
  uploading: '正在上传…',
  finalizing: '安全校验与剥离元数据…',
  ready: '已就绪',
  error: '上传失败',
};

const MOTION_STATUS_LABELS: Record<string, string> = {
  idle: '待上传',
  preparing: '申请上传凭证…',
  'uploading-still': '正在上传静态帧…',
  'uploading-motion': '正在上传动态视频…',
  finalizing: '安全校验与剥离元数据…',
  ready: '实况照片已就绪',
  error: '实况照片上传失败',
};

const MOTION_FILE_ACCEPT = [...LIVE_PHOTO_POLICY.allowedStillMimeTypes, ...LIVE_PHOTO_POLICY.allowedMotionMimeTypes].join(',');

function formatBytes(bytes: number): string {
  if (bytes <= 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function MediaItemRow({
  item,
  index,
  total,
  disabled,
  onMove,
  onRemove,
  onRetry,
  onUpdateAlt,
}: {
  item: MediaUploadItem;
  index: number;
  total: number;
  disabled: boolean;
  onMove: (localId: string, direction: 'up' | 'down') => void;
  onRemove: (localId: string) => void;
  onRetry: (localId: string) => void;
  onUpdateAlt: (localId: string, alt: string) => Promise<boolean>;
}) {
  const [altDraft, setAltDraft] = useState(item.alt);
  const [savingAlt, setSavingAlt] = useState(false);
  const altId = useId();

  useEffect(() => {
    setAltDraft(item.alt);
  }, [item.alt]);

  const isExternal = item.refId !== null;
  const livePhoto = isLivePhotoAsset(item.asset);
  const previewSource = item.previewUrl ? resolveMediaSource(item.previewUrl) : null;
  const aspectRatio = item.width && item.height
    ? `${item.width} / ${item.height}`
    : '1 / 1';

  return (
    <li
      className={`community-media-upload-item${isExternal ? ' is-external' : ''}`}
      data-upload-status={item.status}
      data-attachment-kind={isExternal ? 'external_video' : livePhoto ? 'motion' : 'image'}
    >
      <div
        className="community-media-upload-thumb"
        style={{
          aspectRatio,
          backgroundColor: item.dominantColor ?? '#212c3b',
        }}
      >
        {isExternal ? (
          <span className="community-media-upload-provider">
            {item.provider === 'youtube' ? 'YOUTUBE' : '哔哩哔哩'}
          </span>
        ) : previewSource ? (
          <img
            src={previewSource.url}
            crossOrigin={previewSource.crossOrigin}
            alt={item.alt || item.filename}
            width={item.width ?? undefined}
            height={item.height ?? undefined}
            loading="lazy"
          />
        ) : (
          <span>无预览</span>
        )}
        {livePhoto && <span className="community-live-chip">LIVE</span>}
      </div>

      <div className="community-media-upload-meta">
        <div className="community-media-upload-title">
          <strong>{item.filename}</strong>
          <span>
            {isExternal
              ? '外链视频'
              : `${STATUS_LABELS[item.status]}${item.status === 'uploading' && item.progress !== null ? ` ${item.progress}%` : ''}${item.sizeBytes > 0 ? ` · ${formatBytes(item.sizeBytes)}` : ''}`}
            {livePhoto ? ' · 实况照片' : ''}
          </span>
        </div>

        {!isExternal && (
          <div className="community-media-upload-alt">
            <label htmlFor={altId}>
              图片描述（alt）
              <small>
                {[...altDraft].length}/{MEDIA_IMAGE_CONSTRAINTS.maxAltTextCodePoints}
              </small>
            </label>
            <div className="community-media-upload-alt-row">
              <input
                id={altId}
                type="text"
                value={altDraft}
                disabled={disabled || savingAlt}
                maxLength={MEDIA_IMAGE_CONSTRAINTS.maxAltTextCodePoints * 2}
                placeholder="描述图片内容，便于读屏器识别"
                onChange={(event) => setAltDraft(event.target.value)}
                onBlur={() => {
                  if (altDraft !== item.alt) {
                    setSavingAlt(true);
                    void onUpdateAlt(item.localId, altDraft).finally(() => setSavingAlt(false));
                  }
                }}
              />
              <button
                type="button"
                className="community-composer-secondary"
                disabled={disabled || savingAlt || altDraft === item.alt}
                onClick={() => {
                  setSavingAlt(true);
                  void onUpdateAlt(item.localId, altDraft).finally(() => setSavingAlt(false));
                }}
              >
                {savingAlt ? '保存中…' : '保存描述'}
              </button>
            </div>
          </div>
        )}

        {item.error && (
          <p className="community-media-upload-error" role="alert">
            {item.error}
          </p>
        )}

        <div className="community-media-upload-actions">
          {item.status === 'error' && item.retryable && (
            <button
              type="button"
              disabled={disabled}
              onClick={() => onRetry(item.localId)}
            >
              重试上传
            </button>
          )}
          <button
            type="button"
            className="community-composer-secondary"
            disabled={disabled || index === 0}
            aria-label={`上移 ${item.filename}`}
            onClick={() => onMove(item.localId, 'up')}
          >
            上移
          </button>
          <button
            type="button"
            className="community-composer-secondary"
            disabled={disabled || index >= total - 1}
            aria-label={`下移 ${item.filename}`}
            onClick={() => onMove(item.localId, 'down')}
          >
            下移
          </button>
          <button
            type="button"
            className="community-composer-secondary"
            disabled={disabled}
            aria-label={`移除 ${item.filename}`}
            onClick={() => onRemove(item.localId)}
          >
            移除
          </button>
        </div>
      </div>
    </li>
  );
}

function LivePhotoSection({
  motionPort,
  disabled,
  livePhotoUsed,
  motionState,
  workbench = false,
  onPickFile,
  onStart,
  onRetry,
  onReset,
  onRetryQuota,
  onRecaptureFrame,
}: {
  motionPort: CommunityMotionPort | null | undefined;
  disabled: boolean;
  livePhotoUsed: boolean;
  motionState: MotionManagerState;
  workbench?: boolean;
  onPickFile: (file: File) => void;
  onStart: () => void;
  onRetry: () => void;
  onReset: () => void;
  onRetryQuota: () => void;
  onRecaptureFrame?: (timeSeconds: number) => void;
}) {
  const motionInputId = useId();
  const motionInputRef = useRef<HTMLInputElement>(null);
  const quota = motionState.quota;
  const blocked = disabled || !motionPort || livePhotoUsed;
  const pickingBlocked = blocked || motionState.item?.status === 'ready'
    || (motionState.item !== null && ['preparing', 'uploading-still', 'uploading-motion', 'finalizing'].includes(motionState.item.status));

  return (
    <section
      className={workbench ? 'cw-tray community-motion-uploader' : 'community-motion-uploader'}
      aria-label={workbench ? '实况照片面板' : '实况照片上传与本周额度'}
    >
      <div className={workbench ? 'cw-tray-head' : 'community-motion-uploader-header'}>
        {workbench ? (
          <>
            <strong>实况照片（每篇最多 {LIVE_PHOTO_POLICY.maxLivePhotosPerPost} 张）</strong>
            {quota !== null && (
              <span className="cw-tray-mono" data-testid="motion-quota-weekly">
                WEEKLY QUOTA {quota.usedCount} / {quota.effectiveLimit}
              </span>
            )}
          </>
        ) : (
          <div>
            <h5>实况照片</h5>
            {motionPort && !livePhotoUsed && <p>每篇最多 {LIVE_PHOTO_POLICY.maxLivePhotosPerPost} 张。可选动态照片，或配对静态图和 3 秒内的视频。</p>}
          </div>
        )}
        <div className="community-motion-uploader-picker">
          <input
            ref={motionInputRef}
            id={motionInputId}
            type="file"
            accept={MOTION_FILE_ACCEPT}
            disabled={pickingBlocked}
            className="sr-only"
            onChange={(event) => {
              const file = event.target.files?.[0];
              if (file) onPickFile(file);
              event.target.value = '';
            }}
          />
          {!workbench && (
            <button
              type="button"
              className="community-composer-secondary"
              disabled={pickingBlocked}
              onClick={() => motionInputRef.current?.click()}
            >
              {livePhotoUsed ? '已达上限' : '选择实况照片'}
            </button>
          )}
        </div>
      </div>

      {workbench && motionPort && !livePhotoUsed && (
        <p className="cw-tray-note">
          支持单张动态照片（Motion Photo），或配对静态图与 3 秒内短视频。上传完成后自动加入附件条。
        </p>
      )}
      {workbench && (
        <div>
          <button
            type="button"
            className="m3e-btn m3e-btn--tonal m3e-btn--compact"
            disabled={pickingBlocked}
            onClick={() => motionInputRef.current?.click()}
          >
            {livePhotoUsed ? '已达上限' : '选择实况文件'}
          </button>
        </div>
      )}

      {!motionPort && (
        <p className="community-media-upload-note" role="status">
          实况照片上传暂不可用。
        </p>
      )}

      {!workbench && quota !== null && (
        <ul className="community-motion-quota" data-testid="motion-quota">
          <li data-testid="motion-quota-weekly">
            本周实况额度: {quota.usedCount} / {quota.effectiveLimit}
          </li>
          <li data-testid="motion-quota-attempts">
            进行中上传: {quota.activeAttempts} / {quota.maxActiveAttempts}
          </li>
          <li data-testid="motion-quota-reset">额度重置: {formatQuotaReset(quota)}</li>
        </ul>
      )}
      {motionPort && motionState.quotaStatus === 'loading' && quota === null && (
        <p className="community-media-upload-note" role="status">正在读取本周实况额度…</p>
      )}
      {motionState.quotaStatus === 'error' && (
        <div className="community-media-upload-error" role="alert">
          <span>{motionState.quotaError ?? '本周实况额度读取失败。'}</span>
          <button type="button" className="community-composer-secondary" onClick={onRetryQuota}>
            重试读取额度
          </button>
        </div>
      )}

      {motionState.item && (
        <div className="community-motion-pair" data-motion-status={motionState.item.status}>
          {motionState.item.previewUrl && (
            <figure className="community-motion-preview" data-testid="motion-live-preview">
              <img src={motionState.item.previewUrl} alt="实况照片封面预览" />
              <span className="community-live-chip" aria-hidden="true">LIVE</span>
            </figure>
          )}
          <p>
            {motionState.item.capturingFrame
              ? '正在抽取封面帧…'
              : (MOTION_STATUS_LABELS[motionState.item.status] ?? motionState.item.status)}
            {motionState.item.stillName ? ` · 静态帧 ${motionState.item.stillName}` : ''}
            {motionState.item.motionName ? ` · 动态视频 ${motionState.item.motionName}` : ''}
          </p>
          {onRecaptureFrame && motionState.item.motionName && motionState.item.status === 'idle' && (
            <label className="community-motion-frame-scrubber">
              <span>封面关键帧</span>
              <input
                type="range"
                min={0}
                max={2.9}
                step={0.1}
                value={motionState.item.frameTimeSeconds ?? 0}
                disabled={disabled || motionState.item.capturingFrame}
                onChange={(event) => onRecaptureFrame(Number(event.target.value))}
                aria-label="选择实况封面关键帧"
              />
            </label>
          )}
          {motionState.item.error && (
            <p className="community-media-upload-error" role="alert">{motionState.item.error}</p>
          )}
          {motionState.item.status === 'idle' && motionState.hasPair && (
            <button type="button" disabled={disabled || motionState.item.capturingFrame} onClick={onStart}>开始上传实况照片</button>
          )}
          {motionState.item.status === 'idle' && !motionState.hasPair && (
            <p className="community-media-upload-note" role="status">静态帧与动态视频齐全后开始上传。</p>
          )}
          {motionState.item.status === 'error' && motionState.item.retryable && (
            <button type="button" disabled={disabled} onClick={onRetry}>重试上传实况照片</button>
          )}
          {motionState.item.status === 'ready' && (
            <p className="community-media-upload-note" role="status">已加入附件列表，可在下方调整顺序。</p>
          )}
          {(motionState.item.status === 'idle' || motionState.item.status === 'error') && (
            <button type="button" className="community-composer-secondary" onClick={onReset}>清除已选文件</button>
          )}
        </div>
      )}

      {motionState.validationError && (
        <div className="community-media-upload-error" role="alert">
          <span>{motionState.validationError}</span>
          <button
            type="button"
            className="community-composer-secondary"
            onClick={() => onReset()}
          >
            知道了
          </button>
        </div>
      )}
    </section>
  );
}

function ExternalVideoSection({
  disabled,
  registering,
  registerError,
  workbench = false,
  onRegister,
}: {
  disabled: boolean;
  registering: boolean;
  registerError: string | null;
  workbench?: boolean;
  onRegister: (url: string) => void;
}) {
  const [urlDraft, setUrlDraft] = useState('');
  const [localError, setLocalError] = useState<string | null>(null);

  function submit(): void {
    const trimmed = urlDraft.trim();
    // §6.1 front-end preflight with the frozen whitelist parser; the same parser
    // re-validates on Edge before any registration row is written.
    if (!parseExternalVideoUrl(trimmed)) {
      setLocalError('外链视频仅支持 YouTube 或 Bilibili 的标准视频页链接。');
      return;
    }
    setLocalError(null);
    setUrlDraft('');
    onRegister(trimmed);
  }

  if (workbench) {
    return (
      <section className="cw-tray community-external-video" aria-label="外链视频面板">
        <div className="cw-tray-head">
          <strong>添加外链视频</strong>
          <span className="cw-tray-note">YouTube / 哔哩哔哩</span>
        </div>
        <div className="cw-tray-input-row community-external-video-form" role="group" aria-label="添加外链视频">
          <label htmlFor="community-external-video-url" className="sr-only">视频链接</label>
          <input
            id="community-external-video-url"
            className="cw-input"
            type="url"
            value={urlDraft}
            disabled={disabled || registering}
            placeholder="粘贴 YouTube 或哔哩哔哩视频页链接…"
            onChange={(event) => {
              setUrlDraft(event.target.value);
              setLocalError(null);
            }}
            onKeyDown={(event) => {
              if (event.key !== 'Enter') return;
              event.preventDefault();
              event.stopPropagation();
              if (!isComposingKey(event.nativeEvent)) submit();
            }}
          />
          <button type="button" className="m3e-btn m3e-btn--tonal" onClick={submit} disabled={disabled || registering}>
            {registering ? '正在添加…' : '添加视频'}
          </button>
        </div>
        <p className="cw-tray-note">哔哩哔哩仅支持第 1 集。自动采集真实封面并在卡片内叠加标题、播放按钮与源站跳转链接。</p>
        {(localError || registerError) && (
          <p className="community-media-upload-error" role="alert">{localError ?? registerError}</p>
        )}
      </section>
    );
  }

  return (
    <section className="community-external-video" aria-label="外链视频（YouTube / Bilibili）">
      <h5>外链视频</h5>
      <div className="community-external-video-form" role="group" aria-label="添加外链视频">
        <label htmlFor="community-external-video-url">视频链接</label>
        <input
          id="community-external-video-url"
          type="url"
          value={urlDraft}
          disabled={disabled || registering}
          placeholder="YouTube 或哔哩哔哩视频页"
          onChange={(event) => {
            setUrlDraft(event.target.value);
            setLocalError(null);
          }}
          onKeyDown={(event) => {
            if (event.key !== 'Enter') return;
            // The drawer lives inside the post/revision form. Keep Enter scoped
            // here for both composing and committed text, never submitting the
            // surrounding form as a side effect.
            event.preventDefault();
            event.stopPropagation();
            if (!isComposingKey(event.nativeEvent)) submit();
          }}
        />
        <button type="button" onClick={submit} disabled={disabled || registering}>
          {registering ? '正在添加…' : '添加外链视频'}
        </button>
      </div>
      <small>哔哩哔哩仅支持第 1 集。</small>
      {(localError || registerError) && (
        <p className="community-media-upload-error" role="alert">{localError ?? registerError}</p>
      )}
    </section>
  );
}

export default function MediaUploadDrawer({
  mediaPort,
  motionPort,
  operationContext,
  initialAssets,
  initialExternalVideos,
  disabled = false,
  onAttachmentsChange,
  layout = 'standalone',
  activeTray = null,
  onActiveTrayChange,
  pickImageRef,
  onPreviewSummaryChange,
}: MediaUploadDrawerProps) {
  const inputId = useId();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const dirtyRef = useRef(false);
  const motionPendingRef = useRef(false);
  const claimedLiveAssetsRef = useRef<Set<string>>(new Set());
  const callbacksRef = useRef(onAttachmentsChange);
  callbacksRef.current = onAttachmentsChange;
  const previewSummaryRef = useRef(onPreviewSummaryChange);
  previewSummaryRef.current = onPreviewSummaryChange;
  const trayChangeRef = useRef(onActiveTrayChange);
  trayChangeRef.current = onActiveTrayChange;

  const manager = useMemo(
    () => createMediaUploadManager(mediaPort, operationContext),
    [mediaPort, operationContext.expectedAuthorId, operationContext.expectedEpoch],
  );
  const [state, setState] = useState(() => manager.getSnapshot());

  const motionManager = useMemo(
    () => createMotionUploadManager(motionPort, operationContext),
    [motionPort, operationContext.expectedAuthorId, operationContext.expectedEpoch],
  );
  const [motionState, setMotionState] = useState(() => motionManager.getSnapshot());

  useEffect(() => {
    dirtyRef.current = false;
    const sync = () => {
      const next = manager.getSnapshot();
      setState(next);
      callbacksRef.current(manager.getAttachmentIds(), next.hasPending || motionPendingRef.current, dirtyRef.current);
    };
    const unsubscribe = manager.subscribe(sync);
    sync();
    return () => {
      unsubscribe();
      manager.dispose();
    };
  }, [manager]);

  useEffect(() => {
    const sync = () => {
      const next = motionManager.getSnapshot();
      setMotionState(next);
      const pending = next.item !== null
        && ['preparing', 'uploading-still', 'uploading-motion', 'finalizing'].includes(next.item.status);
      if (pending !== motionPendingRef.current) {
        motionPendingRef.current = pending;
      }
      const current = manager.getSnapshot();
      callbacksRef.current(manager.getAttachmentIds(), current.hasPending || pending, dirtyRef.current);
    };
    const unsubscribe = motionManager.subscribe(sync);
    void motionManager.refreshQuota();
    return () => {
      unsubscribe();
      motionManager.dispose();
    };
  }, [motionManager, manager]);

  useEffect(() => {
    if (initialAssets.length > 0) {
      manager.hydrateExisting(initialAssets);
    }
  }, [manager, initialAssets]);

  useEffect(() => {
    if (initialExternalVideos && initialExternalVideos.length > 0) {
      manager.hydrateExternalVideos(initialExternalVideos);
    }
  }, [manager, initialExternalVideos]);

  // A finished Live Photo pipeline joins the ordered attachment list; the motion
  // manager resets so the next pair can start (§2.2 maxLivePhotosPerPost = 1).
  useEffect(() => {
    const item = motionState.item;
    if (item?.status !== 'ready' || item.asset === null) return;
    const assetId = item.asset.assetId;
    if (claimedLiveAssetsRef.current.has(assetId)) return;
    claimedLiveAssetsRef.current.add(assetId);
    dirtyRef.current = true;
    manager.addLivePhoto(item.asset);
    motionManager.reset();
    trayChangeRef.current?.(null);
  }, [motionState, manager, motionManager]);

  const remainingSlots = Math.max(0, MEDIA_IMAGE_CONSTRAINTS.maxAttachmentsPerPost - state.items.length);
  const livePhotoUsed = state.livePhotoCount >= LIVE_PHOTO_POLICY.maxLivePhotosPerPost;

  useEffect(() => {
    if (!pickImageRef) return;
    pickImageRef.current = () => {
      fileInputRef.current?.click();
    };
    return () => {
      pickImageRef.current = null;
    };
  }, [pickImageRef]);

  useEffect(() => {
    if (!previewSummaryRef.current) return;
    const imageCount = state.items.filter(item => item.refId === null).length;
    previewSummaryRef.current({
      items: state.items,
      imageCount,
      maxAttachments: MEDIA_IMAGE_CONSTRAINTS.maxAttachmentsPerPost,
      livePhotoUsed,
      remainingSlots,
      moveItem: (id, dir) => { dirtyRef.current = true; manager.moveItem(id, dir); },
      removeItem: (id) => { dirtyRef.current = true; manager.removeItem(id); },
      retryItem: (id) => { dirtyRef.current = true; manager.retryItem(id); },
      updateAlt: (id, alt) => { dirtyRef.current = true; return manager.updateAlt(id, alt); },
    });
  }, [state.items, livePhotoUsed, remainingSlots, manager]);

  function pickMotionFile(file: File): void {
    dirtyRef.current = true;
    if (LIVE_PHOTO_POLICY.allowedMotionMimeTypes.includes(file.type as never)) {
      void motionManager.setMotionFileAndCaptureStill(file);
      return;
    }
    if (file.type === 'image/jpeg') {
      void motionManager.addSingleMotionPhotoJpeg(file).then((split) => {
        if (split) return;
        // Split failed: the JPEG is still a valid static frame; keep it in the
        // still slot while preserving the missing-motion-track validation hint.
        motionManager.setStillFile(file);
      });
      return;
    }
    motionManager.setStillFile(file);
  }

  const fileInputElement = (
    <input
      ref={fileInputRef}
      id={inputId}
      type="file"
      accept={MEDIA_IMAGE_CONSTRAINTS.allowedMimeTypes.join(',')}
      multiple
      disabled={disabled || !mediaPort || remainingSlots === 0}
      className="sr-only"
      onChange={(event) => {
        const files = event.target.files ? Array.from(event.target.files) : [];
        if (files.length > 0) {
          dirtyRef.current = true;
          manager.addFiles(files);
        }
        event.target.value = '';
      }}
    />
  );

  if (layout === 'workbench') {
    return (
      <div className="cw-media-workbench-host">
        {fileInputElement}
        {state.validationError && (
          <div className="community-media-upload-error" role="alert">
            <span>{state.validationError}</span>
            <button
              type="button"
              className="community-composer-secondary"
              onClick={() => manager.clearValidationError()}
            >
              知道了
            </button>
          </div>
        )}
        {activeTray === 'live' && (
          <LivePhotoSection
            motionPort={motionPort}
            disabled={disabled}
            livePhotoUsed={livePhotoUsed}
            motionState={motionState}
            workbench
            onPickFile={pickMotionFile}
            onStart={() => { dirtyRef.current = true; motionManager.start(); }}
            onRetry={() => { dirtyRef.current = true; motionManager.start(); }}
            onReset={() => motionManager.reset()}
            onRetryQuota={() => void motionManager.refreshQuota()}
            onRecaptureFrame={(time) => { dirtyRef.current = true; void motionManager.recaptureStillFrame(time); }}
          />
        )}
        {activeTray === 'video' && (
          <ExternalVideoSection
            disabled={disabled}
            registering={motionState.registering}
            registerError={motionState.registerError}
            workbench
            onRegister={(url) => {
              dirtyRef.current = true;
              void motionManager.registerExternalVideo(url, '').then((video) => {
                if (video) {
                  manager.addExternalVideo(video);
                  trayChangeRef.current?.(null);
                }
              });
            }}
          />
        )}
      </div>
    );
  }

  return (
    <section className="community-media-uploader" aria-label="图片附件上传与管理">
      <div className="community-media-uploader-header">
        <div>
          <h5>图片附件（{state.items.length}/{MEDIA_IMAGE_CONSTRAINTS.maxAttachmentsPerPost}）</h5>
          {mediaPort && <p>JPEG、PNG、WebP 或 AVIF，单张不超过 15 MB。</p>}
        </div>
        <div className="community-media-uploader-picker">
          {fileInputElement}
          <button
            type="button"
            className="community-composer-secondary"
            disabled={disabled || !mediaPort || remainingSlots === 0}
            onClick={() => fileInputRef.current?.click()}
          >
            {remainingSlots === 0 ? '图片已达上限' : '选择图片'}
          </button>
        </div>
      </div>

      {!mediaPort && (
        <p className="community-media-upload-note" role="status">
          图片上传暂不可用。
        </p>
      )}

      {state.validationError && (
        <div className="community-media-upload-error" role="alert">
          <span>{state.validationError}</span>
          <button
            type="button"
            className="community-composer-secondary"
            onClick={() => manager.clearValidationError()}
          >
            知道了
          </button>
        </div>
      )}

      {state.items.length > 0 && (
        <ul className="community-media-upload-list">
          {state.items.map((item, index) => (
            <MediaItemRow
              key={item.localId}
              item={item}
              index={index}
              total={state.items.length}
              disabled={disabled}
              onMove={(id, dir) => { dirtyRef.current = true; manager.moveItem(id, dir); }}
              onRemove={(id) => { dirtyRef.current = true; manager.removeItem(id); }}
              onRetry={(id) => { dirtyRef.current = true; manager.retryItem(id); }}
              onUpdateAlt={(id, alt) => { dirtyRef.current = true; return manager.updateAlt(id, alt); }}
            />
          ))}
        </ul>
      )}

      <LivePhotoSection
        motionPort={motionPort}
        disabled={disabled}
        livePhotoUsed={livePhotoUsed}
        motionState={motionState}
        onPickFile={pickMotionFile}
        onStart={() => { dirtyRef.current = true; motionManager.start(); }}
        onRetry={() => { dirtyRef.current = true; motionManager.start(); }}
        onReset={() => motionManager.reset()}
        onRetryQuota={() => void motionManager.refreshQuota()}
        onRecaptureFrame={(time) => { dirtyRef.current = true; void motionManager.recaptureStillFrame(time); }}
      />

      <ExternalVideoSection
        disabled={disabled}
        registering={motionState.registering}
        registerError={motionState.registerError}
        onRegister={(url) => {
          dirtyRef.current = true;
          void motionManager.registerExternalVideo(url, '').then((video) => {
            if (video) manager.addExternalVideo(video);
          });
        }}
      />
    </section>
  );
}
