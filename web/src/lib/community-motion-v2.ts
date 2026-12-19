// S5 motion client layer (lwcc.motion.v1). Reader/writer pattern shared with
// community-identity-v2: pure helpers and the CommunityMotionPort interface live
// here, the transport wiring lives in community-session-v2.ts (media port
// precedent). Every outbound command and inbound DTO goes through the frozen
// @lwcc/contracts/motion-v2 parsers.
import { LIVE_PHOTO_POLICY, MOTION_ERROR_STATUS } from '@lwcc/contracts/motion-v2';
import type {
  ExternalVideoRefView, ExternalVideoRegistrationReceipt, MotionFinalizeReceipt,
  MotionFinalizeRequest, MotionPolicyView, MotionQuotaResponse, MotionQuotaView, MotionTrackUploadReceipt,
  MotionUploadUrlReceipt, MotionUploadUrlRequest,
} from '@lwcc/contracts/motion-v2';
import type { MediaMotionMimeType } from '@lwcc/contracts/media-v2';
import { CommunitySessionError } from './community-session-v2';
import type { CommunityOperationOptions } from './community-session-v2';
import { formatShanghaiDateTime } from './shanghai-time';

export type MotionStillMimeType = (typeof LIVE_PHOTO_POLICY.allowedStillMimeTypes)[number];

export interface CommunityMotionPort {
  quota(options: CommunityOperationOptions): Promise<MotionQuotaResponse>;
  requestUploadUrl(request: MotionUploadUrlRequest, options: CommunityOperationOptions): Promise<MotionUploadUrlReceipt>;
  uploadTrack(
    track: 'still' | 'motion',
    uploadUrl: string,
    token: string,
    mimeType: MotionStillMimeType | MediaMotionMimeType,
    file: Blob,
    signal?: AbortSignal,
  ): Promise<MotionTrackUploadReceipt>;
  finalize(request: MotionFinalizeRequest, options: CommunityOperationOptions): Promise<MotionFinalizeReceipt>;
  registerExternalVideo(url: string, title: string, options: CommunityOperationOptions): Promise<ExternalVideoRegistrationReceipt>;
}

// ---- §6.2 external video view shared with the ordered attachment list ----

export type CommunityExternalVideoView = Pick<ExternalVideoRefView, 'id' | 'provider' | 'videoId' | 'title'>;

// ---- §2.2 client-side preflight (mirrors LIVE_PHOTO_POLICY; Edge re-validates) ----

export function motionStillFileError(file: Pick<File, 'name' | 'type' | 'size'>): string | null {
  if (!(LIVE_PHOTO_POLICY.allowedStillMimeTypes as readonly string[]).includes(file.type)) {
    return `静态帧“${file.name}”格式不支持，仅支持 JPEG、PNG、WebP 或 AVIF。`;
  }
  if (!Number.isFinite(file.size) || file.size < 1) {
    return `静态帧“${file.name}”内容为空，无法上传。`;
  }
  if (file.size > LIVE_PHOTO_POLICY.maxStillInputBytes) {
    return `静态帧“${file.name}”超过 15MB 上限，请压缩后再试。`;
  }
  return null;
}

export function motionTrackFileError(file: Pick<File, 'name' | 'type' | 'size'>): string | null {
  if (!(LIVE_PHOTO_POLICY.allowedMotionMimeTypes as readonly string[]).includes(file.type)) {
    return `动态视频“${file.name}”格式不支持，仅支持 MP4 或 MOV。`;
  }
  if (!Number.isFinite(file.size) || file.size < 1) {
    return `动态视频“${file.name}”内容为空，无法上传。`;
  }
  if (file.size > LIVE_PHOTO_POLICY.maxMotionInputBytes) {
    return `动态视频“${file.name}”超过 8MB 上限，请压缩后再试。`;
  }
  return null;
}

// ---- §3 Android Motion Photo / MicroVideo auto-split (optional pure-front-end
// replica of the Edge splitter; a single JPEG is separated into the paired still
// and motion tracks before upload). Returns null when the JPEG carries no
// validated embedded MP4 tail; callers then hint separate uploads. ----

export interface AndroidMotionPhotoSplit {
  readonly stillBytes: Uint8Array;
  readonly stillMime: 'image/jpeg';
  readonly motionBytes: Uint8Array;
  readonly motionMime: 'video/mp4';
}

const MOTION_PHOTO_DATA_MARKER: readonly number[] = [0x4d, 0x6f, 0x74, 0x69, 0x6f, 0x6e, 0x50, 0x68, 0x6f, 0x74, 0x6f, 0x5f, 0x44, 0x61, 0x74, 0x61];
const JPEG_EOI: readonly number[] = [0xff, 0xd9];
const FTYP_BRANDS: readonly string[] = LIVE_PHOTO_POLICY.allowedFtypBrands;

function byteIndexOf(bytes: Uint8Array, seq: ArrayLike<number>, from = 0): number {
  if (seq.length === 0 || bytes.byteLength < seq.length) return -1;
  for (let i = Math.max(0, from); i <= bytes.byteLength - seq.length; i++) {
    let matched = true;
    for (let j = 0; j < seq.length; j++) {
      if (bytes[i + j] !== seq[j]) { matched = false; break; }
    }
    if (matched) return i;
  }
  return -1;
}

function asciiBytes(value: string): Uint8Array {
  const out = new Uint8Array(value.length);
  for (let i = 0; i < value.length; i++) out[i] = value.charCodeAt(i);
  return out;
}

function byteLastIndexBefore(bytes: Uint8Array, seq: readonly number[], before: number): number {
  if (seq.length === 0 || bytes.byteLength < seq.length || before < seq.length) return -1;
  const last = Math.min(before - seq.length, bytes.byteLength - seq.length);
  for (let i = last; i >= 0; i--) {
    let matched = true;
    for (let j = 0; j < seq.length; j++) {
      if (bytes[i + j] !== seq[j]) { matched = false; break; }
    }
    if (matched) return i;
  }
  return -1;
}

function u32BE(bytes: Uint8Array, start: number): number {
  return ((bytes[start] << 24) | (bytes[start + 1] << 16) | (bytes[start + 2] << 8) | bytes[start + 3]) >>> 0;
}

function readAscii(bytes: Uint8Array, start: number, length: number): string {
  let out = '';
  for (let i = 0; i < length; i++) out += String.fromCharCode(bytes[start + i]);
  return out;
}

function validMp4HeaderAt(bytes: Uint8Array, start: number): boolean {
  if (start < 0 || start + 12 > bytes.byteLength) return false;
  if (u32BE(bytes, start) < 8) return false;
  if (readAscii(bytes, start + 4, 4) !== 'ftyp') return false;
  return FTYP_BRANDS.includes(readAscii(bytes, start + 8, 4));
}

const XMP_OPEN_BYTES = asciiBytes('<x:xmpmeta');
const XMP_CLOSE_BYTES = asciiBytes('</x:xmpmeta>');
const MAX_XMP_DECODE_BYTES = 262_144;

function decodeAsciiSlice(bytes: Uint8Array, start: number, end: number): string {
  const clampedEnd = Math.min(end, start + MAX_XMP_DECODE_BYTES);
  let out = '';
  for (let i = start; i < clampedEnd; i++) out += String.fromCharCode(bytes[i]);
  return out;
}

function extractXmpFragment(bytes: Uint8Array): string | null {
  const xmpStart = byteIndexOf(bytes, XMP_OPEN_BYTES);
  if (xmpStart !== -1) {
    const relEnd = byteIndexOf(bytes.subarray(xmpStart, Math.min(bytes.byteLength, xmpStart + MAX_XMP_DECODE_BYTES)), XMP_CLOSE_BYTES);
    const end = relEnd !== -1 ? xmpStart + relEnd + XMP_CLOSE_BYTES.length : bytes.byteLength;
    return decodeAsciiSlice(bytes, xmpStart, end);
  }
  for (const key of ['MicroVideoOffset', 'MotionPhoto']) {
    const keyPos = byteIndexOf(bytes, asciiBytes(key));
    if (keyPos !== -1) {
      return decodeAsciiSlice(bytes, Math.max(0, keyPos - 2048), Math.min(bytes.byteLength, keyPos + 16_384));
    }
  }
  return null;
}

function parsePositiveOffset(raw: string | undefined): number | null {
  if (!raw || !/^[0-9]{1,15}$/.test(raw)) return null;
  const value = Number(raw);
  return Number.isSafeInteger(value) && value > 0 ? value : null;
}

function resolveTrailerStart(bytes: Uint8Array, length: number, padding = 0): number {
  const direct = bytes.byteLength - length;
  if (validMp4HeaderAt(bytes, direct)) return direct;
  if (padding > 0) {
    const padded = bytes.byteLength - length - padding;
    if (validMp4HeaderAt(bytes, padded)) return padded;
  }
  return -1;
}

function findXmpVideoStart(bytes: Uint8Array): number {
  const xmp = extractXmpFragment(bytes);
  if (!xmp) return -1;

  // 2a. GCamera MicroVideo XMP attribute (`GCamera:MicroVideoOffset="..."`) or element.
  const microAttr = /\b(?:[A-Za-z_][\w.-]*:)?MicroVideoOffset\s*=\s*(?:"([0-9]{1,15})"|'([0-9]{1,15})')/.exec(xmp);
  const microElem = /<(?:[A-Za-z_][\w.-]*:)?MicroVideoOffset\b[^>]*>\s*([0-9]{1,15})\s*<\/(?:[A-Za-z_][\w.-]*:)?MicroVideoOffset>/.exec(xmp);
  const microOffset = parsePositiveOffset(microAttr?.[1] ?? microAttr?.[2] ?? microElem?.[1]);
  if (microOffset !== null) {
    const start = resolveTrailerStart(bytes, microOffset);
    if (start !== -1) return start;
  }

  // 2b. MotionPhoto 1.0+ Container:Directory (`Item:Semantic="MotionPhoto"` + `Item:Length="..."`).
  for (const match of xmp.matchAll(/<(?:[A-Za-z_][\w.-]*:)?(?:Item|li)\b[^>]*>/g)) {
    const tag = match[0];
    if (!/\b(?:[A-Za-z_][\w.-]*:)?Semantic\s*=\s*(?:"MotionPhoto"|'MotionPhoto')/.test(tag)) continue;
    const lenMatch = /\b(?:[A-Za-z_][\w.-]*:)?Length\s*=\s*(?:"([0-9]{1,15})"|'([0-9]{1,15})')/.exec(tag);
    const length = parsePositiveOffset(lenMatch?.[1] ?? lenMatch?.[2]);
    if (length === null) continue;
    const padMatch = /\b(?:[A-Za-z_][\w.-]*:)?Padding\s*=\s*(?:"([0-9]{1,15})"|'([0-9]{1,15})')/.exec(tag);
    const start = resolveTrailerStart(bytes, length, parsePositiveOffset(padMatch?.[1] ?? padMatch?.[2]) ?? 0);
    if (start !== -1) return start;
  }

  // 2c. Element-based Container item (`<Item:Semantic>MotionPhoto</Item:Semantic><Item:Length>...</Item:Length>`).
  for (const match of xmp.matchAll(/<((?:[A-Za-z_][\w.-]*:)?(?:Item|li))\b[^>]*>([\s\S]*?)<\/\1>/g)) {
    const body = match[2];
    if (!/<(?:[A-Za-z_][\w.-]*:)?Semantic\b[^>]*>\s*MotionPhoto\s*<\/(?:[A-Za-z_][\w.-]*:)?Semantic>/.test(body)) continue;
    const lenMatch = /<(?:[A-Za-z_][\w.-]*:)?Length\b[^>]*>\s*([0-9]{1,15})\s*<\/(?:[A-Za-z_][\w.-]*:)?Length>/.exec(body);
    const length = parsePositiveOffset(lenMatch?.[1]);
    if (length === null) continue;
    const padMatch = /<(?:[A-Za-z_][\w.-]*:)?Padding\b[^>]*>\s*([0-9]{1,15})\s*<\/(?:[A-Za-z_][\w.-]*:)?Padding>/.exec(body);
    const start = resolveTrailerStart(bytes, length, parsePositiveOffset(padMatch?.[1]) ?? 0);
    if (start !== -1) return start;
  }

  return -1;
}

export function splitAndroidMotionPhotoJpeg(bytes: Uint8Array): AndroidMotionPhotoSplit | null {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0) return null;
  let videoStart = -1;
  // 1. Google MotionPhoto separator: the embedded MP4 starts right after the marker.
  const marker = byteIndexOf(bytes, MOTION_PHOTO_DATA_MARKER);
  if (marker !== -1) {
    const candidate = marker + MOTION_PHOTO_DATA_MARKER.length;
    if (validMp4HeaderAt(bytes, candidate)) videoStart = candidate;
  }
  // 2. GCamera MicroVideo & MotionPhoto XMP metadata (`MicroVideoOffset` / `Item:Length`).
  if (videoStart === -1) {
    videoStart = findXmpVideoStart(bytes);
  }
  // 3. Fallback: first JPEG EOI, then a whitelisted ftyp header in the appended trailer.
  if (videoStart === -1) {
    const eoi = byteIndexOf(bytes, JPEG_EOI);
    if (eoi !== -1) {
      for (let probe = eoi + 2; probe + 8 <= bytes.byteLength; probe++) {
        if (bytes[probe] === 0x66 && bytes[probe + 1] === 0x74
          && bytes[probe + 2] === 0x79 && bytes[probe + 3] === 0x70
          && validMp4HeaderAt(bytes, probe - 4)) {
          videoStart = probe - 4;
          break;
        }
      }
    }
  }
  if (videoStart === -1) return null;
  const eoiEnd = byteLastIndexBefore(bytes, JPEG_EOI, videoStart);
  if (eoiEnd === -1) return null;
  return {
    stillBytes: bytes.subarray(0, eoiEnd + 2),
    stillMime: 'image/jpeg',
    motionBytes: bytes.subarray(videoStart),
    motionMime: 'video/mp4',
  };
}

// ---- §7.1 error surface: the frozen detailCode -> user message mapping ----

const MOTION_DETAIL_MESSAGES: Record<keyof typeof MOTION_ERROR_STATUS, string> = {
  MOTION_PAYLOAD_TOO_LARGE: '动态照片文件超出大小上限（静态帧 15MB / 动态视频 8MB）。',
  UNSUPPORTED_MOTION_CONTAINER: '动态视频容器不受支持，请使用 MP4 或 MOV 并保留视频轨。',
  MOTION_DURATION_EXCEEDED: '动态视频时长超过 3 秒上限，请截短后再上传。',
  MOTION_DIMENSIONS_EXCEEDED: '动态视频分辨率超过 1920px 上限，请缩小后再上传。',
  INVALID_EXTERNAL_VIDEO_URL: '外链视频仅支持 YouTube 或 Bilibili 的标准视频页链接。',
  NATIVE_VIDEO_DISABLED: '站内不开放长视频上传；请使用 Live Photo 或外链视频。',
  MOTION_WEEKLY_QUOTA_EXCEEDED: '本周实况额度已用完，下周重置后再试，或联系管理员获得补充额度。',
  MOTION_ACTIVE_ATTEMPTS_EXCEEDED: '同时进行的实况上传次数已达上限，请等待当前上传完成或过期。',
  MEDIA_ASSET_NOT_PUBLIC: '该动态照片尚未公开，暂时无法播放。',
  REVISION_CONFLICT: '实况政策版本已更新，请刷新后重试。',
};

export function motionDetailCode(error: unknown): keyof typeof MOTION_ERROR_STATUS | null {
  if (error instanceof CommunitySessionError && error.detailCode !== null
    && error.detailCode in MOTION_ERROR_STATUS) {
    return error.detailCode as keyof typeof MOTION_ERROR_STATUS;
  }
  return null;
}

export function describeMotionFailure(error: unknown): string {
  const detail = motionDetailCode(error);
  if (detail) return MOTION_DETAIL_MESSAGES[detail];
  if (error instanceof Error && error.message.trim().length > 0) return error.message;
  return '动态照片服务暂时不可用，请稍后重试。';
}

// ---- quota presentation helpers (drawer copy contract §9.1) ----

export function formatQuotaReset(quota: MotionQuotaView): string {
  return formatShanghaiDateTime(quota.nextResetAt);
}

export function isLivePhotoAsset(asset: { livePhoto?: unknown } | null | undefined): boolean {
  return asset !== null && asset !== undefined && asset.livePhoto != null;
}

export type { MotionPolicyView, MotionQuotaView };
