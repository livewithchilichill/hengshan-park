/** 实况短视频离屏抽帧：导出高质量 JPEG 静图封面，供 live 配对上传使用。 */

export interface LivePhotoFrameCapture {
  readonly blob: Blob;
  readonly file: File;
  readonly objectUrl: string;
  readonly width: number;
  readonly height: number;
  readonly timeSeconds: number;
}

export interface CaptureLivePhotoFrameOptions {
  readonly timeSeconds?: number;
  readonly quality?: number;
  readonly createObjectURL?: (blob: Blob) => string;
  /** 测试可注入 video/canvas 工厂。 */
  readonly createVideoElement?: () => HTMLVideoElement;
  readonly createCanvasElement?: () => HTMLCanvasElement;
}

function defaultCreateObjectURL(blob: Blob): string {
  return URL.createObjectURL(blob);
}

function waitForEvent(target: EventTarget, type: string, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }
    const onAbort = () => {
      cleanup();
      reject(new DOMException('Aborted', 'AbortError'));
    };
    const onOk = () => {
      cleanup();
      resolve();
    };
    const onErr = () => {
      cleanup();
      reject(new Error(`video ${type} failed`));
    };
    const cleanup = () => {
      target.removeEventListener(type, onOk);
      target.removeEventListener('error', onErr);
      signal?.removeEventListener('abort', onAbort);
    };
    target.addEventListener(type, onOk, { once: true });
    target.addEventListener('error', onErr, { once: true });
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function canvasToJpegBlob(canvas: HTMLCanvasElement, quality: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    if (typeof canvas.toBlob === 'function') {
      canvas.toBlob((blob) => {
        if (!blob) reject(new Error('无法导出 JPEG 封面。'));
        else resolve(blob);
      }, 'image/jpeg', quality);
      return;
    }
    try {
      const dataUrl = canvas.toDataURL('image/jpeg', quality);
      const comma = dataUrl.indexOf(',');
      const binary = atob(dataUrl.slice(comma + 1));
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
      resolve(new Blob([bytes], { type: 'image/jpeg' }));
    } catch (error) {
      reject(error instanceof Error ? error : new Error('无法导出 JPEG 封面。'));
    }
  });
}

export function isLiveMotionVideoFile(file: Pick<File, 'name' | 'type'>): boolean {
  if (file.type === 'video/mp4' || file.type === 'video/quicktime') return true;
  const lower = file.name.toLowerCase();
  return lower.endsWith('.mp4') || lower.endsWith('.mov');
}

export async function captureLivePhotoFrame(
  file: File,
  options: CaptureLivePhotoFrameOptions = {},
): Promise<LivePhotoFrameCapture> {
  if (!isLiveMotionVideoFile(file)) {
    throw new RangeError('仅支持从 MP4/MOV 短视频抽取实况封面。');
  }

  const quality = options.quality ?? 0.92;
  const createObjectURL = options.createObjectURL ?? defaultCreateObjectURL;
  const video = options.createVideoElement?.() ?? document.createElement('video');
  const canvas = options.createCanvasElement?.() ?? document.createElement('canvas');
  const objectUrls: string[] = [];
  const videoSrc = createObjectURL(file);
  objectUrls.push(videoSrc);

  try {
    video.muted = true;
    video.playsInline = true;
    video.preload = 'auto';
    video.src = videoSrc;

    const loaded = waitForEvent(video, 'loadeddata');
    video.load?.();
    await loaded;

    const duration = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
    const requested = options.timeSeconds ?? 0;
    const timeSeconds = Math.max(0, Math.min(requested, Math.max(duration - 0.05, 0)));

    if (typeof video.currentTime === 'number' && timeSeconds > 0) {
      const seeked = waitForEvent(video, 'seeked');
      video.currentTime = timeSeconds;
      await seeked;
    }

    const width = Math.max(1, video.videoWidth || 1280);
    const height = Math.max(1, video.videoHeight || 720);
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('当前环境无法创建封面画布。');
    ctx.drawImage(video, 0, 0, width, height);

    const blob = await canvasToJpegBlob(canvas, quality);
    const stillName = file.name.replace(/\.(mp4|mov)$/i, '') || 'live-still';
    const stillFile = new File([blob], `${stillName}.jpg`, { type: 'image/jpeg', lastModified: Date.now() });
    const previewUrl = createObjectURL(blob);
    objectUrls.push(previewUrl);

    return {
      blob,
      file: stillFile,
      objectUrl: previewUrl,
      width,
      height,
      timeSeconds,
    };
  } finally {
    try { video.removeAttribute('src'); video.load?.(); } catch { /* ignore */ }
    // 仅释放视频源 object URL；预览 URL 由调用方在移除/重置时 revoke。
    try { URL.revokeObjectURL(videoSrc); } catch { /* ignore */ }
  }
}

export function revokeLivePhotoPreviewUrl(url: string | null | undefined): void {
  if (!url || !url.startsWith('blob:')) return;
  try { URL.revokeObjectURL(url); } catch { /* ignore */ }
}
