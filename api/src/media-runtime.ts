import { MEDIA_IMAGE_CONSTRAINTS } from '@lwcc/contracts/media-v2';
import type { MediaMimeType, MediaOutboxTaskType, MediaVariantName } from '@lwcc/contracts/media-v2';
import { scaleVariantDimensions } from './media-sanitizer.ts';
import { parseByteRangeHeader } from './media-shared.ts';
import type { AppDependencies, MediaStoragePort } from './ports.ts';

export interface MediaQueueMessage {
  taskId: string;
}

export interface StoredVariantMeta {
  name: MediaVariantName;
  key: string;
  width: number;
  height: number;
  bytes: number;
}

export interface MediaOutboxRow {
  task_id: string;
  asset_id: string;
  task_type: MediaOutboxTaskType;
  idempotency_key: string;
  payload_json: string;
  state: 'pending' | 'queued' | 'processing' | 'succeeded' | 'failed_retryable' | 'dlq';
  attempts: number;
  max_attempts: number;
  next_run_at: number | null;
  lease_owner: string | null;
  lease_expires_at: number | null;
  last_error: string | null;
  created_at: number;
  updated_at: number;
}

export interface EnqueueOutboxTaskInput {
  assetId: string;
  taskType: MediaOutboxTaskType;
  idempotencyKey: string;
  payload?: Record<string, unknown>;
}

export interface MediaRuntime {
  enqueueTask(input: EnqueueOutboxTaskInput): Promise<{ taskId: string; created: boolean }>;
  consumeTask(taskId: string): Promise<{ status: 'succeeded' | 'failed_retryable' | 'dlq' | 'skipped'; attempts: number; error?: string }>;
  drainDueTasks(options?: { ignoreBackoff?: boolean; limit?: number }): Promise<{
    processed: number;
    succeeded: number;
    failedRetryable: number;
    dlq: number;
  }>;
  reconcile(options: {
    scopeId: string;
    actorId: string;
    reason: string;
    dryRun: boolean;
    operationId: string;
    stepUpStatement?: D1PreparedStatement;
  }): Promise<{
    expiredStagesCleaned: number;
    staleLeasesReleased: number;
    missingVariantsEnqueued: number;
    reconciledAt: string;
  }>;
}

const DEFAULT_LEASE_MS = 30_000;
const r2BucketsByStorage = new WeakMap<MediaStoragePort, R2Bucket>();

export type BoundedMediaObjectRead =
  | { kind: 'not_found' }
  | { kind: 'too_large' }
  | { kind: 'ok'; body: Uint8Array; contentType: string };

async function readExactR2Body(body: ReadableStream<Uint8Array>, size: number): Promise<Uint8Array> {
  const bytes = new Uint8Array(size);
  const reader = body.getReader();
  let offset = 0;
  try {
    while (offset < size) {
      const { done, value } = await reader.read();
      if (done) throw new Error('R2 body is shorter than its announced size');
      if (!(value instanceof Uint8Array)) throw new Error('R2 body yielded a non-byte chunk');
      if (offset + value.byteLength > size) {
        await reader.cancel().catch(() => undefined);
        throw new Error('R2 body exceeds its announced size');
      }
      bytes.set(value, offset);
      offset += value.byteLength;
    }
    const trailing = await reader.read();
    if (!trailing.done) {
      await reader.cancel().catch(() => undefined);
      throw new Error('R2 body exceeds its announced size');
    }
    return bytes;
  } finally {
    reader.releaseLock();
  }
}

export async function readMediaObjectBytes(
  storage: MediaStoragePort,
  key: string,
  maxBytes: number,
): Promise<BoundedMediaObjectRead> {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) {
    throw new Error('Invalid media object byte limit');
  }
  const bucket = r2BucketsByStorage.get(storage);
  if (bucket) {
    const obj = await bucket.get(key);
    if (!obj) return { kind: 'not_found' };
    if (obj.size > maxBytes) {
      await obj.body.cancel().catch(() => undefined);
      return { kind: 'too_large' };
    }
    return {
      kind: 'ok',
      body: await readExactR2Body(obj.body, obj.size),
      contentType: obj.httpMetadata?.contentType ?? 'application/octet-stream',
    };
  }

  const obj = await storage.getObject(key);
  if (!obj) return { kind: 'not_found' };
  if (obj.body.byteLength > maxBytes) return { kind: 'too_large' };
  return { kind: 'ok', body: obj.body, contentType: obj.contentType };
}

export type MediaStreamResult =
  | { kind: 'not_found' }
  | { kind: 'range_not_satisfiable'; total: number; etag?: string }
  | {
    kind: 'ok';
    status: 200 | 206;
    body: ReadableStream<Uint8Array> | Uint8Array;
    contentType: string;
    total: number;
    start: number;
    end: number;
    etag?: string;
  };

export async function streamMediaObject(
  storage: MediaStoragePort,
  key: string,
  rangeHeader: string | null,
): Promise<MediaStreamResult> {
  const bucket = r2BucketsByStorage.get(storage);
  if (bucket) {
    if (rangeHeader !== null && rangeHeader.trim().toLowerCase().startsWith('bytes=')) {
      const head = await bucket.head(key);
      if (!head) return { kind: 'not_found' };
      const parsed = parseByteRangeHeader(rangeHeader, head.size);
      if (parsed.kind === 'unsatisfiable') {
        return { kind: 'range_not_satisfiable', total: head.size, etag: head.httpEtag };
      }
      if (parsed.kind === 'range') {
        const length = parsed.end - parsed.start + 1;
        const obj = await bucket.get(key, { range: { offset: parsed.start, length } });
        if (!obj) return { kind: 'not_found' };
        return {
          kind: 'ok',
          status: 206,
          body: obj.body,
          contentType: obj.httpMetadata?.contentType ?? 'application/octet-stream',
          total: obj.size,
          start: parsed.start,
          end: parsed.end,
          etag: obj.httpEtag,
        };
      }
    }
    const obj = await bucket.get(key);
    if (!obj) return { kind: 'not_found' };
    return {
      kind: 'ok',
      status: 200,
      body: obj.body,
      contentType: obj.httpMetadata?.contentType ?? 'application/octet-stream',
      total: obj.size,
      start: 0,
      end: Math.max(0, obj.size - 1),
      etag: obj.httpEtag,
    };
  }

  const obj = await storage.getObject(key);
  if (!obj) return { kind: 'not_found' };
  const parsed = parseByteRangeHeader(rangeHeader, obj.body.byteLength);
  if (parsed.kind === 'unsatisfiable') {
    return { kind: 'range_not_satisfiable', total: obj.body.byteLength };
  }
  if (parsed.kind === 'range') {
    return {
      kind: 'ok',
      status: 206,
      body: obj.body.subarray(parsed.start, parsed.end + 1),
      contentType: obj.contentType,
      total: obj.body.byteLength,
      start: parsed.start,
      end: parsed.end,
    };
  }
  return {
    kind: 'ok',
    status: 200,
    body: obj.body,
    contentType: obj.contentType,
    total: obj.body.byteLength,
    start: 0,
    end: Math.max(0, obj.body.byteLength - 1),
  };
}

export async function copyMediaObject(
  storage: MediaStoragePort,
  sourceKey: string,
  targetKey: string,
  contentType?: string,
): Promise<boolean> {
  const bucket = r2BucketsByStorage.get(storage);
  if (bucket) {
    const obj = await bucket.get(sourceKey);
    if (!obj) return false;
    const resolvedType = contentType ?? obj.httpMetadata?.contentType ?? 'application/octet-stream';
    if (typeof FixedLengthStream === 'function') {
      const stream = new FixedLengthStream(obj.size);
      const piped = obj.body.pipeTo(stream.writable);
      await Promise.all([
        bucket.put(targetKey, stream.readable, { httpMetadata: { contentType: resolvedType } }),
        piped,
      ]);
      return true;
    }
    await obj.body.cancel().catch(() => undefined);
    throw new Error('FixedLengthStream is required for native R2 copies');
  }
  const obj = await storage.getObject(sourceKey);
  if (!obj) return false;
  await storage.putObject(targetKey, obj.body, contentType ?? obj.contentType);
  return true;
}

export function createR2MediaStorage(bucket: R2Bucket): MediaStoragePort {
  const storage: MediaStoragePort = {
    async putObject(key, body, contentType) {
      await bucket.put(key, body, { httpMetadata: { contentType } });
    },
    async getObject(key) {
      const result = await readMediaObjectBytes(storage, key, MEDIA_IMAGE_CONSTRAINTS.maxInputBytes);
      if (result.kind === 'not_found') return null;
      if (result.kind === 'too_large') throw new Error('Media object exceeds the frozen input limit');
      return { body: result.body, contentType: result.contentType };
    },
    async deleteObject(key) {
      await bucket.delete(key);
    },
    async headObject(key) {
      const head = await bucket.head(key);
      if (!head) return null;
      return { bytes: head.size, contentType: head.httpMetadata?.contentType };
    },
  };
  r2BucketsByStorage.set(storage, bucket);
  return storage;
}

export function createMemoryMediaStorage(): MediaStoragePort {
  const objects = new Map<string, { body: Uint8Array; contentType: string }>();
  return {
    async putObject(key, body, contentType) {
      const copy = new Uint8Array(body.byteLength);
      copy.set(body);
      objects.set(key, { body: copy, contentType });
    },
    async getObject(key) {
      const found = objects.get(key);
      if (!found) return null;
      const copy = new Uint8Array(found.body.byteLength);
      copy.set(found.body);
      return { body: copy, contentType: found.contentType };
    },
    async deleteObject(key) {
      objects.delete(key);
    },
    async headObject(key) {
      const found = objects.get(key);
      if (!found) return null;
      return { bytes: found.body.byteLength, contentType: found.contentType };
    },
  };
}

export function variantObjectKey(assetId: string, name: MediaVariantName): string {
  return `variants/${assetId}/${name}`;
}

export function stagingRawKey(assetId: string): string {
  return `staging/${assetId}/raw`;
}

export function stagingSanitizedKey(assetId: string): string {
  return `staging/${assetId}/sanitized`;
}

export function frozenMasterKey(assetId: string): string {
  return `frozen/${assetId}/master`;
}

// S5 Live Photo companion motion track keys (contract §4.1: dedicated sibling keys
// under the same ${assetId}, no ${postId} prefix is invented).
export function stagingMotionRawKey(assetId: string): string {
  return `staging/${assetId}/motion-raw`;
}

export function stagingMotionSanitizedKey(assetId: string): string {
  return `staging/${assetId}/motion-sanitized`;
}

export function frozenMotionKey(assetId: string): string {
  return `frozen/${assetId}/motion`;
}

function backoffDelayMs(attempt: number): number {
  return 1000 * (2 ** Math.max(0, attempt - 1));
}

function safeId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, '')}`;
}

export function createMediaRuntime(options: {
  db: D1Database;
  storage: MediaStoragePort;
  now?: () => number;
  queue?: { send(message: unknown): Promise<unknown> };
  failInjector?: AppDependencies['mediaFailInjector'];
}): MediaRuntime {
  const primary = () => options.db.withSession('first-primary');
  const now = () => options.now?.() ?? Date.now();
  const leaseOwner = `worker_${crypto.randomUUID().slice(0, 8)}`;

  async function enqueueTask(input: EnqueueOutboxTaskInput): Promise<{ taskId: string; created: boolean }> {
    const t = now();
    const candidateId = safeId('mt');
    const payloadJson = JSON.stringify(input.payload ?? {});
    const res = await primary().prepare(
      `INSERT INTO media_outbox_events(
         task_id, asset_id, task_type, idempotency_key, payload_json, state,
         attempts, max_attempts, next_run_at, lease_owner, lease_expires_at, last_error,
         created_at, updated_at
       ) VALUES(?,?,?,?,?,'queued',0,5,?,NULL,NULL,NULL,?,?)
       ON CONFLICT(idempotency_key) DO NOTHING`,
    ).bind(candidateId, input.assetId, input.taskType, input.idempotencyKey, payloadJson, t, t, t).run();

    const row = await primary().prepare('SELECT task_id FROM media_outbox_events WHERE idempotency_key=?')
      .bind(input.idempotencyKey)
      .first<{ task_id: string }>();
    const taskId = row?.task_id ?? candidateId;
    const created = (res.meta?.changes ?? 0) === 1;
    if (created && options.queue) {
      await options.queue.send({ taskId });
    }
    return { taskId, created };
  }

  async function deriveVariantsForAsset(assetId: string): Promise<string | null> {
    const asset = await primary().prepare(
      `SELECT asset_id, state, sniffed_mime, width, height, staging_key, frozen_master_key, variants_json
       FROM media_assets WHERE asset_id=?`,
    ).bind(assetId).first<{
      asset_id: string;
      state: string;
      sniffed_mime: MediaMimeType | null;
      width: number | null;
      height: number | null;
      staging_key: string | null;
      frozen_master_key: string | null;
      variants_json: string;
    }>();
    if (!asset) throw new Error('asset_not_found');
    if (['quarantined', 'expired', 'deleted'].includes(asset.state)) {
      return null;
    }
    if (!asset.sniffed_mime || !asset.width || !asset.height) {
      throw new Error('asset_not_verified');
    }

    const sourceKey = asset.frozen_master_key ?? stagingSanitizedKey(asset.asset_id);

    // Idempotent shortcut if all variants already point to the authoritative canonical
    // object (or valid legacy per-variant objects) and exist in storage.
    try {
      const parsed = JSON.parse(asset.variants_json) as StoredVariantMeta[];
      if (Array.isArray(parsed) && parsed.length === MEDIA_IMAGE_CONSTRAINTS.variants.length) {
        const needsMasterRepoint = asset.frozen_master_key !== null
          && parsed.some((item) => item?.key === stagingSanitizedKey(asset.asset_id));
        if (!needsMasterRepoint) {
          let allPresent = true;
          for (const item of parsed) {
            const head = options.storage.headObject
              ? await options.storage.headObject(item.key)
              : await options.storage.getObject(item.key);
            if (!head) {
              allPresent = false;
              break;
            }
          }
          if (allPresent) return null;
        }
      }
    } catch {
      // Re-derive cleanly if variants_json was malformed.
    }

    const head = options.storage.headObject
      ? await options.storage.headObject(sourceKey)
      : await options.storage.getObject(sourceKey);
    if (!head) {
      throw new Error(`source_object_missing:${sourceKey}`);
    }
    const sourceBytes = 'bytes' in head ? head.bytes : head.body.byteLength;

    // Record logical variant dimensions aliased to the single canonical object rather than
    // writing three redundant copies of identical master bytes into R2.
    const variants: StoredVariantMeta[] = [];
    for (const variantName of MEDIA_IMAGE_CONSTRAINTS.variants) {
      const scaled = scaleVariantDimensions(asset.width, asset.height, variantName);
      variants.push({
        name: variantName,
        key: sourceKey,
        width: scaled.width,
        height: scaled.height,
        bytes: sourceBytes,
      });
    }
    return JSON.stringify(variants);
  }

  async function objectExists(key: string): Promise<boolean> {
    if (options.storage.headObject) {
      return (await options.storage.headObject(key)) !== null;
    }
    return (await options.storage.getObject(key)) !== null;
  }

  async function cleanupStagingForAsset(assetId: string): Promise<{
    clearStagingKey: boolean;
    clearMotionStagingKey: boolean;
    normalizeVariantsJson: boolean;
  }> {
    const asset = await primary().prepare(
      'SELECT state, frozen_master_key FROM media_assets WHERE asset_id=?',
    ).bind(assetId).first<{ state: string; frozen_master_key: string | null }>();
    if (!asset) {
      return { clearStagingKey: false, clearMotionStagingKey: false, normalizeVariantsJson: false };
    }

    await options.storage.deleteObject(stagingRawKey(assetId));
    let hasMotionTable = false;
    try {
      const motionTableRow = await primary().prepare(
        "SELECT count(*) AS ok FROM sqlite_master WHERE type='table' AND name='live_photo_assets'",
      ).first<{ ok: number }>();
      hasMotionTable = (motionTableRow?.ok ?? 0) === 1;
    } catch {
      hasMotionTable = false;
    }

    const lpa = hasMotionTable
      ? await primary().prepare(
        'SELECT motion_state, motion_frozen_key FROM live_photo_assets WHERE asset_id=?',
      ).bind(assetId).first<{ motion_state: string; motion_frozen_key: string | null }>()
      : null;

    if (lpa) {
      await options.storage.deleteObject(stagingMotionRawKey(assetId));
    }

    const terminalStates = ['frozen_private', 'frozen_public', 'quarantined', 'expired', 'deleted'];
    const frozenStates = ['frozen_private', 'frozen_public'];
    let clearStagingKey = false;
    let normalizeVariantsJson = false;
    if (terminalStates.includes(asset.state)) {
      const masterKey = asset.frozen_master_key ?? frozenMasterKey(assetId);
      const safeToDeleteSanitized = !frozenStates.includes(asset.state) || await objectExists(masterKey);
      if (safeToDeleteSanitized) {
        normalizeVariantsJson = frozenStates.includes(asset.state);
        await options.storage.deleteObject(stagingSanitizedKey(assetId));
        clearStagingKey = true;
      }
    }

    let clearMotionStagingKey = false;
    if (lpa && terminalStates.includes(lpa.motion_state)) {
      const motionFrozen = lpa.motion_frozen_key ?? frozenMotionKey(assetId);
      const safeToDeleteMotionSanitized = !frozenStates.includes(lpa.motion_state) || await objectExists(motionFrozen);
      if (safeToDeleteMotionSanitized) {
        await options.storage.deleteObject(stagingMotionSanitizedKey(assetId));
        clearMotionStagingKey = true;
      }
    }

    return { clearStagingKey, clearMotionStagingKey, normalizeVariantsJson };
  }

  async function consumeTask(taskId: string): Promise<{
    status: 'succeeded' | 'failed_retryable' | 'dlq' | 'skipped';
    attempts: number;
    error?: string;
  }> {
    const existing = await primary().prepare('SELECT * FROM media_outbox_events WHERE task_id=?')
      .bind(taskId)
      .first<MediaOutboxRow>();
    if (!existing || existing.state === 'succeeded' || existing.state === 'dlq') {
      return { status: 'skipped', attempts: existing?.attempts ?? 0 };
    }

    const claimAt = Math.max(now(), existing.updated_at);
    const claim = await primary().prepare(
      `UPDATE media_outbox_events
       SET state='processing', lease_owner=?, lease_expires_at=?, updated_at=?
       WHERE task_id=?
         AND state IN ('pending','queued','failed_retryable')
         AND (lease_expires_at IS NULL OR lease_expires_at<=?)`,
    ).bind(leaseOwner, claimAt + DEFAULT_LEASE_MS, claimAt, taskId, claimAt).run();
    if ((claim.meta?.changes ?? 0) !== 1) {
      return { status: 'skipped', attempts: existing.attempts };
    }

    const attemptNumber = Math.min(MEDIA_IMAGE_CONSTRAINTS.maxOutboxAttempts, existing.attempts + 1);

    try {
      if (options.failInjector) {
        await options.failInjector({
          taskId: existing.task_id,
          assetId: existing.asset_id,
          taskType: existing.task_type,
          attempt: attemptNumber,
        });
      }

      let derivedVariantsJson: string | null = null;
      let normalizeCurrentVariantsJson = false;
      let clearStagingKey = false;
      let clearMotionStagingKey = false;
      if (existing.task_type === 'media.derive_variants') {
        derivedVariantsJson = await deriveVariantsForAsset(existing.asset_id);
      } else if (existing.task_type === 'media.stage_cleanup') {
        const cleaned = await cleanupStagingForAsset(existing.asset_id);
        clearStagingKey = cleaned.clearStagingKey;
        clearMotionStagingKey = cleaned.clearMotionStagingKey;
        normalizeCurrentVariantsJson = cleaned.normalizeVariantsJson;
      } else if (existing.task_type === 'media.gc_reconcile') {
        const cleaned = await cleanupStagingForAsset(existing.asset_id);
        clearStagingKey = cleaned.clearStagingKey;
        clearMotionStagingKey = cleaned.clearMotionStagingKey;
        derivedVariantsJson = await deriveVariantsForAsset(existing.asset_id);
        normalizeCurrentVariantsJson = cleaned.normalizeVariantsJson;
      }

      const finishAt = Math.max(now(), claimAt);
      const stmts: D1PreparedStatement[] = [];
      if (derivedVariantsJson !== null) {
        // Normalize the candidate against the current row so publication can win cleanup races.
        const stagingKey = stagingSanitizedKey(existing.asset_id);
        stmts.push(
          options.db.prepare(
            `UPDATE media_assets
             SET variants_json=CASE
                   WHEN frozen_master_key IS NOT NULL AND instr(?, ?) > 0
                   THEN replace(?, ?, frozen_master_key)
                   ELSE ?
                 END,
                 updated_at=max(updated_at, ?)
             WHERE asset_id=?`,
          ).bind(
            derivedVariantsJson,
            stagingKey,
            derivedVariantsJson,
            stagingKey,
            derivedVariantsJson,
            finishAt,
            existing.asset_id,
          ),
        );
      } else if (normalizeCurrentVariantsJson) {
        // Cleanup has no candidate JSON; repair the current row rather than its earlier snapshot.
        const stagingKey = stagingSanitizedKey(existing.asset_id);
        stmts.push(
          options.db.prepare(
            `UPDATE media_assets
             SET variants_json=replace(variants_json, ?, frozen_master_key),
                 updated_at=max(updated_at, ?)
             WHERE asset_id=? AND frozen_master_key IS NOT NULL
               AND json_type(variants_json)='array'
               AND instr(variants_json, ?) > 0`,
          ).bind(stagingKey, finishAt, existing.asset_id, stagingKey),
        );
      }
      if (clearStagingKey) {
        stmts.push(
          options.db.prepare(
            `UPDATE media_assets
             SET staging_key=NULL, updated_at=max(updated_at, ?)
             WHERE asset_id=?`,
          ).bind(finishAt, existing.asset_id),
        );
      }
      if (clearMotionStagingKey) {
        stmts.push(
          options.db.prepare(
            `UPDATE live_photo_assets
             SET motion_staging_key=NULL, updated_at=max(updated_at, ?)
             WHERE asset_id=?`,
          ).bind(finishAt, existing.asset_id),
        );
      }
      stmts.push(
        options.db.prepare(
          `UPDATE media_outbox_events
           SET state='succeeded', attempts=?, next_run_at=NULL,
               lease_owner=NULL, lease_expires_at=NULL, last_error=NULL,
               updated_at=max(updated_at, ?)
           WHERE task_id=? AND state='processing'`,
        ).bind(attemptNumber, finishAt, existing.task_id),
      );
      await primary().batch(stmts);
      return { status: 'succeeded', attempts: attemptNumber };
    } catch (error) {
      const failAt = Math.max(now(), claimAt);
      const detail = error instanceof Error ? error.message : String(error);
      const code = /^[A-Za-z0-9_:-]{1,128}$/.test(detail.split(':')[0] ?? '')
        ? (detail.split(':')[0] ?? 'task_execution_failed')
        : 'task_execution_failed';

      if (attemptNumber >= existing.max_attempts) {
        const dlqId = safeId('dlq');
        await primary().batch([
          options.db.prepare(
            `UPDATE media_outbox_events
             SET state='dlq', attempts=?, next_run_at=NULL,
                 lease_owner=NULL, lease_expires_at=NULL, last_error=?,
                 updated_at=max(updated_at, ?)
             WHERE task_id=? AND state='processing'`,
          ).bind(attemptNumber, detail.slice(0, 1000), failAt, existing.task_id),
          options.db.prepare(
            `INSERT INTO media_dlq_events(
               dlq_id, task_id, asset_id, task_type, attempts,
               failure_code, failure_detail, failed_at, replayed_at, replayed_by
             ) VALUES(?,?,?,?,?,?,?,?,NULL,NULL)`,
          ).bind(
            dlqId,
            existing.task_id,
            existing.asset_id,
            existing.task_type,
            attemptNumber,
            code.slice(0, 128),
            detail.slice(0, 1000),
            failAt,
          ),
        ]);
        return { status: 'dlq', attempts: attemptNumber, error: detail };
      }

      const nextRunAt = failAt + backoffDelayMs(attemptNumber);
      await primary().prepare(
        `UPDATE media_outbox_events
         SET state='failed_retryable', attempts=?, next_run_at=?,
             lease_owner=NULL, lease_expires_at=NULL, last_error=?,
             updated_at=max(updated_at, ?)
         WHERE task_id=? AND state='processing'`,
      ).bind(attemptNumber, nextRunAt, detail.slice(0, 1000), failAt, existing.task_id).run();
      return { status: 'failed_retryable', attempts: attemptNumber, error: detail };
    }
  }

  async function drainDueTasks(drainOptions: { ignoreBackoff?: boolean; limit?: number } = {}) {
    const t = now();
    const limit = Math.max(1, Math.min(100, drainOptions.limit ?? 20));
    const whereDue = drainOptions.ignoreBackoff ? '' : 'AND (next_run_at IS NULL OR next_run_at<=?)';
    const bindings: unknown[] = drainOptions.ignoreBackoff ? [limit] : [t, limit];
    const rows = await primary().prepare(
      `SELECT task_id FROM media_outbox_events
       WHERE state IN ('pending','queued','failed_retryable')
       ${whereDue}
       ORDER BY created_at ASC, task_id ASC
       LIMIT ?`,
    ).bind(...bindings).all<{ task_id: string }>();

    let processed = 0;
    let succeeded = 0;
    let failedRetryable = 0;
    let dlq = 0;
    for (const row of rows.results) {
      const result = await consumeTask(row.task_id);
      if (result.status === 'skipped') continue;
      processed++;
      if (result.status === 'succeeded') succeeded++;
      else if (result.status === 'failed_retryable') failedRetryable++;
      else if (result.status === 'dlq') dlq++;
    }
    return { processed, succeeded, failedRetryable, dlq };
  }

  async function reconcile(reconcileOptions: {
    scopeId: string;
    actorId: string;
    reason: string;
    dryRun: boolean;
    operationId: string;
    stepUpStatement?: D1PreparedStatement;
  }) {
    const t = now();
    const isAll = reconcileOptions.scopeId === 'all' || reconcileOptions.scopeId === 'global';
    const scopeBind = isAll ? [] : [reconcileOptions.scopeId, reconcileOptions.scopeId];
    const assetScopeFilter = isAll
      ? ''
      : `AND (asset_id=? OR asset_id IN (SELECT asset_id FROM media_outbox_events WHERE task_id=?))`;
    const taskScopeFilter = isAll
      ? ''
      : `AND (task_id=? OR asset_id=?)`;

    const expiredAssets = await primary().prepare(
      `SELECT asset_id FROM media_assets
       WHERE state IN ('staged_upload','verifying') AND upload_expires_at<=?
       ${assetScopeFilter}`,
    ).bind(t, ...scopeBind).all<{ asset_id: string }>();

    const staleTasks = await primary().prepare(
      `SELECT task_id FROM media_outbox_events
       WHERE state='processing' AND lease_expires_at IS NOT NULL AND lease_expires_at<=?
       ${taskScopeFilter}`,
    ).bind(t, ...scopeBind).all<{ task_id: string }>();

    const missingVariantAssets = await primary().prepare(
      `SELECT a.asset_id, a.sha256_hex FROM media_assets a
       WHERE a.state IN ('verified_private','frozen_private','frozen_public')
         AND (a.variants_json='[]' OR json_array_length(a.variants_json)<3)
         AND NOT EXISTS (
           SELECT 1 FROM media_outbox_events o
           WHERE o.asset_id=a.asset_id AND o.task_type='media.derive_variants'
             AND o.state IN ('pending','queued','processing','failed_retryable')
         )
         ${isAll ? '' : `AND (a.asset_id=? OR a.asset_id IN (SELECT asset_id FROM media_outbox_events WHERE task_id=?))`}`,
    ).bind(...scopeBind).all<{ asset_id: string; sha256_hex: string | null }>();

    const stmts: D1PreparedStatement[] = [];
    if (reconcileOptions.stepUpStatement) {
      stmts.push(reconcileOptions.stepUpStatement);
    }

    if (!reconcileOptions.dryRun) {
      for (const asset of expiredAssets.results) {
        await options.storage.deleteObject(stagingRawKey(asset.asset_id));
        await options.storage.deleteObject(stagingSanitizedKey(asset.asset_id));
        stmts.push(
          options.db.prepare(
            `UPDATE media_assets
             SET state='expired', staging_key=NULL, updated_at=max(updated_at, ?)
             WHERE asset_id=? AND state IN ('staged_upload','verifying')`,
          ).bind(t, asset.asset_id),
        );
      }

      for (const task of staleTasks.results) {
        stmts.push(
          options.db.prepare(
            `UPDATE media_outbox_events
             SET state='failed_retryable', lease_owner=NULL, lease_expires_at=NULL,
                 next_run_at=?, last_error=coalesce(last_error,'lease_expired_reconciled'),
                 updated_at=max(updated_at, ?)
             WHERE task_id=? AND state='processing'`,
          ).bind(t, t, task.task_id),
        );
      }

      for (const asset of missingVariantAssets.results) {
        const taskId = safeId('mt');
        const idempotencyKey = `reconcile_derive:${asset.asset_id}:${reconcileOptions.operationId}`;
        stmts.push(
          options.db.prepare(
            `INSERT INTO media_outbox_events(
               task_id, asset_id, task_type, idempotency_key, payload_json, state,
               attempts, max_attempts, next_run_at, lease_owner, lease_expires_at, last_error,
               created_at, updated_at
             ) VALUES(?,?,'media.derive_variants',?,'{}','queued',0,5,?,NULL,NULL,NULL,?,?)
             ON CONFLICT(idempotency_key) DO NOTHING`,
          ).bind(taskId, asset.asset_id, idempotencyKey, t, t, t),
        );
      }
    }

    const auditId = safeId('aud');
    stmts.push(
      options.db.prepare(
        `INSERT INTO admin_audit_logs(
           audit_id, actor_id, actor_role, action, target_kind, target_id,
           reason, metadata_json, created_at
         ) VALUES(?,?,'admin','media:reconcile',?,?,?,?,?)`,
      ).bind(
        auditId,
        reconcileOptions.actorId,
        isAll ? 'system' : 'media_task',
        reconcileOptions.scopeId,
        reconcileOptions.reason,
        JSON.stringify({
          dryRun: reconcileOptions.dryRun,
          expiredStagesCleaned: expiredAssets.results.length,
          staleLeasesReleased: staleTasks.results.length,
          missingVariantsEnqueued: missingVariantAssets.results.length,
        }),
        t,
      ),
    );

    await primary().batch(stmts);

    return {
      expiredStagesCleaned: expiredAssets.results.length,
      staleLeasesReleased: staleTasks.results.length,
      missingVariantsEnqueued: missingVariantAssets.results.length,
      reconciledAt: new Date(t).toISOString(),
    };
  }

  return {
    enqueueTask,
    consumeTask,
    drainDueTasks,
    reconcile,
  };
}
