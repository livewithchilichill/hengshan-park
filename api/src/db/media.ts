import { MEDIA_IMAGE_CONSTRAINTS } from '@lwcc/contracts/media-v2';
import type {
  AdminMediaTasksQuery,
  AdminMediaTasksResponse,
  ExternalVideoAttachmentView,
  LivePhotoTrackView,
  MediaAssetState,
  MediaAssetView,
  MediaDlqItemView,
  MediaMimeType,
  MediaOutboxState,
  MediaOutboxTaskType,
  MediaOutboxTaskView,
  MediaVariantView,
} from '@lwcc/contracts/media-v2';
import type { ExternalVideoProvider, PublicAttachment } from '@lwcc/contracts/v2';
import { fail, unavailable } from '@lwcc/edge-core/errors';
import type { StoredVariantMeta } from '../media-runtime.ts';
import { copyMediaObject, frozenMasterKey, frozenMotionKey, stagingSanitizedKey, stagingMotionSanitizedKey } from '../media-runtime.ts';
import type { MediaStoragePort } from '../ports.ts';

export const MEDIA_TABLES = [
  'media_assets',
  'post_revision_attachments',
  'media_outbox_events',
  'media_dlq_events',
  'admin_audit_logs',
] as const;

export const MEDIA_GUARDS = [
  'trg_admin_audit_logs_no_update',
  'trg_admin_audit_logs_no_delete',
  'trg_post_revision_attachments_insert_guard',
  'trg_post_revision_attachments_no_update',
  'trg_post_revision_attachments_no_delete',
  'trg_media_assets_freeze_guard',
] as const;

// S5 motion schema (migration 0025, lwcc.motion.v1): live photo companion tracks,
// weekly quota ledger, external video refs and their post revision bindings.
export const MOTION_TABLES = [
  'community_motion_schema',
  'live_photo_assets',
  'motion_policy_versions',
  'motion_attempts',
  'motion_quota_ledger',
  'external_video_refs',
  'post_revision_external_videos',
  'motion_admin_audit_logs',
] as const;

export const MOTION_GUARDS = [
  'trg_live_photo_assets_freeze_guard',
  'trg_motion_quota_ledger_no_update',
  'trg_motion_quota_ledger_no_delete',
  'trg_motion_quota_consume_quota_guard',
  'trg_post_revision_external_videos_insert_guard',
  'trg_post_revision_external_videos_no_update',
  'trg_post_revision_external_videos_no_delete',
  'trg_post_revision_attachments_ordinal_disjoint',
  'trg_motion_admin_audit_logs_no_update',
  'trg_motion_admin_audit_logs_no_delete',
] as const;

export const EXTERNAL_VIDEO_REF_PREFIX = 'extv_';

export interface MediaAssetRow {
  asset_id: string;
  owner_id: string;
  kind: 'image';
  state: MediaAssetState;
  declared_mime: MediaMimeType;
  sniffed_mime: MediaMimeType | null;
  declared_bytes: number;
  actual_bytes: number | null;
  width: number | null;
  height: number | null;
  sha256_hex: string | null;
  exif_stripped: number;
  dominant_color: string | null;
  alt_text: string;
  delivery_epoch: number;
  staging_key: string | null;
  frozen_master_key: string | null;
  variants_json: string;
  upload_token_hash: string;
  upload_expires_at: number;
  failure_code: string | null;
  failure_detail: string | null;
  created_at: number;
  updated_at: number;
  frozen_at: number | null;
}

const iso = (ms: number): string => new Date(ms).toISOString();

export interface LivePhotoAssetRow {
  asset_id: string;
  motion_state: MediaAssetState;
  declared_motion_mime: 'video/mp4' | 'video/quicktime';
  sniffed_motion_mime: 'video/mp4' | 'video/quicktime' | null;
  declared_motion_bytes: number;
  actual_motion_bytes: number | null;
  duration_ms: number | null;
  motion_width: number | null;
  motion_height: number | null;
  motion_codec: 'avc1' | 'avc3' | 'hvc1' | 'hev1' | null;
  motion_sha256_hex: string | null;
  metadata_stripped: number;
  motion_staging_key: string | null;
  motion_frozen_key: string | null;
  motion_upload_token_hash: string;
  upload_expires_at: number;
  failure_code: string | null;
  failure_detail: string | null;
  created_at: number;
  updated_at: number;
  frozen_at: number | null;
}

export interface ExternalVideoRefRow {
  ref_id: string;
  owner_id: string;
  provider: ExternalVideoProvider;
  video_id: string;
  canonical_url: string;
  embed_url: string;
  title: string;
  created_at: number;
}

export function toExternalVideoAttachmentView(row: ExternalVideoRefRow): ExternalVideoAttachmentView {
  return {
    id: row.ref_id,
    provider: row.provider,
    videoId: row.video_id,
    title: row.title,
  };
}

function privateApiBase(apiOrigin?: string): string {
  if (!apiOrigin) return '';
  try {
    const url = new URL(apiOrigin);
    if (url.username || url.password || !url.hostname) return '';
    // Frozen media DTOs accept absolute HTTPS URLs or origin-relative paths.
    // Local HTTP therefore remains relative instead of emitting an invalid DTO.
    return url.protocol === 'https:' && !url.port ? url.origin : '';
  } catch {
    return '';
  }
}

export function buildLivePhotoTrackView(
  row: LivePhotoAssetRow,
  deliveryEpoch: number,
  mediaBaseUrl?: string,
  apiOrigin?: string,
): LivePhotoTrackView {
  const base = normalizeBaseUrl(mediaBaseUrl);
  const privateBase = privateApiBase(apiOrigin);
  const isPublic = row.motion_state === 'frozen_public';
  const canPreview = row.motion_state === 'verified_private' || row.motion_state === 'frozen_private' || row.motion_state === 'frozen_public';
  return {
    motionState: row.motion_state,
    mimeType: row.sniffed_motion_mime ?? row.declared_motion_mime,
    byteLength: row.actual_motion_bytes ?? row.declared_motion_bytes,
    width: row.motion_width ?? 1,
    height: row.motion_height ?? 1,
    durationMs: row.duration_ms ?? 1,
    codec: row.motion_codec ?? 'avc1',
    metadataStripped: (row.metadata_stripped === 1) as true,
    previewUrl: canPreview ? `${privateBase}/api/community/media/assets/${row.asset_id}/motion-preview` : null,
    playbackUrl: isPublic
      ? `${base}/api/community/media/assets/${row.asset_id}/motion?v=${deliveryEpoch}`
      : `${privateBase}/api/community/media/assets/${row.asset_id}/motion-preview`,
  };
}

function normalizeBaseUrl(mediaBaseUrl?: string): string {
  if (!mediaBaseUrl) return '';
  return mediaBaseUrl.endsWith('/') ? mediaBaseUrl.slice(0, -1) : mediaBaseUrl;
}

export function buildPublicVariantUrl(
  assetId: string,
  variant: 'thumb' | 'card' | 'lightbox' | 'master',
  deliveryEpoch: number,
  mediaBaseUrl?: string,
): string {
  const base = normalizeBaseUrl(mediaBaseUrl);
  return `${base}/api/community/media/assets/${assetId}/${variant}?v=${deliveryEpoch}`;
}

export function toMediaAssetView(
  row: MediaAssetRow,
  mediaBaseUrl?: string,
  altOverride?: string,
  livePhoto?: LivePhotoAssetRow | null,
  apiOrigin?: string,
): MediaAssetView {
  let storedVariants: StoredVariantMeta[] = [];
  try {
    const parsed = JSON.parse(row.variants_json);
    if (Array.isArray(parsed)) storedVariants = parsed;
  } catch {
    storedVariants = [];
  }

  const privateBase = privateApiBase(apiOrigin);
  const canPreview = row.state === 'verified_private' || row.state === 'frozen_private' || row.state === 'frozen_public';
  const isPublic = row.state === 'frozen_public';
  const variants: MediaVariantView[] = storedVariants
    .filter((v): v is StoredVariantMeta => Boolean(v && v.name && v.width >= 1 && v.height >= 1 && v.bytes >= 1))
    .map((v) => ({
      name: v.name,
      url: isPublic
        ? buildPublicVariantUrl(row.asset_id, v.name, row.delivery_epoch, mediaBaseUrl)
        : `${privateBase}/api/community/media/assets/${row.asset_id}/preview?variant=${v.name}`,
      width: v.width,
      height: v.height,
      bytes: v.bytes,
    }));

  const updatedAtMs = Math.max(row.created_at, row.updated_at);
  const frozenAtMs = row.frozen_at === null ? null : Math.max(row.created_at, Math.min(updatedAtMs, row.frozen_at));

  return {
    assetId: row.asset_id,
    ownerId: row.owner_id,
    kind: 'image',
    state: row.state,
    mimeType: row.sniffed_mime,
    bytes: row.actual_bytes,
    width: row.width,
    height: row.height,
    sha256Hex: row.sha256_hex,
    exifStripped: row.exif_stripped === 1,
    dominantColor: row.dominant_color,
    alt: altOverride ?? row.alt_text,
    deliveryEpoch: row.delivery_epoch,
    previewUrl: canPreview ? `${privateBase}/api/community/media/assets/${row.asset_id}/preview` : null,
    variants,
    ...(livePhoto ? { livePhoto: buildLivePhotoTrackView(livePhoto, row.delivery_epoch, mediaBaseUrl, apiOrigin) } : {}),
    createdAt: iso(row.created_at),
    updatedAt: iso(updatedAtMs),
    frozenAt: frozenAtMs === null ? null : iso(frozenAtMs),
  };
}

const mediaSchemaReadyCache = new WeakMap<object, true>();
const motionSchemaReadyCache = new WeakMap<object, true>();

export function invalidateMediaSchemaCache(db: D1Database | D1DatabaseSession): void {
  mediaSchemaReadyCache.delete(db);
  motionSchemaReadyCache.delete(db);
}

async function probeMediaSchema(db: D1Database | D1DatabaseSession): Promise<boolean> {
  try {
    const schemaTable = await db.prepare(
      `SELECT count(*) AS ok FROM sqlite_master WHERE type='table' AND name='community_media_schema'`,
    ).first<{ ok: number }>();
    if (!schemaTable || schemaTable.ok !== 1) return false;

    const row = await db.prepare(
      `SELECT
        (SELECT count(*) FROM community_media_schema WHERE version=1 AND name='lwcc.media.v1') AS schema_ok,
        (SELECT count(*) FROM sqlite_master WHERE type='table' AND name IN (${MEDIA_TABLES.map(() => '?').join(',')})) AS tables_ok,
        (SELECT count(*) FROM sqlite_master WHERE type='trigger' AND name IN (${MEDIA_GUARDS.map(() => '?').join(',')})) AS guards_ok,
        (SELECT count(*) FROM sqlite_master WHERE type='index' AND name='idx_post_revision_attachments_asset_post') AS idx_ok`,
    ).bind(...MEDIA_TABLES, ...MEDIA_GUARDS).first<{
      schema_ok: number;
      tables_ok: number;
      guards_ok: number;
      idx_ok: number;
    }>();
    const ok = Boolean(
      row
      && row.schema_ok === 1
      && row.tables_ok === MEDIA_TABLES.length
      && row.guards_ok === MEDIA_GUARDS.length
      && row.idx_ok === 1,
    );
    return ok;
  } catch {
    return false;
  }
}

export async function mediaSchemaReady(
  db: D1Database | D1DatabaseSession,
  cacheKey: D1Database | D1DatabaseSession = db,
): Promise<boolean> {
  if (mediaSchemaReadyCache.has(cacheKey)) return true;
  const ok = await probeMediaSchema(db);
  if (ok) mediaSchemaReadyCache.set(cacheKey, true);
  else mediaSchemaReadyCache.delete(cacheKey);
  return ok;
}

export async function requireMediaSchemaReady(db: D1Database): Promise<void> {
  const primary = db.withSession('first-primary');
  if (await probeMediaSchema(primary)) {
    mediaSchemaReadyCache.set(db, true);
    return;
  }
  mediaSchemaReadyCache.delete(db);
  mediaSchemaReadyCache.delete(primary);
  unavailable('schema_missing_or_incompatible');
}

async function probeMotionSchema(db: D1Database | D1DatabaseSession): Promise<boolean> {
  try {
    const schemaTable = await db.prepare(
      `SELECT count(*) AS ok FROM sqlite_master WHERE type='table' AND name='community_motion_schema'`,
    ).first<{ ok: number }>();
    if (!schemaTable || schemaTable.ok !== 1) return false;
    const row = await db.prepare(
      `SELECT
        (SELECT count(*) FROM community_motion_schema WHERE version=1 AND name='lwcc.motion.v1') AS schema_ok,
        (SELECT count(*) FROM sqlite_master WHERE type='table' AND name IN (${MOTION_TABLES.map(() => '?').join(',')})) AS tables_ok,
        (SELECT count(*) FROM sqlite_master WHERE type='trigger' AND name IN (${MOTION_GUARDS.map(() => '?').join(',')})) AS guards_ok,
        (SELECT revision FROM motion_policy_versions ORDER BY revision DESC LIMIT 1) AS policy_ok`,
    ).bind(...MOTION_TABLES, ...MOTION_GUARDS).first<{
      schema_ok: number;
      tables_ok: number;
      guards_ok: number;
      policy_ok: number | null;
    }>();
    const ok = Boolean(
      row
      && row.schema_ok === 1
      && row.tables_ok === MOTION_TABLES.length
      && row.guards_ok === MOTION_GUARDS.length
      && row.policy_ok !== null,
    );
    return ok;
  } catch {
    return false;
  }
}

export async function motionSchemaReady(
  db: D1Database | D1DatabaseSession,
  cacheKey: D1Database | D1DatabaseSession = db,
): Promise<boolean> {
  if (motionSchemaReadyCache.has(cacheKey)) return true;
  const ok = await probeMotionSchema(db);
  if (ok) motionSchemaReadyCache.set(cacheKey, true);
  else motionSchemaReadyCache.delete(cacheKey);
  return ok;
}

export async function requireMotionSchemaReady(db: D1Database): Promise<void> {
  const primary = db.withSession('first-primary');
  if (await probeMotionSchema(primary)) {
    motionSchemaReadyCache.set(db, true);
    return;
  }
  motionSchemaReadyCache.delete(db);
  motionSchemaReadyCache.delete(primary);
  unavailable('schema_missing_or_incompatible');
}

// S5 §6.2 mixed attachmentIds partitioning: entries keep their zero-based ordinal in
// attachmentIds and resolve to either a media_assets row (image, or motion when a
// live_photo_assets companion exists) or an external_video_refs row for `extv_` ids.
export type OwnedBindingEntry =
  | { kind: 'image'; ordinal: number; asset: MediaAssetRow }
  | { kind: 'motion'; ordinal: number; asset: MediaAssetRow; livePhoto: LivePhotoAssetRow }
  | { kind: 'external_video'; ordinal: number; ref: ExternalVideoRefRow };

export function isExternalVideoId(id: string): boolean {
  return id.startsWith(EXTERNAL_VIDEO_REF_PREFIX);
}

export async function loadOwnedAssetsForBinding(
  db: D1Database,
  ownerId: string,
  assetIds: readonly string[],
  postId: string | null,
  options?: { allowedAttachmentKinds?: readonly string[] },
): Promise<OwnedBindingEntry[]> {
  if (assetIds.length === 0) return [];
  if (assetIds.length > MEDIA_IMAGE_CONSTRAINTS.maxAttachmentsPerPost) fail('validation_failed');
  if (new Set(assetIds).size !== assetIds.length) fail('validation_failed');

  await requireMediaSchemaReady(db);
  await requireMotionSchemaReady(db);
  const primary = db.withSession('first-primary');

  const mediaIds = assetIds.filter((id) => !isExternalVideoId(id));
  const extvIds = assetIds.filter((id) => isExternalVideoId(id));
  const mediaPlaceholders = mediaIds.map(() => '?').join(',');
  const extvPlaceholders = extvIds.map(() => '?').join(',');

  const mediaRows = mediaIds.length > 0
    ? await primary.prepare(`SELECT * FROM media_assets WHERE asset_id IN (${mediaPlaceholders})`)
      .bind(...mediaIds)
      .all<MediaAssetRow>()
    : { results: [] as MediaAssetRow[] };
  const byId = new Map(mediaRows.results.map((r) => [r.asset_id, r]));

  const livePhotoRows = mediaIds.length > 0
    ? await primary.prepare(`SELECT * FROM live_photo_assets WHERE asset_id IN (${mediaPlaceholders})`)
      .bind(...mediaIds)
      .all<LivePhotoAssetRow>()
    : { results: [] as LivePhotoAssetRow[] };
  const livePhotoById = new Map(livePhotoRows.results.map((r) => [r.asset_id, r]));

  const conflictRows = mediaIds.length > 0
    ? await primary.prepare(
      `SELECT DISTINCT asset_id, post_id FROM post_revision_attachments WHERE asset_id IN (${mediaPlaceholders})`,
    ).bind(...mediaIds).all<{ asset_id: string; post_id: string }>()
    : { results: [] as { asset_id: string; post_id: string }[] };
  const boundPostByAsset = new Map<string, Set<string>>();
  for (const row of conflictRows.results) {
    let posts = boundPostByAsset.get(row.asset_id);
    if (!posts) {
      posts = new Set<string>();
      boundPostByAsset.set(row.asset_id, posts);
    }
    posts.add(row.post_id);
  }

  const extvRows = extvIds.length > 0
    ? await primary.prepare(`SELECT * FROM external_video_refs WHERE ref_id IN (${extvPlaceholders})`)
      .bind(...extvIds)
      .all<ExternalVideoRefRow>()
    : { results: [] as ExternalVideoRefRow[] };
  const refById = new Map(extvRows.results.map((r) => [r.ref_id, r]));

  const extvConflictRows = extvIds.length > 0
    ? await primary.prepare(
      `SELECT DISTINCT ref_id, post_id FROM post_revision_external_videos WHERE ref_id IN (${extvPlaceholders})`,
    ).bind(...extvIds).all<{ ref_id: string; post_id: string }>()
    : { results: [] as { ref_id: string; post_id: string }[] };
  const boundPostByRef = new Map<string, Set<string>>();
  for (const row of extvConflictRows.results) {
    let posts = boundPostByRef.get(row.ref_id);
    if (!posts) {
      posts = new Set<string>();
      boundPostByRef.set(row.ref_id, posts);
    }
    posts.add(row.post_id);
  }

  const ordered: OwnedBindingEntry[] = [];
  let livePhotoCount = 0;
  for (let ordinal = 0; ordinal < assetIds.length; ordinal++) {
    const id = assetIds[ordinal]!;
    const allowedKinds = options?.allowedAttachmentKinds;
    if (isExternalVideoId(id)) {
      const ref = refById.get(id);
      if (!ref) fail('conflict');
      if (ref.owner_id !== ownerId) fail('forbidden');
      const existingPosts = boundPostByRef.get(id);
      if (existingPosts) {
        for (const existingPostId of existingPosts) {
          if (postId === null || existingPostId !== postId) {
            fail('conflict');
          }
        }
      }
      if (allowedKinds && !allowedKinds.includes('external_video')) fail('forbidden');
      ordered.push({ kind: 'external_video', ordinal, ref });
      continue;
    }
    const asset = byId.get(id);
    if (!asset) fail('conflict');
    if (asset.owner_id !== ownerId) fail('forbidden');
    if (
      asset.exif_stripped !== 1
      || !['verified_private', 'frozen_private', 'frozen_public'].includes(asset.state)
      || !asset.sniffed_mime
      || asset.width === null
      || asset.height === null
      || asset.width <= 0
      || asset.height <= 0
      || asset.width * asset.height > MEDIA_IMAGE_CONSTRAINTS.maxTotalPixels
    ) {
      fail('conflict');
    }
    const existingPosts = boundPostByAsset.get(id);
    if (existingPosts) {
      for (const existingPostId of existingPosts) {
        if (postId === null || existingPostId !== postId) {
          fail('conflict');
        }
      }
    }
    const livePhoto = livePhotoById.get(id) ?? null;
    if (livePhoto) {
      livePhotoCount++;
      if (livePhotoCount > 1) fail('validation_failed');
      if (
        !['verified_private', 'frozen_private', 'frozen_public'].includes(livePhoto.motion_state)
        || livePhoto.sniffed_motion_mime === null
        || livePhoto.motion_width === null
        || livePhoto.motion_height === null
        || livePhoto.duration_ms === null
        || livePhoto.motion_codec === null
      ) {
        fail('conflict');
      }
      if (allowedKinds && !allowedKinds.includes('motion')) fail('forbidden');
      ordered.push({ kind: 'motion', ordinal, asset, livePhoto });
      continue;
    }
    if (allowedKinds && !allowedKinds.includes('image')) fail('forbidden');
    ordered.push({ kind: 'image', ordinal, asset });
  }
  return ordered;
}

export async function prepareFrozenMasterObjects(
  storage: MediaStoragePort,
  assets: readonly MediaAssetRow[],
): Promise<Map<string, string>> {
  const masterKeys = new Map<string, string>();
  for (const asset of assets) {
    if (asset.frozen_master_key) {
      masterKeys.set(asset.asset_id, asset.frozen_master_key);
      continue;
    }
    const sourceKey = stagingSanitizedKey(asset.asset_id);
    const targetKey = frozenMasterKey(asset.asset_id);
    if (!await copyMediaObject(storage, sourceKey, targetKey, asset.sniffed_mime ?? undefined)) {
      fail('conflict');
    }
    masterKeys.set(asset.asset_id, targetKey);
  }
  return masterKeys;
}

// S5 §4.2: copies staging/${assetId}/motion-sanitized -> frozen/${assetId}/motion at
// binding time for Live Photo entries that have not been frozen yet.
export async function prepareFrozenMotionObjects(
  storage: MediaStoragePort,
  entries: readonly OwnedBindingEntry[],
): Promise<Map<string, string>> {
  const frozenKeys = new Map<string, string>();
  for (const entry of entries) {
    if (entry.kind !== 'motion') continue;
    const livePhoto = entry.livePhoto;
    if (livePhoto.motion_frozen_key) {
      frozenKeys.set(entry.asset.asset_id, livePhoto.motion_frozen_key);
      continue;
    }
    const sourceKey = livePhoto.motion_staging_key ?? stagingMotionSanitizedKey(entry.asset.asset_id);
    const targetKey = frozenMotionKey(entry.asset.asset_id);
    if (!await copyMediaObject(storage, sourceKey, targetKey, livePhoto.sniffed_motion_mime ?? undefined)) {
      fail('conflict');
    }
    frozenKeys.set(entry.asset.asset_id, targetKey);
  }
  return frozenKeys;
}

export function buildBindRevisionAttachmentStatements(
  db: D1Database,
  options: {
    postId: string;
    revision: number;
    assets: readonly OwnedBindingEntry[];
    masterKeys: ReadonlyMap<string, string>;
    motionFrozenKeys?: ReadonlyMap<string, string>;
    targetStateForNewAssets: 'frozen_public' | 'frozen_private';
    nowMs: number;
  },
): D1PreparedStatement[] {
  const stmts: D1PreparedStatement[] = [];
  for (const entry of options.assets) {
    if (entry.kind === 'external_video') {
      stmts.push(
        db.prepare(
          `INSERT INTO post_revision_external_videos(post_id, revision, ordinal, ref_id, created_at)
           VALUES(?,?,?,?,?)`,
        ).bind(options.postId, options.revision, entry.ordinal, entry.ref.ref_id, options.nowMs),
      );
      continue;
    }
    const asset = entry.asset;
    const masterKey = options.masterKeys.get(asset.asset_id) ?? frozenMasterKey(asset.asset_id);
    const oldStageSanitized = stagingSanitizedKey(asset.asset_id);
    // Keep already-public assets on the same post publicly readable while a replacement revision awaits review.
    const nextState: MediaAssetState = asset.state === 'frozen_public' && options.targetStateForNewAssets === 'frozen_private'
      ? 'frozen_public'
      : options.targetStateForNewAssets;

    stmts.push(
      db.prepare(
        `UPDATE media_assets
         SET state=?,
             frozen_master_key=coalesce(frozen_master_key, ?),
             variants_json=CASE WHEN instr(variants_json, ?) > 0 THEN replace(variants_json, ?, ?) ELSE variants_json END,
             frozen_at=coalesce(frozen_at, ?),
             updated_at=max(updated_at, ?)
         WHERE asset_id=? AND owner_id=? AND exif_stripped=1
           AND state IN ('verified_private','frozen_private','frozen_public')`,
      ).bind(
        nextState,
        masterKey,
        oldStageSanitized,
        oldStageSanitized,
        masterKey,
        options.nowMs,
        options.nowMs,
        asset.asset_id,
        asset.owner_id,
      ),
    );
    if (entry.kind === 'motion') {
      const motionFrozenKey = options.motionFrozenKeys?.get(asset.asset_id)
        ?? entry.livePhoto.motion_frozen_key
        ?? frozenMotionKey(asset.asset_id);
      const nextMotionState: MediaAssetState = entry.livePhoto.motion_state === 'frozen_public'
        && options.targetStateForNewAssets === 'frozen_private'
        ? 'frozen_public'
        : options.targetStateForNewAssets;
      stmts.push(
        db.prepare(
          `UPDATE live_photo_assets
           SET motion_state=?,
               motion_frozen_key=coalesce(motion_frozen_key, ?),
               frozen_at=coalesce(frozen_at, ?),
               updated_at=max(updated_at, ?)
           WHERE asset_id=? AND motion_state IN ('verified_private','frozen_private','frozen_public')`,
        ).bind(nextMotionState, motionFrozenKey, options.nowMs, options.nowMs, asset.asset_id),
      );
    }
    stmts.push(
      db.prepare(
        `INSERT INTO post_revision_attachments(post_id, revision, ordinal, asset_id, alt_text, created_at)
         VALUES(?,?,?,?,?,?)`,
      ).bind(options.postId, options.revision, entry.ordinal, asset.asset_id, asset.alt_text, options.nowMs),
      db.prepare(
        `INSERT INTO media_outbox_events(
           task_id, asset_id, task_type, idempotency_key, payload_json, state,
           attempts, max_attempts, next_run_at, lease_owner, lease_expires_at, last_error,
           created_at, updated_at
         ) VALUES(?,?,'media.stage_cleanup',?,'{}','queued',0,5,?,NULL,NULL,NULL,?,?)
         ON CONFLICT(idempotency_key) DO NOTHING`,
      ).bind(
        `mt_${crypto.randomUUID().replace(/-/g, '')}`,
        asset.asset_id,
        `cleanup:${asset.asset_id}`,
        options.nowMs,
        options.nowMs,
        options.nowMs,
      ),
    );
  }
  return stmts;
}

/**
 * Reconciles asset visibility and cache delivery epoch with the post's authoritative state after a
 * moderation/appeal state transition within the same D1 batch.
 */
export function buildPostAttachmentLifecycleStatements(
  db: D1Database,
  postId: string,
  nowMs: number,
): D1PreparedStatement[] {
  // 1. Promote assets belonging to the active public revision if the post is published.
  const promoteStmt = db.prepare(
    `UPDATE media_assets
     SET state='frozen_public',
         updated_at=max(updated_at, ?)
     WHERE state='frozen_private'
       AND asset_id IN (
         SELECT pra.asset_id
         FROM post_revision_attachments pra
         JOIN community_post_states s ON s.post_id=pra.post_id AND s.public_revision=pra.revision
         WHERE pra.post_id=? AND s.status='published' AND s.public_revision IS NOT NULL
       )`,
  ).bind(nowMs, postId);

  // 2. Immediately demote assets bound to this post that are no longer part of any active public revision,
  //    bumping delivery_epoch so stale CDN keys cannot poison future restores.
  const demoteStmt = db.prepare(
    `UPDATE media_assets
     SET state='frozen_private',
         delivery_epoch=delivery_epoch + 1,
         updated_at=max(updated_at, ?)
     WHERE state='frozen_public'
       AND asset_id IN (
         SELECT pra.asset_id FROM post_revision_attachments pra WHERE pra.post_id=?
       )
       AND NOT EXISTS (
         SELECT 1
         FROM community_post_states s
         JOIN post_revision_attachments pra ON pra.post_id=s.post_id AND pra.revision=s.public_revision
         WHERE pra.asset_id=media_assets.asset_id
           AND s.status='published'
           AND s.public_revision IS NOT NULL
       )`,
  ).bind(nowMs, postId);

  // S5 §4.2 dual-state sync: live_photo_assets.motion_state mirrors the still asset's
  // post-driven transitions on the same 1:1 asset_id key. reviewed_replacement revocation
  // rides the same demote predicate: once v2 is approved, a v1 Live Photo absent from the
  // new public revision loses public routability while v2 drafts stay frozen_private.
  const promoteMotionStmt = db.prepare(
    `UPDATE live_photo_assets
     SET motion_state='frozen_public',
         updated_at=max(updated_at, ?)
     WHERE motion_state='frozen_private'
       AND asset_id IN (
         SELECT pra.asset_id
         FROM post_revision_attachments pra
         JOIN community_post_states s ON s.post_id=pra.post_id AND s.public_revision=pra.revision
         WHERE pra.post_id=? AND s.status='published' AND s.public_revision IS NOT NULL
       )`,
  ).bind(nowMs, postId);

  const demoteMotionStmt = db.prepare(
    `UPDATE live_photo_assets
     SET motion_state='frozen_private',
         updated_at=max(updated_at, ?)
     WHERE motion_state='frozen_public'
       AND asset_id IN (
         SELECT pra.asset_id FROM post_revision_attachments pra WHERE pra.post_id=?
       )
       AND NOT EXISTS (
         SELECT 1
         FROM community_post_states s
         JOIN post_revision_attachments pra ON pra.post_id=s.post_id AND pra.revision=s.public_revision
         WHERE pra.asset_id=live_photo_assets.asset_id
           AND s.status='published'
           AND s.public_revision IS NOT NULL
       )`,
  ).bind(nowMs, postId);

  // The worker may have handled an earlier binding-time cleanup before publication.
  // Requeue that same idempotent task after every lifecycle transition so both staging
  // tracks are removed only after the frozen objects and asset state are durable.
  const enqueueStagingCleanupStmt = db.prepare(
    `INSERT INTO media_outbox_events(
       task_id, asset_id, task_type, idempotency_key, payload_json, state,
       attempts, max_attempts, next_run_at, lease_owner, lease_expires_at, last_error,
       created_at, updated_at
     )
     SELECT 'mt_' || lower(hex(randomblob(16))), pending.asset_id, 'media.stage_cleanup',
            'cleanup:' || pending.asset_id, '{}', 'queued',
            0, 5, ?, NULL, NULL, NULL, ?, ?
     FROM (
       SELECT DISTINCT a.asset_id
       FROM media_assets a
       JOIN post_revision_attachments pra ON pra.asset_id=a.asset_id
       WHERE pra.post_id=?
         AND a.state IN ('frozen_private','frozen_public','quarantined','expired','deleted')
     ) pending
     WHERE 1
     ON CONFLICT(idempotency_key) DO UPDATE SET
       state='queued',
       attempts=0,
       next_run_at=excluded.next_run_at,
       lease_owner=NULL,
       lease_expires_at=NULL,
       last_error=NULL,
       updated_at=excluded.updated_at
     WHERE media_outbox_events.state<>'processing'`,
  ).bind(nowMs, nowMs, nowMs, postId);

  return [promoteStmt, demoteStmt, promoteMotionStmt, demoteMotionStmt, enqueueStagingCleanupStmt];
}

export async function loadRevisionMediaAssets(
  db: D1Database | D1DatabaseSession,
  postId: string,
  revision: number,
  mediaBaseUrl?: string,
  apiOrigin?: string,
): Promise<MediaAssetView[]> {
  const rows = await db.prepare(
    `SELECT a.*, pra.alt_text AS snapshot_alt_text
     FROM post_revision_attachments pra
     JOIN media_assets a ON a.asset_id=pra.asset_id
     WHERE pra.post_id=? AND pra.revision=?
     ORDER BY pra.ordinal ASC`,
  ).bind(postId, revision).all<MediaAssetRow & { snapshot_alt_text: string }>();
  const livePhotoByAsset = new Map<string, LivePhotoAssetRow>();
  if (rows.results.length > 0 && await motionSchemaReady(db)) {
    const assetIds = rows.results.map((row) => row.asset_id);
    const lpaRows = await db.prepare(
      `SELECT * FROM live_photo_assets WHERE asset_id IN (${assetIds.map(() => '?').join(',')})`,
    ).bind(...assetIds).all<LivePhotoAssetRow>();
    for (const row of lpaRows.results) livePhotoByAsset.set(row.asset_id, row);
  }
  return rows.results.map((row) => toMediaAssetView(
    row,
    mediaBaseUrl,
    row.snapshot_alt_text,
    livePhotoByAsset.get(row.asset_id) ?? null,
    apiOrigin,
  ));
}

export async function loadRevisionAttachmentIdsBatch(
  db: D1Database | D1DatabaseSession,
  pairs: readonly { postId: string; revision: number }[],
): Promise<Map<string, string[]>> {
  const result = new Map<string, string[]>();
  if (pairs.length === 0) return result;
  if (!await mediaSchemaReady(db)) return result;

  const postIds = [...new Set(pairs.map((p) => p.postId))];
  const placeholders = postIds.map(() => '?').join(',');
  const rows = await db.prepare(
    `SELECT post_id, revision, ordinal, asset_id FROM post_revision_attachments
     WHERE post_id IN (${placeholders})
     ORDER BY post_id ASC, revision ASC, ordinal ASC`,
  ).bind(...postIds).all<{ post_id: string; revision: number; ordinal: number; asset_id: string }>();

  for (const row of rows.results) {
    const key = `${row.post_id}:${row.revision}`;
    let list = result.get(key);
    if (!list) {
      list = [];
      result.set(key, list);
    }
    list.push(row.asset_id);
  }

  // S5 §6.2: external video bindings merge back into the same attachmentIds list by
  // their own zero-based ordinal (motion schema may predate or postdate this read).
  if (await motionSchemaReady(db)) {
    const extvRows = await db.prepare(
      `SELECT post_id, revision, ordinal, ref_id FROM post_revision_external_videos
       WHERE post_id IN (${placeholders})
       ORDER BY post_id ASC, revision ASC, ordinal ASC`,
    ).bind(...postIds).all<{ post_id: string; revision: number; ordinal: number; ref_id: string }>();
    for (const row of extvRows.results) {
      const key = `${row.post_id}:${row.revision}`;
      let list = result.get(key);
      if (!list) {
        list = [];
        result.set(key, list);
      }
      list[row.ordinal] = row.ref_id;
    }
    for (const [key, list] of result) {
      result.set(key, list.filter((id) => id !== undefined));
    }
  }
  return result;
}

export async function loadRevisionExternalVideos(
  db: D1Database | D1DatabaseSession,
  postId: string,
  revision: number,
): Promise<ExternalVideoAttachmentView[]> {
  if (!await motionSchemaReady(db)) return [];
  const rows = await db.prepare(
    `SELECT r.ref_id, r.owner_id, r.provider, r.video_id, r.canonical_url, r.embed_url, r.title, r.created_at
     FROM post_revision_external_videos prev
     JOIN external_video_refs r ON r.ref_id=prev.ref_id
     WHERE prev.post_id=? AND prev.revision=?
     ORDER BY prev.ordinal ASC`,
  ).bind(postId, revision).all<ExternalVideoRefRow>();
  return rows.results.map(toExternalVideoAttachmentView);
}

export async function loadPublicAttachmentsByPostRevisions(
  db: D1Database | D1DatabaseSession,
  targets: readonly { postId: string; revision: number }[],
  mediaBaseUrl?: string,
  schemaCacheKey: D1Database = db as D1Database,
): Promise<Map<string, PublicAttachment[]>> {
  const map = new Map<string, PublicAttachment[]>();
  if (targets.length === 0) return map;
  if (!await mediaSchemaReady(db, schemaCacheKey)) return map;

  const postIds = [...new Set(targets.map((t) => t.postId))];
  const placeholders = postIds.map(() => '?').join(',');
  const targetRevisionByPost = new Map<string, number>();
  for (const target of targets) {
    targetRevisionByPost.set(target.postId, target.revision);
  }

  const hasMotionSchema = await motionSchemaReady(db, schemaCacheKey);

  // S5 §6.2: image and Live Photo rows come from post_revision_attachments; Live Photos
  // additionally require their companion motion_state='frozen_public'. External video
  // bindings come from post_revision_external_videos. All merge ordered by ordinal ASC.
  const rows = await db.prepare(
    hasMotionSchema
      ? `SELECT pra.post_id, pra.revision, pra.ordinal, pra.asset_id, pra.alt_text, a.width, a.height, a.delivery_epoch,
                lpa.motion_state, lpa.duration_ms, lpa.motion_width, lpa.motion_height
         FROM post_revision_attachments pra
         JOIN media_assets a ON a.asset_id=pra.asset_id
         LEFT JOIN live_photo_assets lpa ON lpa.asset_id=pra.asset_id
         WHERE pra.post_id IN (${placeholders})
           AND a.state='frozen_public'
           AND a.width IS NOT NULL
           AND a.height IS NOT NULL
         ORDER BY pra.post_id ASC, pra.revision ASC, pra.ordinal ASC`
      : `SELECT pra.post_id, pra.revision, pra.ordinal, pra.asset_id, pra.alt_text, a.width, a.height, a.delivery_epoch,
                NULL AS motion_state, NULL AS duration_ms, NULL AS motion_width, NULL AS motion_height
         FROM post_revision_attachments pra
         JOIN media_assets a ON a.asset_id=pra.asset_id
         WHERE pra.post_id IN (${placeholders})
           AND a.state='frozen_public'
           AND a.width IS NOT NULL
           AND a.height IS NOT NULL
         ORDER BY pra.post_id ASC, pra.revision ASC, pra.ordinal ASC`,
  ).bind(...postIds).all<{
    post_id: string;
    revision: number;
    ordinal: number;
    asset_id: string;
    alt_text: string;
    width: number;
    height: number;
    delivery_epoch: number;
    motion_state: MediaAssetState | null;
    duration_ms: number | null;
    motion_width: number | null;
    motion_height: number | null;
  }>();

  for (const row of rows.results) {
    if (targetRevisionByPost.get(row.post_id) !== row.revision) continue;
    let list = map.get(row.post_id);
    if (!list) {
      list = [];
      map.set(row.post_id, list);
    }
    if (row.motion_state !== null) {
      // Live Photo: public only when BOTH tracks are frozen_public.
      if (row.motion_state !== 'frozen_public' || row.duration_ms === null
        || row.motion_width === null || row.motion_height === null) {
        continue;
      }
      list[row.ordinal] = {
        id: row.asset_id,
        kind: 'motion',
        posterUrl: buildPublicVariantUrl(row.asset_id, 'card', row.delivery_epoch, mediaBaseUrl),
        playbackUrl: `${normalizeBaseUrl(mediaBaseUrl)}/api/community/media/assets/${row.asset_id}/motion?v=${row.delivery_epoch}`,
        width: row.motion_width,
        height: row.motion_height,
        durationMs: Math.min(row.duration_ms, 3000),
      } as PublicAttachment;
      continue;
    }
    list[row.ordinal] = {
      id: row.asset_id,
      kind: 'image',
      previewUrl: buildPublicVariantUrl(row.asset_id, 'card', row.delivery_epoch, mediaBaseUrl),
      width: row.width,
      height: row.height,
      alt: row.alt_text,
    } as PublicAttachment;
  }

  if (hasMotionSchema) {
    const extvRows = await db.prepare(
      `SELECT prev.post_id, prev.revision, prev.ordinal, r.ref_id, r.provider, r.video_id, r.title
       FROM post_revision_external_videos prev
       JOIN external_video_refs r ON r.ref_id=prev.ref_id
       WHERE prev.post_id IN (${placeholders})
       ORDER BY prev.post_id ASC, prev.revision ASC, prev.ordinal ASC`,
    ).bind(...postIds).all<{
      post_id: string;
      revision: number;
      ordinal: number;
      ref_id: string;
      provider: ExternalVideoProvider;
      video_id: string;
      title: string;
    }>();
    for (const row of extvRows.results) {
      if (targetRevisionByPost.get(row.post_id) !== row.revision) continue;
      let list = map.get(row.post_id);
      if (!list) {
        list = [];
        map.set(row.post_id, list);
      }
      list[row.ordinal] = {
        id: row.ref_id,
        kind: 'external_video',
        provider: row.provider,
        videoId: row.video_id,
        title: row.title,
      } as PublicAttachment;
    }
  }

  for (const [postId, list] of map) {
    map.set(postId, list.filter((item) => item !== undefined));
  }
  return map;
}

export async function listMediaTasks(
  db: D1Database,
  query: AdminMediaTasksQuery,
): Promise<Omit<AdminMediaTasksResponse, 'contractVersion' | 'schemaVersion'>> {
  await requireMediaSchemaReady(db);
  const primary = db.withSession('first-primary');

  const clauses: string[] = [];
  const binds: unknown[] = [];
  if (query.state !== null) {
    clauses.push('state=?');
    binds.push(query.state);
  }
  if (query.taskType !== null) {
    clauses.push('task_type=?');
    binds.push(query.taskType);
  }
  const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const offset = (query.page - 1) * query.pageSize;

  const totalRow = await primary.prepare(`SELECT count(*) AS total FROM media_outbox_events ${whereSql}`)
    .bind(...binds)
    .first<{ total: number }>();

  const taskRows = await primary.prepare(
    `SELECT task_id, asset_id, task_type, state, attempts, max_attempts,
            next_run_at, last_error, created_at, updated_at
     FROM media_outbox_events
     ${whereSql}
     ORDER BY created_at DESC, task_id DESC
     LIMIT ? OFFSET ?`,
  ).bind(...binds, query.pageSize, offset).all<{
    task_id: string;
    asset_id: string;
    task_type: MediaOutboxTaskType;
    state: MediaOutboxState;
    attempts: number;
    max_attempts: number;
    next_run_at: number | null;
    last_error: string | null;
    created_at: number;
    updated_at: number;
  }>();

  const dlqRows = await primary.prepare(
    `SELECT dlq_id, task_id, asset_id, task_type, attempts,
            failure_code, failure_detail, failed_at, replayed_at, replayed_by
     FROM media_dlq_events
     ORDER BY failed_at DESC, dlq_id DESC
     LIMIT 50`,
  ).all<{
    dlq_id: string;
    task_id: string;
    asset_id: string;
    task_type: MediaOutboxTaskType;
    attempts: number;
    failure_code: string;
    failure_detail: string;
    failed_at: number;
    replayed_at: number | null;
    replayed_by: string | null;
  }>();

  const countRows = await primary.prepare(
    `SELECT state, count(*) AS cnt FROM media_outbox_events GROUP BY state`,
  ).all<{ state: MediaOutboxState; cnt: number }>();

  const counts: Record<MediaOutboxState, number> = {
    pending: 0,
    queued: 0,
    processing: 0,
    succeeded: 0,
    failed_retryable: 0,
    dlq: 0,
  };
  for (const row of countRows.results) {
    counts[row.state] = row.cnt;
  }

  const items: MediaOutboxTaskView[] = taskRows.results.map((r) => ({
    taskId: r.task_id,
    assetId: r.asset_id,
    taskType: r.task_type,
    state: r.state,
    attempts: r.attempts,
    maxAttempts: 5,
    nextRunAt: r.next_run_at === null ? null : iso(r.next_run_at),
    lastError: r.last_error,
    createdAt: iso(r.created_at),
    updatedAt: iso(Math.max(r.created_at, r.updated_at)),
  }));

  const dlqItems: MediaDlqItemView[] = dlqRows.results.map((r) => ({
    dlqId: r.dlq_id,
    taskId: r.task_id,
    assetId: r.asset_id,
    taskType: r.task_type,
    attempts: r.attempts,
    failureCode: r.failure_code,
    failureDetail: r.failure_detail,
    failedAt: iso(r.failed_at),
    replayedAt: r.replayed_at === null ? null : iso(Math.max(r.failed_at, r.replayed_at)),
    replayedBy: r.replayed_at === null ? null : r.replayed_by,
  }));

  return {
    items,
    dlqItems,
    total: totalRow?.total ?? 0,
    counts,
  };
}
