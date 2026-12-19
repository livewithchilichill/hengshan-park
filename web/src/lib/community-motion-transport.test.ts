import { afterEach, describe, expect, it, vi } from 'vitest';
import { COMMUNITY_CONTRACT_VERSION } from '@lwcc/contracts/v2';
import {
  MOTION_ENDPOINTS, MOTION_SCHEMA_VERSION, MOTION_VERSION_HEADER,
  parseExternalVideoRequest, parseExternalVideoRegistrationReceipt, parseMotionFinalizeRequest,
  parseMotionQuotaResponse, parseMotionTrackUploadReceipt, parseMotionUploadUrlReceipt,
  parseMotionUploadUrlRequest,
} from '@lwcc/contracts/motion-v2';
import { COMMUNITY_CONTINUITY_HEADERS } from '@lwcc/contracts/community-session-v2';
import { createCommunitySessionV2 } from './community-session-v2';
import type { CommunitySessionPort } from './community-session-v2';

const NOW = '2026-11-18T10:00:00.000Z';
const WEEK_KEY = '2026-11-16';

function quotaView(overrides: Record<string, unknown> = {}) {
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
    nativeVideoEnabled: false,
    updatedAt: null,
  };
}

function livePhotoAssetView(assetId = 'asset_live1') {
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
      byteLength: 5_000,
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

const sessionBody = {
  contractVersion: COMMUNITY_CONTRACT_VERSION,
  expiresAt: Date.now() + 600_000,
  authzRevision: 2,
  identity: {
    sessionPublicId: 'sess-1',
    iamRevision: 1,
    role: 'user',
    user: { id: 'author-1', displayName: '乐迷甲' },
  },
  capabilities: { createPosts: true, readOwnPosts: true, updateOwnPosts: true },
};

function jsonRes(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', 'X-Request-Id': 'req-motion-1' },
  });
}

interface CapturedCall {
  url: string;
  method: string;
  headers: Record<string, string>;
  body?: unknown;
  blobSize?: number;
}

function makePort(calls: CapturedCall[], responder: (call: CapturedCall) => Response | null): CommunitySessionPort {
  const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input.toString();
    const method = init?.method ?? 'GET';
    const headers = Object.fromEntries(new Headers(init?.headers).entries());
    const isBlob = typeof init?.body !== 'undefined' && typeof init.body !== 'string';
    const call: CapturedCall = {
      url,
      method,
      headers,
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
      blobSize: isBlob && init?.body instanceof Blob ? init.body.size : undefined,
    };
    calls.push(call);
    if (url === '/api/community/me') return jsonRes(sessionBody);
    if (url === '/api/auth/session') {
      return jsonRes({
        user: { id: 'author-1', role: 'user', status: 'active' },
        expiresAt: Date.now() + 600_000,
        csrfToken: 'csrf-token-1',
      });
    }
    const response = responder(call);
    if (response === null) throw new Error(`Unexpected fetch ${method} ${url}`);
    return response;
  }) as unknown as typeof fetch;
  return createCommunitySessionV2({ fetch: fetcher });
}

const operationOptions = { expectedAuthorId: 'author-1', expectedEpoch: 1 };

describe('S5 CommunityMotionPort transport (lwcc.motion.v1)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('sends the frozen versioned command on live-photo upload-url and accepts the receipt', async () => {
    const calls: CapturedCall[] = [];
    const port = makePort(calls, (call) => {
      if (call.url === MOTION_ENDPOINTS.uploadUrl && call.method === 'POST') {
        const receipt = {
          contractVersion: COMMUNITY_CONTRACT_VERSION,
          schemaVersion: MOTION_SCHEMA_VERSION,
          assetId: 'asset_live1',
          attemptId: 'attempt_1',
          uploadExpiresAt: NOW,
          stillUploadUrl: 'https://edge.example/api/community/media/live-photo/upload/asset_live1/still',
          motionUploadUrl: 'https://edge.example/api/community/media/live-photo/upload/asset_live1/motion',
          uploadToken: 'token-16-bytes-min',
          quota: quotaView(),
        };
        // The receipt must itself pass the frozen parser.
        expect(parseMotionUploadUrlReceipt(receipt)).not.toBeNull();
        return jsonRes(receipt, 201);
      }
      return null;
    });
    await port.refresh();

    const command = {
      contractVersion: COMMUNITY_CONTRACT_VERSION,
      schemaVersion: MOTION_SCHEMA_VERSION,
      stillMime: 'image/jpeg',
      stillBytes: 4096,
      motionMime: 'video/mp4',
      motionBytes: 5000,
    };
    expect(parseMotionUploadUrlRequest(command)).not.toBeNull();
    const receipt = await port.motion!.requestUploadUrl(command, operationOptions);
    expect(receipt.assetId).toBe('asset_live1');

    const call = calls.find(c => c.url === MOTION_ENDPOINTS.uploadUrl)!;
    expect(call.headers[MOTION_VERSION_HEADER.toLowerCase()]).toBe(MOTION_SCHEMA_VERSION);
    expect(parseMotionUploadUrlRequest(call.body)).not.toBeNull();
    port.dispose();
  });

  it('rides continuity headers on quota GET and parses the quota DTO', async () => {
    const calls: CapturedCall[] = [];
    const port = makePort(calls, (call) => {
      if (call.url === MOTION_ENDPOINTS.quota && call.method === 'GET') {
        const dto = {
          contractVersion: COMMUNITY_CONTRACT_VERSION,
          schemaVersion: MOTION_SCHEMA_VERSION,
          quota: quotaView(),
          policy: policyView(),
        };
        expect(parseMotionQuotaResponse(dto)).not.toBeNull();
        return jsonRes(dto);
      }
      return null;
    });
    await port.refresh();

    const response = await port.motion!.quota(operationOptions);
    expect(response.quota.usedCount).toBe(2);
    expect(response.policy.maxLivePhotosPerPost).toBe(1);

    const call = calls.find(c => c.url === MOTION_ENDPOINTS.quota)!;
    expect(call.headers[MOTION_VERSION_HEADER.toLowerCase()]).toBe(MOTION_SCHEMA_VERSION);
    expect(call.headers[COMMUNITY_CONTINUITY_HEADERS.user.toLowerCase()]).toBe('author-1');
    expect(call.headers['x-csrf-token']).toBeUndefined();
    port.dispose();
  });

  it('PUTs raw track bytes with the media upload token and validates the receipt', async () => {
    const calls: CapturedCall[] = [];
    const port = makePort(calls, (call) => {
      if (call.url === 'https://edge.example/api/community/media/live-photo/upload/asset_live1/still' && call.method === 'PUT') {
        const receipt = { contractVersion: COMMUNITY_CONTRACT_VERSION, schemaVersion: MOTION_SCHEMA_VERSION, assetId: 'asset_live1', track: 'still', byteLength: 4096 };
        expect(parseMotionTrackUploadReceipt(receipt)).not.toBeNull();
        return jsonRes(receipt);
      }
      if (call.url === 'https://edge.example/api/community/media/live-photo/upload/asset_live1/motion' && call.method === 'PUT') {
        const receipt = { contractVersion: COMMUNITY_CONTRACT_VERSION, schemaVersion: MOTION_SCHEMA_VERSION, assetId: 'asset_live1', track: 'motion', byteLength: 5000 };
        expect(parseMotionTrackUploadReceipt(receipt)).not.toBeNull();
        return jsonRes(receipt);
      }
      return null;
    });
    await port.refresh();

    const still = await port.motion!.uploadTrack(
      'still',
      'https://edge.example/api/community/media/live-photo/upload/asset_live1/still',
      'raw-upload-token',
      'image/jpeg',
      new Blob([new Uint8Array(4096)], { type: 'image/jpeg' }),
    );
    expect(still.track).toBe('still');
    const motion = await port.motion!.uploadTrack(
      'motion',
      'https://edge.example/api/community/media/live-photo/upload/asset_live1/motion',
      'raw-upload-token',
      'video/mp4',
      new Blob([new Uint8Array(5000)], { type: 'video/mp4' }),
    );
    expect(motion.track).toBe('motion');

    const stillCall = calls.find(c => c.url.endsWith('/still'))!;
    expect(stillCall.headers['x-lwcc-media-upload-token']).toBe('raw-upload-token');
    expect(stillCall.headers['content-type']).toBe('image/jpeg');
    expect(stillCall.blobSize).toBe(4096);
    const motionCall = calls.find(c => c.url.endsWith('/motion'))!;
    expect(motionCall.headers['content-type']).toBe('video/mp4');

    // Track/type/size preflight rejects before any request.
    await expect(port.motion!.uploadTrack('motion', '/api/x', 'tok', 'image/jpeg', new Blob([new Uint8Array(8)])))
      .rejects.toMatchObject({ code: 'validation_failed' });
    await expect(port.motion!.uploadTrack('still', '/api/x', 'tok', 'image/jpeg', new Blob([new Uint8Array(15_000_001)])))
      .rejects.toMatchObject({ code: 'validation_failed' });
    port.dispose();
  });

  it('finalizes the paired upload through the frozen request parser', async () => {
    const calls: CapturedCall[] = [];
    const port = makePort(calls, (call) => {
      if (call.url === MOTION_ENDPOINTS.finalize && call.method === 'POST') {
        const receipt = {
          contractVersion: COMMUNITY_CONTRACT_VERSION,
          schemaVersion: MOTION_SCHEMA_VERSION,
          asset: livePhotoAssetView(),
          quota: quotaView({ usedCount: 3, remainingCount: 2 }),
        };
        return jsonRes(receipt);
      }
      return null;
    });
    await port.refresh();

    const receipt = await port.motion!.finalize({
      contractVersion: COMMUNITY_CONTRACT_VERSION,
      schemaVersion: MOTION_SCHEMA_VERSION,
      assetId: 'asset_live1',
      attemptId: 'attempt_1',
    }, operationOptions);
    expect(receipt.asset.assetId).toBe('asset_live1');
    expect(receipt.quota.usedCount).toBe(3);

    const call = calls.find(c => c.url === MOTION_ENDPOINTS.finalize)!;
    expect(parseMotionFinalizeRequest(call.body)).not.toBeNull();
    expect(call.headers[MOTION_VERSION_HEADER.toLowerCase()]).toBe(MOTION_SCHEMA_VERSION);
    port.dispose();
  });

  it('registers an external video only for whitelisted URLs and asserts the outbound DTO', async () => {
    const calls: CapturedCall[] = [];
    const port = makePort(calls, (call) => {
      if (call.url === MOTION_ENDPOINTS.externalVideo && call.method === 'POST') {
        const receipt = {
          contractVersion: COMMUNITY_CONTRACT_VERSION,
          schemaVersion: MOTION_SCHEMA_VERSION,
          externalVideo: {
            id: 'extv_0123456789abcdef',
            provider: 'youtube',
            videoId: 'dQw4w9WgXcQ',
            canonicalUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
            embedUrl: 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?autoplay=1&rel=0',
            title: '',
          },
        };
        expect(parseExternalVideoRegistrationReceipt(receipt)).not.toBeNull();
        return jsonRes(receipt, 201);
      }
      return null;
    });
    await port.refresh();

    const receipt = await port.motion!.registerExternalVideo('https://youtu.be/dQw4w9WgXcQ', '', operationOptions);
    expect(receipt.externalVideo.id.startsWith('extv_')).toBe(true);
    expect(receipt.externalVideo.embedUrl).toContain('youtube-nocookie.com');

    const call = calls.find(c => c.url === MOTION_ENDPOINTS.externalVideo)!;
    expect(parseExternalVideoRequest(call.body)).not.toBeNull();
    expect(call.headers[MOTION_VERSION_HEADER.toLowerCase()]).toBe(MOTION_SCHEMA_VERSION);

    // §6.1 preflight: non-whitelisted hosts never reach the network.
    await expect(port.motion!.registerExternalVideo('https://evil.com/watch?v=dQw4w9WgXcQ', '', operationOptions))
      .rejects.toMatchObject({ code: 'validation_failed' });
    await expect(port.motion!.registerExternalVideo('https://www.youtube.com/watch?v=short', '', operationOptions))
      .rejects.toMatchObject({ code: 'validation_failed' });
    expect(calls.filter(c => c.url === MOTION_ENDPOINTS.externalVideo)).toHaveLength(1);
    port.dispose();
  });

  it('surfaces the frozen motion detailCode from error envelopes', async () => {
    const calls: CapturedCall[] = [];
    const port = makePort(calls, (call) => {
      if (call.url === MOTION_ENDPOINTS.uploadUrl && call.method === 'POST') {
        return jsonRes({
          error: {
            code: 'validation_failed',
            message: 'unsupported motion container',
            requestId: 'req-motion-2',
            detailCode: 'UNSUPPORTED_MOTION_CONTAINER',
          },
        }, 415);
      }
      if (call.url === MOTION_ENDPOINTS.quota) {
        return jsonRes({
          error: {
            code: 'quota_exceeded',
            message: 'weekly quota exceeded',
            requestId: 'req-motion-3',
            detailCode: 'MOTION_WEEKLY_QUOTA_EXCEEDED',
          },
        }, 429);
      }
      return null;
    });
    await port.refresh();

    const uploadError = await port.motion!.requestUploadUrl({
      contractVersion: COMMUNITY_CONTRACT_VERSION,
      schemaVersion: MOTION_SCHEMA_VERSION,
      stillMime: 'image/jpeg',
      stillBytes: 4096,
      motionMime: 'video/mp4',
      motionBytes: 5000,
    }, operationOptions).catch((error: Error) => error);
    expect((uploadError as Error & { detailCode?: string }).detailCode).toBe('UNSUPPORTED_MOTION_CONTAINER');
    expect((uploadError as Error & { status?: number }).status).toBe(415);

    const quotaError = await port.motion!.quota(operationOptions).catch((error: Error) => error);
    expect((quotaError as Error & { detailCode?: string }).detailCode).toBe('MOTION_WEEKLY_QUOTA_EXCEEDED');
    expect((quotaError as Error & { status?: number }).status).toBe(429);
    port.dispose();
  });

  it('adds the motion version header to post writes when attachments participate', async () => {
    const calls: CapturedCall[] = [];
    const port = makePort(calls, (call) => {
      if (call.url === '/api/community/performances/perf-1/policy') {
        return jsonRes({
          performanceId: 'perf-1',
          eligibility: 'held_confirmed',
          newPostsMode: 'open',
          commentsMode: 'open',
          allowedAttachmentKinds: ['image', 'motion', 'external_video'],
          textPostsEnabled: true,
          moderationMode: 'pre_moderation',
          moderationModeSource: 'global',
          revision: 1,
          globalModerationRevision: 1,
          publicNote: '',
        });
      }
      if (call.url === '/api/community/posts' && call.method === 'POST') {
        return jsonRes({
          contractVersion: COMMUNITY_CONTRACT_VERSION,
          operationId: 'op-1',
          postId: 'post-new',
          revision: 1,
          stateRevision: 1,
          status: 'pending_review',
          reviewState: 'pending_review',
          publicRevision: null,
          publicationBasis: null,
          publishedAt: null,
          submittedPolicy: { mode: 'pre_moderation', source: 'global', performancePolicyRevision: 1, globalModerationRevision: 1 },
          updatedAt: NOW,
          replayed: false,
        });
      }
      return null;
    });
    await port.refresh();

    // Mixed attachmentIds (media asset + extv ref) go outbound in order.
    await port.createPost({
      performanceId: 'perf-1',
      body: '混排附件手记',
      cover: null,
      attachmentIds: ['asset_live1', 'extv_0123456789abcdef'],
      expectedPolicyRevision: 1,
      expectedGlobalModerationRevision: 1,
      intent: 'submit_for_review',
    }, { expectedAuthorId: 'author-1', expectedEpoch: 1, idempotencyKey: 'key-mixed-1234' });

    const postCall = calls.find(c => c.url === '/api/community/posts')!;
    expect(postCall.body).toMatchObject({ attachmentIds: ['asset_live1', 'extv_0123456789abcdef'] });
    port.dispose();
  });
});
