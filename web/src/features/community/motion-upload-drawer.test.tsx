import { act } from 'react';
import { afterEach, beforeAll, afterAll, describe, expect, it, vi } from 'vitest';
import { COMMUNITY_CONTRACT_VERSION } from '@lwcc/contracts/v2';
import { MOTION_SCHEMA_VERSION } from '@lwcc/contracts/motion-v2';
import type { ExternalVideoRegistrationReceipt, MotionQuotaResponse, MotionTrackUploadReceipt, MotionUploadUrlReceipt, MotionFinalizeReceipt } from '@lwcc/contracts/motion-v2';
import type { MediaAssetView } from '@lwcc/contracts/media-v2';
import { installDomShim, mount, uninstallDomShim, flushMicrotasks, TestEvent } from './dom-shim';
import type { TestDocument } from './dom-shim';
import MediaUploadDrawer from './MediaUploadDrawer';
import type { MediaUploadDrawerProps } from './MediaUploadDrawer';
import { createMediaUploadManager } from './media-upload';
import { createMotionUploadManager } from './motion-upload';
import type { CommunityMotionPort } from '../../lib/community-session-v2';
import type { CommunityOperationOptions } from '../../lib/community-session-v2';
import { CommunitySessionError } from '../../lib/community-session-v2';

const NOW = '2026-11-18T10:00:00.000Z';
const WEEK_KEY = '2026-11-16';

type QuotaOverrides = Partial<{
  weekKey: string;
  usedCount: number;
  effectiveLimit: number;
  remainingCount: number;
  activeAttempts: number;
  maxActiveAttempts: number;
  bonusCredits: number;
  nextResetAt: string;
}>;

function quotaView(overrides: QuotaOverrides = {}) {
  return {
    weekKey: WEEK_KEY,
    usedCount: 2,
    effectiveLimit: 5,
    remainingCount: 3,
    activeAttempts: 1,
    maxActiveAttempts: 2,
    bonusCredits: 0,
    nextResetAt: '2026-11-23T00:00:00.000Z',
    ...overrides,
  };
}

function policyView() {
  return {
    revision: 1,
    weeklyAttachmentLimit: 5,
    maxActiveAttempts: 2,
    maxDurationMs: 3000,
    durationToleranceMs: 50,
    maxStillInputBytes: 15_000_000,
    maxMotionInputBytes: 8_000_000,
    maxDimension: 1920,
    maxLivePhotosPerPost: 1,
    nativeVideoEnabled: false as const,
    updatedAt: null,
  };
}

function quotaResponse(overrides: { quota?: QuotaOverrides } = {}): MotionQuotaResponse {
  return {
    contractVersion: COMMUNITY_CONTRACT_VERSION,
    schemaVersion: MOTION_SCHEMA_VERSION,
    quota: quotaView(overrides.quota ?? {}),
    policy: policyView(),
  };
}

function livePhotoAssetView(assetId = 'asset_live1'): MediaAssetView {
  return {
    assetId,
    ownerId: 'author-1',
    kind: 'image',
    state: 'verified_private',
    mimeType: 'image/jpeg',
    bytes: 4096,
    width: 1600,
    height: 900,
    sha256Hex: 'a'.repeat(64),
    exifStripped: true,
    dominantColor: null,
    alt: '安可实况',
    deliveryEpoch: 1,
    previewUrl: `/api/community/media/assets/${assetId}/preview`,
    variants: [],
    createdAt: NOW,
    updatedAt: NOW,
    frozenAt: null,
    livePhoto: {
      motionState: 'verified_private',
      mimeType: 'video/mp4',
      byteLength: 5000,
      width: 1280,
      height: 720,
      durationMs: 2400,
      codec: 'avc1',
      metadataStripped: true,
      previewUrl: null,
      playbackUrl: `/api/community/media/assets/${assetId}/motion?v=1`,
    },
  };
}

function imageAssetView(assetId: string): MediaAssetView {
  return {
    assetId,
    ownerId: 'author-1',
    kind: 'image',
    state: 'verified_private',
    mimeType: 'image/webp',
    bytes: 2048,
    width: 1600,
    height: 900,
    sha256Hex: 'b'.repeat(64),
    exifStripped: true,
    dominantColor: '#334455',
    alt: `现场照片 ${assetId}`,
    deliveryEpoch: 1,
    previewUrl: `/api/community/media/assets/${assetId}/preview`,
    variants: [],
    createdAt: NOW,
    updatedAt: NOW,
    frozenAt: null,
  };
}

function makeMotionPort(overrides: Partial<CommunityMotionPort> = {}): CommunityMotionPort {
  return {
    quota: vi.fn(async () => quotaResponse()),
    requestUploadUrl: vi.fn(async () => ({
      contractVersion: COMMUNITY_CONTRACT_VERSION,
      schemaVersion: MOTION_SCHEMA_VERSION,
      assetId: 'asset_live1',
      attemptId: 'attempt_1',
      uploadExpiresAt: NOW,
      stillUploadUrl: '/api/community/media/live-photo/upload/asset_live1/still',
      motionUploadUrl: '/api/community/media/live-photo/upload/asset_live1/motion',
      uploadToken: 'raw-upload-token-x',
      quota: quotaView({ activeAttempts: 2 }),
    }) as MotionUploadUrlReceipt),
    uploadTrack: vi.fn(async (_track, _url, _token, _mime, file) => ({
      contractVersion: COMMUNITY_CONTRACT_VERSION,
      schemaVersion: MOTION_SCHEMA_VERSION,
      assetId: 'asset_live1',
      track: _track,
      byteLength: file.size,
    }) as MotionTrackUploadReceipt),
    finalize: vi.fn(async () => ({
      contractVersion: COMMUNITY_CONTRACT_VERSION,
      schemaVersion: MOTION_SCHEMA_VERSION,
      asset: livePhotoAssetView(),
      quota: quotaView({ usedCount: 3, remainingCount: 2, activeAttempts: 1 }),
    }) as MotionFinalizeReceipt),
    registerExternalVideo: vi.fn(async () => ({
      contractVersion: COMMUNITY_CONTRACT_VERSION,
      schemaVersion: MOTION_SCHEMA_VERSION,
      externalVideo: {
        id: 'extv_0123456789abcdef',
        provider: 'bilibili',
        videoId: 'BV1xx411c7mD',
        canonicalUrl: 'https://www.bilibili.com/video/BV1xx411c7mD',
        embedUrl: 'https://player.bilibili.com/player.html?bvid=BV1xx411c7mD&page=1&autoplay=1&danmaku=0',
        title: '',
      },
    }) as ExternalVideoRegistrationReceipt),
    ...overrides,
  };
}

function makeFile(name: string, type: string, size: number): File {
  const file = new File([new Uint8Array(Math.min(size, 64))], name, { type });
  if (size > 64) Object.defineProperty(file, 'size', { value: size });
  return file;
}

let doc: TestDocument;
const savedGlobals: Record<string, unknown> = {};

beforeAll(() => {
  doc = installDomShim();
  for (const key of ['matchMedia', 'fetch'] as const) {
    savedGlobals[key] = (globalThis as Record<string, unknown>)[key];
  }
});

afterAll(() => {
  uninstallDomShim();
  for (const [key, value] of Object.entries(savedGlobals)) {
    if (value === undefined) delete (globalThis as Record<string, unknown>)[key];
    else (globalThis as Record<string, unknown>)[key] = value;
  }
});

afterEach(() => {
  doc.body.childNodes.length = 0;
  doc.activeElement = doc.body;
});

const operationContext: CommunityOperationOptions = { expectedAuthorId: 'author-1', expectedEpoch: 1 };

describe('S5 MediaUploadDrawer Built DOM (§9.1 quota, sections, mixed list)', () => {
  it('renders the weekly quota line, active attempts, reset timestamp, and both upload sections', async () => {
    const motionPort = makeMotionPort();
    const props: MediaUploadDrawerProps = {
      mediaPort: {
        requestUploadUrl: vi.fn(),
        uploadBinary: vi.fn(),
        finalizeUpload: vi.fn(),
        updateAlt: vi.fn(),
        getPostMedia: vi.fn(),
      },
      motionPort,
      operationContext,
      initialAssets: [],
      disabled: false,
      onAttachmentsChange: () => {},
    };
    const { container, unmount } = await mount(<MediaUploadDrawer {...props} />, doc);
    await flushMicrotasks(() => container.querySelector('[data-testid="motion-quota-weekly"]') !== null);

    expect(motionPort.quota).toHaveBeenCalledWith(expect.objectContaining({ expectedAuthorId: 'author-1' }));
    const weekly = container.querySelector('[data-testid="motion-quota-weekly"]');
    expect(weekly!.textContent).toBe('本周实况额度: 2 / 5');
    const attempts = container.querySelector('[data-testid="motion-quota-attempts"]');
    expect(attempts!.textContent).toBe('进行中上传: 1 / 2');
    const reset = container.querySelector('[data-testid="motion-quota-reset"]');
    expect(reset!.textContent).toBe('额度重置: 2026-11-23 08:00 UTC+8');
    expect(container.textContent).toContain('实况照片');
    expect(container.textContent).toContain('外链视频');
    await unmount();
  });

  it('hydrates mixed attachments in order and emits mixed ordered attachmentIds', async () => {
    const emitted: { ids: string[]; pending: boolean }[] = [];
    const props: MediaUploadDrawerProps = {
      mediaPort: {
        requestUploadUrl: vi.fn(),
        uploadBinary: vi.fn(),
        finalizeUpload: vi.fn(),
        updateAlt: vi.fn(),
        getPostMedia: vi.fn(),
      },
      motionPort: makeMotionPort(),
      operationContext,
      initialAssets: [imageAssetView('asset_a'), imageAssetView('asset_b')],
      initialExternalVideos: [
        { id: 'extv_ref1', provider: 'youtube', videoId: 'dQw4w9WgXcQ', title: '安可视频' },
      ],
      disabled: false,
      onAttachmentsChange: (ids, pending) => { emitted.push({ ids: [...ids], pending }); },
    };
    const { container, unmount } = await mount(<MediaUploadDrawer {...props} />, doc);
    await flushMicrotasks(() => container.querySelectorAll('.community-media-upload-item').length === 3);

    const rows = container.querySelectorAll('.community-media-upload-item');
    expect(rows).toHaveLength(3);
    expect(rows.map(row => row.getAttribute('data-attachment-kind'))).toEqual(['image', 'image', 'external_video']);
    const lastEmitted = emitted.at(-1)!;
    expect(lastEmitted.ids).toEqual(['asset_a', 'asset_b', 'extv_ref1']);
    expect(lastEmitted.pending).toBe(false);
    // The external video row shows the provider label, not an alt field.
    expect(rows[2].textContent).toContain('YOUTUBE');
    await unmount();
  });

  it('keeps Enter inside the external-video control without submitting the surrounding post form', async () => {
    const onSubmit = vi.fn();
    const onRegister = vi.fn();
    const motionPort = makeMotionPort({
      registerExternalVideo: vi.fn(async () => {
        onRegister();
        return {
          contractVersion: COMMUNITY_CONTRACT_VERSION,
          schemaVersion: MOTION_SCHEMA_VERSION,
          externalVideo: {
            id: 'extv_enter123456789',
            provider: 'bilibili',
            videoId: 'BV1xx411c7mD',
            canonicalUrl: 'https://www.bilibili.com/video/BV1xx411c7mD',
            embedUrl: 'https://player.bilibili.com/player.html?bvid=BV1xx411c7mD&page=1&autoplay=1&danmaku=0',
            title: '',
          },
        } as ExternalVideoRegistrationReceipt;
      }),
    });
    const { container, unmount } = await mount(
      <form onSubmit={(event) => { event.preventDefault(); onSubmit(); }}>
        <MediaUploadDrawer
          mediaPort={{
            requestUploadUrl: vi.fn(),
            uploadBinary: vi.fn(),
            finalizeUpload: vi.fn(),
            updateAlt: vi.fn(),
            getPostMedia: vi.fn(),
          }}
          motionPort={motionPort}
          operationContext={operationContext}
          initialAssets={[]}
          onAttachmentsChange={() => {}}
        />
      </form>,
      doc,
    );
    await flushMicrotasks();
    expect(container.querySelectorAll('form')).toHaveLength(1);
    const input = container.querySelectorAll('input').find(candidate => candidate.id === 'community-external-video-url')!;
    await act(async () => {
      input.value = 'https://www.bilibili.com/video/BV1xx411c7mD';
      input.dispatchEvent(new TestEvent('input', { bubbles: true, cancelable: true }));
    });

    const composing = new TestEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    Object.defineProperty(composing, 'isComposing', { value: true });
    await act(async () => { input.dispatchEvent(composing); });
    expect(onRegister).not.toHaveBeenCalled();
    expect(onSubmit).not.toHaveBeenCalled();

    await act(async () => {
      input.dispatchEvent(new TestEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    });
    await flushMicrotasks(() => onRegister.mock.calls.length === 1);
    expect(onRegister).toHaveBeenCalledTimes(1);
    expect(onSubmit).not.toHaveBeenCalled();
    await unmount();
  });

  it('keeps a plain JPEG as the static frame when Android Motion Photo splitting fails', async () => {
    const props: MediaUploadDrawerProps = {
      mediaPort: {
        requestUploadUrl: vi.fn(),
        uploadBinary: vi.fn(),
        finalizeUpload: vi.fn(),
        updateAlt: vi.fn(),
        getPostMedia: vi.fn(),
      },
      motionPort: makeMotionPort(),
      operationContext,
      initialAssets: [],
      onAttachmentsChange: () => {},
    };
    const { container, unmount } = await mount(<MediaUploadDrawer {...props} />, doc);
    await flushMicrotasks();
    const fileInput = container.querySelectorAll('input').find(input =>
      (input.getAttribute('accept') ?? '').includes('video/mp4'),
    )!;
    const plainJpeg = new File([new Uint8Array([0xff, 0xd8, 0x00, 0xff, 0xd9])], 'plain.jpg', { type: 'image/jpeg' });
    await act(async () => {
      Object.defineProperty(fileInput, 'files', { configurable: true, value: [plainJpeg] });
      fileInput.dispatchEvent(new TestEvent('change', { bubbles: true, cancelable: true }));
    });
    await flushMicrotasks(() => container.textContent.includes('静态帧 plain.jpg'));
    expect(container.textContent).toContain('静态帧 plain.jpg');
    expect(container.textContent).toContain('还缺少动态视频');
    await unmount();
  });

  it('marks the Live Photo row with a LIVE chip and keeps the drawer sections disabled when capped', async () => {
    const props: MediaUploadDrawerProps = {
      mediaPort: {
        requestUploadUrl: vi.fn(),
        uploadBinary: vi.fn(),
        finalizeUpload: vi.fn(),
        updateAlt: vi.fn(),
        getPostMedia: vi.fn(),
      },
      motionPort: makeMotionPort(),
      operationContext,
      initialAssets: [livePhotoAssetView('asset_live9')],
      disabled: false,
      onAttachmentsChange: () => {},
    };
    const { container, unmount } = await mount(<MediaUploadDrawer {...props} />, doc);
    await flushMicrotasks(() => container.querySelectorAll('.community-media-upload-item').length === 1);

    const row = container.querySelector('.community-media-upload-item')!;
    expect(row.getAttribute('data-attachment-kind')).toBe('motion');
    expect(row.querySelector('.community-live-chip')!.textContent).toBe('LIVE');
    // §2.2 maxLivePhotosPerPost = 1: the pick button reflects the cap.
    expect(container.textContent).toContain('实况照片已达上限');
    await unmount();
  });
});

describe('S5 paired Live Photo upload pipeline (motion-upload manager)', () => {
  it('runs preparing -> uploading-still -> uploading-motion -> finalizing -> ready and joins the ordered attachment list', async () => {
    const motionPort = makeMotionPort();
    const motionManager = createMotionUploadManager(motionPort, operationContext);
    const mediaManager = createMediaUploadManager(
      { requestUploadUrl: vi.fn(), uploadBinary: vi.fn(), finalizeUpload: vi.fn(), updateAlt: vi.fn(), getPostMedia: vi.fn() },
      operationContext,
      { createObjectUrl: () => 'blob:x', revokeObjectUrl: () => {} },
    );
    mediaManager.addFiles([makeFile('still-a.jpg', 'image/jpeg', 2048)]);
    expect(mediaManager.getSnapshot().items).toHaveLength(1);

    // Register the still + motion pair and start the pipeline.
    expect(motionManager.setStillFile(makeFile('encore.jpg', 'image/jpeg', 4096))).toBe(true);
    expect(motionManager.getSnapshot().hasPair).toBe(false);
    expect(motionManager.setMotionFile(makeFile('encore.mp4', 'video/mp4', 5000))).toBe(true);
    expect(motionManager.getSnapshot().hasPair).toBe(true);

    motionManager.start();
    await flushMicrotasks(() => motionManager.getSnapshot().item?.status === 'ready');

    const item = motionManager.getSnapshot().item!;
    expect(item.status).toBe('ready');
    expect(item.asset!.assetId).toBe('asset_live1');
    expect(item.asset!.livePhoto).not.toBeNull();
    expect(motionPort.requestUploadUrl).toHaveBeenCalledTimes(1);
    expect(motionPort.uploadTrack).toHaveBeenCalledTimes(2);
    expect(motionPort.uploadTrack).toHaveBeenCalledWith('still', '/api/community/media/live-photo/upload/asset_live1/still', 'raw-upload-token-x', 'image/jpeg', expect.anything(), expect.anything());
    expect(motionPort.uploadTrack).toHaveBeenCalledWith('motion', '/api/community/media/live-photo/upload/asset_live1/motion', 'raw-upload-token-x', 'video/mp4', expect.anything(), expect.anything());
    expect(motionPort.finalize).toHaveBeenCalledWith(
      { contractVersion: COMMUNITY_CONTRACT_VERSION, schemaVersion: MOTION_SCHEMA_VERSION, assetId: 'asset_live1', attemptId: 'attempt_1' },
      expect.anything(),
    );
    // Quota refreshes from the receipts (finalize usedCount = 3).
    expect(motionManager.getSnapshot().quota?.usedCount).toBe(3);

    // The ready Live Photo joins the ordered attachment list.
    expect(mediaManager.addLivePhoto(item.asset!)).toBe(true);
    expect(mediaManager.getSnapshot().livePhotoCount).toBe(1);
    const ids = mediaManager.getAttachmentIds();
    expect(ids).toContain('asset_live1');

    // §2.2 cap: a second Live Photo is refused.
    expect(mediaManager.addLivePhoto(livePhotoAssetView('asset_live2'))).toBe(false);
    expect(mediaManager.getSnapshot().validationError).toContain('最多附带 1 条实况照片');

    // External video registration joins the same ordered list and keeps order.
    const video = await motionManager.registerExternalVideo('https://www.bilibili.com/video/BV1xx411c7mD', '');
    expect(video!.id).toBe('extv_0123456789abcdef');
    expect(mediaManager.addExternalVideo(video!)).toBe(true);
    const mixed = mediaManager.getAttachmentIds();
    expect(mixed.indexOf('asset_live1')).toBeLessThan(mixed.indexOf('extv_0123456789abcdef'));
    expect(mediaManager.getSnapshot().externalVideoCount).toBe(1);

    // Moving the extv item above the Live Photo keeps the outbound order.
    const extvItem = mediaManager.getSnapshot().items.find(item => item.refId === 'extv_0123456789abcdef')!;
    mediaManager.moveItem(extvItem.localId, 'up');
    const reordered = mediaManager.getAttachmentIds();
    expect(reordered.indexOf('extv_0123456789abcdef')).toBeLessThan(reordered.indexOf('asset_live1'));

    motionManager.dispose();
    mediaManager.dispose();
  });

  it('auto-splits a single Android Motion Photo JPEG into the paired tracks', async () => {
    const motionPort = makeMotionPort({
      requestUploadUrl: vi.fn(async (request) => {
        expect(request.stillBytes).toBe(64);
        expect(request.motionBytes).toBe(32);
        return {
          contractVersion: COMMUNITY_CONTRACT_VERSION,
          schemaVersion: MOTION_SCHEMA_VERSION,
          assetId: 'asset_split1',
          attemptId: 'attempt_2',
          uploadExpiresAt: NOW,
          stillUploadUrl: '/api/community/media/live-photo/upload/asset_split1/still',
          motionUploadUrl: '/api/community/media/live-photo/upload/asset_split1/motion',
          uploadToken: 'raw-upload-token-x',
          quota: quotaView(),
        } as MotionUploadUrlReceipt;
      }),
      uploadTrack: vi.fn(async (_track, _url, _token, _mime, file) => ({
        contractVersion: COMMUNITY_CONTRACT_VERSION,
        schemaVersion: MOTION_SCHEMA_VERSION,
        assetId: 'asset_split1',
        track: _track,
        byteLength: file.size,
      }) as MotionTrackUploadReceipt),
      finalize: vi.fn(async () => ({
        contractVersion: COMMUNITY_CONTRACT_VERSION,
        schemaVersion: MOTION_SCHEMA_VERSION,
        asset: livePhotoAssetView('asset_split1'),
        quota: quotaView({ usedCount: 3, remainingCount: 2 }),
      }) as MotionFinalizeReceipt),
    });
    const motionManager = createMotionUploadManager(motionPort, operationContext);

    // Synthetic Android Motion Photo JPEG: SOI + payload + EOI + marker + MP4.
    const frame = new Uint8Array(64);
    frame[0] = 0xff; frame[1] = 0xd8;
    frame.set([0x4a, 0x46, 0x49, 0x46], 2);
    frame[62] = 0xff; frame[63] = 0xd9;
    const marker = [...'MotionPhoto_Data'].map(ch => ch.charCodeAt(0));
    const mp4 = new Uint8Array(32);
    new DataView(mp4.buffer).setUint32(0, 24);
    mp4.set([...('ftyp' + 'isom')].map(ch => ch.charCodeAt(0)), 4);
    const jpeg = new Uint8Array(frame.byteLength + marker.length + mp4.byteLength);
    jpeg.set(frame, 0);
    jpeg.set(marker, frame.byteLength);
    jpeg.set(mp4, frame.byteLength + marker.length);
    const file = new File([jpeg], 'motion-photo.jpg', { type: 'image/jpeg' });

    expect(await motionManager.addSingleMotionPhotoJpeg(file)).toBe(true);
    expect(motionManager.getSnapshot().hasPair).toBe(true);
    expect(motionManager.getSnapshot().item?.stillBytes).toBe(64);
    expect(motionManager.getSnapshot().item?.motionBytes).toBe(32);

    motionManager.start();
    await flushMicrotasks(() => motionManager.getSnapshot().item?.status === 'ready');
    expect(motionManager.getSnapshot().item?.asset?.assetId).toBe('asset_split1');
    expect(motionPort.uploadTrack).toHaveBeenCalledTimes(2);

    // A plain JPEG without an embedded MP4 keeps the separate-upload hint.
    expect(await motionManager.addSingleMotionPhotoJpeg(makeFile('plain.jpg', 'image/jpeg', 2048))).toBe(false);
    expect(motionManager.getSnapshot().validationError).toContain('分别上传静态帧');
    motionManager.dispose();
  });

  it('surfaces quota-failure copy when the upload-url request is rejected for weekly quota', async () => {
    const motionPort = makeMotionPort({
      requestUploadUrl: vi.fn(async () => {
        throw new CommunitySessionError('quota_exceeded', 429, 'req-motion-4', undefined, undefined, 'MOTION_WEEKLY_QUOTA_EXCEEDED');
      }),
    });
    const motionManager = createMotionUploadManager(motionPort, operationContext);
    expect(motionManager.setStillFile(makeFile('a.jpg', 'image/jpeg', 512))).toBe(true);
    expect(motionManager.setMotionFile(makeFile('a.mp4', 'video/mp4', 512))).toBe(true);
    motionManager.start();
    await flushMicrotasks(() => motionManager.getSnapshot().item?.status === 'error');
    expect(motionManager.getSnapshot().item?.status).toBe('error');
    expect(motionManager.getSnapshot().item?.retryable).toBe(true);
    expect(motionManager.getSnapshot().item?.error).toContain('本周实况额度已用完');
    motionManager.dispose();
  });
});
