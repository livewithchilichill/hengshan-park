import type { AttachmentKind, ContentStatus } from '@lwcc/contracts';
import type { MediaMotionCodec, MediaMotionMimeType } from '@lwcc/contracts/media-v2';
export type {
  ImageSanitizerPort, MediaStoragePort, SanitizedImageResult,
} from '@lwcc/edge-core/core-ports';

export interface SanitizedLivePhotoMotionResult {
  bytes: Uint8Array;
  mimeType: MediaMotionMimeType;
  byteLength: number;
  width: number;
  height: number;
  durationMs: number;
  codec: MediaMotionCodec;
  sha256Hex: string;
  metadataStripped: true;
}

export interface LivePhotoSanitizerPort {
  sanitize(bytes: Uint8Array, declaredMime: MediaMotionMimeType): Promise<SanitizedLivePhotoMotionResult>;
}

interface AttachmentBase {
  id: string;
  ownerId: string;
  performanceId: string;
  state: 'ready' | 'processing' | 'failed' | 'deleted';
}

export type AttachmentRecord =
  | (AttachmentBase & { kind: 'image'; immutable: boolean; width: number; height: number; inputBytes: number })
  | (AttachmentBase & { kind: 'motion'; immutable: boolean; width: number; height: number; inputBytes: number; trustedDurationMs: number })
  | (AttachmentBase & { kind: 'external_video'; provider: 'youtube' | 'bilibili'; videoId: string })
  | (AttachmentBase & { kind: 'native_video' });

export interface ReviewTarget {
  id: string;
  performanceId: string;
  revision: number;
  status: ContentStatus;
}

export const ATTACHMENT_KINDS: readonly AttachmentKind[] = ['image', 'motion', 'external_video'];
