import type { Hono } from 'hono';
import {
  acceptsMediaContract,
  MEDIA_IMAGE_CONSTRAINTS,
  MEDIA_SCHEMA_VERSION,
  MEDIA_VALIDATION_ERROR_PREFIXES,
  MEDIA_VERSION_HEADER,
  parseAdminMediaReconcileCommand,
  parseAdminMediaReconcileResponse,
  parseAdminMediaRetryCommand,
  parseAdminMediaRetryResponse,
  parseAdminMediaTasksQuery,
  parseAdminMediaTasksResponse,
  parseAdminPostMediaComparisonResponse,
  parseMediaAssetView,
  parseMediaFinalizeRequest,
  parseMediaUploadPutResponse,
  parseMediaUploadUrlRequest,
  parseMediaUploadUrlResponse,
  parsePostMediaManifestResponse,
  parseUpdateMediaAltRequest,
} from '@lwcc/contracts/media-v2';
import type { MediaMimeType, MediaOutboxState, MediaOutboxTaskType, MediaVariantName } from '@lwcc/contracts/media-v2';
import { MOTION_SCHEMA_VERSION, MOTION_VERSION_HEADER } from '@lwcc/contracts/motion-v2';
import { parseStepUpChallengeInput } from '@lwcc/contracts/admin-step-up-v2';
import { COMMUNITY_CONTRACT_VERSION, COMMUNITY_IDENTIFIER_PATTERN } from '@lwcc/contracts/v2';
import type { AdminCapability } from '@lwcc/contracts/v2';
import {adminAuthorization,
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
import { ApiFailure, fail, unavailable } from '@lwcc/edge-core/errors';
import {
  listMediaTasks,
  loadRevisionExternalVideos,
  loadRevisionMediaAssets,
  requireMediaSchemaReady,
  toMediaAssetView,
} from './db/media.ts';
import type { MediaAssetRow } from './db/media.ts';
import { contentSafetyHold, mediaSafetyDecision } from './content-safety.ts';
import {
  createMediaRuntime,
  readMediaObjectBytes,
  stagingRawKey,
  stagingSanitizedKey,
  streamMediaObject,
  variantObjectKey,
} from './media-runtime.ts';
import type { MediaOutboxRow, MediaStreamResult, StoredVariantMeta } from './media-runtime.ts';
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

function checkMediaContractHeaders(request: Request): void {
  const baseVersion = request.headers.get('X-LWCC-Contract-Version');
  if (baseVersion !== COMMUNITY_CONTRACT_VERSION) fail('contract_mismatch');
  if (request.headers.has(MEDIA_VERSION_HEADER)) {
    const mediaVersion = request.headers.get(MEDIA_VERSION_HEADER);
    if (!acceptsMediaContract(baseVersion, mediaVersion)) fail('contract_mismatch');
  }
}

export function hasMediaOptInHeader(request: Request): boolean {
  const mediaVersion = request.headers.get(MEDIA_VERSION_HEADER);
  const motionVersion = request.headers.get(MOTION_VERSION_HEADER);
  // S5 §2.1: either opt-in header enables attachment commands, but a header that is
  // present with a value outside its frozen schema is always a contract_mismatch —
  // including when both headers are sent and only one of them is valid.
  if (mediaVersion !== null && mediaVersion !== MEDIA_SCHEMA_VERSION) fail('contract_mismatch');
  if (motionVersion !== null && motionVersion !== MOTION_SCHEMA_VERSION) fail('contract_mismatch');
  return mediaVersion !== null || motionVersion !== null;
}

function querySingle(url: URL, key: string): string | null {
  const all = url.searchParams.getAll(key);
  if (all.length > 1) fail('validation_failed');
  return all.length === 1 ? all[0]! : null;
}

function resolveVariantKeyCandidates(
  row: MediaAssetRow,
  variant: MediaVariantName | 'master' | null,
): string[] {
  const fallbackKey = row.frozen_master_key ?? stagingSanitizedKey(row.asset_id);
  const keys: string[] = [];
  if (variant === 'thumb' || variant === 'card' || variant === 'lightbox') {
    try {
      const parsed = JSON.parse(row.variants_json) as StoredVariantMeta[];
      if (Array.isArray(parsed)) {
        const match = parsed.find((entry) => entry?.name === variant && typeof entry.key === 'string' && entry.key.length > 0);
        if (match) keys.push(match.key);
      }
    } catch {
      // Ignore malformed variants_json and fall back below.
    }
    const legacyKey = variantObjectKey(row.asset_id, variant);
    if (!keys.includes(legacyKey)) keys.push(legacyKey);
  }
  if (!keys.includes(fallbackKey)) keys.push(fallbackKey);
  return keys;
}

async function streamFirstAvailableKey(
  storage: NonNullable<AppDependencies['mediaStorage']>,
  keys: readonly string[],
  rangeHeader: string | null,
): Promise<MediaStreamResult> {
  for (const key of keys) {
    const res = await streamMediaObject(storage, key, rangeHeader);
    if (res.kind !== 'not_found') return res;
  }
  return { kind: 'not_found' };
}

function buildStreamedMediaResponse(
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

export function mountMediaRoutes<E extends { Variables: { requestId: string } }>(
  app: Hono<E>,
  deps: AppDependencies,
): void {
  const now = () => deps.now?.() ?? Date.now();

  async function requireMediaPorts(requireSanitizer = false) {
    if (deps.mediaUploadsEnabled === false || !deps.mediaStorage) {
      unavailable('media_storage_not_ready');
    }
    if (requireSanitizer && !deps.imageSanitizer) {
      unavailable('media_sanitizer_not_ready');
    }
    if (!deps.db) {
      unavailable('database_binding_missing');
    }
    await requireMediaSchemaReady(deps.db);
    return {
      db: deps.db,
      storage: deps.mediaStorage,
      sanitizer: deps.imageSanitizer,
      runtime: createMediaRuntime({
        db: deps.db,
        storage: deps.mediaStorage,
        now,
        queue: deps.mediaQueue,
        failInjector: deps.mediaFailInjector,
      }),
    };
  }

  async function updateAlt(primary: D1DatabaseSession, row: MediaAssetRow, alt: string, timestamp: number): Promise<void> {
    const verdict = await deps.contentSafety?.screenText({ scene: 'media', targetKind: 'media', targetId: row.asset_id, text: alt });
    if (verdict?.decision === 'block') {
      await primary.batch([
        primary.prepare(`UPDATE media_assets SET state='quarantined', failure_code='content_safety_blocked',
          updated_at=max(updated_at, ?) WHERE asset_id=? AND owner_id=? AND state IN ('verified_private','frozen_private','frozen_public')`)
          .bind(timestamp, row.asset_id, row.owner_id),
        primary.prepare(`UPDATE live_photo_assets SET motion_state='quarantined', failure_code='content_safety_blocked',
          updated_at=max(updated_at, ?) WHERE asset_id=? AND motion_state IN ('verified_private','frozen_private','frozen_public')
          AND EXISTS (SELECT 1 FROM media_assets WHERE asset_id=? AND state='quarantined')`)
          .bind(timestamp, row.asset_id, row.asset_id),
      ]);
      fail('content_safety_blocked');
    }
    // Bound alt text is read live. Keep the previous value until a workflow
    // can review a replacement without changing the existing publication.
    const hold = verdict?.decision === 'review';
    if (hold && row.state !== 'verified_private') fail('content_safety_review_required');
    const update = primary.prepare(`UPDATE media_assets SET alt_text=?, updated_at=max(updated_at, ?)
      WHERE asset_id=? AND owner_id=? AND state=? AND alt_text=?`)
      .bind(alt, timestamp, row.asset_id, row.owner_id, row.state, row.alt_text);
    const result = hold
      ? (await primary.batch([update, contentSafetyHold(primary, 'media', row.asset_id, true)]))[0]
      : await update.run();
    if (result?.meta.changes !== 1) fail('conflict');
  }

  // 1. POST /api/community/media/upload-url
  app.post('/api/community/media/upload-url', async (c) => {
    validateJsonHeaders(c.req.raw);
    const principal = await authenticateWrite(deps, c.req.raw, 'community');
    const snapshot = await privateAuthorization(deps, c.req.raw, principal);
    requireCommunityPermission(principal, 'ugc:create');
    if (!snapshot.canCreatePosts) fail('forbidden');
    checkMediaContractHeaders(c.req.raw);
    const { db } = await requireMediaPorts(true);

    const raw = await readJson(c.req.raw);
    if (raw !== null && typeof raw === 'object' && !Array.isArray(raw)) {
      const record = raw as Record<string, unknown>;
      if (typeof record.sizeBytes === 'number' && record.sizeBytes > MEDIA_IMAGE_CONSTRAINTS.maxInputBytes) {
        fail('validation_failed', MEDIA_VALIDATION_ERROR_PREFIXES.payloadTooLarge);
      }
      if (
        typeof record.mimeType === 'string'
        && !MEDIA_IMAGE_CONSTRAINTS.allowedMimeTypes.includes(record.mimeType as MediaMimeType)
      ) {
        fail('validation_failed', MEDIA_VALIDATION_ERROR_PREFIXES.unsupportedFormat);
      }
    }
    const input = parseMediaUploadUrlRequest(raw);
    if (!input) fail('validation_failed');

    const createdAt = now();
    const expiresAt = createdAt + MEDIA_IMAGE_CONSTRAINTS.uploadSessionTtlSeconds * 1000;
    const assetId = `ma_${crypto.randomUUID().replace(/-/g, '')}`;
    const rawToken = randomBase64UrlToken();
    const tokenHash = await sha256HexString(rawToken);
    const stageKey = stagingRawKey(assetId);

    await db.withSession('first-primary').prepare(
      `INSERT INTO media_assets(
         asset_id, owner_id, kind, state, declared_mime, sniffed_mime, declared_bytes,
         actual_bytes, width, height, sha256_hex, exif_stripped, dominant_color,
         alt_text, delivery_epoch, staging_key, frozen_master_key, variants_json,
         upload_token_hash, upload_expires_at, failure_code, failure_detail,
         created_at, updated_at, frozen_at
       ) VALUES(?,?,'image','staged_upload',?,NULL,?,NULL,NULL,NULL,NULL,0,NULL,'',1,?,NULL,'[]',?,?,NULL,NULL,?,?,NULL)`,
    ).bind(
      assetId,
      principal.userId,
      input.mimeType,
      input.sizeBytes,
      stageKey,
      tokenHash,
      expiresAt,
      createdAt,
      createdAt,
    ).run();

    const response = parseMediaUploadUrlResponse({
      contractVersion: COMMUNITY_CONTRACT_VERSION,
      schemaVersion: MEDIA_SCHEMA_VERSION,
      assetId,
      uploadUrl: `/api/community/media/upload/${assetId}`,
      uploadMethod: 'PUT',
      uploadHeaders: {
        'x-lwcc-upload-token': rawToken,
        'content-type': input.mimeType,
      },
      expiresAt: new Date(expiresAt).toISOString(),
      constraints: {
        allowedMimeTypes: [...MEDIA_IMAGE_CONSTRAINTS.allowedMimeTypes],
        maxInputBytes: MEDIA_IMAGE_CONSTRAINTS.maxInputBytes,
        maxDimension: MEDIA_IMAGE_CONSTRAINTS.maxDimension,
        maxTotalPixels: MEDIA_IMAGE_CONSTRAINTS.maxTotalPixels,
        maxAttachmentsPerPost: MEDIA_IMAGE_CONSTRAINTS.maxAttachmentsPerPost,
        maxAltTextCodePoints: MEDIA_IMAGE_CONSTRAINTS.maxAltTextCodePoints,
      },
    });
    if (!response) fail('service_unavailable');
    return c.json(response, 201);
  });

  // 2. PUT /api/community/media/upload/:assetId
  app.put('/api/community/media/upload/:assetId', async (c) => {
    if (c.req.raw.headers.has('Origin')) {
      requireOrigin(communityBrowserOrigins(deps), c.req.raw.headers.get('Origin'));
    }
    if (deps.mediaUploadsEnabled === false || !deps.mediaStorage) {
      unavailable('media_storage_not_ready');
    }
    if (!deps.db) unavailable('database_binding_missing');
    await requireMediaSchemaReady(deps.db);

    const assetId = identifier(c.req.param('assetId'));
    const token = c.req.raw.headers.get('x-lwcc-upload-token');
    if (!token || token.length > 512) fail('forbidden');
    const tokenHash = await sha256HexString(token);

    const primary = deps.db.withSession('first-primary');
    const row = await primary.prepare('SELECT * FROM media_assets WHERE asset_id=?')
      .bind(assetId)
      .first<MediaAssetRow>();
    if (!row) fail('not_found');
    if (!constantTimeEqual(tokenHash, row.upload_token_hash)) fail('forbidden');
    if (row.state !== 'staged_upload') fail('conflict');

    const t = now();
    if (row.upload_expires_at <= t) {
      await primary.prepare(
        `UPDATE media_assets SET state='expired', updated_at=max(updated_at, ?)
         WHERE asset_id=? AND state='staged_upload'`,
      ).bind(t, assetId).run();
      fail('conflict');
    }

    const contentType = c.req.raw.headers.get('Content-Type')?.split(';')[0]?.trim().toLowerCase() ?? '';
    if (contentType !== row.declared_mime) {
      fail('validation_failed', MEDIA_VALIDATION_ERROR_PREFIXES.unsupportedFormat);
    }

    const contentLengthHeader = c.req.raw.headers.get('Content-Length');
    if (contentLengthHeader !== null) {
      if (!/^[0-9]+$/.test(contentLengthHeader)) fail('validation_failed');
      if (Number(contentLengthHeader) > MEDIA_IMAGE_CONSTRAINTS.maxInputBytes) {
        fail('validation_failed', MEDIA_VALIDATION_ERROR_PREFIXES.payloadTooLarge);
      }
    }

    const bytes = await readLimitedUploadBytes(
      c.req.raw,
      MEDIA_IMAGE_CONSTRAINTS.maxInputBytes,
      () => fail('validation_failed', MEDIA_VALIDATION_ERROR_PREFIXES.payloadTooLarge),
      () => fail('validation_failed', MEDIA_VALIDATION_ERROR_PREFIXES.unsupportedFormat),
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

    const dto = parseMediaUploadPutResponse({
      ok: true,
      assetId,
      stagedBytes: bytes.byteLength,
    });
    if (!dto) fail('service_unavailable');
    return c.json(dto, 200);
  });

  // 3. POST /api/community/media/finalize
  app.post('/api/community/media/finalize', async (c) => {
    validateJsonHeaders(c.req.raw);
    const principal = await authenticateWrite(deps, c.req.raw, 'community');
    const snapshot = await privateAuthorization(deps, c.req.raw, principal);
    requireCommunityPermission(principal, 'ugc:create');
    if (!snapshot.canCreatePosts) fail('forbidden');
    checkMediaContractHeaders(c.req.raw);
    const { db, storage, sanitizer, runtime } = await requireMediaPorts(true);

    const input = parseMediaFinalizeRequest(await readJson(c.req.raw));
    if (!input) fail('validation_failed');

    const primary = db.withSession('first-primary');
    const row = await primary.prepare('SELECT * FROM media_assets WHERE asset_id=?')
      .bind(input.assetId)
      .first<MediaAssetRow>();
    if (!row) fail('not_found');
    if (row.owner_id !== principal.userId) fail('forbidden');

    const t = now();
    if (row.state === 'verified_private' || row.state === 'frozen_private' || row.state === 'frozen_public') {
      if (input.alt !== undefined && row.state === 'verified_private' && input.alt !== row.alt_text) {
        await updateAlt(primary, row, input.alt, t);
      }
      const existing = await primary.prepare('SELECT * FROM media_assets WHERE asset_id=?')
        .bind(row.asset_id)
        .first<MediaAssetRow>();
      const view = parseMediaAssetView(toMediaAssetView(existing ?? row, deps.mediaBaseUrl, undefined, null, deps.apiOrigin));
      if (!view) fail('service_unavailable');
      return c.json(view, 200);
    }

    if (row.state === 'quarantined' && row.failure_code === 'content_safety_blocked') fail('content_safety_blocked');
    if (row.state !== 'staged_upload') fail('conflict');
    if (row.upload_expires_at <= t) {
      await primary.prepare(
        `UPDATE media_assets SET state='expired', updated_at=max(updated_at, ?) WHERE asset_id=?`,
      ).bind(t, row.asset_id).run();
      fail('conflict');
    }

    const rawKey = stagingRawKey(row.asset_id);
    const rawObj = await readMediaObjectBytes(storage, rawKey, MEDIA_IMAGE_CONSTRAINTS.maxInputBytes);
    if (rawObj.kind === 'not_found') fail('conflict');

    const claim = await primary.prepare(
      `UPDATE media_assets SET state='verifying', updated_at=max(updated_at, ?)
       WHERE asset_id=? AND owner_id=? AND state='staged_upload'`,
    ).bind(t, row.asset_id, principal.userId).run();
    if ((claim.meta?.changes ?? 0) !== 1) fail('conflict');

    let sanitized;
    try {
      if (rawObj.kind === 'too_large') {
        fail('validation_failed', MEDIA_VALIDATION_ERROR_PREFIXES.payloadTooLarge);
      }
      sanitized = await sanitizer!.sanitize(rawObj.body, row.declared_mime);
    } catch (error) {
      const detail = error instanceof ApiFailure ? error.message : MEDIA_VALIDATION_ERROR_PREFIXES.unsupportedFormat;
      await storage.deleteObject(rawKey);
      await primary.prepare(
        `UPDATE media_assets
         SET state='quarantined', failure_code='validation_failed', failure_detail=?,
             staging_key=NULL, updated_at=max(updated_at, ?)
         WHERE asset_id=? AND state='verifying'`,
      ).bind(detail.slice(0, 1000), t, row.asset_id).run();
      throw error;
    }

    const altText = input.alt ?? row.alt_text;
    const target = { scene: 'media', targetKind: 'media', targetId: row.asset_id } as const;
    let decision;
    try {
      decision = mediaSafetyDecision([
        await deps.contentSafety?.screenMedia({ ...target, bytes: sanitized.bytes }),
        await deps.contentSafety?.screenText({ ...target, text: altText }),
      ]);
    } catch (error) {
      await primary.prepare(`UPDATE media_assets SET state='staged_upload' WHERE asset_id=? AND state='verifying'`)
        .bind(row.asset_id).run();
      throw error;
    }
    if (decision === 'block') {
      await primary.prepare(`UPDATE media_assets SET state='quarantined', failure_code='content_safety_blocked',
        staging_key=NULL, updated_at=max(updated_at, ?) WHERE asset_id=? AND state='verifying'`)
        .bind(t, row.asset_id).run();
      await storage.deleteObject(rawKey).catch(() => undefined);
      fail('content_safety_blocked');
    }
    const sanitizedKey = stagingSanitizedKey(row.asset_id);
    const finishAt = Math.max(now(), row.created_at);
    const taskId = `mt_${crypto.randomUUID().replace(/-/g, '')}`;
    const idempotencyKey = `derive:${row.asset_id}:${sanitized.sha256Hex}`;

    try {
      await storage.putObject(sanitizedKey, sanitized.bytes, sanitized.mimeType);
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
               dominant_color=?,
               alt_text=?,
               staging_key=?,
               failure_code=NULL,
               failure_detail=NULL,
               updated_at=max(updated_at, ?)
           WHERE asset_id=? AND owner_id=? AND state='verifying'`,
        ).bind(
          sanitized.mimeType,
          sanitized.bytes.byteLength,
          sanitized.width,
          sanitized.height,
          sanitized.sha256Hex,
          sanitized.dominantColor,
          altText,
          sanitizedKey,
          finishAt,
          row.asset_id,
          principal.userId,
        ),
        primary.prepare(
          `INSERT INTO media_outbox_events(
             task_id, asset_id, task_type, idempotency_key, payload_json, state,
             attempts, max_attempts, next_run_at, lease_owner, lease_expires_at, last_error,
             created_at, updated_at
           ) VALUES(?,?,'media.derive_variants',?,'{}','queued',0,5,?,NULL,NULL,NULL,?,?)
           ON CONFLICT(idempotency_key) DO NOTHING`,
        ).bind(taskId, row.asset_id, idempotencyKey, finishAt, finishAt, finishAt),
      ]);
    } catch (error) {
      await storage.deleteObject(sanitizedKey).catch(() => undefined);
      await primary.prepare(`UPDATE media_assets SET state='staged_upload' WHERE asset_id=? AND state='verifying'`)
        .bind(row.asset_id).run();
      throw error;
    }
    await storage.deleteObject(rawKey).catch(() => undefined);

    const taskRow = await primary.prepare('SELECT task_id, state FROM media_outbox_events WHERE idempotency_key=?')
      .bind(idempotencyKey)
      .first<{ task_id: string; state: MediaOutboxState }>();

    if (taskRow && taskRow.state === 'queued') {
      if (deps.mediaQueue) {
        await deps.mediaQueue.send({ taskId: taskRow.task_id });
      } else if (deps.mediaExecutionCtx && !deps.mediaFailInjector) {
        deps.mediaExecutionCtx.waitUntil(runtime.consumeTask(taskRow.task_id).catch(() => undefined));
      }
    }

    const updated = await primary.prepare('SELECT * FROM media_assets WHERE asset_id=?')
      .bind(row.asset_id)
      .first<MediaAssetRow>();
    const view = updated ? parseMediaAssetView(toMediaAssetView(updated, deps.mediaBaseUrl, undefined, null, deps.apiOrigin)) : null;
    if (!view) fail('service_unavailable');
    return c.json(view, 200);
  });

  // 4. PATCH /api/community/media/assets/:assetId/alt
  app.patch('/api/community/media/assets/:assetId/alt', async (c) => {
    validateJsonHeaders(c.req.raw);
    const principal = await authenticateWrite(deps, c.req.raw, 'community');
    const snapshot = await privateAuthorization(deps, c.req.raw, principal);
    if (!principal.permissions.includes('ugc:manage-own') && !principal.permissions.includes('ugc:create')) {
      fail('forbidden');
    }
    checkMediaContractHeaders(c.req.raw);
    if (!deps.db) unavailable('database_binding_missing');
    await requireMediaSchemaReady(deps.db);
    void snapshot;

    const assetId = identifier(c.req.param('assetId'));
    const input = parseUpdateMediaAltRequest(await readJson(c.req.raw));
    if (!input) fail('validation_failed');

    const primary = deps.db.withSession('first-primary');
    const row = await primary.prepare('SELECT * FROM media_assets WHERE asset_id=?')
      .bind(assetId)
      .first<MediaAssetRow>();
    if (!row) fail('not_found');
    if (row.owner_id !== principal.userId) fail('forbidden');
    if (!['verified_private', 'frozen_private', 'frozen_public'].includes(row.state)) fail('conflict');

    await updateAlt(primary, row, input.alt, now());

    const updated = await primary.prepare('SELECT * FROM media_assets WHERE asset_id=?')
      .bind(assetId)
      .first<MediaAssetRow>();
    const view = updated ? parseMediaAssetView(toMediaAssetView(updated, deps.mediaBaseUrl, undefined, null, deps.apiOrigin)) : null;
    if (!view) fail('service_unavailable');
    return c.json(view, 200);
  });

  // 5. GET /api/community/media/assets/:assetId/preview (private owner or authorized reviewer/admin)
  app.get('/api/community/media/assets/:assetId/preview', async (c) => {
    const principal = await authenticate(deps, c.req.raw);
    const snapshot = await privateAuthorization(deps, c.req.raw, principal);
    if (!deps.mediaStorage) unavailable('media_storage_not_ready');
    if (!deps.db) unavailable('database_binding_missing');
    await requireMediaSchemaReady(deps.db);

    const assetId = identifier(c.req.param('assetId'));
    const primary = deps.db.withSession('first-primary');
    const row = await primary.prepare('SELECT * FROM media_assets WHERE asset_id=?')
      .bind(assetId)
      .first<MediaAssetRow>();
    if (!row) fail('not_found');

    if (row.owner_id !== principal.userId) {
      if (principal.role !== 'admin' && principal.role !== 'volunteer') fail('forbidden');
      // F-03: staff preview of another owner's private media rides the site gate;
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
        ? (principal.role === 'admin' && (hasGlobalCapability('content:review') || hasGlobalCapability('audit:read')))
        : perfIds.every((perfId) =>
          hasScopeForPerformance(snapshot, 'content:review', perfId)
          || hasScopeForPerformance(snapshot, 'audit:read', perfId),
        );
      if (!allowed) fail('forbidden');
    }

    if (
      !['verified_private', 'frozen_private', 'frozen_public'].includes(row.state)
      || !row.sniffed_mime
    ) {
      fail('not_found');
    }

    const reqVariant = new URL(c.req.url).searchParams.get('variant');
    const selectedVariant = reqVariant === 'thumb' || reqVariant === 'card' || reqVariant === 'lightbox' ? reqVariant : null;
    const streamed = await streamFirstAvailableKey(
      deps.mediaStorage,
      resolveVariantKeyCandidates(row, selectedVariant),
      c.req.raw.headers.get('Range'),
    );
    if (streamed.kind === 'not_found') fail('not_found');

    return buildStreamedMediaResponse(streamed, row.sniffed_mime, {
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'",
    });
  });

  // 6. GET /api/community/media/assets/:assetId/:variant (public CDN-cacheable endpoint; only frozen_public)
  app.get('/api/community/media/assets/:assetId/:variant', async (c) => {
    const rawAssetId = c.req.param('assetId');
    const variant = c.req.param('variant');
    if (!COMMUNITY_IDENTIFIER_PATTERN.test(rawAssetId)) fail('not_found');
    if (!['thumb', 'card', 'lightbox', 'master'].includes(variant)) fail('not_found');
    if (!deps.mediaStorage) unavailable('media_storage_not_ready');
    if (!deps.db) unavailable('database_binding_missing');
    await requireMediaSchemaReady(deps.db);

    const primary = deps.db.withSession('first-primary');
    const row = await primary.prepare('SELECT * FROM media_assets WHERE asset_id=?')
      .bind(rawAssetId)
      .first<MediaAssetRow>();
    if (!row || row.state !== 'frozen_public' || !row.sniffed_mime) {
      fail('not_found');
    }

    const streamed = await streamFirstAvailableKey(
      deps.mediaStorage,
      resolveVariantKeyCandidates(row, variant as MediaVariantName | 'master'),
      c.req.raw.headers.get('Range'),
    );
    if (streamed.kind === 'not_found') fail('not_found');

    const vParam = new URL(c.req.url).searchParams.get('v');
    const cacheControl = vParam !== null && vParam === String(row.delivery_epoch)
      ? 'public, max-age=31536000, immutable'
      : 'public, max-age=60, must-revalidate';

    return buildStreamedMediaResponse(streamed, row.sniffed_mime, {
      'Cache-Control': cacheControl,
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'",
      'Cross-Origin-Resource-Policy': 'cross-origin',
    });
  });

  // 7. GET /api/community/posts/:postId/media (author current revision attachments)
  app.get('/api/community/posts/:postId/media', async (c) => {
    const principal = await authenticate(deps, c.req.raw);
    await privateAuthorization(deps, c.req.raw, principal);
    requireCommunityPermission(principal, 'ugc:read');
    checkMediaContractHeaders(c.req.raw);
    if (!deps.db) unavailable('database_binding_missing');
    await requireMediaSchemaReady(deps.db);

    const postId = identifier(c.req.param('postId'));
    const primary = deps.db.withSession('first-primary');
    const post = await primary.prepare(
      `SELECT p.id, p.author_id, p.current_revision, p.status AS legacy_status, s.content_revision, s.status AS state_status
       FROM posts p
       LEFT JOIN community_post_states s ON s.post_id=p.id
       WHERE p.id=?`,
    ).bind(postId).first<{
      id: string;
      author_id: string;
      current_revision: number;
      legacy_status: string;
      content_revision: number | null;
      state_status: string | null;
    }>();
    if (!post || post.legacy_status === 'deleted' || post.state_status === 'deleted') fail('not_found');
    if (post.author_id !== principal.userId) fail('forbidden');

    const currentRevision = post.content_revision ?? post.current_revision;
    const attachments = await loadRevisionMediaAssets(primary, postId, currentRevision, deps.mediaBaseUrl, deps.apiOrigin);
    // S5 §7.3: external video bindings ride the manifest as an optional extension field.
    const externalVideos = await loadRevisionExternalVideos(primary, postId, currentRevision);
    const dto = parsePostMediaManifestResponse({
      contractVersion: COMMUNITY_CONTRACT_VERSION,
      schemaVersion: MEDIA_SCHEMA_VERSION,
      postId,
      revision: currentRevision,
      attachments,
      ...(externalVideos.length > 0 ? { externalVideos } : {}),
    });
    if (!dto) fail('service_unavailable');
    return c.json(dto, 200);
  });

  // 8. GET /api/admin/posts/:postId/media (staff side-by-side comparison of public vs current revision)
  app.get('/api/admin/posts/:postId/media', async (c) => {
    const principal = await authenticate(deps, c.req.raw);
    const snapshot = await adminAuthorization(deps, c.req.raw, principal);
    requireRole(principal, ['volunteer', 'admin']);
    requireAdmin(snapshot);
    checkMediaContractHeaders(c.req.raw);
    if (!deps.db) unavailable('database_binding_missing');
    await requireMediaSchemaReady(deps.db);

    const postId = identifier(c.req.param('postId'));
    const primary = deps.db.withSession('first-primary');
    const post = await primary.prepare(
      `SELECT p.id, p.performance_id, p.status AS legacy_status, p.current_revision, p.approved_revision,
              s.status AS state_status, s.content_revision, s.public_revision, s.review_state
       FROM posts p
       LEFT JOIN community_post_states s ON s.post_id=p.id
       WHERE p.id=?`,
    ).bind(postId).first<{
      id: string;
      performance_id: string;
      legacy_status: string;
      current_revision: number;
      approved_revision: number | null;
      state_status: string | null;
      content_revision: number | null;
      public_revision: number | null;
      review_state: string | null;
    }>();
    if (!post) fail('not_found');

    const allowed = hasScopeForPerformance(snapshot, 'content:review', post.performance_id)
      || hasScopeForPerformance(snapshot, 'audit:read', post.performance_id);
    if (!allowed) fail('forbidden');

    const effectiveStatus = post.state_status ?? post.legacy_status;
    const publicRevision = effectiveStatus === 'published'
      ? (post.public_revision ?? post.approved_revision)
      : null;
    const currentRevision = post.content_revision ?? post.current_revision;

    const publicAttachments = publicRevision === null
      ? []
      : await loadRevisionMediaAssets(primary, postId, publicRevision, deps.mediaBaseUrl, undefined);

    // Unsubmitted replacement drafts are never disclosed to moderators.
    const isUnsubmitted = post.review_state === 'not_submitted';
    const currentAttachments = isUnsubmitted
      ? []
      : await loadRevisionMediaAssets(primary, postId, currentRevision, deps.mediaBaseUrl, undefined);

    // S5 §7.3: side-by-side external video bindings (public vs current revision).
    const publicExternalVideos = publicRevision === null
      ? []
      : await loadRevisionExternalVideos(primary, postId, publicRevision);
    const currentExternalVideos = isUnsubmitted
      ? []
      : await loadRevisionExternalVideos(primary, postId, currentRevision);

    const dto = parseAdminPostMediaComparisonResponse({
      contractVersion: COMMUNITY_CONTRACT_VERSION,
      schemaVersion: MEDIA_SCHEMA_VERSION,
      postId,
      performanceId: post.performance_id,
      publicRevision,
      publicAttachments,
      currentRevision,
      currentAttachments,
      ...(publicExternalVideos.length > 0 ? { publicExternalVideos } : {}),
      ...(currentExternalVideos.length > 0 ? { currentExternalVideos } : {}),
    });
    if (!dto) fail('service_unavailable');
    return c.json(dto, 200);
  });

  // 9. GET /api/admin/media/tasks (Admin-only media outbox + DLQ listing)
  app.get('/api/admin/media/tasks', async (c) => {
    const principal = await authenticate(deps, c.req.raw);
    const snapshot = await adminAuthorization(deps, c.req.raw, principal);
    requireRole(principal, ['admin']);
    requireAdmin(snapshot);
    requireCapability(snapshot, 'moderation:configure');
    checkMediaContractHeaders(c.req.raw);
    if (!deps.db) unavailable('database_binding_missing');

    const url = new URL(c.req.url);
    for (const key of url.searchParams.keys()) {
      if (!['page', 'pageSize', 'state', 'taskType'].includes(key)) fail('validation_failed');
    }
    const rawPage = querySingle(url, 'page') ?? '1';
    const rawPageSize = querySingle(url, 'pageSize') ?? '20';
    if (!/^[1-9][0-9]*$/.test(rawPage) || !/^[1-9][0-9]*$/.test(rawPageSize)) {
      fail('validation_failed');
    }
    const query = parseAdminMediaTasksQuery({
      page: Number(rawPage),
      pageSize: Number(rawPageSize),
      state: querySingle(url, 'state') as MediaOutboxState | null,
      taskType: querySingle(url, 'taskType') as MediaOutboxTaskType | null,
    });
    if (!query) fail('validation_failed');

    const listed = await listMediaTasks(deps.db, query);
    const dto = parseAdminMediaTasksResponse({
      contractVersion: COMMUNITY_CONTRACT_VERSION,
      schemaVersion: MEDIA_SCHEMA_VERSION,
      ...listed,
    });
    if (!dto) fail('service_unavailable');
    return c.json(dto, 200);
  });

  // 10. POST /api/admin/media/tasks/:taskId/retry (Admin-only + Step-Up media:retry + admin_audit_logs)
  app.post('/api/admin/media/tasks/:taskId/retry', async (c) => {
    validateJsonHeaders(c.req.raw);
    const principal = await authenticateWrite(deps, c.req.raw, 'admin');
    const snapshot = await adminAuthorization(deps, c.req.raw, principal);
    requireRole(principal, ['admin']);
    requireAdmin(snapshot);
    requireCapability(snapshot, 'moderation:configure');
    checkMediaContractHeaders(c.req.raw);

    const { db, runtime } = await requireMediaPorts(false);
    const taskId = identifier(c.req.param('taskId'));
    const command = parseAdminMediaRetryCommand(await readJson(c.req.raw));
    if (!command) fail('validation_failed');
    const key = validateIdempotencyKey(c.req.header('Idempotency-Key') ?? null);
    const intent = parseStepUpChallengeInput({
      contractVersion: COMMUNITY_CONTRACT_VERSION,
      action: 'media:retry',
      resource: { kind: 'media_task', id: taskId },
      command,
    });
    if (!intent) fail('validation_failed');
    const proof = await resolveStepUpAuthorization(deps, c.req.raw, intent, key);

    const primary = db.withSession('first-primary');
    const before = await primary.prepare('SELECT * FROM media_outbox_events WHERE task_id=?')
      .bind(taskId)
      .first<MediaOutboxRow>();
    if (!before) fail('not_found');
    if (before.state !== 'failed_retryable' && before.state !== 'dlq') {
      fail('conflict');
    }

    const t = Math.max(now(), before.updated_at);
    const operationId = `op_${crypto.randomUUID().replace(/-/g, '')}`;
    const auditId = `aud_${crypto.randomUUID().replace(/-/g, '')}`;
    const consumptionStmt = await siteStepUpConsumptionStatement(db, proof, operationId, t, {
      action: 'media:retry',
      resourceId: taskId,
    });

    await primary.batch([
      consumptionStmt,
      db.prepare(
        `UPDATE media_outbox_events
         SET state='queued', attempts=0, next_run_at=?, lease_owner=NULL,
             lease_expires_at=NULL, last_error=NULL, updated_at=max(updated_at, ?)
         WHERE task_id=? AND state IN ('failed_retryable','dlq')`,
      ).bind(t, t, taskId),
      db.prepare(
        `UPDATE media_dlq_events
         SET replayed_at=max(failed_at, ?), replayed_by=?
         WHERE task_id=? AND replayed_at IS NULL`,
      ).bind(t, principal.userId, taskId),
      db.prepare(
        `INSERT INTO admin_audit_logs(
           audit_id, actor_id, actor_role, action, target_kind, target_id,
           reason, metadata_json, created_at
         ) VALUES(?,?,'admin','media:retry','media_task',?,?,?,?)`,
      ).bind(
        auditId,
        principal.userId,
        taskId,
        command.reason,
        JSON.stringify({ assetId: before.asset_id, previousState: before.state }),
        t,
      ),
    ]);

    await runtime.consumeTask(taskId);
    const after = await primary.prepare('SELECT state FROM media_outbox_events WHERE task_id=?')
      .bind(taskId)
      .first<{ state: MediaOutboxState }>();

    const dto = parseAdminMediaRetryResponse({
      contractVersion: COMMUNITY_CONTRACT_VERSION,
      schemaVersion: MEDIA_SCHEMA_VERSION,
      action: 'media:retry',
      taskId,
      assetId: before.asset_id,
      previousState: before.state,
      state: after?.state ?? 'queued',
      consumedImmediately: true,
      retriedAt: new Date(t).toISOString(),
    });
    if (!dto) fail('service_unavailable');
    return c.json(dto, 200);
  });

  // 11. POST /api/admin/media/reconcile (Admin-only + Step-Up media:reconcile + admin_audit_logs)
  app.post('/api/admin/media/reconcile', async (c) => {
    validateJsonHeaders(c.req.raw);
    const principal = await authenticateWrite(deps, c.req.raw, 'admin');
    const snapshot = await adminAuthorization(deps, c.req.raw, principal);
    requireRole(principal, ['admin']);
    requireAdmin(snapshot);
    requireCapability(snapshot, 'moderation:configure');
    checkMediaContractHeaders(c.req.raw);

    const { db, runtime } = await requireMediaPorts(false);
    const command = parseAdminMediaReconcileCommand(await readJson(c.req.raw));
    if (!command) fail('validation_failed');
    const key = validateIdempotencyKey(c.req.header('Idempotency-Key') ?? null);
    const intent = parseStepUpChallengeInput({
      contractVersion: COMMUNITY_CONTRACT_VERSION,
      action: 'media:reconcile',
      resource: { kind: 'media_task', id: command.scopeId },
      command,
    });
    if (!intent) fail('validation_failed');
    const proof = await resolveStepUpAuthorization(deps, c.req.raw, intent, key);

    const t = now();
    const operationId = `op_${crypto.randomUUID().replace(/-/g, '')}`;
    const stepUpStmt = await siteStepUpConsumptionStatement(db, proof, operationId, t, {
      action: 'media:reconcile',
      resourceId: command.scopeId,
    });

    const summary = await runtime.reconcile({
      scopeId: command.scopeId,
      actorId: principal.userId,
      reason: command.reason,
      dryRun: command.dryRun === true,
      operationId,
      stepUpStatement: stepUpStmt,
    });

    const dto = parseAdminMediaReconcileResponse({
      contractVersion: COMMUNITY_CONTRACT_VERSION,
      schemaVersion: MEDIA_SCHEMA_VERSION,
      action: 'media:reconcile',
      scopeId: command.scopeId,
      dryRun: command.dryRun === true,
      expiredStagesCleaned: summary.expiredStagesCleaned,
      staleLeasesReleased: summary.staleLeasesReleased,
      missingVariantsEnqueued: summary.missingVariantsEnqueued,
      reconciledAt: summary.reconciledAt,
    });
    if (!dto) fail('service_unavailable');
    return c.json(dto, 200);
  });
}
