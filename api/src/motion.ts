// S5-W2-EDGE: Live Photos dual-track endpoints, natural-week quota, external video
// registration and motion admin policy/credits (contract §5-§7). Route registration
// order matters: motion-preview/motion MUST register before the S4 :variant route,
// so mountMotionRoutes runs before mountMediaRoutes in app.ts.
import type { Hono } from 'hono';
import {
  LIVE_PHOTO_POLICY,
  MOTION_SCHEMA_VERSION,
  MOTION_VERSION_HEADER,
  parseExternalVideoRegistrationReceipt,
  parseExternalVideoRequest,
  parseExternalVideoUrl,
  parseMotionCreditGrantCommand,
  parseMotionCreditGrantReceipt,
  parseMotionCreditsResponse,
  parseMotionFinalizeRequest,
  parseMotionFinalizeReceipt,
  parseMotionPolicyReceipt,
  parseMotionPolicyResponse,
  parseMotionPolicyUpdateCommand,
  parseMotionQuotaResponse,
  parseMotionTrackUploadReceipt,
  parseMotionUploadUrlReceipt,
  parseMotionUploadUrlRequest,
} from '@lwcc/contracts/motion-v2';
import type {
  MotionAuditLogView,
  MotionCreditView,
  MotionPolicyView,
  MotionQuotaView,
} from '@lwcc/contracts/motion-v2';
import { parseStepUpChallengeInput } from '@lwcc/contracts/admin-step-up-v2';
import { COMMUNITY_CONTRACT_VERSION, COMMUNITY_IDENTIFIER_PATTERN } from '@lwcc/contracts/v2';
import type { AdminCapability } from '@lwcc/contracts/v2';
import {
  adminAuthorization,
  attachAdminSite,
  authenticate,
  authenticateWrite,
  communityBrowserOrigins,
  hasScopeForPerformance,
  privateAuthorization,
  requireAdmin,
  requireCapability,
  requireCommunityPermission,
  requireOrigin,
  requireRole,
} from '@lwcc/identity-protocol/authz';
import { ApiFailure, fail, motionFail, unavailable } from '@lwcc/edge-core/errors';
import {
  requireMediaSchemaReady,
  requireMotionSchemaReady,
  toMediaAssetView,
} from './db/media.ts';
import type { ExternalVideoRefRow, LivePhotoAssetRow, MediaAssetRow } from './db/media.ts';
import { contentSafetyHold, mediaSafetyDecision } from './content-safety.ts';
import {
  createMediaRuntime,
  readMediaObjectBytes,
  stagingMotionRawKey,
  stagingMotionSanitizedKey,
  stagingRawKey,
  stagingSanitizedKey,
  streamMediaObject,
} from './media-runtime.ts';
import type { MediaStreamResult } from './media-runtime.ts';
import { createLivePhotoSanitizer } from './motion-sanitizer.ts';
import {
  constantTimeEqual,
  randomBase64UrlToken,
  readLimitedUploadBytes,
  sha256HexString,
} from './media-shared.ts';
import type { AppDependencies } from './ports.ts';
import { resolveStepUpAuthorization } from '@lwcc/identity-protocol/step-up';
import { siteStepUpConsumptionStatement } from './step-up-consume.ts';
import { identifier, readJson, validateIdempotencyKey, validateJsonHeaders } from '@lwcc/edge-core/validation';

const SHANGHAI_OFFSET_MS = 28_800_000;
const ACTIVE_ATTEMPT_STATES = "('initiated','uploading','finalizing')";

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

// §5.1 deterministic Asia/Shanghai natural-week window (fixed UTC+8, Monday 00:00).
export function computeShanghaiWeekWindow(nowMs: number): {
  weekKey: string;
  weekStartAt: string;
  nextResetAt: string;
  weekStartAtMs: number;
  nextResetAtMs: number;
} {
  if (!Number.isSafeInteger(nowMs) || nowMs < 0) fail('validation_failed');
  const wall = new Date(nowMs + SHANGHAI_OFFSET_MS);
  const daysSinceMonday = (wall.getUTCDay() + 6) % 7;
  const wallMondayUtc = Date.UTC(wall.getUTCFullYear(), wall.getUTCMonth(), wall.getUTCDate() - daysSinceMonday);
  const weekStartAtMs = wallMondayUtc - SHANGHAI_OFFSET_MS;
  const nextResetAtMs = weekStartAtMs + 7 * 24 * 3600 * 1000;
  const monday = new Date(weekStartAtMs + SHANGHAI_OFFSET_MS);
  return {
    weekKey: `${monday.getUTCFullYear()}-${pad2(monday.getUTCMonth() + 1)}-${pad2(monday.getUTCDate())}`,
    weekStartAt: new Date(weekStartAtMs).toISOString(),
    nextResetAt: new Date(nextResetAtMs).toISOString(),
    weekStartAtMs,
    nextResetAtMs,
  };
}

function weekWindowForKey(weekKey: string, currentWeekStartAtMs: number): { nextResetAtMs: number } {
  const parsed = Date.parse(`${weekKey}T00:00:00.000Z`);
  if (!Number.isFinite(parsed)) fail('validation_failed');
  const weekStartAtMs = parsed - SHANGHAI_OFFSET_MS;
  if (!Number.isSafeInteger(weekStartAtMs) || weekStartAtMs < currentWeekStartAtMs) fail('validation_failed');
  return { nextResetAtMs: weekStartAtMs + 7 * 24 * 3600 * 1000 };
}

function checkMotionContractHeaders(request: Request): void {
  const baseVersion = request.headers.get('X-LWCC-Contract-Version');
  if (baseVersion !== COMMUNITY_CONTRACT_VERSION) fail('contract_mismatch');
  const motionVersion = request.headers.get(MOTION_VERSION_HEADER);
  if (motionVersion !== MOTION_SCHEMA_VERSION) fail('contract_mismatch');
}

function buildMotionStreamResponse(
  streamed: Exclude<MediaStreamResult, { kind: 'not_found' }>,
  contentType: string,
  extraHeaders: Record<string, string>,
): Response {
  if (streamed.kind === 'range_not_satisfiable') {
    return new Response(null, {
      status: 416,
      headers: {
        'Content-Range': `bytes */${streamed.total}`,
        'Accept-Ranges': 'bytes',
        ...(streamed.etag ? { ETag: streamed.etag } : {}),
        ...extraHeaders,
      },
    });
  }
  const length = streamed.status === 206 ? streamed.end - streamed.start + 1 : streamed.total;
  return new Response(streamed.body, {
    status: streamed.status,
    headers: {
      'Content-Type': contentType,
      'Content-Length': String(length),
      'Accept-Ranges': 'bytes',
      ...(streamed.etag ? { ETag: streamed.etag } : {}),
      ...(streamed.status === 206 ? { 'Content-Range': `bytes ${streamed.start}-${streamed.end}/${streamed.total}` } : {}),
      ...extraHeaders,
    },
  });
}

const iso = (ms: number): string => new Date(ms).toISOString();

// §4.3: motion 404s carry the machine-readable detailCode plus the X-LWCC-Motion-Error header.
function motionNotPublic(): never {
  throw new ApiFailure('not_found', 'The motion asset is not publicly available.', {
    'X-LWCC-Motion-Error': 'MEDIA_ASSET_NOT_PUBLIC',
  }, { detailCode: 'MEDIA_ASSET_NOT_PUBLIC' });
}

interface MotionPolicyRow {
  revision: number;
  weekly_attachment_limit: number;
  max_active_attempts: number;
  max_duration_ms: number;
  duration_tolerance_ms: number;
  max_still_input_bytes: number;
  max_motion_input_bytes: number;
  max_dimension: number;
  max_live_photos_per_post: number;
  native_video_enabled: number;
  updated_at: number;
}

function toMotionPolicyView(row: MotionPolicyRow): MotionPolicyView {
  return {
    revision: row.revision,
    weeklyAttachmentLimit: row.weekly_attachment_limit,
    maxActiveAttempts: row.max_active_attempts,
    maxDurationMs: row.max_duration_ms,
    durationToleranceMs: row.duration_tolerance_ms,
    maxStillInputBytes: row.max_still_input_bytes,
    maxMotionInputBytes: row.max_motion_input_bytes,
    maxDimension: row.max_dimension,
    maxLivePhotosPerPost: row.max_live_photos_per_post,
    nativeVideoEnabled: false,
    updatedAt: row.updated_at > 0 ? iso(row.updated_at) : null,
  };
}

export function mountMotionRoutes<E extends { Variables: { requestId: string } }>(
  app: Hono<E>,
  deps: AppDependencies,
): void {
  const now = () => deps.now?.() ?? Date.now();

  async function requireMotionPorts(requireSanitizers = false) {
    if (deps.mediaUploadsEnabled === false || !deps.mediaStorage) {
      unavailable('media_storage_not_ready');
    }
    if (requireSanitizers && (!deps.imageSanitizer || !deps.motionSanitizer)) {
      unavailable('media_sanitizer_not_ready');
    }
    if (!deps.db) {
      unavailable('database_binding_missing');
    }
    await requireMediaSchemaReady(deps.db);
    await requireMotionSchemaReady(deps.db);
    return {
      db: deps.db,
      storage: deps.mediaStorage,
      imageSanitizer: deps.imageSanitizer!,
      motionSanitizer: deps.motionSanitizer ?? createLivePhotoSanitizer(),
      runtime: createMediaRuntime({
        db: deps.db,
        storage: deps.mediaStorage,
        now,
        queue: deps.mediaQueue,
        failInjector: deps.mediaFailInjector,
      }),
    };
  }

  async function requireMotionDb() {
    if (!deps.db) unavailable('database_binding_missing');
    await requireMotionSchemaReady(deps.db!);
    return deps.db!;
  }

  async function loadPolicyRow(primary: D1DatabaseSession): Promise<MotionPolicyRow> {
    const row = await primary.prepare(
      'SELECT * FROM motion_policy_versions ORDER BY revision DESC LIMIT 1',
    ).first<MotionPolicyRow>();
    if (!row) unavailable('schema_missing_or_incompatible');
    return row;
  }

  async function expireStaleAttempts(primary: D1DatabaseSession, t: number): Promise<void> {
    await primary.prepare(
      `UPDATE motion_attempts SET status='expired', updated_at=max(updated_at, ?)
       WHERE status IN ${ACTIVE_ATTEMPT_STATES} AND expires_at<=?`,
    ).bind(t, t).run();
  }

  async function loadQuotaView(
    primary: D1DatabaseSession,
    userDid: string,
    policyRow: MotionPolicyRow,
    t: number,
    weekKeyOverride?: string,
  ): Promise<MotionQuotaView> {
    const window = computeShanghaiWeekWindow(t);
    const weekKey = weekKeyOverride ?? window.weekKey;
    const usedRow = await primary.prepare(
      `SELECT count(*) AS c FROM motion_quota_ledger
       WHERE user_did=? AND week_key=? AND entry_kind='consume'`,
    ).bind(userDid, weekKey).first<{ c: number }>();
    const creditRow = await primary.prepare(
      `SELECT coalesce(sum(delta), 0) AS s FROM motion_quota_ledger
       WHERE user_did=? AND week_key=? AND entry_kind='grant'`,
    ).bind(userDid, weekKey).first<{ s: number }>();
    const activeRow = await primary.prepare(
      `SELECT count(*) AS c FROM motion_attempts
       WHERE user_did=? AND week_key=? AND status IN ${ACTIVE_ATTEMPT_STATES}`,
    ).bind(userDid, weekKey).first<{ c: number }>();
    const bonusCredits = Math.max(0, creditRow?.s ?? 0);
    const usedCount = usedRow?.c ?? 0;
    const effectiveLimit = policyRow.weekly_attachment_limit + bonusCredits;
    const nextResetAtMs = weekKeyOverride
      ? weekWindowForKey(weekKeyOverride, window.weekStartAtMs).nextResetAtMs
      : window.nextResetAtMs;
    return {
      weekKey,
      usedCount,
      effectiveLimit,
      remainingCount: Math.max(0, effectiveLimit - usedCount),
      activeAttempts: activeRow?.c ?? 0,
      maxActiveAttempts: policyRow.max_active_attempts,
      bonusCredits,
      nextResetAt: iso(nextResetAtMs),
    };
  }

  async function motionAuditLogs(
    primary: D1DatabaseSession,
    filter: { action?: string; targetId?: string },
  ): Promise<MotionAuditLogView[]> {
    const clauses: string[] = [];
    const binds: unknown[] = [];
    if (filter.action) {
      clauses.push('action=?');
      binds.push(filter.action);
    }
    if (filter.targetId) {
      clauses.push('target_id=?');
      binds.push(filter.targetId);
    }
    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = await primary.prepare(
      `SELECT audit_id, actor_id, action, target_kind, target_id, reason, created_at
       FROM motion_admin_audit_logs ${whereSql}
       ORDER BY created_at DESC, audit_id DESC LIMIT 100`,
    ).bind(...binds).all<{
      audit_id: string;
      actor_id: string;
      action: string;
      target_kind: string;
      target_id: string;
      reason: string;
      created_at: number;
    }>();
    return rows.results.map((row) => ({
      auditId: row.audit_id,
      actorId: row.actor_id,
      action: row.action as MotionAuditLogView['action'],
      targetKind: row.target_kind as MotionAuditLogView['targetKind'],
      targetId: row.target_id,
      reason: row.reason,
      createdAt: iso(row.created_at),
    }));
  }

  // 1. POST /api/community/media/live-photo/upload-url (quota + active attempts dual guard)
  app.post('/api/community/media/live-photo/upload-url', async (c) => {
    validateJsonHeaders(c.req.raw);
    const principal = await authenticateWrite(deps, c.req.raw, 'community');
    const snapshot = await privateAuthorization(deps, c.req.raw, principal);
    requireCommunityPermission(principal, 'ugc:create');
    if (!snapshot.canCreatePosts) fail('forbidden');
    checkMotionContractHeaders(c.req.raw);
    const { db } = await requireMotionPorts(true);

    const input = parseMotionUploadUrlRequest(await readJson(c.req.raw));
    if (!input) fail('validation_failed');

    const t = now();
    const primary = db.withSession('first-primary');
    await expireStaleAttempts(primary, t);
    const policyRow = await loadPolicyRow(primary);
    const quotaBefore = await loadQuotaView(primary, principal.userId, policyRow, t);
    if (quotaBefore.activeAttempts >= policyRow.max_active_attempts) {
      motionFail('MOTION_ACTIVE_ATTEMPTS_EXCEEDED');
    }
    if (quotaBefore.usedCount >= quotaBefore.effectiveLimit) {
      motionFail('MOTION_WEEKLY_QUOTA_EXCEEDED');
    }

    const assetId = `ma_${crypto.randomUUID().replace(/-/g, '')}`;
    const attemptId = `mta_${crypto.randomUUID().replace(/-/g, '')}`;
    const rawToken = randomBase64UrlToken();
    const tokenHash = await sha256HexString(rawToken);
    const expiresAt = t + LIVE_PHOTO_POLICY.uploadAttemptTtlSeconds * 1000;
    const stageKey = stagingRawKey(assetId);
    const window = computeShanghaiWeekWindow(t);

    await primary.batch([
      primary.prepare(
        `INSERT INTO media_assets(
           asset_id, owner_id, kind, state, declared_mime, sniffed_mime, declared_bytes,
           actual_bytes, width, height, sha256_hex, exif_stripped, dominant_color,
           alt_text, delivery_epoch, staging_key, frozen_master_key, variants_json,
           upload_token_hash, upload_expires_at, failure_code, failure_detail,
           created_at, updated_at, frozen_at
         ) VALUES(?,?,'image','staged_upload',?,NULL,?,NULL,NULL,NULL,NULL,0,NULL,?,1,?,NULL,'[]',?,?,NULL,NULL,?,?,NULL)`,
      ).bind(
        assetId,
        principal.userId,
        input.stillMime,
        input.stillBytes,
        input.altText ?? '',
        stageKey,
        tokenHash,
        expiresAt,
        t,
        t,
      ),
      primary.prepare(
        `INSERT INTO live_photo_assets(
           asset_id, motion_state, declared_motion_mime, sniffed_motion_mime, declared_motion_bytes,
           actual_motion_bytes, duration_ms, motion_width, motion_height, motion_codec,
           motion_sha256_hex, metadata_stripped, motion_staging_key, motion_frozen_key,
           motion_upload_token_hash, upload_expires_at, failure_code, failure_detail,
           created_at, updated_at, frozen_at
         ) VALUES(?,'staged_upload',?,NULL,?,NULL,NULL,NULL,NULL,NULL,NULL,0,NULL,NULL,?,?,NULL,NULL,?,?,NULL)`,
      ).bind(
        assetId,
        input.motionMime,
        input.motionBytes,
        tokenHash,
        expiresAt,
        t,
        t,
      ),
      primary.prepare(
        `INSERT INTO motion_attempts(attempt_id, user_did, asset_id, week_key, status, expires_at, created_at, updated_at)
         VALUES(?,?,?,?,'initiated',?,?,?)`,
      ).bind(attemptId, principal.userId, assetId, window.weekKey, expiresAt, t, t),
    ]);

    // The freshly issued attempt counts toward the returned active attempt total.
    const quota = await loadQuotaView(primary, principal.userId, policyRow, t);
    // S5 §7.2: the frozen receipt parser requires absolute https upload URLs.
    // COMMUNITY_LAUNCH_FREEZE: the URLs target the dedicated API host (apiOrigin)
    // so cross-origin browsers PUT to the api face, never to a static map/community
    // face (PUBLIC_ORIGIN is the we browser Origin, not an API Host). Assemblies
    // without API_ORIGIN keep the historical publicOrigin/request-origin fallback
    // (local/staging single host). Loopback test/dev origins are normalized to https
    // with the same host; callers consume these URLs by pathname in the workerd test.
    // Freeze note: parseMotionUploadUrlReceipt in @lwcc/contracts/motion-v2 enforces
    // https:// URLs via URL_PATTERN (/^https:\/\/.../) so loopback origins must keep
    // https normalization here to preserve frozen producer/consumer parity.
    const requestOrigin = deps.apiOrigin ?? deps.publicOrigin ?? new URL(c.req.url).origin;
    const origin = `https://${new URL(requestOrigin).host}`;
    const response = {
      contractVersion: COMMUNITY_CONTRACT_VERSION,
      schemaVersion: MOTION_SCHEMA_VERSION,
      assetId,
      attemptId,
      uploadExpiresAt: iso(expiresAt),
      stillUploadUrl: `${origin}/api/community/media/live-photo/upload/${assetId}/still`,
      motionUploadUrl: `${origin}/api/community/media/live-photo/upload/${assetId}/motion`,
      uploadToken: rawToken,
      quota,
    };
    // P2-1: the outbound receipt must satisfy the same frozen parser the Community
    // client uses, rather than being hand-written and returned unchecked.
    const receipt = parseMotionUploadUrlReceipt(response);
    if (!receipt) fail('service_unavailable');
    return c.json(receipt, 201);
  });

  // 2. PUT /api/community/media/live-photo/upload/:assetId/still
  app.put('/api/community/media/live-photo/upload/:assetId/still', async (c) => {
    if (c.req.raw.headers.has('Origin')) {
      requireOrigin(communityBrowserOrigins(deps), c.req.raw.headers.get('Origin'));
    }
    if (deps.mediaUploadsEnabled === false || !deps.mediaStorage) unavailable('media_storage_not_ready');
    if (!deps.db) unavailable('database_binding_missing');
    await requireMediaSchemaReady(deps.db);
    await requireMotionSchemaReady(deps.db);

    const assetId = identifier(c.req.param('assetId'));
    const token = c.req.raw.headers.get('x-lwcc-media-upload-token')
      ?? c.req.raw.headers.get('x-lwcc-upload-token');
    if (!token || token.length > 512) fail('forbidden');
    const tokenHash = await sha256HexString(token);

    const primary = deps.db.withSession('first-primary');
    const row = await primary.prepare('SELECT * FROM media_assets WHERE asset_id=?')
      .bind(assetId).first<MediaAssetRow>();
    if (!row) fail('not_found');
    if (!constantTimeEqual(tokenHash, row.upload_token_hash)) fail('forbidden');
    if (row.state !== 'staged_upload') fail('conflict');

    const t = now();
    if (row.upload_expires_at <= t) {
      await primary.batch([
        primary.prepare(
          `UPDATE media_assets SET state='expired', updated_at=max(updated_at, ?) WHERE asset_id=? AND state='staged_upload'`,
        ).bind(t, assetId),
        primary.prepare(
          `UPDATE live_photo_assets SET motion_state='expired', updated_at=max(updated_at, ?) WHERE asset_id=? AND motion_state='staged_upload'`,
        ).bind(t, assetId),
        primary.prepare(
          `UPDATE motion_attempts SET status='expired', updated_at=max(updated_at, ?) WHERE asset_id=? AND status IN ${ACTIVE_ATTEMPT_STATES}`,
        ).bind(t, assetId),
      ]);
      fail('conflict');
    }

    const contentType = c.req.raw.headers.get('Content-Type')?.split(';')[0]?.trim().toLowerCase() ?? '';
    if (contentType !== row.declared_mime) fail('validation_failed');

    const bytes = await readLimitedUploadBytes(
      c.req.raw,
      LIVE_PHOTO_POLICY.maxStillInputBytes,
      () => motionFail('MOTION_PAYLOAD_TOO_LARGE'),
      () => fail('validation_failed'),
    );
    const stageKey = stagingRawKey(assetId);
    await deps.mediaStorage.putObject(stageKey, bytes, row.declared_mime);
    const putResult = await primary.prepare(
      `UPDATE media_assets SET staging_key=?, updated_at=max(updated_at, ?) WHERE asset_id=? AND state='staged_upload'`,
    ).bind(stageKey, t, assetId).run();
    if ((putResult.meta?.changes ?? 0) !== 1) {
      await deps.mediaStorage.deleteObject(stageKey).catch(() => undefined);
      fail('conflict');
    }
    await primary.prepare(
      `UPDATE motion_attempts SET status='uploading', updated_at=max(updated_at, ?)
       WHERE asset_id=? AND status IN ('initiated','uploading')`,
    ).bind(t, assetId).run();

    const dto = parseMotionTrackUploadReceipt({
      contractVersion: COMMUNITY_CONTRACT_VERSION,
      schemaVersion: MOTION_SCHEMA_VERSION,
      assetId,
      track: 'still',
      byteLength: bytes.byteLength,
    });
    if (!dto) fail('service_unavailable');
    return c.json(dto, 200);
  });

  // 3. PUT /api/community/media/live-photo/upload/:assetId/motion
  app.put('/api/community/media/live-photo/upload/:assetId/motion', async (c) => {
    if (c.req.raw.headers.has('Origin')) {
      requireOrigin(communityBrowserOrigins(deps), c.req.raw.headers.get('Origin'));
    }
    if (deps.mediaUploadsEnabled === false || !deps.mediaStorage) unavailable('media_storage_not_ready');
    if (!deps.db) unavailable('database_binding_missing');
    await requireMediaSchemaReady(deps.db);
    await requireMotionSchemaReady(deps.db);

    const assetId = identifier(c.req.param('assetId'));
    const token = c.req.raw.headers.get('x-lwcc-media-upload-token')
      ?? c.req.raw.headers.get('x-lwcc-upload-token');
    if (!token || token.length > 512) fail('forbidden');
    const tokenHash = await sha256HexString(token);

    const primary = deps.db.withSession('first-primary');
    const row = await primary.prepare('SELECT * FROM live_photo_assets WHERE asset_id=?')
      .bind(assetId).first<LivePhotoAssetRow>();
    if (!row) fail('not_found');
    if (!constantTimeEqual(tokenHash, row.motion_upload_token_hash)) fail('forbidden');
    if (row.motion_state !== 'staged_upload') fail('conflict');

    const t = now();
    if (row.upload_expires_at <= t) {
      await primary.batch([
        primary.prepare(
          `UPDATE media_assets SET state='expired', updated_at=max(updated_at, ?) WHERE asset_id=? AND state='staged_upload'`,
        ).bind(t, assetId),
        primary.prepare(
          `UPDATE live_photo_assets SET motion_state='expired', updated_at=max(updated_at, ?) WHERE asset_id=? AND motion_state='staged_upload'`,
        ).bind(t, assetId),
        primary.prepare(
          `UPDATE motion_attempts SET status='expired', updated_at=max(updated_at, ?) WHERE asset_id=? AND status IN ${ACTIVE_ATTEMPT_STATES}`,
        ).bind(t, assetId),
      ]);
      fail('conflict');
    }

    const contentType = c.req.raw.headers.get('Content-Type')?.split(';')[0]?.trim().toLowerCase() ?? '';
    if (contentType !== row.declared_motion_mime) fail('validation_failed');

    const bytes = await readLimitedUploadBytes(
      c.req.raw,
      LIVE_PHOTO_POLICY.maxMotionInputBytes,
      () => motionFail('MOTION_PAYLOAD_TOO_LARGE'),
      () => fail('validation_failed'),
    );
    const stageKey = stagingMotionRawKey(assetId);
    await deps.mediaStorage.putObject(stageKey, bytes, row.declared_motion_mime);
    const putResult = await primary.prepare(
      `UPDATE live_photo_assets SET motion_staging_key=?, updated_at=max(updated_at, ?)
       WHERE asset_id=? AND motion_state='staged_upload'`,
    ).bind(stageKey, t, assetId).run();
    if ((putResult.meta?.changes ?? 0) !== 1) {
      await deps.mediaStorage.deleteObject(stageKey).catch(() => undefined);
      fail('conflict');
    }
    await primary.prepare(
      `UPDATE motion_attempts SET status='uploading', updated_at=max(updated_at, ?)
       WHERE asset_id=? AND status IN ('initiated','uploading')`,
    ).bind(t, assetId).run();

    const dto = parseMotionTrackUploadReceipt({
      contractVersion: COMMUNITY_CONTRACT_VERSION,
      schemaVersion: MOTION_SCHEMA_VERSION,
      assetId,
      track: 'motion',
      byteLength: bytes.byteLength,
    });
    if (!dto) fail('service_unavailable');
    return c.json(dto, 200);
  });

  // 4. POST /api/community/media/live-photo/finalize
  app.post('/api/community/media/live-photo/finalize', async (c) => {
    validateJsonHeaders(c.req.raw);
    const principal = await authenticateWrite(deps, c.req.raw, 'community');
    const snapshot = await privateAuthorization(deps, c.req.raw, principal);
    requireCommunityPermission(principal, 'ugc:create');
    if (!snapshot.canCreatePosts) fail('forbidden');
    checkMotionContractHeaders(c.req.raw);
    const { db, storage, imageSanitizer, motionSanitizer, runtime } = await requireMotionPorts(true);

    const input = parseMotionFinalizeRequest(await readJson(c.req.raw));
    if (!input) fail('validation_failed');

    const primary = db.withSession('first-primary');
    const row = await primary.prepare('SELECT * FROM media_assets WHERE asset_id=?')
      .bind(input.assetId).first<MediaAssetRow>();
    if (!row) fail('not_found');
    if (row.owner_id !== principal.userId) fail('forbidden');
    const lpa = await primary.prepare('SELECT * FROM live_photo_assets WHERE asset_id=?')
      .bind(row.asset_id).first<LivePhotoAssetRow>();
    if (!lpa) fail('conflict');

    const t = now();
    // Already finalized: return the current view without consuming quota again.
    if (row.state === 'verified_private' && lpa.motion_state === 'verified_private') {
      const policyRow = await loadPolicyRow(primary);
      const quota = await loadQuotaView(primary, principal.userId, policyRow, t);
      const view = parseMotionFinalizeReceipt({
        contractVersion: COMMUNITY_CONTRACT_VERSION,
        schemaVersion: MOTION_SCHEMA_VERSION,
        asset: toMediaAssetView(row, deps.mediaBaseUrl, undefined, lpa, deps.apiOrigin),
        quota,
      });
      if (!view) fail('service_unavailable');
      return c.json(view, 200);
    }
    if (row.state === 'quarantined' && row.failure_code === 'content_safety_blocked') fail('content_safety_blocked');
    if (row.state !== 'staged_upload' || lpa.motion_state !== 'staged_upload') fail('conflict');
    if (row.upload_expires_at <= t) {
      await primary.batch([
        primary.prepare(
          `UPDATE media_assets SET state='expired', updated_at=max(updated_at, ?) WHERE asset_id=? AND state='staged_upload'`,
        ).bind(t, row.asset_id),
        primary.prepare(
          `UPDATE live_photo_assets SET motion_state='expired', updated_at=max(updated_at, ?) WHERE asset_id=? AND motion_state='staged_upload'`,
        ).bind(t, row.asset_id),
        primary.prepare(
          `UPDATE motion_attempts SET status='expired', updated_at=max(updated_at, ?) WHERE asset_id=? AND status IN ${ACTIVE_ATTEMPT_STATES}`,
        ).bind(t, row.asset_id),
      ]);
      fail('conflict');
    }

    // Enforce weekly quota BEFORE claiming verifying/finalizing or running CPU sanitization
    // so an over-quota user does not strand the attempt/asset in an unrecoverable state.
    const policyRow = await loadPolicyRow(primary);
    const quotaBefore = await loadQuotaView(primary, principal.userId, policyRow, t);
    if (quotaBefore.usedCount >= quotaBefore.effectiveLimit) {
      await primary.prepare(
        `UPDATE motion_attempts SET status='failed', updated_at=max(updated_at, ?)
         WHERE asset_id=? AND user_did=? AND status IN ${ACTIVE_ATTEMPT_STATES}`,
      ).bind(t, row.asset_id, principal.userId).run();
      motionFail('MOTION_WEEKLY_QUOTA_EXCEEDED');
    }

    const rawStillKey = stagingRawKey(row.asset_id);
    const rawMotionKey = stagingMotionRawKey(row.asset_id);
    const rawStillHead = storage.headObject ? await storage.headObject(rawStillKey) : null;
    const rawMotionHead = storage.headObject ? await storage.headObject(rawMotionKey) : null;
    if (storage.headObject && (!rawStillHead || !rawMotionHead)) {
      await primary.prepare(
        `UPDATE motion_attempts SET status='failed', updated_at=max(updated_at, ?)
         WHERE asset_id=? AND user_did=? AND status IN ${ACTIVE_ATTEMPT_STATES}`,
      ).bind(t, row.asset_id, principal.userId).run();
      fail('validation_failed');
    }
    if ((rawStillHead?.bytes ?? 0) > LIVE_PHOTO_POLICY.maxStillInputBytes
      || (rawMotionHead?.bytes ?? 0) > LIVE_PHOTO_POLICY.maxMotionInputBytes) {
      await primary.prepare(
        `UPDATE motion_attempts SET status='failed', updated_at=max(updated_at, ?)
         WHERE asset_id=? AND user_did=? AND status IN ${ACTIVE_ATTEMPT_STATES}`,
      ).bind(t, row.asset_id, principal.userId).run();
      motionFail('MOTION_PAYLOAD_TOO_LARGE');
    }
    const rawStill = await readMediaObjectBytes(storage, rawStillKey, LIVE_PHOTO_POLICY.maxStillInputBytes);
    const rawMotion = await readMediaObjectBytes(storage, rawMotionKey, LIVE_PHOTO_POLICY.maxMotionInputBytes);
    if (rawStill.kind === 'not_found' || rawMotion.kind === 'not_found') {
      await primary.prepare(
        `UPDATE motion_attempts SET status='failed', updated_at=max(updated_at, ?)
         WHERE asset_id=? AND user_did=? AND status IN ${ACTIVE_ATTEMPT_STATES}`,
      ).bind(t, row.asset_id, principal.userId).run();
      fail('validation_failed');
    }
    if (rawStill.kind === 'too_large' || rawMotion.kind === 'too_large') {
      await primary.prepare(
        `UPDATE motion_attempts SET status='failed', updated_at=max(updated_at, ?)
         WHERE asset_id=? AND user_did=? AND status IN ${ACTIVE_ATTEMPT_STATES}`,
      ).bind(t, row.asset_id, principal.userId).run();
      motionFail('MOTION_PAYLOAD_TOO_LARGE');
    }

    const claim = await primary.batch([
      primary.prepare(
        `UPDATE media_assets SET state='verifying', updated_at=max(updated_at, ?)
         WHERE asset_id=? AND owner_id=? AND state='staged_upload'`,
      ).bind(t, row.asset_id, principal.userId),
      primary.prepare(
        `UPDATE live_photo_assets SET motion_state='verifying', updated_at=max(updated_at, ?)
         WHERE asset_id=? AND motion_state='staged_upload'`,
      ).bind(t, row.asset_id),
      primary.prepare(
        `UPDATE motion_attempts SET status='finalizing', updated_at=max(updated_at, ?)
         WHERE asset_id=? AND user_did=? AND status IN ('initiated','uploading')`,
      ).bind(t, row.asset_id, principal.userId),
    ]);
    if ((claim[0]?.meta?.changes ?? 0) !== 1 || (claim[1]?.meta?.changes ?? 0) !== 1) fail('conflict');

    const quarantine = async (code: 'validation_failed' | 'content_safety_blocked', detail: string) => {
      await primary.batch([
        primary.prepare(
          `UPDATE media_assets
           SET state='quarantined', failure_code=?, failure_detail=?,
               staging_key=NULL, updated_at=max(updated_at, ?)
           WHERE asset_id=? AND state='verifying'`,
        ).bind(code, detail.slice(0, 1000), t, row.asset_id),
        primary.prepare(
          `UPDATE live_photo_assets
           SET motion_state='quarantined', failure_code=?, failure_detail=?,
               motion_staging_key=NULL, updated_at=max(updated_at, ?)
           WHERE asset_id=? AND motion_state='verifying'`,
        ).bind(code, detail.slice(0, 1000), t, row.asset_id),
        primary.prepare(
          `UPDATE motion_attempts SET status='failed', updated_at=max(updated_at, ?)
           WHERE asset_id=? AND status IN ${ACTIVE_ATTEMPT_STATES}`,
        ).bind(t, row.asset_id),
      ]);
      await Promise.allSettled([storage.deleteObject(rawStillKey), storage.deleteObject(rawMotionKey)]);
    };
    const resetFinalize = (attemptState: 'failed' | 'uploading') => primary.batch([
      primary.prepare(`UPDATE media_assets SET state='staged_upload', updated_at=max(updated_at, ?)
        WHERE asset_id=? AND owner_id=? AND state='verifying'`).bind(t, row.asset_id, principal.userId),
      primary.prepare(`UPDATE live_photo_assets SET motion_state='staged_upload', updated_at=max(updated_at, ?)
        WHERE asset_id=? AND motion_state='verifying'`).bind(t, row.asset_id),
      primary.prepare(`UPDATE motion_attempts SET status=?, updated_at=max(updated_at, ?)
        WHERE asset_id=? AND user_did=? AND status='finalizing'`).bind(attemptState, t, row.asset_id, principal.userId),
    ]);

    let still;
    let motion;
    try {
      still = await imageSanitizer.sanitize(rawStill.body, row.declared_mime);
      motion = await motionSanitizer.sanitize(rawMotion.body, lpa.declared_motion_mime);
    } catch (error) {
      await quarantine('validation_failed', error instanceof ApiFailure ? error.message : 'motion sanitization failed');
      throw error;
    }

    const target = { scene: 'media', targetKind: 'media', targetId: row.asset_id } as const;
    let decision;
    try {
      decision = mediaSafetyDecision([
        await deps.contentSafety?.screenMedia({ ...target, bytes: still.bytes }),
        await deps.contentSafety?.screenMedia({ ...target, bytes: motion.bytes }),
        await deps.contentSafety?.screenText({ ...target, text: row.alt_text }),
      ]);
    } catch (error) {
      await resetFinalize('uploading');
      throw error;
    }
    if (decision === 'block') {
      await quarantine('content_safety_blocked', 'Content safety policy blocked the Live Photo.');
      fail('content_safety_blocked');
    }

    const sanitizedKey = stagingSanitizedKey(row.asset_id);
    const motionSanitizedKey = stagingMotionSanitizedKey(row.asset_id);
    const finishAt = Math.max(now(), row.created_at);
    const taskId = `mt_${crypto.randomUUID().replace(/-/g, '')}`;
    const deriveKey = `derive:${row.asset_id}:${still.sha256Hex}`;
    const entryId = `mql_${crypto.randomUUID().replace(/-/g, '')}`;
    const window = computeShanghaiWeekWindow(t);

    try {
      await storage.putObject(sanitizedKey, still.bytes, still.mimeType);
      await storage.putObject(motionSanitizedKey, motion.bytes, motion.mimeType);
      await primary.batch([
        ...(decision === 'review' ? [contentSafetyHold(primary, 'media', row.asset_id)] : []),
        primary.prepare(
          `UPDATE media_assets
           SET state='verified_private',
               sniffed_mime=?,
               actual_bytes=?,
               width=?,
               height=?,
               sha256_hex=?,
               exif_stripped=1,
               alt_text=?,
               staging_key=?,
               failure_code=NULL,
               failure_detail=NULL,
               updated_at=max(updated_at, ?)
           WHERE asset_id=? AND owner_id=? AND state='verifying'`,
        ).bind(
          still.mimeType,
          still.bytes.byteLength,
          still.width,
          still.height,
          still.sha256Hex,
          row.alt_text,
          sanitizedKey,
          finishAt,
          row.asset_id,
          principal.userId,
        ),
        primary.prepare(
          `UPDATE live_photo_assets
           SET motion_state='verified_private',
               sniffed_motion_mime=?,
               actual_motion_bytes=?,
               duration_ms=?,
               motion_width=?,
               motion_height=?,
               motion_codec=?,
               motion_sha256_hex=?,
               metadata_stripped=1,
               motion_staging_key=?,
               failure_code=NULL,
               failure_detail=NULL,
               updated_at=max(updated_at, ?)
           WHERE asset_id=? AND motion_state='verifying'`,
        ).bind(
          motion.mimeType,
          motion.byteLength,
          motion.durationMs,
          motion.width,
          motion.height,
          motion.codec,
          motion.sha256Hex,
          motionSanitizedKey,
          finishAt,
          row.asset_id,
        ),
        primary.prepare(
          `UPDATE motion_attempts SET status='completed', updated_at=max(updated_at, ?)
           WHERE asset_id=? AND user_did=? AND status='finalizing'`,
        ).bind(finishAt, row.asset_id, principal.userId),
        primary.prepare(
          `INSERT INTO motion_quota_ledger(
             entry_id, user_did, week_key, entry_kind, delta, asset_id,
             idempotency_key, actor_id, reason, expires_at_ms, created_at_ms
           ) VALUES(?,?,?, 'consume', -1, ?, ?, ?, 'live_photo_finalize', NULL, ?)`,
        ).bind(
          entryId,
          principal.userId,
          window.weekKey,
          row.asset_id,
          `consume:${row.asset_id}`,
          principal.userId,
          finishAt,
        ),
        primary.prepare(
          `INSERT INTO media_outbox_events(
             task_id, asset_id, task_type, idempotency_key, payload_json, state,
             attempts, max_attempts, next_run_at, lease_owner, lease_expires_at, last_error,
             created_at, updated_at
           ) VALUES(?,?,'media.derive_variants',?,'{}','queued',0,5,?,NULL,NULL,NULL,?,?)
           ON CONFLICT(idempotency_key) DO NOTHING`,
        ).bind(taskId, row.asset_id, deriveKey, finishAt, finishAt, finishAt),
      ]);
      // Delete raw staging objects only after the finalized DB batch commits cleanly.
      await storage.deleteObject(rawStillKey).catch(() => undefined);
      await storage.deleteObject(rawMotionKey).catch(() => undefined);
    } catch (error) {
      const quotaExceeded = /motion weekly quota exceeded/i.test(String(error));
      await Promise.allSettled([
        storage.deleteObject(sanitizedKey),
        storage.deleteObject(motionSanitizedKey),
      ]);
      await resetFinalize(quotaExceeded ? 'failed' : 'uploading').catch(() => undefined);
      if (quotaExceeded) {
        motionFail('MOTION_WEEKLY_QUOTA_EXCEEDED');
      }
      throw error;
    }

    const taskRow = await primary.prepare('SELECT task_id, state FROM media_outbox_events WHERE idempotency_key=?')
      .bind(deriveKey).first<{ task_id: string; state: string }>();
    if (taskRow && taskRow.state === 'queued') {
      if (deps.mediaQueue) {
        await deps.mediaQueue.send({ taskId: taskRow.task_id });
      } else if (deps.mediaExecutionCtx && !deps.mediaFailInjector) {
        deps.mediaExecutionCtx.waitUntil(runtime.consumeTask(taskRow.task_id).catch(() => undefined));
      }
    }

    const updatedAsset = await primary.prepare('SELECT * FROM media_assets WHERE asset_id=?')
      .bind(row.asset_id).first<MediaAssetRow>();
    const updatedLpa = await primary.prepare('SELECT * FROM live_photo_assets WHERE asset_id=?')
      .bind(row.asset_id).first<LivePhotoAssetRow>();
    const policyAfter = await loadPolicyRow(primary);
    const quota = await loadQuotaView(primary, principal.userId, policyAfter, t);
    const view = parseMotionFinalizeReceipt({
      contractVersion: COMMUNITY_CONTRACT_VERSION,
      schemaVersion: MOTION_SCHEMA_VERSION,
      asset: toMediaAssetView(updatedAsset ?? row, deps.mediaBaseUrl, undefined, updatedLpa ?? lpa, deps.apiOrigin),
      quota,
    });
    if (!view) fail('service_unavailable');
    return c.json(view, 200);
  });

  // 5. GET /api/community/media/assets/:assetId/motion-preview (owner / scoped mod / admin)
  app.get('/api/community/media/assets/:assetId/motion-preview', async (c) => {
    const principal = await authenticate(deps, c.req.raw);
    const snapshot = await privateAuthorization(deps, c.req.raw, principal);
    if (!deps.mediaStorage) unavailable('media_storage_not_ready');
    if (!deps.db) unavailable('database_binding_missing');
    await requireMediaSchemaReady(deps.db);
    await requireMotionSchemaReady(deps.db);

    const assetId = identifier(c.req.param('assetId'));
    const primary = deps.db.withSession('first-primary');
    const row = await primary.prepare('SELECT * FROM media_assets WHERE asset_id=?')
      .bind(assetId).first<MediaAssetRow>();
    const lpa = await primary.prepare('SELECT * FROM live_photo_assets WHERE asset_id=?')
      .bind(assetId).first<LivePhotoAssetRow>();
    if (!row || !lpa) fail('not_found');

    if (row.owner_id !== principal.userId) {
      if (principal.role !== 'admin' && principal.role !== 'volunteer') fail('forbidden');
      // F-03: staff preview of another owner's private motion rides the site gate;
      // the owner branch stays on privateAuthorization (no site decision).
      await attachAdminSite(deps, snapshot, principal.userId);
      requireAdmin(snapshot);
      const boundPerf = await primary.prepare(
        `SELECT DISTINCT p.performance_id
         FROM post_revision_attachments pra
         JOIN posts p ON p.id=pra.post_id
         WHERE pra.asset_id=?`,
      ).bind(assetId).all<{ performance_id: string }>();
      const perfIds = boundPerf.results.map((r) => r.performance_id);
      const hasGlobalCapability = (cap: AdminCapability): boolean =>
        hasScopeForPerformance(snapshot, cap)
        && snapshot.grants.some((g) => g.capability === cap && g.performanceIds === null);
      const allowed = perfIds.length === 0
        ? (principal.role === 'admin'
          && (hasGlobalCapability('content:review') || hasGlobalCapability('content:hide')))
        : perfIds.every((perfId) =>
          hasScopeForPerformance(snapshot, 'content:review', perfId)
          || hasScopeForPerformance(snapshot, 'content:hide', perfId),
        );
      if (!allowed) fail('forbidden');
    }

    const previewStates = ['verified_private', 'frozen_private', 'frozen_public'];
    if (!previewStates.includes(row.state) || !previewStates.includes(lpa.motion_state)) {
      fail('not_found');
    }
    if (!lpa.sniffed_motion_mime) fail('not_found');

    const streamed = await streamMediaObject(
      deps.mediaStorage,
      lpa.motion_frozen_key ?? lpa.motion_staging_key ?? stagingMotionSanitizedKey(assetId),
      c.req.raw.headers.get('Range'),
    );
    if (streamed.kind === 'not_found') fail('not_found');

    return buildMotionStreamResponse(streamed, lpa.sniffed_motion_mime, {
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'",
    });
  });

  // 6. GET /api/community/media/assets/:assetId/motion (public immutable delivery)
  app.get('/api/community/media/assets/:assetId/motion', async (c) => {
    const rawAssetId = c.req.param('assetId');
    if (!COMMUNITY_IDENTIFIER_PATTERN.test(rawAssetId)) motionNotPublic();
    if (!deps.mediaStorage) unavailable('media_storage_not_ready');
    if (!deps.db) unavailable('database_binding_missing');
    await requireMediaSchemaReady(deps.db);
    await requireMotionSchemaReady(deps.db);

    const primary = deps.db.withSession('first-primary');
    const row = await primary.prepare('SELECT * FROM media_assets WHERE asset_id=?')
      .bind(rawAssetId).first<MediaAssetRow>();
    const lpa = await primary.prepare('SELECT * FROM live_photo_assets WHERE asset_id=?')
      .bind(rawAssetId).first<LivePhotoAssetRow>();
    if (!row || row.state !== 'frozen_public' || !lpa || lpa.motion_state !== 'frozen_public') {
      motionNotPublic();
    }
    const published = await primary.prepare(
      `SELECT 1 AS ok
       FROM post_revision_attachments pra
       JOIN posts p ON p.id=pra.post_id
       JOIN community_post_states s ON s.post_id=pra.post_id
       WHERE pra.asset_id=? AND pra.revision=s.public_revision AND p.status='published'
       LIMIT 1`,
    ).bind(rawAssetId).first<{ ok: number }>();
    if (!published || !lpa.sniffed_motion_mime) motionNotPublic();

    const streamed = await streamMediaObject(
      deps.mediaStorage,
      lpa.motion_frozen_key ?? stagingMotionSanitizedKey(rawAssetId),
      c.req.raw.headers.get('Range'),
    );
    if (streamed.kind === 'not_found') motionNotPublic();

    const url = new URL(c.req.url);
    const vParam = url.searchParams.get('v');
    const cacheControl = vParam !== null && vParam === String(row.delivery_epoch)
      ? 'public, max-age=31536000, immutable'
      : 'no-store';

    return buildMotionStreamResponse(streamed, lpa.sniffed_motion_mime, {
      'Cache-Control': cacheControl,
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'",
      'Cross-Origin-Resource-Policy': 'cross-origin',
    });
  });

  // 7. GET /api/community/media/motion/quota
  app.get('/api/community/media/motion/quota', async (c) => {
    const principal = await authenticate(deps, c.req.raw);
    await privateAuthorization(deps, c.req.raw, principal);
    if (!principal.permissions.includes('ugc:create') && !principal.permissions.includes('ugc:read')) {
      fail('forbidden');
    }
    checkMotionContractHeaders(c.req.raw);
    const db = await requireMotionDb();

    const t = now();
    const primary = db.withSession('first-primary');
    await expireStaleAttempts(primary, t);
    const policyRow = await loadPolicyRow(primary);
    const quota = await loadQuotaView(primary, principal.userId, policyRow, t);
    const dto = parseMotionQuotaResponse({
      contractVersion: COMMUNITY_CONTRACT_VERSION,
      schemaVersion: MOTION_SCHEMA_VERSION,
      quota,
      policy: toMotionPolicyView(policyRow),
    });
    if (!dto) fail('service_unavailable');
    return c.json(dto, 200);
  });

  // 8. POST /api/community/media/external-video (whitelist registration, no quota cost)
  app.post('/api/community/media/external-video', async (c) => {
    validateJsonHeaders(c.req.raw);
    const principal = await authenticateWrite(deps, c.req.raw, 'community');
    const snapshot = await privateAuthorization(deps, c.req.raw, principal);
    requireCommunityPermission(principal, 'ugc:create');
    if (!snapshot.canCreatePosts) fail('forbidden');
    checkMotionContractHeaders(c.req.raw);
    const db = await requireMotionDb();

    const raw = await readJson(c.req.raw);
    const input = parseExternalVideoRequest(raw);
    if (!input) {
      const record = raw !== null && typeof raw === 'object' && !Array.isArray(raw)
        ? raw as Record<string, unknown>
        : null;
      if (record && typeof record.url === 'string') motionFail('INVALID_EXTERNAL_VIDEO_URL');
      fail('validation_failed');
    }
    const parsed = parseExternalVideoUrl(input!.url);
    if (!parsed) motionFail('INVALID_EXTERNAL_VIDEO_URL');

    const t = now();
    const primary = db.withSession('first-primary');
    const refId = `extv_${crypto.randomUUID().replace(/-/g, '')}`;
    const refRow: ExternalVideoRefRow = {
      ref_id: refId,
      owner_id: principal.userId,
      provider: parsed.provider,
      video_id: parsed.videoId,
      canonical_url: parsed.canonicalUrl,
      embed_url: parsed.embedUrl,
      title: input!.title ?? '',
      created_at: t,
    };
    const verdict = await deps.contentSafety?.screenText({ scene: 'media', targetKind: 'external_video', targetId: refId, text: refRow.title });
    if (verdict?.decision === 'block') fail('content_safety_blocked');
    const insert = primary.prepare(
      `INSERT INTO external_video_refs(ref_id, owner_id, provider, video_id, canonical_url, embed_url, title, created_at)
       VALUES(?,?,?,?,?,?,?,?)`,
    ).bind(refRow.ref_id, refRow.owner_id, refRow.provider, refRow.video_id, refRow.canonical_url, refRow.embed_url, refRow.title, refRow.created_at);
    if (verdict?.decision === 'review') await primary.batch([contentSafetyHold(primary, 'media', refId), insert]);
    else await insert.run();

    const dto = parseExternalVideoRegistrationReceipt({
      contractVersion: COMMUNITY_CONTRACT_VERSION,
      schemaVersion: MOTION_SCHEMA_VERSION,
      externalVideo: {
        id: refRow.ref_id,
        provider: refRow.provider,
        videoId: refRow.video_id,
        canonicalUrl: refRow.canonical_url,
        embedUrl: refRow.embed_url,
        title: refRow.title,
      },
    });
    if (!dto) fail('service_unavailable');
    return c.json(dto, 201);
  });

  // 8b. GET /api/community/external-video/cover/:provider/:videoId (public first-party cover proxy)
  app.get('/api/community/external-video/cover/:provider/:videoId', async (c) => {
    const provider = c.req.param('provider');
    const videoId = c.req.param('videoId');
    if (
      (provider !== 'youtube' && provider !== 'bilibili')
      || !videoId
      || /[\s/?#&\\]/.test(videoId)
    ) {
      return new Response(null, { status: 400, headers: { 'Cache-Control': 'no-store' } });
    }
    const probeUrl = provider === 'youtube'
      ? `https://www.youtube.com/watch?v=${videoId}`
      : `https://www.bilibili.com/video/${videoId}`;
    const parsed = parseExternalVideoUrl(probeUrl);
    if (!parsed || parsed.provider !== provider || parsed.videoId !== videoId) {
      return new Response(null, { status: 400, headers: { 'Cache-Control': 'no-store' } });
    }

    const db = await requireMotionDb();
    const refRow = await db.prepare(
      'SELECT 1 AS found FROM external_video_refs WHERE provider = ? AND video_id = ? LIMIT 1',
    ).bind(provider, videoId).first<{ found: number }>();
    if (!refRow) {
      return new Response(null, { status: 404, headers: { 'Cache-Control': 'no-store' } });
    }

    const fetcher = deps.fetch ?? globalThis.fetch;
    const notFound = () => new Response(null, { status: 404, headers: { 'Cache-Control': 'no-store' } });
    const MAX_COVER_BYTES = 2 * 1024 * 1024;

    async function fetchValidatedImage(targetUrl: string): Promise<Response | null> {
      try {
        const res = await fetcher(targetUrl, { signal: AbortSignal.timeout(5000) });
        if (!res.ok) return null;
        const contentType = res.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() ?? '';
        if (!contentType.startsWith('image/')) return null;
        const rawLength = res.headers.get('content-length');
        if (rawLength !== null) {
          const parsedLength = Number(rawLength);
          if (Number.isFinite(parsedLength) && parsedLength > MAX_COVER_BYTES) return null;
        }
        const bytes = await res.arrayBuffer();
        if (bytes.byteLength === 0 || bytes.byteLength > MAX_COVER_BYTES) return null;
        return new Response(bytes, {
          status: 200,
          headers: {
            'Content-Type': contentType,
            'Cache-Control': 'public, max-age=86400, stale-while-revalidate=604800',
            'Cross-Origin-Resource-Policy': 'cross-origin',
            'X-Content-Type-Options': 'nosniff',
          },
        });
      } catch {
        return null;
      }
    }

    if (provider === 'youtube') {
      const encodedId = encodeURIComponent(videoId);
      const mq = await fetchValidatedImage(`https://i.ytimg.com/vi/${encodedId}/mqdefault.jpg`);
      if (mq) return mq;
      const hq = await fetchValidatedImage(`https://i.ytimg.com/vi/${encodedId}/hqdefault.jpg`);
      return hq ?? notFound();
    }

    // Bilibili: resolve cover URL via view API, upgrade http -> https, enforce hdslb.com allowlist.
    try {
      const viewRes = await fetcher(
        `https://api.bilibili.com/x/web-interface/view?bvid=${encodeURIComponent(videoId)}`,
        {
          headers: {
            Accept: 'application/json',
            'User-Agent': 'Mozilla/5.0',
            Referer: 'https://www.bilibili.com/',
          },
          signal: AbortSignal.timeout(5000),
        },
      );
      if (!viewRes.ok) return notFound();
      const payload = await viewRes.json() as { data?: { pic?: unknown } } | null;
      const rawPic = typeof payload?.data?.pic === 'string' ? payload.data.pic.trim() : '';
      if (!rawPic) return notFound();
      const upgradedPic = rawPic.startsWith('http://') ? `https://${rawPic.slice('http://'.length)}` : rawPic;
      let picUrl: URL;
      try {
        picUrl = new URL(upgradedPic);
      } catch {
        return notFound();
      }
      if (
        picUrl.protocol !== 'https:'
        || (picUrl.hostname !== 'hdslb.com' && !picUrl.hostname.endsWith('.hdslb.com'))
      ) {
        return notFound();
      }
      const cover = await fetchValidatedImage(picUrl.toString());
      return cover ?? notFound();
    } catch {
      return notFound();
    }
  });

  // 9. GET /api/admin/media/motion/policy
  app.get('/api/admin/media/motion/policy', async (c) => {
    const principal = await authenticate(deps, c.req.raw);
    const snapshot = await adminAuthorization(deps, c.req.raw, principal);
    requireRole(principal, ['admin']);
    requireAdmin(snapshot);
    requireCapability(snapshot, 'moderation:configure');
    checkMotionContractHeaders(c.req.raw);
    const db = await requireMotionDb();

    const primary = db.withSession('first-primary');
    const policyRow = await loadPolicyRow(primary);
    const auditLogs = await motionAuditLogs(primary, { action: 'motion:policy:update' });
    const dto = parseMotionPolicyResponse({
      contractVersion: COMMUNITY_CONTRACT_VERSION,
      schemaVersion: MOTION_SCHEMA_VERSION,
      policy: toMotionPolicyView(policyRow),
      auditLogs,
    });
    if (!dto) fail('service_unavailable');
    return c.json(dto, 200);
  });

  // 10. PUT /api/admin/media/motion/policy (Step-Up motion:policy:update + REVISION_CONFLICT)
  app.put('/api/admin/media/motion/policy', async (c) => {
    validateJsonHeaders(c.req.raw);
    const principal = await authenticateWrite(deps, c.req.raw, 'admin');
    const snapshot = await adminAuthorization(deps, c.req.raw, principal);
    requireRole(principal, ['admin']);
    requireAdmin(snapshot);
    requireCapability(snapshot, 'moderation:configure');
    checkMotionContractHeaders(c.req.raw);
    const db = await requireMotionDb();

    const raw = await readJson(c.req.raw);
    // §7.1: a raw nativeVideoEnabled:true payload maps to 422 NATIVE_VIDEO_DISABLED
    // before the frozen parser (which only accepts literal false) sees it.
    if (raw !== null && typeof raw === 'object' && !Array.isArray(raw)
      && (raw as Record<string, unknown>).nativeVideoEnabled === true) {
      motionFail('NATIVE_VIDEO_DISABLED');
    }
    const command = parseMotionPolicyUpdateCommand(raw);
    if (!command) fail('validation_failed');
    const key = validateIdempotencyKey(c.req.header('Idempotency-Key') ?? null);

    const t = now();
    const primary = db.withSession('first-primary');

    // Idempotent replay (same Idempotency-Key) resolves BEFORE revision conflict check
    // and step-up re-resolution, enforcing payload equality against the recorded command.
    const prior = await primary.prepare(
      `SELECT actor_id, reason, metadata_json, created_at FROM motion_admin_audit_logs
       WHERE action='motion:policy:update' AND actor_id=?
         AND json_extract(metadata_json, '$.idempotencyKey')=?
       ORDER BY created_at DESC LIMIT 1`,
    ).bind(principal.userId, key).first<{ actor_id: string; reason: string; metadata_json: string; created_at: number }>();
    if (prior) {
      let meta: Record<string, unknown> = {};
      try {
        meta = JSON.parse(prior.metadata_json) as Record<string, unknown>;
      } catch {
        unavailable('database_unavailable');
      }
      if (
        prior.actor_id !== principal.userId
        || prior.reason !== command.reason
        || meta.weeklyAttachmentLimit !== command.weeklyAttachmentLimit
        || meta.maxActiveAttempts !== command.maxActiveAttempts
        || (meta.expectedRevision !== undefined && meta.expectedRevision !== command.expectedRevision)
      ) {
        fail('conflict');
      }
      const recordedRevision = typeof meta.policyRevision === 'number' ? meta.policyRevision : null;
      if (recordedRevision === null) unavailable('database_unavailable');
      const policyRow = await primary.prepare('SELECT * FROM motion_policy_versions WHERE revision=?')
        .bind(recordedRevision).first<MotionPolicyRow>();
      if (!policyRow) unavailable('database_unavailable');
      const dto = parseMotionPolicyReceipt({
        contractVersion: COMMUNITY_CONTRACT_VERSION,
        schemaVersion: MOTION_SCHEMA_VERSION,
        action: 'motion:policy:update',
        policy: toMotionPolicyView(policyRow),
        replayed: true,
        appliedAt: iso(prior.created_at),
      });
      if (!dto) fail('service_unavailable');
      return c.json(dto, 200);
    }

    const current = await loadPolicyRow(primary);
    if (command.expectedRevision !== current.revision) motionFail('REVISION_CONFLICT');

    const intent = parseStepUpChallengeInput({
      contractVersion: COMMUNITY_CONTRACT_VERSION,
      action: 'motion:policy:update',
      resource: { kind: 'motion_policy', id: 'global' },
      command,
    });
    if (!intent) fail('validation_failed');
    const proof = await resolveStepUpAuthorization(deps, c.req.raw, intent, key);

    const newRevision = current.revision + 1;
    const operationId = `op_${crypto.randomUUID().replace(/-/g, '')}`;
    const auditId = `maud_${crypto.randomUUID().replace(/-/g, '')}`;
    const consumptionStmt = await siteStepUpConsumptionStatement(db, proof, operationId, t, {
      action: 'motion:policy:update',
      resourceId: 'global',
    });
    const nextPolicyRow: MotionPolicyRow = {
      revision: newRevision,
      weekly_attachment_limit: command.weeklyAttachmentLimit,
      max_active_attempts: command.maxActiveAttempts,
      max_duration_ms: current.max_duration_ms,
      duration_tolerance_ms: current.duration_tolerance_ms,
      max_still_input_bytes: current.max_still_input_bytes,
      max_motion_input_bytes: current.max_motion_input_bytes,
      max_dimension: current.max_dimension,
      max_live_photos_per_post: current.max_live_photos_per_post,
      native_video_enabled: 0,
      updated_at: t,
    };
    try {
      await primary.batch([
        consumptionStmt,
        primary.prepare(
          `INSERT INTO motion_policy_versions(
             revision, weekly_attachment_limit, max_active_attempts, max_duration_ms,
             duration_tolerance_ms, max_still_input_bytes, max_motion_input_bytes,
             max_dimension, max_live_photos_per_post, native_video_enabled, updated_at
           ) VALUES(?,?,?,?,?,?,?,?,?,0,?)`,
        ).bind(
          newRevision,
          command.weeklyAttachmentLimit,
          command.maxActiveAttempts,
          current.max_duration_ms,
          current.duration_tolerance_ms,
          current.max_still_input_bytes,
          current.max_motion_input_bytes,
          current.max_dimension,
          current.max_live_photos_per_post,
          t,
        ),
        primary.prepare(
          `INSERT INTO motion_admin_audit_logs(
             audit_id, actor_id, actor_role, action, target_kind, target_id, reason, metadata_json, created_at
           ) VALUES(?,?,'admin','motion:policy:update','motion_policy','global',?,?,?)`,
        ).bind(
          auditId,
          principal.userId,
          command.reason,
          JSON.stringify({
            idempotencyKey: key,
            expectedRevision: command.expectedRevision,
            weeklyAttachmentLimit: command.weeklyAttachmentLimit,
            maxActiveAttempts: command.maxActiveAttempts,
            policyRevision: newRevision,
          }),
          t,
        ),
      ]);
    } catch (error) {
      if (/UNIQUE constraint failed: motion_policy_versions/i.test(String(error))) {
        motionFail('REVISION_CONFLICT');
      }
      throw error;
    }

    const dto = parseMotionPolicyReceipt({
      contractVersion: COMMUNITY_CONTRACT_VERSION,
      schemaVersion: MOTION_SCHEMA_VERSION,
      action: 'motion:policy:update',
      policy: toMotionPolicyView(nextPolicyRow),
      replayed: false,
      appliedAt: iso(t),
    });
    if (!dto) fail('service_unavailable');
    return c.json(dto, 200);
  });

  // 11. GET /api/admin/media/motion/credits
  app.get('/api/admin/media/motion/credits', async (c) => {
    const principal = await authenticate(deps, c.req.raw);
    const snapshot = await adminAuthorization(deps, c.req.raw, principal);
    requireRole(principal, ['admin']);
    requireAdmin(snapshot);
    requireCapability(snapshot, 'moderation:configure');
    checkMotionContractHeaders(c.req.raw);
    const db = await requireMotionDb();

    const url = new URL(c.req.url);
    for (const queryKey of url.searchParams.keys()) {
      if (!['userDid', 'weekKey'].includes(queryKey)) fail('validation_failed');
    }
    const userDidRaw = url.searchParams.get('userDid');
    const userDid = userDidRaw === null ? null : identifier(userDidRaw);
    const weekKeyParam = url.searchParams.get('weekKey');
    if (weekKeyParam !== null) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(weekKeyParam)) fail('validation_failed');
      const parsed = new Date(`${weekKeyParam}T00:00:00.000Z`);
      if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().startsWith(weekKeyParam) === false
        || parsed.getUTCDay() !== 1) {
        fail('validation_failed');
      }
    }

    const whereClauses: string[] = ["entry_kind='grant'"];
    const binds: unknown[] = [];
    if (userDid !== null) {
      whereClauses.push('user_did=?');
      binds.push(userDid);
    }
    if (weekKeyParam !== null) {
      whereClauses.push('week_key=?');
      binds.push(weekKeyParam);
    }

    const primary = db.withSession('first-primary');
    const creditsStmt = primary.prepare(
      `SELECT entry_id, user_did, week_key, delta, reason, expires_at_ms, created_at_ms
       FROM motion_quota_ledger
       WHERE ${whereClauses.join(' AND ')}
       ORDER BY created_at_ms DESC, entry_id DESC LIMIT 200`,
    );
    const rows = await (binds.length > 0 ? creditsStmt.bind(...binds) : creditsStmt).all<{
      entry_id: string;
      user_did: string;
      week_key: string;
      delta: number;
      reason: string;
      expires_at_ms: number;
      created_at_ms: number;
    }>();
    const credits: MotionCreditView[] = rows.results.map((row) => ({
      entryId: row.entry_id,
      userDid: row.user_did,
      weekKey: row.week_key,
      delta: row.delta,
      reason: row.reason,
      expiresAtMs: row.expires_at_ms,
      createdAtMs: row.created_at_ms,
    }));
    const auditLogs = await motionAuditLogs(primary, {
      action: 'motion:credit:grant',
      ...(userDid !== null ? { targetId: userDid } : {}),
    });
    const dto = parseMotionCreditsResponse({
      contractVersion: COMMUNITY_CONTRACT_VERSION,
      schemaVersion: MOTION_SCHEMA_VERSION,
      credits,
      auditLogs,
    });
    if (!dto) fail('service_unavailable');
    return c.json(dto, 200);
  });

  // 12. POST /api/admin/media/motion/credits (Step-Up motion:credit:grant)
  app.post('/api/admin/media/motion/credits', async (c) => {
    validateJsonHeaders(c.req.raw);
    const principal = await authenticateWrite(deps, c.req.raw, 'admin');
    const snapshot = await adminAuthorization(deps, c.req.raw, principal);
    requireRole(principal, ['admin']);
    requireAdmin(snapshot);
    requireCapability(snapshot, 'moderation:configure');
    checkMotionContractHeaders(c.req.raw);
    const db = await requireMotionDb();

    const command = parseMotionCreditGrantCommand(await readJson(c.req.raw));
    if (!command) fail('validation_failed');
    const key = validateIdempotencyKey(c.req.header('Idempotency-Key') ?? null);

    const t = now();
    const primary = db.withSession('first-primary');
    const policyRow = await loadPolicyRow(primary);
    const currentWeek = computeShanghaiWeekWindow(t);
    const targetWeekKey = command.weekKey ?? currentWeek.weekKey;
    if (command.weekKey && command.weekKey < currentWeek.weekKey) fail('validation_failed');
    const { nextResetAtMs } = command.weekKey
      ? weekWindowForKey(command.weekKey, currentWeek.weekStartAtMs)
      : { nextResetAtMs: currentWeek.nextResetAtMs };

    // Idempotent replay (same Idempotency-Key) resolves before step-up re-resolution
    // and validates payload equality.
    const ledgerKey = `grant:${key}`;
    const prior = await primary.prepare(
      `SELECT entry_id, user_did, week_key, delta, actor_id, reason, expires_at_ms, created_at_ms
       FROM motion_quota_ledger WHERE idempotency_key=?`,
    ).bind(ledgerKey).first<{
      entry_id: string;
      user_did: string;
      week_key: string;
      delta: number;
      actor_id: string;
      reason: string;
      expires_at_ms: number;
      created_at_ms: number;
    }>();
    if (prior) {
      if (
        prior.actor_id !== principal.userId
        || prior.user_did !== command.userDid
        || prior.week_key !== targetWeekKey
        || prior.delta !== command.deltaCredits
        || prior.reason !== command.reason
      ) {
        fail('conflict');
      }
      const quota = await loadQuotaView(primary, prior.user_did, policyRow, t, prior.week_key);
      const dto = parseMotionCreditGrantReceipt({
        contractVersion: COMMUNITY_CONTRACT_VERSION,
        schemaVersion: MOTION_SCHEMA_VERSION,
        action: 'motion:credit:grant',
        credit: {
          entryId: prior.entry_id,
          userDid: prior.user_did,
          weekKey: prior.week_key,
          delta: prior.delta,
          reason: prior.reason,
          expiresAtMs: prior.expires_at_ms,
          createdAtMs: prior.created_at_ms,
        },
        quota,
        replayed: true,
        appliedAt: iso(Math.max(now(), prior.created_at_ms)),
      });
      if (!dto) fail('service_unavailable');
      return c.json(dto, 200);
    }

    const intent = parseStepUpChallengeInput({
      contractVersion: COMMUNITY_CONTRACT_VERSION,
      action: 'motion:credit:grant',
      resource: { kind: 'motion_credit', id: command.userDid },
      command,
    });
    if (!intent) fail('validation_failed');
    const proof = await resolveStepUpAuthorization(deps, c.req.raw, intent, key);

    const entryId = `mql_${crypto.randomUUID().replace(/-/g, '')}`;
    const auditId = `maud_${crypto.randomUUID().replace(/-/g, '')}`;
    const operationId = `op_${crypto.randomUUID().replace(/-/g, '')}`;
    const consumptionStmt = await siteStepUpConsumptionStatement(db, proof, operationId, t, {
      action: 'motion:credit:grant',
      resourceId: command.userDid,
    });
    const credit: MotionCreditView = {
      entryId,
      userDid: command.userDid,
      weekKey: targetWeekKey,
      delta: command.deltaCredits,
      reason: command.reason,
      expiresAtMs: nextResetAtMs,
      createdAtMs: t,
    };
    let inserted = true;
    try {
      const results = await primary.batch([
        consumptionStmt,
        primary.prepare(
          `INSERT INTO motion_quota_ledger(
             entry_id, user_did, week_key, entry_kind, delta, asset_id,
             idempotency_key, actor_id, reason, expires_at_ms, created_at_ms
           ) VALUES(?,?,?,'grant',?,NULL,?,?,?,?,?)
           ON CONFLICT(idempotency_key) DO NOTHING`,
        ).bind(
          entryId,
          command.userDid,
          targetWeekKey,
          command.deltaCredits,
          ledgerKey,
          principal.userId,
          command.reason,
          nextResetAtMs,
          t,
        ),
        primary.prepare(
          `INSERT INTO motion_admin_audit_logs(
             audit_id, actor_id, actor_role, action, target_kind, target_id, reason, metadata_json, created_at
           ) VALUES(?,?,'admin','motion:credit:grant','motion_credit',?,?,?,?)`,
        ).bind(
          auditId,
          principal.userId,
          command.userDid,
          command.reason,
          JSON.stringify({ idempotencyKey: key, deltaCredits: command.deltaCredits, weekKey: targetWeekKey }),
          t,
        ),
      ]);
      inserted = (results[1]?.meta?.changes ?? 0) === 1;
    } catch (error) {
      if (/UNIQUE/i.test(String(error))) {
        inserted = false;
      } else {
        throw error;
      }
    }
    if (!inserted) {
      const replayRow = await primary.prepare(
        'SELECT entry_id, user_did, week_key, delta, actor_id, reason, expires_at_ms, created_at_ms FROM motion_quota_ledger WHERE idempotency_key=?',
      ).bind(ledgerKey).first<{
        entry_id: string;
        user_did: string;
        week_key: string;
        delta: number;
        actor_id: string;
        reason: string;
        expires_at_ms: number;
        created_at_ms: number;
      }>();
      if (!replayRow) fail('service_unavailable');
      if (
        replayRow.actor_id !== principal.userId
        || replayRow.user_did !== command.userDid
        || replayRow.week_key !== targetWeekKey
        || replayRow.delta !== command.deltaCredits
        || replayRow.reason !== command.reason
      ) {
        fail('conflict');
      }
      const quota = await loadQuotaView(primary, replayRow.user_did, policyRow, t, replayRow.week_key);
      const dto = parseMotionCreditGrantReceipt({
        contractVersion: COMMUNITY_CONTRACT_VERSION,
        schemaVersion: MOTION_SCHEMA_VERSION,
        action: 'motion:credit:grant',
        credit: {
          entryId: replayRow.entry_id,
          userDid: replayRow.user_did,
          weekKey: replayRow.week_key,
          delta: replayRow.delta,
          reason: replayRow.reason,
          expiresAtMs: replayRow.expires_at_ms,
          createdAtMs: replayRow.created_at_ms,
        },
        quota,
        replayed: true,
        appliedAt: iso(Math.max(now(), replayRow.created_at_ms)),
      });
      if (!dto) fail('service_unavailable');
      return c.json(dto, 200);
    }

    const quota = await loadQuotaView(primary, command.userDid, policyRow, t, targetWeekKey);
    const dto = parseMotionCreditGrantReceipt({
      contractVersion: COMMUNITY_CONTRACT_VERSION,
      schemaVersion: MOTION_SCHEMA_VERSION,
      action: 'motion:credit:grant',
      credit,
      quota,
      replayed: false,
      appliedAt: iso(t),
    });
    if (!dto) fail('service_unavailable');
    return c.json(dto, 200);
  });
}
