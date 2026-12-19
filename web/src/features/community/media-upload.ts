import {
  MEDIA_IMAGE_CONSTRAINTS,
} from '@lwcc/contracts/media-v2';
import type {
  MediaAssetView,
  MediaMimeType,
} from '@lwcc/contracts/media-v2';
import { LIVE_PHOTO_POLICY } from '@lwcc/contracts/motion-v2';
import type {
  CommunityMediaPort,
  CommunityOperationOptions,
} from '../../lib/community-session-v2';
import { isLivePhotoAsset } from '../../lib/community-motion-v2';
import type { CommunityExternalVideoView } from '../../lib/community-motion-v2';

export type MediaUploadStatus =
  | 'queued'
  | 'preparing'
  | 'uploading'
  | 'finalizing'
  | 'ready'
  | 'error';

export interface MediaUploadItem {
  readonly localId: string;
  readonly filename: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly status: MediaUploadStatus;
  readonly progress: number | null;
  readonly assetId: string | null;
  readonly asset: MediaAssetView | null;
  readonly alt: string;
  readonly previewUrl: string | null;
  readonly width: number | null;
  readonly height: number | null;
  readonly dominantColor: string | null;
  readonly error: string | null;
  readonly retryable: boolean;
  // S5 §6.2: `extv_` external video references join the same ordered entry list
  // so the outbound attachmentIds preserve the user arrangement; null for media
  // asset entries.
  readonly refId: string | null;
  readonly provider: 'youtube' | 'bilibili' | null;
}

export interface MediaUploadManagerState {
  readonly items: readonly MediaUploadItem[];
  readonly uploadingCount: number;
  readonly readyCount: number;
  readonly hasPending: boolean;
  readonly validationError: string | null;
  readonly livePhotoCount: number;
  readonly externalVideoCount: number;
}

export interface MediaUploadManager {
  getSnapshot(): MediaUploadManagerState;
  subscribe(listener: () => void): () => void;
  hydrateExisting(assets: readonly MediaAssetView[]): void;
  hydrateExternalVideos(videos: readonly CommunityExternalVideoView[]): void;
  addFiles(files: readonly File[], initialAlts?: readonly string[]): boolean;
  addLivePhoto(asset: MediaAssetView): boolean;
  addExternalVideo(video: CommunityExternalVideoView): boolean;
  retryItem(localId: string): void;
  updateAlt(localId: string, alt: string): Promise<boolean>;
  moveItem(localId: string, direction: 'up' | 'down'): void;
  removeItem(localId: string): void;
  clearValidationError(): void;
  getAttachmentIds(): string[];
  dispose(): void;
}

interface InternalItem {
  item: MediaUploadItem;
  file: File | null;
  objectUrl: string | null;
  controller: AbortController | null;
}

const ALLOWED_MIMES: readonly string[] = MEDIA_IMAGE_CONSTRAINTS.allowedMimeTypes;

export function validateMediaFile(file: Pick<File, 'name' | 'type' | 'size'>): string | null {
  if (!ALLOWED_MIMES.includes(file.type)) {
    return `文件“${file.name}”格式不支持，仅支持 JPEG、PNG、WebP 或 AVIF 图片。`;
  }
  if (!Number.isFinite(file.size) || file.size < 1) {
    return `文件“${file.name}”内容为空，无法上传。`;
  }
  if (file.size > MEDIA_IMAGE_CONSTRAINTS.maxInputBytes) {
    return `文件“${file.name}”超过 15,000,000 bytes 上限，请压缩后再试。`;
  }
  return null;
}

export function validateMediaAlt(alt: string): {
  readonly valid: boolean;
  readonly normalized: string;
  readonly error: string | null;
} {
  const normalized = alt.normalize('NFC');
  if (/[\uD800-\uDFFF]|[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(normalized)) {
    return { valid: false, normalized, error: '图片描述（alt）包含不支持的控制字符。' };
  }
  if ([...normalized].length > MEDIA_IMAGE_CONSTRAINTS.maxAltTextCodePoints) {
    return {
      valid: false,
      normalized,
      error: `图片描述（alt）不能超过 ${MEDIA_IMAGE_CONSTRAINTS.maxAltTextCodePoints} 个字符。`,
    };
  }
  return { valid: true, normalized, error: null };
}

function assetPreviewUrl(asset: MediaAssetView): string | null {
  if (asset.state !== 'frozen_public') {
    return asset.previewUrl
      ?? asset.variants.find(v => v.name === 'thumb')?.url
      ?? asset.variants[0]?.url
      ?? null;
  }
  return asset.variants.find(v => v.name === 'thumb')?.url
    ?? asset.variants.find(v => v.name === 'card')?.url
    ?? asset.variants[0]?.url
    ?? asset.previewUrl;
}

function toErrorMessage(error: unknown): string {
  if (error instanceof Error && error.message.trim().length > 0) {
    return error.message;
  }
  return '图片上传失败，请稍后重试。';
}

export function createMediaUploadManager(
  mediaPort: CommunityMediaPort | null | undefined,
  context: CommunityOperationOptions,
  options: {
    concurrency?: number;
    createObjectUrl?: (file: Blob) => string;
    revokeObjectUrl?: (url: string) => void;
    idFactory?: () => string;
  } = {},
): MediaUploadManager {
  const concurrency = Math.max(1, Math.min(4, options.concurrency ?? 2));
  const createObjectUrl = options.createObjectUrl ?? (
    typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function'
      ? (blob: Blob) => URL.createObjectURL(blob)
      : () => ''
  );
  const revokeObjectUrl = options.revokeObjectUrl ?? (
    typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function'
      ? (url: string) => URL.revokeObjectURL(url)
      : () => {}
  );
  const idFactory = options.idFactory ?? (() => crypto.randomUUID());

  const listeners = new Set<() => void>();
  const entries: InternalItem[] = [];
  let validationError: string | null = null;
  let activeUploads = 0;
  let disposed = false;

  let snapshot: MediaUploadManagerState = buildSnapshot();

  function buildSnapshot(): MediaUploadManagerState {
    const items = entries.map(entry => entry.item);
    const uploadingCount = items.filter(
      item => item.status === 'queued' || item.status === 'preparing' || item.status === 'uploading' || item.status === 'finalizing',
    ).length;
    const readyCount = items.filter(item => item.status === 'ready').length;
    return Object.freeze({
      items: Object.freeze(items),
      uploadingCount,
      readyCount,
      hasPending: uploadingCount > 0,
      validationError,
      livePhotoCount: items.filter(item => isLivePhotoAsset(item.asset)).length,
      externalVideoCount: items.filter(item => item.refId !== null).length,
    });
  }

  function publish(): void {
    snapshot = buildSnapshot();
    for (const listener of [...listeners]) {
      try {
        listener();
      } catch {
        // Listener errors must not break upload state updates.
      }
    }
  }

  function findEntry(localId: string): InternalItem | undefined {
    return entries.find(entry => entry.item.localId === localId);
  }

  function updateEntry(localId: string, patch: Partial<MediaUploadItem>): void {
    const entry = findEntry(localId);
    if (!entry) return;
    entry.item = Object.freeze({ ...entry.item, ...patch });
    publish();
  }

  function pumpQueue(): void {
    if (disposed || !mediaPort) return;
    while (activeUploads < concurrency) {
      const next = entries.find(entry => entry.item.status === 'queued' && entry.file !== null);
      if (!next) break;
      activeUploads++;
      void processEntry(next).finally(() => {
        activeUploads--;
        pumpQueue();
      });
    }
  }

  async function processEntry(entry: InternalItem): Promise<void> {
    const { localId } = entry.item;
    const file = entry.file;
    if (disposed || !file || !mediaPort) return;

    const controller = new AbortController();
    entry.controller = controller;
    const signal = context.signal
      ? AbortSignal.any([context.signal, controller.signal])
      : controller.signal;
    const opOptions: CommunityOperationOptions = {
      expectedAuthorId: context.expectedAuthorId,
      expectedEpoch: context.expectedEpoch,
      signal,
    };

    try {
      updateEntry(localId, { status: 'preparing', progress: null, error: null });
      const uploadMeta = await mediaPort.requestUploadUrl({
        filename: entry.item.filename || 'image',
        mimeType: entry.item.mimeType as MediaMimeType,
        sizeBytes: entry.item.sizeBytes,
      }, opOptions);
      if (disposed || signal.aborted || !findEntry(localId)) return;

      updateEntry(localId, {
        status: 'uploading',
        progress: null,
        assetId: uploadMeta.assetId,
      });
      let lastReportedPct = -1;
      const reportProgress = ({ loaded, total }: { loaded: number; total: number }) => {
        if (disposed || signal.aborted || total <= 0) return;
        const pct = Math.min(100, Math.max(0, Math.round((loaded / total) * 100)));
        if (pct === lastReportedPct) return;
        lastReportedPct = pct;
        if (findEntry(localId)?.item.status === 'uploading') {
          updateEntry(localId, { progress: pct });
        }
      };
      if (typeof mediaPort.uploadBinaryWithProgress === 'function') {
        await mediaPort.uploadBinaryWithProgress(uploadMeta.uploadUrl, uploadMeta.uploadHeaders, file, signal, reportProgress);
      } else {
        await mediaPort.uploadBinary(uploadMeta.uploadUrl, uploadMeta.uploadHeaders, file, signal);
      }
      if (disposed || signal.aborted || !findEntry(localId)) return;

      updateEntry(localId, { status: 'finalizing', progress: null });
      const finalizeAlt = findEntry(localId)?.item.alt ?? entry.item.alt;
      const asset = await mediaPort.finalizeUpload({
        assetId: uploadMeta.assetId,
        ...(finalizeAlt.trim().length > 0 ? { alt: finalizeAlt.normalize('NFC') } : {}),
      }, opOptions);
      if (disposed || signal.aborted || !findEntry(localId)) return;

      const latestLocalAlt = findEntry(localId)?.item.alt ?? finalizeAlt;
      const altChangedDuringFinalize = latestLocalAlt !== finalizeAlt;
      const remotePreview = assetPreviewUrl(asset);
      updateEntry(localId, {
        status: 'ready',
        progress: 100,
        assetId: asset.assetId,
        asset,
        alt: altChangedDuringFinalize ? latestLocalAlt : asset.alt,
        previewUrl: remotePreview ?? entry.item.previewUrl,
        width: asset.width,
        height: asset.height,
        dominantColor: asset.dominantColor,
        error: null,
        retryable: false,
      });
      if (altChangedDuringFinalize) {
        const altCheck = validateMediaAlt(latestLocalAlt);
        if (altCheck.valid) {
          void mediaPort.updateAlt(asset.assetId, altCheck.normalized, opOptions).then(updated => {
            if (!disposed && !signal.aborted && findEntry(localId)) {
              updateEntry(localId, { asset: updated, alt: updated.alt });
            }
          }).catch(altError => {
            if (!disposed && !signal.aborted && findEntry(localId)) {
              updateEntry(localId, { error: toErrorMessage(altError) });
            }
          });
        }
      }
    } catch (error) {
      if (disposed || controller.signal.aborted || !findEntry(localId)) return;
      updateEntry(localId, {
        status: 'error',
        progress: 0,
        error: toErrorMessage(error),
        retryable: true,
      });
    } finally {
      if (entry.controller === controller) {
        entry.controller = null;
      }
    }
  }

  return {
    getSnapshot: () => snapshot,
    subscribe(listener: () => void): () => void {
      if (disposed) return () => {};
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    hydrateExisting(assets: readonly MediaAssetView[]): void {
      if (disposed) return;
      const existingAssetIds = new Set(entries.map(e => e.item.assetId).filter((id): id is string => id !== null));
      let changed = false;
      for (const asset of assets) {
        if (existingAssetIds.has(asset.assetId)) continue;
        if (entries.length >= MEDIA_IMAGE_CONSTRAINTS.maxAttachmentsPerPost) break;
        existingAssetIds.add(asset.assetId);
        entries.push({
          item: Object.freeze({
            localId: `existing-${asset.assetId}`,
            filename: `${asset.assetId}.img`,
            mimeType: asset.mimeType ?? 'image/jpeg',
            sizeBytes: asset.bytes ?? 0,
            status: 'ready',
            progress: 100,
            assetId: asset.assetId,
            asset,
            alt: asset.alt,
            previewUrl: assetPreviewUrl(asset),
            width: asset.width,
            height: asset.height,
            dominantColor: asset.dominantColor,
            error: null,
            retryable: false,
            refId: null,
            provider: null,
          }),
          file: null,
          objectUrl: null,
          controller: null,
        });
        changed = true;
      }
      if (changed) publish();
    },
    // S5 §6.2 manifest hydration: extv_ refs bound to this revision re-enter the
    // ordered list after the media assets (the frozen manifest projects them as
    // two lists; relative order inside each list is preserved).
    hydrateExternalVideos(videos: readonly CommunityExternalVideoView[]): void {
      if (disposed) return;
      const existingRefIds = new Set(entries.map(e => e.item.refId).filter((id): id is string => id !== null));
      let changed = false;
      for (const video of videos) {
        if (existingRefIds.has(video.id)) continue;
        if (entries.length >= MEDIA_IMAGE_CONSTRAINTS.maxAttachmentsPerPost) break;
        existingRefIds.add(video.id);
        entries.push({
          item: Object.freeze({
            localId: `existing-${video.id}`,
            filename: video.title || video.videoId,
            mimeType: 'external/video',
            sizeBytes: 0,
            status: 'ready',
            progress: 100,
            assetId: null,
            asset: null,
            alt: '',
            previewUrl: null,
            width: null,
            height: null,
            dominantColor: null,
            error: null,
            retryable: false,
            refId: video.id,
            provider: video.provider,
          }),
          file: null,
          objectUrl: null,
          controller: null,
        });
        changed = true;
      }
      if (changed) publish();
    },
    addLivePhoto(asset: MediaAssetView): boolean {
      if (disposed) return false;
      if (!isLivePhotoAsset(asset)) return false;
      if (entries.some(entry => entry.item.assetId === asset.assetId)) return false;
      if (entries.length >= MEDIA_IMAGE_CONSTRAINTS.maxAttachmentsPerPost) {
        validationError = `每篇笔记最多附带 ${MEDIA_IMAGE_CONSTRAINTS.maxAttachmentsPerPost} 个附件（当前已有 ${entries.length} 个）。`;
        publish();
        return false;
      }
      // §2.2: maxLivePhotosPerPost is 1.
      if (entries.some(entry => isLivePhotoAsset(entry.item.asset))) {
        validationError = `每篇笔记最多附带 ${LIVE_PHOTO_POLICY.maxLivePhotosPerPost} 条实况照片。`;
        publish();
        return false;
      }
      entries.push({
        item: Object.freeze({
          localId: `live-${asset.assetId}`,
          filename: `${asset.assetId}.live`,
          mimeType: asset.mimeType ?? 'image/jpeg',
          sizeBytes: asset.bytes ?? 0,
          status: 'ready',
          progress: 100,
          assetId: asset.assetId,
          asset,
          alt: asset.alt,
          previewUrl: assetPreviewUrl(asset),
          width: asset.width,
          height: asset.height,
          dominantColor: asset.dominantColor,
          error: null,
          retryable: false,
          refId: null,
          provider: null,
        }),
        file: null,
        objectUrl: null,
        controller: null,
      });
      publish();
      return true;
    },
    addExternalVideo(video: CommunityExternalVideoView): boolean {
      if (disposed) return false;
      if (!video.id.startsWith('extv_')) return false;
      if (entries.some(entry => entry.item.refId === video.id)) return false;
      if (entries.length >= MEDIA_IMAGE_CONSTRAINTS.maxAttachmentsPerPost) {
        validationError = `每篇笔记最多附带 ${MEDIA_IMAGE_CONSTRAINTS.maxAttachmentsPerPost} 个附件（当前已有 ${entries.length} 个）。`;
        publish();
        return false;
      }
      entries.push({
        item: Object.freeze({
          localId: `extv-${video.id}`,
          filename: video.title || video.videoId,
          mimeType: 'external/video',
          sizeBytes: 0,
          status: 'ready',
          progress: 100,
          assetId: null,
          asset: null,
          alt: '',
          previewUrl: null,
          width: null,
          height: null,
          dominantColor: null,
          error: null,
          retryable: false,
          refId: video.id,
          provider: video.provider,
        }),
        file: null,
        objectUrl: null,
        controller: null,
      });
      publish();
      return true;
    },
    addFiles(files: readonly File[], initialAlts?: readonly string[]): boolean {
      if (disposed || files.length === 0) return false;
      if (!mediaPort) {
        validationError = '媒体上传服务尚未就绪，暂无法添加图片。';
        publish();
        return false;
      }
      if (entries.length + files.length > MEDIA_IMAGE_CONSTRAINTS.maxAttachmentsPerPost) {
        validationError = `每篇笔记最多附带 ${MEDIA_IMAGE_CONSTRAINTS.maxAttachmentsPerPost} 个附件（当前已有 ${entries.length} 个）。`;
        publish();
        return false;
      }

      const errors: string[] = [];
      let added = 0;
      files.forEach((file, index) => {
        const fileError = validateMediaFile(file);
        if (fileError) {
          errors.push(fileError);
          return;
        }
        const altCandidate = initialAlts?.[index] ?? '';
        const altCheck = validateMediaAlt(altCandidate);
        const rawUrl = createObjectUrl(file);
        const objectUrl = rawUrl || null;
        entries.push({
          item: Object.freeze({
            localId: idFactory(),
            filename: file.name || 'image',
            mimeType: file.type,
            sizeBytes: file.size,
            status: 'queued',
            progress: 0,
            assetId: null,
            asset: null,
            alt: altCheck.valid ? altCheck.normalized : '',
            previewUrl: objectUrl,
            width: null,
            height: null,
            dominantColor: null,
            error: null,
            retryable: false,
            refId: null,
            provider: null,
          }),
          file,
          objectUrl,
          controller: null,
        });
        added++;
      });

      validationError = errors.length > 0 ? errors.join(' ') : null;
      if (added > 0 || errors.length > 0) {
        publish();
      }
      if (added > 0) {
        pumpQueue();
      }
      return errors.length === 0 && added > 0;
    },
    retryItem(localId: string): void {
      if (disposed) return;
      const entry = findEntry(localId);
      if (!entry || entry.item.status !== 'error' || !entry.file) return;
      validationError = null;
      updateEntry(localId, { status: 'queued', progress: 0, error: null, retryable: false });
      pumpQueue();
    },
    async updateAlt(localId: string, alt: string): Promise<boolean> {
      if (disposed) return false;
      const entry = findEntry(localId);
      if (!entry) return false;
      const check = validateMediaAlt(alt);
      if (!check.valid) {
        validationError = check.error;
        publish();
        return false;
      }
      validationError = null;
      if (entry.item.status === 'ready' && entry.item.assetId && mediaPort) {
        try {
          const updated = await mediaPort.updateAlt(entry.item.assetId, check.normalized, context);
          if (disposed || !findEntry(localId)) return false;
          updateEntry(localId, {
            alt: updated.alt,
            asset: updated,
            error: null,
          });
          return true;
        } catch (error) {
          if (!disposed && findEntry(localId)) {
            updateEntry(localId, { error: toErrorMessage(error) });
          }
          return false;
        }
      }
      updateEntry(localId, { alt: check.normalized, error: null });
      return true;
    },
    moveItem(localId: string, direction: 'up' | 'down'): void {
      if (disposed) return;
      const index = entries.findIndex(entry => entry.item.localId === localId);
      if (index === -1) return;
      const targetIndex = direction === 'up' ? index - 1 : index + 1;
      if (targetIndex < 0 || targetIndex >= entries.length) return;
      const [moved] = entries.splice(index, 1);
      entries.splice(targetIndex, 0, moved);
      publish();
    },
    removeItem(localId: string): void {
      if (disposed) return;
      const index = entries.findIndex(entry => entry.item.localId === localId);
      if (index === -1) return;
      const [removed] = entries.splice(index, 1);
      removed.controller?.abort();
      if (removed.objectUrl) {
        revokeObjectUrl(removed.objectUrl);
      }
      validationError = null;
      publish();
    },
    clearValidationError(): void {
      if (validationError === null) return;
      validationError = null;
      publish();
    },
    getAttachmentIds(): string[] {
      // S5 §6.2 mixed partition: media asset ids and `extv_` refs keep their
      // ordered positions; the Edge partitions by prefix and stores the same
      // zero-based ordinals.
      const seen = new Set<string>();
      const ids: string[] = [];
      for (const entry of entries) {
        if (entry.item.status !== 'ready') continue;
        const id = entry.item.refId ?? entry.item.assetId;
        if (id && !seen.has(id)) {
          seen.add(id);
          ids.push(id);
        }
      }
      return ids;
    },
    dispose(): void {
      if (disposed) return;
      disposed = true;
      for (const entry of entries) {
        entry.controller?.abort();
        if (entry.objectUrl) {
          revokeObjectUrl(entry.objectUrl);
        }
      }
      entries.length = 0;
      listeners.clear();
    },
  };
}
