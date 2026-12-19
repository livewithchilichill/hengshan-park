// S5 Live Photo pipeline manager (lwcc.motion.v1). Same subscribable-controller
// pattern as media-upload.ts, bound to the frozen CommunityMotionPort: every
// outbound command is pre-asserted with the frozen motion-v2 parsers before any
// network request, quota views come only from frozen parser receipts, and the
// optional pure-front-end Android Motion Photo split feeds the paired upload.
import { COMMUNITY_CONTRACT_VERSION } from '@lwcc/contracts/v2';
import { MOTION_SCHEMA_VERSION, parseMotionUploadUrlRequest } from '@lwcc/contracts/motion-v2';
import type { MediaAssetView, MediaMotionMimeType } from '@lwcc/contracts/media-v2';
import type {
  ExternalVideoRefView, MotionPolicyView, MotionQuotaView,
} from '@lwcc/contracts/motion-v2';
import type {
  CommunityMotionPort,
  CommunityOperationOptions,
  MotionStillMimeType,
} from '../../lib/community-session-v2';
import {
  describeMotionFailure, motionStillFileError, motionTrackFileError, splitAndroidMotionPhotoJpeg,
} from '../../lib/community-motion-v2';
import {
  captureLivePhotoFrame,
  isLiveMotionVideoFile,
  revokeLivePhotoPreviewUrl,
} from './live-photo-frame';

export type MotionUploadStatus =
  | 'idle'
  | 'preparing'
  | 'uploading-still'
  | 'uploading-motion'
  | 'finalizing'
  | 'ready'
  | 'error';

export interface MotionUploadItem {
  readonly status: MotionUploadStatus;
  readonly stillName: string | null;
  readonly motionName: string | null;
  readonly stillBytes: number;
  readonly motionBytes: number;
  readonly asset: MediaAssetView | null;
  readonly error: string | null;
  readonly retryable: boolean;
  readonly previewUrl: string | null;
  readonly frameTimeSeconds: number | null;
  readonly capturingFrame: boolean;
}

export type MotionQuotaStatus = 'idle' | 'loading' | 'ready' | 'error';

export interface MotionManagerState {
  readonly item: MotionUploadItem | null;
  readonly quota: MotionQuotaView | null;
  readonly policy: MotionPolicyView | null;
  readonly quotaStatus: MotionQuotaStatus;
  readonly quotaError: string | null;
  readonly validationError: string | null;
  readonly registering: boolean;
  readonly registerError: string | null;
  readonly hasPair: boolean;
}

export interface MotionUploadManager {
  getSnapshot(): MotionManagerState;
  subscribe(listener: () => void): () => void;
  refreshQuota(): Promise<boolean>;
  setStillFile(file: File): boolean;
  setMotionFile(file: File): boolean;
  /** 仅选短视频时自动抽帧；可拖动/切换关键帧后重新导出静图封面。 */
  setMotionFileAndCaptureStill(file: File, timeSeconds?: number): Promise<boolean>;
  recaptureStillFrame(timeSeconds: number): Promise<boolean>;
  addSingleMotionPhotoJpeg(file: File): Promise<boolean>;
  start(): void;
  reset(): void;
  clearValidationError(): void;
  registerExternalVideo(url: string, title: string): Promise<ExternalVideoRefView | null>;
  dispose(): void;
}

interface PairPart {
  readonly blob: Blob;
  readonly mime: MotionStillMimeType | MediaMotionMimeType;
  readonly name: string;
}

const MOTION_MAX_INPUT_BYTES = 8_000_000;

function toErrorMessage(error: unknown): string {
  return describeMotionFailure(error);
}

export function createMotionUploadManager(
  motionPort: CommunityMotionPort | null | undefined,
  context: CommunityOperationOptions,
): MotionUploadManager {
  const listeners = new Set<() => void>();
  let disposed = false;

  let stillPart: (PairPart & { mime: MotionStillMimeType }) | null = null;
  let motionPart: (PairPart & { mime: MediaMotionMimeType }) | null = null;
  let motionSourceFile: File | null = null;
  let previewUrl: string | null = null;
  let frameTimeSeconds: number | null = null;
  let capturingFrame = false;
  let autoCapturedStill = false;
  let item: MotionUploadItem | null = null;
  let quota: MotionQuotaView | null = null;
  let policy: MotionPolicyView | null = null;
  let quotaStatus: MotionQuotaStatus = 'idle';
  let quotaError: string | null = null;
  let validationError: string | null = null;
  let registering = false;
  let registerError: string | null = null;
  let quotaController: AbortController | null = null;
  let uploadController: AbortController | null = null;
  let registerController: AbortController | null = null;

  function snapshot(): MotionManagerState {
    return Object.freeze({
      item,
      quota,
      policy,
      quotaStatus,
      quotaError,
      validationError,
      registering,
      registerError,
      hasPair: stillPart !== null && motionPart !== null,
    });
  }

  let state = snapshot();

  function publish(): void {
    state = snapshot();
    for (const listener of [...listeners]) {
      try {
        listener();
      } catch {
        // A UI listener cannot change transport completion.
      }
    }
  }

  function setValidation(error: string | null): boolean {
    validationError = error;
    publish();
    return error === null;
  }

  function revokePreview(): void {
    revokeLivePhotoPreviewUrl(previewUrl);
    previewUrl = null;
  }

  function syncIdleItem(): void {
    if (stillPart !== null || motionPart !== null || capturingFrame) {
      item = {
        status: 'idle',
        stillName: stillPart?.name ?? null,
        motionName: motionPart?.name ?? null,
        stillBytes: stillPart?.blob.size ?? 0,
        motionBytes: motionPart?.blob.size ?? 0,
        asset: null,
        error: null,
        retryable: false,
        previewUrl,
        frameTimeSeconds,
        capturingFrame,
      };
    } else {
      item = null;
    }
  }

  async function captureStillFromMotion(file: File, timeSeconds = 0): Promise<boolean> {
    capturingFrame = true;
    syncIdleItem();
    publish();
    try {
      const frame = await captureLivePhotoFrame(file, { timeSeconds });
      if (disposed) {
        revokeLivePhotoPreviewUrl(frame.objectUrl);
        return false;
      }
      revokePreview();
      stillPart = { blob: frame.file, mime: 'image/jpeg', name: frame.file.name };
      previewUrl = frame.objectUrl;
      frameTimeSeconds = frame.timeSeconds;
      autoCapturedStill = true;
      capturingFrame = false;
      syncIdleItem();
      return setValidation(null);
    } catch (error) {
      if (disposed) return false;
      capturingFrame = false;
      syncIdleItem();
      return setValidation(error instanceof Error ? error.message : '短视频封面抽帧失败，请改选手动静态帧。');
    }
  }

  async function refreshQuota(): Promise<boolean> {
    if (disposed || !motionPort) return false;
    quotaController?.abort();
    const controller = new AbortController();
    quotaController = controller;
    quotaStatus = 'loading';
    quotaError = null;
    publish();
    try {
      const response = await motionPort.quota({
        expectedAuthorId: context.expectedAuthorId,
        expectedEpoch: context.expectedEpoch,
        signal: controller.signal,
      });
      if (disposed || controller.signal.aborted) return false;
      quota = response.quota;
      policy = response.policy;
      quotaStatus = 'ready';
      publish();
      return true;
    } catch (error) {
      if (disposed || controller.signal.aborted) return false;
      quotaStatus = 'error';
      quotaError = toErrorMessage(error);
      publish();
      return false;
    }
  }

  async function runPipeline(): Promise<void> {
    const still = stillPart;
    const motion = motionPart;
    if (disposed || !motionPort || !still || !motion) return;
    const controller = new AbortController();
    uploadController = controller;
    const signal = context.signal
      ? AbortSignal.any([context.signal, controller.signal])
      : controller.signal;
    const opOptions: CommunityOperationOptions = {
      expectedAuthorId: context.expectedAuthorId,
      expectedEpoch: context.expectedEpoch,
      signal,
    };

    const setStatus = (patch: Partial<MotionUploadItem>) => {
      if (!item) return;
      item = { ...item, ...patch };
      publish();
    };

    try {
      setStatus({ status: 'preparing', error: null });
      const request = {
        contractVersion: COMMUNITY_CONTRACT_VERSION,
        schemaVersion: MOTION_SCHEMA_VERSION,
        stillMime: still.mime,
        stillBytes: still.blob.size,
        motionMime: motion.mime,
        motionBytes: motion.blob.size,
      };
      // Outbound assertion: the frozen parser validates the exact command shape
      // before any network request is issued.
      if (!parseMotionUploadUrlRequest(request)) {
        throw new Error('动态照片参数未通过契约校验，请重新选择文件。');
      }
      const receipt = await motionPort.requestUploadUrl(request, opOptions);
      if (disposed || signal.aborted) return;
      quota = receipt.quota;

      setStatus({ status: 'uploading-still', stillBytes: still.blob.size });
      const stillReceipt = await motionPort.uploadTrack(
        'still', receipt.stillUploadUrl, receipt.uploadToken, still.mime, still.blob, signal,
      );
      if (disposed || signal.aborted) return;
      if (stillReceipt.assetId !== receipt.assetId || stillReceipt.track !== 'still') {
        throw new Error('静态帧上传回执与申请不匹配，请重试。');
      }

      setStatus({ status: 'uploading-motion', motionBytes: motion.blob.size });
      const motionReceipt = await motionPort.uploadTrack(
        'motion', receipt.motionUploadUrl, receipt.uploadToken, motion.mime, motion.blob, signal,
      );
      if (disposed || signal.aborted) return;
      if (motionReceipt.assetId !== receipt.assetId || motionReceipt.track !== 'motion') {
        throw new Error('动态视频上传回执与申请不匹配，请重试。');
      }

      setStatus({ status: 'finalizing' });
      const finalizeCommand = {
        contractVersion: COMMUNITY_CONTRACT_VERSION,
        schemaVersion: MOTION_SCHEMA_VERSION,
        assetId: receipt.assetId,
        attemptId: receipt.attemptId,
      };
      const finalized = await motionPort.finalize(finalizeCommand, opOptions);
      if (disposed || signal.aborted) return;
      quota = finalized.quota;
      item = {
        status: 'ready',
        stillName: still.name,
        motionName: motion.name,
        stillBytes: still.blob.size,
        motionBytes: motion.blob.size,
        asset: finalized.asset,
        error: null,
        retryable: false,
        previewUrl,
        frameTimeSeconds,
        capturingFrame: false,
      };
      publish();
    } catch (error) {
      if (disposed || controller.signal.aborted) return;
      const message = toErrorMessage(error);
      item = {
        status: 'error',
        stillName: still?.name ?? null,
        motionName: motion?.name ?? null,
        stillBytes: still?.blob.size ?? 0,
        motionBytes: motion?.blob.size ?? 0,
        asset: null,
        error: message,
        retryable: true,
        previewUrl,
        frameTimeSeconds,
        capturingFrame: false,
      };
      publish();
      // A failed finalize releases the active attempt slot server-side and
      // charges no quota; refresh so the drawer displays the authoritative view.
      void refreshQuota();
    } finally {
      if (uploadController === controller) uploadController = null;
    }
  }

  return {
    getSnapshot: () => state,
    subscribe(listener: () => void): () => void {
      if (disposed) return () => {};
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    refreshQuota,
    setStillFile(file: File): boolean {
      if (disposed || !motionPort) {
        return setValidation('动态照片服务尚未就绪，暂无法上传。');
      }
      const error = motionStillFileError(file);
      if (error) return setValidation(error);
      if (!autoCapturedStill) revokePreview();
      else {
        revokePreview();
        autoCapturedStill = false;
        frameTimeSeconds = null;
      }
      stillPart = { blob: file, mime: file.type as MotionStillMimeType, name: file.name };
      if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
        previewUrl = URL.createObjectURL(file);
      }
      syncIdleItem();
      setValidation(motionPart === null ? '还缺少动态视频（MP4/MOV），请继续选择动态视频文件。' : null);
      return true;
    },
    setMotionFile(file: File): boolean {
      if (disposed || !motionPort) {
        return setValidation('动态照片服务尚未就绪，暂无法上传。');
      }
      const error = motionTrackFileError(file);
      if (error) return setValidation(error);
      motionPart = { blob: file, mime: file.type as MediaMotionMimeType, name: file.name };
      motionSourceFile = file;
      syncIdleItem();
      setValidation(stillPart === null ? '还缺少静态帧图片，请继续选择静态帧文件。' : null);
      return true;
    },
    async setMotionFileAndCaptureStill(file: File, timeSeconds = 0): Promise<boolean> {
      if (disposed || !motionPort) {
        return setValidation('动态照片服务尚未就绪，暂无法上传。');
      }
      if (!isLiveMotionVideoFile(file)) {
        return setValidation(motionTrackFileError(file) ?? '仅支持 MP4/MOV 短视频。');
      }
      const error = motionTrackFileError(file);
      if (error) return setValidation(error);
      const keepManualStill = stillPart !== null && !autoCapturedStill;
      motionPart = { blob: file, mime: file.type as MediaMotionMimeType, name: file.name };
      motionSourceFile = file;
      syncIdleItem();
      publish();
      if (keepManualStill) return setValidation(null);
      return captureStillFromMotion(file, timeSeconds);
    },
    async recaptureStillFrame(timeSeconds: number): Promise<boolean> {
      if (disposed || !motionSourceFile) {
        return setValidation('请先选择动态视频后再调整封面帧。');
      }
      return captureStillFromMotion(motionSourceFile, timeSeconds);
    },
    // §3 optional front-end split: one Android Motion Photo JPEG becomes the
    // paired still + motion tracks locally; a JPEG without a validated embedded
    // MP4 tail keeps a hint that separate uploads are needed.
    async addSingleMotionPhotoJpeg(file: File): Promise<boolean> {
      if (disposed || !motionPort) {
        return setValidation('动态照片服务尚未就绪，暂无法上传。');
      }
      const error = motionStillFileError(file);
      if (error) return setValidation(error);
      let bytes: Uint8Array;
      try {
        bytes = new Uint8Array(await file.arrayBuffer());
      } catch {
        return setValidation('动态照片读取失败，请重试。');
      }
      const split = splitAndroidMotionPhotoJpeg(bytes);
      if (!split) {
        return setValidation('未在这张 JPEG 中检测到内嵌动态视频；请分别上传静态帧图片与动态视频文件。');
      }
      if (split.motionBytes.byteLength < 1 || split.motionBytes.byteLength > MOTION_MAX_INPUT_BYTES) {
        return setValidation('内嵌动态视频超出 8MB 上限，请拆分后分别上传静态帧与动态视频。');
      }
      revokePreview();
      stillPart = {
        blob: new Blob([new Uint8Array(split.stillBytes)], { type: 'image/jpeg' }),
        mime: 'image/jpeg',
        name: `${file.name}.still`,
      };
      motionPart = {
        blob: new Blob([new Uint8Array(split.motionBytes)], { type: 'video/mp4' }),
        mime: 'video/mp4',
        name: `${file.name}.motion.mp4`,
      };
      motionSourceFile = null;
      autoCapturedStill = false;
      frameTimeSeconds = null;
      if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
        previewUrl = URL.createObjectURL(stillPart.blob);
      }
      syncIdleItem();
      return setValidation(null);
    },
    start(): void {
      if (disposed || !motionPort) return;
      if (stillPart === null || motionPart === null) {
        setValidation(stillPart === null
          ? '还缺少静态帧图片，请继续选择静态帧文件。'
          : '还缺少动态视频（MP4/MOV），请继续选择动态视频文件。');
        return;
      }
      if (item?.status === 'ready') return;
      void runPipeline();
    },
    reset(): void {
      uploadController?.abort();
      uploadController = null;
      stillPart = null;
      motionPart = null;
      motionSourceFile = null;
      autoCapturedStill = false;
      frameTimeSeconds = null;
      capturingFrame = false;
      revokePreview();
      item = null;
      validationError = null;
      publish();
    },
    clearValidationError(): void {
      if (validationError === null) return;
      validationError = null;
      publish();
    },
    async registerExternalVideo(url: string, title: string): Promise<ExternalVideoRefView | null> {
      if (disposed || !motionPort) {
        registerError = '外链视频服务尚未就绪，暂无法添加。';
        publish();
        return null;
      }
      if (registering) return null;
      registerController?.abort();
      const controller = new AbortController();
      registerController = controller;
      registering = true;
      registerError = null;
      publish();
      try {
        const receipt = await motionPort.registerExternalVideo(url, title, {
          expectedAuthorId: context.expectedAuthorId,
          expectedEpoch: context.expectedEpoch,
          signal: controller.signal,
        });
        if (disposed || controller.signal.aborted) return null;
        registering = false;
        publish();
        return receipt.externalVideo;
      } catch (error) {
        if (disposed || controller.signal.aborted) return null;
        registering = false;
        registerError = toErrorMessage(error);
        publish();
        return null;
      } finally {
        if (registerController === controller) registerController = null;
      }
    },
    dispose(): void {
      if (disposed) return;
      disposed = true;
      quotaController?.abort();
      uploadController?.abort();
      registerController?.abort();
      revokePreview();
      listeners.clear();
    },
  };
}
