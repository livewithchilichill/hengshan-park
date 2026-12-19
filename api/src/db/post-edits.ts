import { COMMUNITY_CONTRACT_VERSION, parseModerationItem } from '@lwcc/contracts/v2';
import type {
  ModerationItem,
  ModerationQuery,
} from '@lwcc/contracts/v2';
import {
  POST_EDIT_SCHEMA_VERSION,
  parseOwnPostRevisionView,
  parsePostEditModerationItem,
  parsePostEditModerationOperationStatus,
  parsePostEditModerationPage,
  parsePostEditModerationReceipt,
  parsePostEditOwnPage,
  parsePostRevisionWriteReceipt,
} from '@lwcc/contracts/posts-edit-v2';
import type {
  CurrentPostRevision,
  OwnPostRevisionView,
  PostEditModerationItem,
  PostEditModerationOperationStatus,
  PostEditModerationExpectation,
  PostEditModerationPage,
  PostEditModerationReceipt,
  PostEditOwnPage,
  PostEditReviewItem,
  PostRevisionWriteReceipt,
  SavePostRevisionCommand,
} from '@lwcc/contracts/posts-edit-v2';
import {
  canonicalStepUpCommand,
  parseStepUpChallengeInput,
} from '@lwcc/contracts/admin-step-up-v2';
import type { StepUpChallengeInput } from '@lwcc/contracts/admin-step-up-v2';
import type { ModerationOperationLookup } from '@lwcc/contracts/moderation-operation-v2';
import { fail, unavailable } from '@lwcc/edge-core/errors';
import { siteStepUpConsumptionStatement } from '../step-up-consume.ts';
import { readStepUpExecution } from '@lwcc/identity-protocol/step-up-execution';
import type { StepUpExecutionAuthorization } from '@lwcc/identity-protocol/step-up-execution';
import { stepUpDigest } from '@lwcc/identity-protocol/step-up-command';
import type { ContentSafetyPort, MediaStoragePort, OwnPostQuery, Principal } from '../ports.ts';
import { attachmentNeedsContentReview, contentSafetyHold, screenPostText } from '../content-safety.ts';
import type { PublicReadReadiness } from './repository.ts';
import {
  buildBindRevisionAttachmentStatements,
  buildPostAttachmentLifecycleStatements,
  isExternalVideoId,
  loadOwnedAssetsForBinding,
  loadRevisionAttachmentIdsBatch,
  mediaSchemaReady,
  prepareFrozenMasterObjects,
  prepareFrozenMotionObjects,
} from './media.ts';
import { readSiteAuthorization } from './site-authorization.ts';
import { FEED_CURSOR_TTL_MS, validCursorSecret } from './cursor.ts';
import { OwnPostCursor } from './own-post-cursor.ts';
import type { CommunityActor } from './community-v2.ts';
import { postEditCommandHash } from './post-edit-command-hash.ts';
import {
  findPostEditLedgerKey,
  postEditAdminKeyExists,
  postEditBatchKeyExists,
} from './post-edit-ledger.ts';
import {
  POST_EDIT_AUTHOR_INDICES,
  POST_EDIT_MODERATION_INDICES,
  postEditGuardsFor,
  postEditSchemaIntegrity,
} from './post-edit-integrity.ts';

type Row = Record<string, unknown>;
export type PostEditModerationActor = Pick<
  Principal,
  'userId' | 'sessionPublicId' | 'iamRevision' | 'role'
> & { authzRevision: number };
export type PostEditModerationIntent = Extract<
  StepUpChallengeInput,
  {
    action:
      | 'posts:approve'
      | 'posts:reject'
      | 'posts:flag'
      | 'posts:hide'
      | 'posts:restore';
  }
>;

export interface PostEditWriteResult {
  previous: OwnPostRevisionView;
  receipt: PostRevisionWriteReceipt;
}
export interface PostEditModerationReplay {
  previous: PostEditModerationItem;
  receipt: PostEditModerationReceipt;
}

export interface PostEditsRepository {
  readiness(kind: 'author' | 'moderation'): Promise<PublicReadReadiness>;
  revision(
    actor: CommunityActor,
    postId: string,
  ): Promise<OwnPostRevisionView | null>;
  ownPage(actor: CommunityActor, query: OwnPostQuery): Promise<PostEditOwnPage>;
  save(
    actor: CommunityActor,
    postId: string,
    command: SavePostRevisionCommand,
    key: string,
    contentSafety?: ContentSafetyPort,
  ): Promise<PostEditWriteResult>;
  postSchema(postId: string): Promise<'initial' | 'revision' | null>;
  hasLegacyBatchConflict(
    actorId: string,
    key: string,
    postIds: readonly string[],
  ): Promise<boolean>;
  moderationList(
    actor: PostEditModerationActor,
    query: ModerationQuery,
    scope: readonly string[] | null,
  ): Promise<PostEditModerationPage>;
  moderationItem(
    actor: PostEditModerationActor,
    postId: string,
    scope: readonly string[] | null,
  ): Promise<PostEditReviewItem | null>;
  replayModeration(
    actor: PostEditModerationActor,
    intent: PostEditModerationIntent,
    key: string,
  ): Promise<PostEditModerationReplay | null>;
  executeModeration(
    actor: PostEditModerationActor,
    intent: PostEditModerationIntent,
    key: string,
    proof: StepUpExecutionAuthorization,
  ): Promise<PostEditModerationReceipt>;
  moderationOperation(
    actor: PostEditModerationActor,
    lookup: ModerationOperationLookup,
    locator: { key: string } | { operationId: string },
  ): Promise<PostEditModerationOperationStatus | null>;
  hasAdminKey(actorId: string, key: string): Promise<boolean>;
  hasAdminOperationId(actorId: string, operationId: string): Promise<boolean>;
}

const iso = (value: unknown): string | null => {
  if (value === null) return null;
  if (!Number.isSafeInteger(value) || Number(value) < 0) {
    return unavailable('database_unavailable');
  }
  return new Date(Number(value)).toISOString();
};

function requiredIso(value: unknown): string {
  const result = iso(value);
  if (result === null) unavailable('database_unavailable');
  return result;
}

function policy(row: Row, prefix = '') {
  const mode = row[`${prefix}mode`];
  if (mode === null || mode === undefined) return null;
  return {
    mode,
    source: row[`${prefix}source`],
    performancePolicyRevision: row[`${prefix}performance_policy_revision`],
    globalModerationRevision: row[`${prefix}global_moderation_revision`],
  } as {
    mode: 'pre_moderation' | 'post_moderation';
    source: 'global' | 'performance';
    performancePolicyRevision: number;
    globalModerationRevision: number;
  };
}

async function livePolicy(
  db: D1DatabaseSession,
  performanceId: string,
) {
  const row = await db.prepare(`
    SELECT
      coalesce(p.moderation_mode_override,g.mode) AS mode,
      CASE WHEN p.moderation_mode_override IS NULL
        THEN 'global' ELSE 'performance' END AS source,
      p.revision AS performance_policy_revision,
      g.revision AS global_moderation_revision,
      p.eligibility,p.new_posts_mode,p.text_posts_enabled,
      p.allowed_attachment_kinds_json
    FROM performance_ugc_policies p
    CROSS JOIN community_moderation_policy g
    WHERE p.performance_id=? AND g.singleton=1
    LIMIT 1
  `).bind(performanceId).first<Row>();
  if (!row) return null;
  let allowedAttachmentKinds: readonly string[] = [];
  try {
    const parsed: unknown = JSON.parse(String(row.allowed_attachment_kinds_json));
    if (Array.isArray(parsed)) allowedAttachmentKinds = parsed.filter((kind): kind is string => typeof kind === 'string');
  } catch {
    allowedAttachmentKinds = [];
  }
  return {
    snapshot: policy({
      mode: row.mode,
      source: row.source,
      performance_policy_revision: row.performance_policy_revision,
      global_moderation_revision: row.global_moderation_revision,
    }),
    eligibility: row.eligibility,
    newPostsMode: row.new_posts_mode,
    textPostsEnabled: row.text_posts_enabled,
    allowedAttachmentKinds,
  };
}

function cover(value: unknown) {
  if (value === null || value === undefined) return null;
  try {
    return JSON.parse(String(value)) as unknown;
  } catch {
    return unavailable('database_unavailable');
  }
}

function oldOwnPost(row: Row) {
  return {
    id: row.post_id,
    performanceId: row.performance_id,
    revision: row.content_revision,
    stateRevision: row.state_revision,
    status: row.status,
    reviewState: row.review_state,
    publicRevision: row.public_revision,
    publicationBasis: row.publication_basis,
    publishedAt: iso(row.published_at_ms),
    submittedAt: iso(row.submitted_at_ms),
    reviewedAt: iso(row.reviewed_at_ms),
    authorFeedback: row.author_feedback,
    submittedPolicy: policy(row),
    body: row.current_body,
    cover: cover(row.current_cover_spec_json),
    createdAt: requiredIso(row.created_at_ms),
    updatedAt: requiredIso(row.updated_at_ms),
  };
}

function oldModerationItem(row: Row): ModerationItem {
  const value = {
    id: row.post_id,
    kind: 'post',
    performanceId: row.performance_id,
    authorId: row.author_id,
    body: row.current_body,
    revision: row.content_revision,
    stateRevision: row.state_revision,
    status: row.status,
    reviewState: row.review_state,
    publicRevision: row.public_revision,
    publicationBasis: row.publication_basis,
    publishedAt: iso(row.published_at_ms),
    submittedAt: iso(row.submitted_at_ms),
    submittedPolicy: policy(row),
  };
  const parsed = parseModerationItem(value);
  if (!parsed) unavailable('database_unavailable');
  return parsed;
}

function rawHasAttachments(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false;
  const r = value as Record<string, unknown>;
  const c = r.current as Record<string, unknown> | undefined;
  const p = r.public as Record<string, unknown> | undefined;
  const post = r.post as Record<string, unknown> | undefined;
  return (Array.isArray(c?.attachmentIds) && c.attachmentIds.length > 0)
    || (Array.isArray(p?.attachmentIds) && p.attachmentIds.length > 0)
    || (post ? rawHasAttachments(post) : false);
}

function attachmentPairsForRows(rows: readonly Row[]): { postId: string; revision: number }[] {
  const pairs: { postId: string; revision: number }[] = [];
  for (const row of rows) {
    const postId = String(row.post_id);
    if (Number.isSafeInteger(row.content_revision)) {
      pairs.push({ postId, revision: Number(row.content_revision) });
    }
    if (row.public_revision !== null && Number.isSafeInteger(row.public_revision)) {
      pairs.push({ postId, revision: Number(row.public_revision) });
    }
  }
  return pairs;
}

function revisionView(
  row: Row,
  admin: boolean,
  attachmentsByKey?: ReadonlyMap<string, string[]>,
): OwnPostRevisionView | PostEditModerationItem | null {
  if (row.legacy_incomplete !== 0) {
    unavailable('historical_post_metadata_incomplete');
  }
  const publicationRule = row.publication_rule;
  if (publicationRule !== null && publicationRule !== 'reviewed_replacement') {
    unavailable('database_unavailable');
  }
  if (row.status === 'deleted'
      || (publicationRule === null
        && (row.status !== 'published' || row.review_state !== 'approved'))) {
    return null;
  }
  const currentPolicy = policy(row);
  const currentAttachments = admin && row.review_state === 'not_submitted'
    ? []
    : (attachmentsByKey?.get(`${String(row.post_id)}:${Number(row.content_revision)}`) ?? []);
  const current = admin && row.review_state === 'not_submitted'
    ? { revision: row.content_revision, reviewState: 'not_submitted' as const }
    : {
        revision: row.content_revision,
        body: row.current_body,
        cover: cover(row.current_cover_spec_json),
        attachmentIds: currentAttachments,
        reviewState: row.review_state,
        submittedAt: iso(row.submitted_at_ms),
        reviewedAt: iso(row.reviewed_at_ms),
        authorFeedback: row.author_feedback,
        submittedPolicy: currentPolicy,
      };
  const publicPolicy = policy(row, 'public_');
  const publicRule = row.public_publication_rule;
  if (publicRule !== null && publicRule !== 'reviewed_replacement') {
    unavailable('database_unavailable');
  }
  const publicAttachments = row.public_revision === null
    ? []
    : (attachmentsByKey?.get(`${String(row.post_id)}:${Number(row.public_revision)}`) ?? []);
  const publicRevision = row.public_revision === null ? null : {
    revision: row.public_revision,
    body: row.public_body,
    cover: cover(row.public_cover_spec_json),
    attachmentIds: publicAttachments,
    publicationRule: publicRule,
    publicationBasis: row.publication_basis,
    submittedPolicy: publicPolicy,
  };
  const value = {
    contractVersion: COMMUNITY_CONTRACT_VERSION,
    schemaVersion: POST_EDIT_SCHEMA_VERSION,
    postId: row.post_id,
    performanceId: row.performance_id,
    authorId: row.author_id,
    status: row.status,
    stateRevision: row.state_revision,
    publicationRule,
    firstPublishedAt: requiredIso(row.published_at_ms),
    createdAt: requiredIso(row.created_at_ms),
    updatedAt: requiredIso(row.updated_at_ms),
    current,
    public: publicRevision,
    ...(admin ? { kind: 'post' as const } : {
      capabilities: {
        editPublishedRevisions: row.status === 'published'
          && row.review_state !== 'pending_review'
      && Number(row.state_revision) < Number.MAX_SAFE_INTEGER
      && Number(row.content_revision) < Number.MAX_SAFE_INTEGER,
      },
    }),
  };
  const allowAttachments = currentAttachments.length > 0 || publicAttachments.length > 0;
  return admin
    ? parsePostEditModerationItem(value, { postId: String(row.post_id) }, { allowAttachments })
    : parseOwnPostRevisionView(value, {
        authorId: String(row.author_id),
        postId: String(row.post_id),
      }, { allowAttachments });
}

const viewSelect = `
  SELECT p.id AS post_id,p.author_id,p.performance_id,p.created_at_ms,
    s.content_revision,s.state_revision,s.status,s.review_state,
    s.publication_rule,s.public_revision,s.publication_basis,
    s.published_at_ms,s.submitted_at_ms,s.reviewed_at_ms,
    s.author_feedback,s.updated_at_ms,s.legacy_incomplete,
    cr.body AS current_body,cr.cover_spec_json AS current_cover_spec_json,
    sp.mode,sp.source,sp.performance_policy_revision,
    sp.global_moderation_revision,
    pr.body AS public_body,pr.cover_spec_json AS public_cover_spec_json,
    prr.publication_rule AS public_publication_rule,
    psp.mode AS public_mode,psp.source AS public_source,
    psp.performance_policy_revision AS public_performance_policy_revision,
    psp.global_moderation_revision AS public_global_moderation_revision
  FROM posts p
  JOIN community_post_states s ON s.post_id=p.id
  LEFT JOIN post_revisions cr
    ON cr.post_id=p.id AND cr.revision=s.content_revision
  LEFT JOIN community_submission_policies sp
    ON sp.post_id=p.id AND sp.content_revision=s.content_revision
  LEFT JOIN post_revisions pr
    ON pr.post_id=p.id AND pr.revision=s.public_revision
  LEFT JOIN community_post_revision_rules prr
    ON prr.post_id=p.id AND prr.content_revision=s.public_revision
  LEFT JOIN community_submission_policies psp
    ON psp.post_id=p.id AND psp.content_revision=s.public_revision`;

export function createPostEditsRepository(
  binding: D1Database,
  secret: string | undefined,
  now: () => number,
  mediaOptions: { mediaStorage?: MediaStoragePort; combinedDatabase?: boolean } = {},
): PostEditsRepository {
  const primary = () => binding.withSession('first-primary');
  const cursor = validCursorSecret(secret)
    ? new OwnPostCursor(secret, now, 3)
    : null;
  const combinedDatabase = mediaOptions.combinedDatabase === true;

  async function readiness(kind: 'author' | 'moderation'): Promise<PublicReadReadiness> {
    try {
      const guards = postEditGuardsFor(kind, combinedDatabase);
      const indices = kind === 'author'
        ? POST_EDIT_AUTHOR_INDICES
        : POST_EDIT_MODERATION_INDICES;
      const row = await primary().prepare(`
        SELECT
          (SELECT count(*) FROM community_post_edit_schema
            WHERE version=1 AND name=?) AS marker,
          (SELECT count(*) FROM sqlite_master
            WHERE type='trigger' AND name IN (${guards.map(() => '?').join(',')}))
            AS guards,
          (SELECT count(*) FROM sqlite_master
            WHERE type='index' AND name IN (${indices.map(() => '?').join(',')}))
            AS indices,
          (SELECT count(*) FROM (
            SELECT post_id,publication_rule,content_revision,public_revision
            FROM community_post_states LIMIT 0
          )) AS state_probe,
          (SELECT count(*) FROM (
            SELECT operation_id,actor_id,idempotency_key,request_hash,
              previous_json,receipt_json
            FROM community_post_edit_operations LIMIT 0
          )) AS edit_probe
      `).bind(
        POST_EDIT_SCHEMA_VERSION,
        ...guards,
        ...indices,
      ).first<{
        marker: number;
        guards: number;
        indices: number;
        state_probe: number;
        edit_probe: number;
      }>();
      if (row?.marker !== 1 || row.guards !== guards.length
          || row.indices !== indices.length || row.state_probe !== 0
          || row.edit_probe !== 0
          || !await postEditSchemaIntegrity(primary(), kind, combinedDatabase)) {
        return { ready: false, reasons: ['schema_missing_or_incompatible'] };
      }
      if (kind === 'moderation') {
        await primary().prepare(`
          SELECT operation_id,actor_id,action,previous_json,receipt_json
          FROM community_post_edit_moderation_operations LIMIT 0
        `).all();
      }
      return { ready: true, reasons: [] };
    } catch (error) {
      return {
        ready: false,
        reasons: [/no such|schema|malformed/i.test(String(error))
          ? 'schema_missing_or_incompatible'
          : 'database_unavailable'],
      };
    }
  }

  async function ready(kind: 'author' | 'moderation') {
    const result = await readiness(kind);
    if (!result.ready) unavailable(result.reasons[0]!);
  }

  async function actorCurrent(actor: CommunityActor | PostEditModerationActor) {
    const current = await readSiteAuthorization(
      binding,
      actor.userId,
      actor.sessionPublicId,
    );
    if (current.denied) fail('forbidden');
    if (current.authzRevision !== actor.authzRevision) fail('identity_changed');
  }

  async function authorComplete(authorId: string) {
    const row = await primary().prepare(`
      SELECT count(*) AS incomplete
      FROM community_post_states
      WHERE author_id=? AND legacy_incomplete=1 AND status<>'deleted'
    `).bind(authorId).first<{ incomplete: number }>();
    if (!row || !Number.isSafeInteger(row.incomplete)) {
      unavailable('database_unavailable');
    }
    if (row.incomplete !== 0) unavailable('historical_post_metadata_incomplete');
  }

  async function rowForPost(postId: string) {
    return primary().prepare(`${viewSelect} WHERE p.id=? LIMIT 1`)
      .bind(postId).first<Row>();
  }

  async function replaySave(
    actor: CommunityActor,
    postId: string,
    command: SavePostRevisionCommand,
    key: string,
  ): Promise<PostEditWriteResult | null> {
    await actorCurrent(actor);
    const keys = await findPostEditLedgerKey(primary(), actor.userId, key);
    await actorCurrent(actor);
    if (keys.length > 1) unavailable('database_unavailable');
    if (keys.length === 1 && keys[0]!.family !== 'post_edit') {
      fail('contract_mismatch');
    }
    if (keys.length === 0) return null;
    const row = await primary().prepare(`
      SELECT operation_id,post_id,request_hash,previous_json,receipt_json
      FROM community_post_edit_operations
      WHERE actor_id=? AND idempotency_key=?
    `).bind(actor.userId, key).first<{
      operation_id: string;
      post_id: string;
      request_hash: string;
      previous_json: string;
      receipt_json: string;
    }>();
    await actorCurrent(actor);
    if (!row || row.post_id !== postId) fail('conflict');
    if (row.request_hash !== await postEditCommandHash(actor, postId, command)) {
      fail('conflict');
    }
    let previousRaw: unknown;
    let receiptRaw: unknown;
    try {
      previousRaw = JSON.parse(row.previous_json);
      receiptRaw = JSON.parse(row.receipt_json);
    } catch {
      return unavailable('database_unavailable');
    }
    const previous = parseOwnPostRevisionView(previousRaw, {
      authorId: actor.userId,
      postId,
    }, { allowAttachments: rawHasAttachments(previousRaw) });
    if (!previous) unavailable('database_unavailable');
    const receipt = parsePostRevisionWriteReceipt(
      { ...(receiptRaw as object), replayed: true },
      { command, previous, operationId: row.operation_id },
      { allowAttachments: command.attachmentIds.length > 0 || rawHasAttachments(previous) || rawHasAttachments(receiptRaw) },
    );
    if (!receipt) unavailable('database_unavailable');
    return { previous, receipt };
  }

  async function replayModeration(
    actor: PostEditModerationActor,
    intent: PostEditModerationIntent,
    key: string,
  ): Promise<PostEditModerationReplay | null> {
    await actorCurrent(actor);
    const keys = await findPostEditLedgerKey(primary(), actor.userId, key);
    await actorCurrent(actor);
    if (keys.length > 1) unavailable('database_unavailable');
    if (keys.length === 1 && keys[0]!.family !== 'post_edit_moderation') {
      fail('contract_mismatch');
    }
    if (keys.length === 0) return null;
    const row = await primary().prepare(`
      SELECT operation_id,action,post_id,command_digest,manifest_json,
        previous_json,receipt_json
      FROM community_post_edit_moderation_operations
      WHERE actor_id=? AND idempotency_key=?
    `).bind(actor.userId, key).first<Row>();
    await actorCurrent(actor);
    if (!row) unavailable('database_unavailable');
    if (row.action !== intent.action || row.post_id !== intent.resource.id) {
      fail('conflict');
    }
    const saved = parseStepUpChallengeInput(JSON.parse(String(row.manifest_json)));
    if (!saved || canonicalStepUpCommand(saved) !== canonicalStepUpCommand(intent)
        || row.command_digest !== await stepUpDigest(intent)) {
      fail('conflict');
    }
    const previousRaw = JSON.parse(String(row.previous_json));
    const receiptRaw = JSON.parse(String(row.receipt_json));
    const previous = parsePostEditModerationItem(
      previousRaw,
      { postId: intent.resource.id },
      { allowAttachments: rawHasAttachments(previousRaw) },
    );
    if (!previous) unavailable('database_unavailable');
    const receipt = parsePostEditModerationReceipt(
      { ...receiptRaw, replayed: true },
      { previous, action: intent.action, command: intent.command,
        operationId: String(row.operation_id) } as PostEditModerationExpectation,
      { allowAttachments: rawHasAttachments(previousRaw) || rawHasAttachments(receiptRaw) },
    );
    if (!receipt) unavailable('database_unavailable');
    return { previous, receipt };
  }

  return {
    readiness,
    hasAdminKey: (actorId, key) => postEditAdminKeyExists(primary(), actorId, key),
    async hasLegacyBatchConflict(actorId, key, postIds) {
      if (postIds.length === 0) return false;
      const schema = await primary().prepare(`
        SELECT EXISTS(
          SELECT 1 FROM sqlite_master
          WHERE type='table' AND name='community_post_edit_schema'
        ) AS found
      `).first<{ found: number }>();
      if (schema?.found !== 1) return false;
      const placeholders = postIds.map(() => '?').join(',');
      const row = await primary().prepare(`
        SELECT EXISTS(
          SELECT 1 FROM community_post_edit_admin_keys
          WHERE actor_id=? AND idempotency_key=?
        ) OR EXISTS(
          SELECT 1 FROM community_post_edit_operations
          WHERE actor_id=? AND idempotency_key=?
        ) OR EXISTS(
          SELECT 1
          FROM community_post_states s
          JOIN posts p ON p.id=s.post_id
          WHERE s.post_id IN (${placeholders})
            AND s.publication_rule='reviewed_replacement'
        ) AS found
      `).bind(actorId, key, actorId, key, ...postIds).first<{ found: number }>();
      return row?.found === 1;
    },
    async hasAdminOperationId(actorId, operationId) {
      const schema = await primary().prepare(`
        SELECT EXISTS(
          SELECT 1 FROM sqlite_master
          WHERE type='table'
            AND name='community_post_edit_moderation_operations'
        ) AS found
      `).first<{ found: number }>();
      if (schema?.found !== 1) return false;
      const row = await primary().prepare(`
        SELECT EXISTS(
          SELECT 1 FROM community_post_edit_moderation_operations
          WHERE actor_id=? AND operation_id=?
        ) OR EXISTS(
          SELECT 1 FROM community_post_edit_operations
          WHERE actor_id=? AND operation_id=?
        ) AS found
      `).bind(
        actorId,
        operationId,
        actorId,
        operationId,
      ).first<{ found: number }>();
      return row?.found === 1;
    },

    async revision(actor, postId) {
      await ready('author');
      await actorCurrent(actor);
      await authorComplete(actor.userId);
      const row = await rowForPost(postId);
      await actorCurrent(actor);
      if (!row || row.author_id !== actor.userId) return null;
      const attachmentsByKey = await loadRevisionAttachmentIdsBatch(primary(), attachmentPairsForRows([row]));
      return revisionView(row, false, attachmentsByKey) as OwnPostRevisionView | null;
    },

    async ownPage(actor, query) {
      if (!cursor) unavailable('cursor_secret_missing_or_invalid');
      await ready('author');
      await actorCurrent(actor);
      await authorComplete(actor.userId);
      const position = query.cursor
        ? await cursor.read(query.cursor, actor.userId)
        : null;
      const snapshot = position?.snapshotAtMs ?? now();
      const parameters: (string | number)[] = [actor.userId, snapshot];
      let condition = "p.author_id=? AND s.status<>'deleted' AND s.updated_at_ms<=?";
      if (position) {
        condition += ` AND (s.updated_at_ms<?
          OR (s.updated_at_ms=? AND s.post_id COLLATE BINARY<?))`;
        parameters.push(
          position.updatedAtMs,
          position.updatedAtMs,
          position.id,
        );
      }
      parameters.push(query.limit + 1);
      const rows = await primary().prepare(`${viewSelect}
        WHERE ${condition}
        ORDER BY s.updated_at_ms DESC,s.post_id COLLATE BINARY DESC
        LIMIT ?`).bind(...parameters).all<Row>();
      await actorCurrent(actor);
      await authorComplete(actor.userId);
      const selected = rows.results.slice(0, query.limit);
      const last = selected.at(-1);
      const attachmentsByKey = await loadRevisionAttachmentIdsBatch(primary(), attachmentPairsForRows(selected));
      let hasAttachments = false;
      const items = selected.map((row) => {
        if (row.publication_rule === null) {
          return { kind: 'initial' as const, post: oldOwnPost(row) };
        }
        const post = revisionView(row, false, attachmentsByKey) as OwnPostRevisionView | null;
        if (!post) unavailable('database_unavailable');
        if (rawHasAttachments(post)) hasAttachments = true;
        return { kind: 'revision' as const, post };
      });
      const page = parsePostEditOwnPage({
        contractVersion: COMMUNITY_CONTRACT_VERSION,
        schemaVersion: POST_EDIT_SCHEMA_VERSION,
        authorId: actor.userId,
        items,
        snapshotAt: new Date(snapshot).toISOString(),
        nextCursor: rows.results.length > query.limit && last
          ? await cursor.issue(actor.userId, {
              snapshotAtMs: snapshot,
              expiresAtMs: position?.expiresAtMs
                ?? snapshot + FEED_CURSOR_TTL_MS,
              updatedAtMs: Number(last.updated_at_ms),
              id: String(last.post_id),
            })
          : null,
      }, { authorId: actor.userId, limit: query.limit }, { allowAttachments: hasAttachments });
      if (!page) unavailable('database_unavailable');
      return page;
    },

    async save(actor, postId, command, key, contentSafety) {
      await ready('author');
      const replay = await replaySave(actor, postId, command, key);
      if (replay) return replay;
      await actorCurrent(actor);
      const row = await rowForPost(postId);
      if (!row || row.author_id !== actor.userId) fail('not_found');
      if (row.legacy_incomplete !== 0) {
        unavailable('historical_post_metadata_incomplete');
      }
      const existingAttachments = await loadRevisionAttachmentIdsBatch(primary(), attachmentPairsForRows([row]));
      const previous = revisionView(row, false, existingAttachments) as OwnPostRevisionView | null;
      if (!previous) fail('not_found');
      if (!previous.capabilities.editPublishedRevisions) fail('conflict');
      if (previous.current.revision !== command.expectedRevision
          || previous.stateRevision !== command.expectedStateRevision) {
        fail('conflict');
      }
      const live = await livePolicy(primary(), previous.performanceId);
      const currentPolicy = live?.snapshot ?? null;
      if (!live || !currentPolicy) {
        unavailable('schema_missing_or_incompatible');
      }
      if (currentPolicy.performancePolicyRevision !== command.expectedPolicyRevision
          || currentPolicy.globalModerationRevision
            !== command.expectedGlobalModerationRevision) {
        fail('conflict');
      }
      if (!['held_confirmed', 'announced_confirmed'].includes(String(live.eligibility))
          || live.newPostsMode !== 'open' || live.textPostsEnabled !== 1) {
        fail('forbidden');
      }
      const hasAttachments = command.attachmentIds.length > 0;
      // S5 §6.2: storage is only required when media_assets ids participate; a pure
      // external_video revision persists without any R2 dependency.
      const hasMediaAssets = command.attachmentIds.some((id) => !isExternalVideoId(id));
      if (hasMediaAssets && !mediaOptions.mediaStorage) {
        unavailable('media_storage_not_ready');
      }
      const assets = hasAttachments
        ? await loadOwnedAssetsForBinding(binding, actor.userId, command.attachmentIds, postId, { allowedAttachmentKinds: live.allowedAttachmentKinds })
        : [];
      const screening = await screenPostText(contentSafety, 'post_edit', postId, command.expectedRevision + 1, command);
      const submitted = command.intent === 'submit_for_review';
      const hold = submitted && (screening.review || (screening.assessed && await attachmentNeedsContentReview(primary(), command.attachmentIds)));
      const mediaAssets = assets.filter((entry) => entry.kind !== 'external_video').map((entry) => entry.asset);
      const masterKeys = mediaAssets.length > 0 && mediaOptions.mediaStorage
        ? await prepareFrozenMasterObjects(mediaOptions.mediaStorage, mediaAssets)
        : new Map<string, string>();
      const motionFrozenKeys = mediaOptions.mediaStorage && assets.some((entry) => entry.kind === 'motion')
        ? await prepareFrozenMotionObjects(mediaOptions.mediaStorage, assets)
        : new Map<string, string>();
      const operationId = crypto.randomUUID();
      const time = now();
      const updatedAt = new Date(time).toISOString();
      const current: CurrentPostRevision = {
        revision: command.expectedRevision + 1,
        body: command.body,
        cover: command.cover,
        attachmentIds: [...command.attachmentIds],
        reviewState: submitted ? 'pending_review' : 'not_submitted',
        submittedAt: submitted ? updatedAt : null,
        reviewedAt: null,
        authorFeedback: null,
        submittedPolicy: submitted ? { ...currentPolicy, mode: hold ? 'pre_moderation' : currentPolicy.mode } : null,
      };
      const after: OwnPostRevisionView = {
        ...previous,
        stateRevision: command.expectedStateRevision + 1,
        publicationRule: 'reviewed_replacement',
        updatedAt,
        current,
        capabilities: { editPublishedRevisions: !submitted },
      };
      const receipt: PostRevisionWriteReceipt = {
        contractVersion: COMMUNITY_CONTRACT_VERSION,
        schemaVersion: POST_EDIT_SCHEMA_VERSION,
        operationId,
        action: 'posts:revise',
        replayed: false,
        post: after,
      };
      const parsedReceipt = parsePostRevisionWriteReceipt(receipt, {
        command,
        previous,
        operationId,
      }, { allowAttachments: hasAttachments || rawHasAttachments(previous) });
      if (!parsedReceipt) unavailable('database_unavailable');
      const requestHash = await postEditCommandHash(actor, postId, command);
      await actorCurrent(actor);
      try {
        const session = primary();
        const insertStmt = session.prepare(`
          INSERT INTO community_post_edit_operations(
            operation_id,actor_id,actor_display_name,session_public_id,
            iam_revision,authz_revision,idempotency_key,request_hash,action,
            post_id,performance_id,body,cover_spec_json,expected_revision,
            expected_state_revision,expected_policy_revision,
            expected_global_moderation_revision,intent,previous_json,
            receipt_json,created_at_ms
          ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
        `).bind(
          operationId,
          actor.userId,
          actor.displayName,
          actor.sessionPublicId,
          actor.iamRevision,
          actor.authzRevision,
          key,
          requestHash,
          'posts:revise',
          postId,
          previous.performanceId,
          command.body,
          command.cover === null ? null : JSON.stringify(command.cover),
          command.expectedRevision,
          command.expectedStateRevision,
          command.expectedPolicyRevision,
          command.expectedGlobalModerationRevision,
          command.intent,
          JSON.stringify(previous),
          JSON.stringify(receipt),
          time,
        );
        if (hasAttachments || hold) {
          const bindStmts = hasAttachments ? buildBindRevisionAttachmentStatements(binding, {
            postId,
            revision: command.expectedRevision + 1,
            assets,
            masterKeys,
            motionFrozenKeys,
            targetStateForNewAssets: 'frozen_private',
            nowMs: time,
          }) : [];
          await session.batch([...(hold ? [contentSafetyHold(session, 'post_edit_operation', operationId)] : []), insertStmt, ...bindStmts]);
        } else {
          await insertStmt.run();
        }
      } catch (error) {
        const confirmed = await replaySave(actor, postId, command, key);
        if (confirmed) return { ...confirmed, receipt: {
          ...confirmed.receipt, replayed: false,
        } };
        if (error instanceof Error && error.message) {
          if (/contract upgrade required|post edit key conflict/.test(error.message)) {
            fail('contract_mismatch');
          }
          if (/key conflict|revision conflict|invalid post revision attachment binding|frozen media asset|UNIQUE/.test(error.message)) {
            fail('conflict');
          }
          if (/authorization changed/.test(error.message)) fail('forbidden');
          if (/no such|schema/i.test(error.message)) {
            unavailable('schema_missing_or_incompatible');
          }
        }
        return unavailable('database_unavailable');
      }
      const saved = await replaySave(actor, postId, command, key);
      if (!saved) unavailable('database_unavailable');
      return { previous: saved.previous, receipt: {
        ...saved.receipt, replayed: false,
      } };
    },

    async postSchema(postId) {
      const schema = await primary().prepare(`
        SELECT EXISTS(
          SELECT 1
          FROM sqlite_master
          WHERE type='table' AND name='community_post_edit_schema'
        ) AS found
      `).first<{ found: number }>();
      if (schema?.found !== 1) {
        const initial = await primary().prepare(`
          SELECT EXISTS(
            SELECT 1 FROM community_post_states
            WHERE post_id=? AND status<>'deleted'
          ) AS found
        `).bind(postId).first<{ found: number }>();
        return initial?.found === 1 ? 'initial' : null;
      }
      const row = await primary().prepare(`
        SELECT s.publication_rule
        FROM community_post_states s
        JOIN posts p ON p.id=s.post_id
        WHERE s.post_id=? AND s.status<>'deleted' LIMIT 1
      `).bind(postId).first<{ publication_rule: string | null }>();
      if (!row) return null;
      return row.publication_rule === 'reviewed_replacement'
        ? 'revision'
        : 'initial';
    },

    async moderationList(actor, query, scope) {
      await ready('moderation');
      const auth = await readSiteAuthorization(
        binding,
        actor.userId,
        actor.sessionPublicId,
      );
      if (auth.denied) fail('forbidden');
      if (auth.authzRevision !== actor.authzRevision) fail('identity_changed');
      const parameters: (string | number)[] = [];
      const conditions = ["s.status NOT IN ('draft','deleted')"];
      if (scope !== null) {
        conditions.push(
          `p.performance_id IN (${scope.map(() => '?').join(',')})`,
        );
        parameters.push(...scope);
      }
      if (query.status !== null) {
        conditions.push('s.status=?');
        parameters.push(query.status);
      }
      if (query.reviewState !== null) {
        conditions.push('s.review_state=?');
        parameters.push(query.reviewState);
      }
      if (query.status === null && query.reviewState === null) {
        conditions.push(
          "NOT (s.publication_rule='reviewed_replacement' AND s.review_state='not_submitted')",
        );
      }
      const sort = query.sort === 'id'
        ? `post_id COLLATE BINARY ${query.order === 'asc' ? 'ASC' : 'DESC'}`
        : `sort_at ${query.order === 'asc' ? 'ASC' : 'DESC'},
          post_id COLLATE BINARY ${query.order === 'asc' ? 'ASC' : 'DESC'}`;
      const database = primary();
      const selected = await database.prepare(`
        WITH filtered AS MATERIALIZED (
          SELECT s.post_id,
            CASE WHEN s.publication_rule='reviewed_replacement'
              AND s.review_state='not_submitted'
              THEN s.published_at_ms ELSE s.submitted_at_ms END AS sort_at
          FROM posts p
          JOIN community_post_states s ON s.post_id=p.id
          WHERE ${conditions.join(' AND ')}
        ), meta AS (
          SELECT count(*) AS total FROM filtered
        ), page AS MATERIALIZED (
          SELECT post_id,
            ROW_NUMBER() OVER (ORDER BY ${sort}) AS page_no
          FROM filtered
          ORDER BY ${sort}
          LIMIT ? OFFSET ?
        ), selected AS MATERIALIZED (
          ${viewSelect}
          JOIN page ON page.post_id=p.id
        )
        SELECT meta.total,selected.*
        FROM meta
        LEFT JOIN page ON 1=1
        LEFT JOIN selected ON selected.post_id=page.post_id
        ORDER BY page.page_no
      `).bind(
        ...parameters,
        query.pageSize,
        (query.page - 1) * query.pageSize,
      ).all<Row & {
        total: number;
        post_id: string | null;
      }>();
      const authAfter = await readSiteAuthorization(
        binding,
        actor.userId,
        actor.sessionPublicId,
      );
      if (authAfter.denied) fail('forbidden');
      if (authAfter.authzRevision !== actor.authzRevision) fail('identity_changed');
      if (!selected.results.length) unavailable('database_unavailable');
      const total = Number(selected.results[0]!.total);
      if (!Number.isSafeInteger(total) || total < 0) {
        unavailable('database_unavailable');
      }
      const rows: Row[] = selected.results.flatMap(row =>
        row.post_id === null ? [] : [row]);
      const attachmentsByKey = await loadRevisionAttachmentIdsBatch(primary(), attachmentPairsForRows(rows));
      let hasAttachments = false;
      const data: PostEditReviewItem[] = [];
      for (const row of rows) {
        if (row.publication_rule === null) {
          data.push({ kind: 'initial', post: oldModerationItem(row) });
        } else {
          const post = revisionView(row, true, attachmentsByKey) as PostEditModerationItem | null;
          if (!post) unavailable('database_unavailable');
          if (rawHasAttachments(post)) hasAttachments = true;
          data.push({ kind: 'revision', post });
        }
      }
      const page = parsePostEditModerationPage({
        contractVersion: COMMUNITY_CONTRACT_VERSION,
        schemaVersion: POST_EDIT_SCHEMA_VERSION,
        data,
        total,
      }, query, { allowAttachments: hasAttachments });
      if (!page) unavailable('database_unavailable');
      return page;
    },

    async moderationItem(actor, postId, scope) {
      await ready('moderation');
      await actorCurrent(actor);
      const row = await rowForPost(postId);
      await actorCurrent(actor);
      if (!row || row.status === 'deleted'
          || (scope !== null && !scope.includes(String(row.performance_id)))) {
        return null;
      }
      if (row.publication_rule === null) {
        return { kind: 'initial', post: oldModerationItem(row) };
      }
      const attachmentsByKey = await loadRevisionAttachmentIdsBatch(primary(), attachmentPairsForRows([row]));
      const post = revisionView(row, true, attachmentsByKey);
      if (!post) return null;
      return { kind: 'revision', post: post as PostEditModerationItem };
    },

    replayModeration,

    async executeModeration(actor, intent, key, proof) {
      await ready('moderation');
      await actorCurrent(actor);
      const row = await rowForPost(intent.resource.id);
      if (!row || row.publication_rule !== 'reviewed_replacement') {
        fail('contract_mismatch');
      }
      const existingAttachments = await loadRevisionAttachmentIdsBatch(primary(), attachmentPairsForRows([row]));
      const previous = revisionView(row, true, existingAttachments) as PostEditModerationItem | null;
      if (!previous) fail('contract_mismatch');
      const command = intent.command;
      if (previous.current.revision !== command.targetContentRevision
          || previous.stateRevision !== command.expectedStateRevision) {
        fail('conflict');
      }
      const operationId = crypto.randomUUID();
      const time = now();
      const appliedAt = new Date(time).toISOString();
      const current = previous.current;
      const submittedCurrent = 'body' in current ? current : null;
      if (intent.action === 'posts:restore' && previous.status !== 'hidden') {
        fail('conflict');
      }
      if (intent.action !== 'posts:hide'
          && intent.action !== 'posts:restore'
          && (!submittedCurrent || current.reviewState !== 'pending_review')) {
        fail('conflict');
      }
      let restoredPublic: PostEditModerationItem['public'] = null;
      if (intent.action === 'posts:restore') {
        const held = await primary().prepare(`
          SELECT h.held_public_revision, r.body, r.cover_spec_json,
            prr.publication_rule, sp.mode, sp.source,
            sp.performance_policy_revision, sp.global_moderation_revision
          FROM community_post_holds h
          JOIN post_revisions r ON r.post_id=h.post_id AND r.revision=h.held_public_revision
          LEFT JOIN community_post_revision_rules prr
            ON prr.post_id=h.post_id AND prr.content_revision=h.held_public_revision
          JOIN community_submission_policies sp
            ON sp.post_id=h.post_id AND sp.content_revision=h.held_public_revision
          WHERE h.post_id=? AND h.hold_kind='staff_hide_hold'
        `).bind(intent.resource.id).first<Row>();
        if (!held) fail('conflict');
        const heldPolicy = policy(held);
        if (!heldPolicy) unavailable('database_unavailable');
        const heldRev = Number(held.held_public_revision);
        const heldAttachments = await loadRevisionAttachmentIdsBatch(primary(), [{ postId: intent.resource.id, revision: heldRev }]);
        const pubRule = held.publication_rule === 'reviewed_replacement'
          ? 'reviewed_replacement' as const : null;
        const pubBasis = pubRule === 'reviewed_replacement' || heldPolicy.mode === 'pre_moderation'
          ? 'human_approved' as const : 'post_moderation_policy' as const;
        restoredPublic = {
          revision: heldRev,
          body: String(held.body),
          cover: cover(held.cover_spec_json) as NonNullable<PostEditModerationItem['public']>['cover'],
          attachmentIds: heldAttachments.get(`${intent.resource.id}:${heldRev}`) ?? [],
          publicationRule: pubRule,
          publicationBasis: pubBasis,
          submittedPolicy: heldPolicy,
        };
      }
      const nextCurrent: PostEditModerationItem['current'] =
        intent.action === 'posts:hide' || intent.action === 'posts:restore'
          ? current
          : {
              ...(current as CurrentPostRevision),
              reviewState: intent.action === 'posts:approve'
                ? 'approved' as const
                : intent.action === 'posts:reject'
                  ? 'rejected' as const
                  : (current as CurrentPostRevision).reviewState,
              reviewedAt: intent.action === 'posts:approve'
                || intent.action === 'posts:reject'
                ? appliedAt : (current as CurrentPostRevision).reviewedAt,
              authorFeedback: intent.action === 'posts:reject'
                && 'authorFeedback' in command
                ? command.authorFeedback : (current as CurrentPostRevision).authorFeedback,
            };
      const after: PostEditModerationItem = {
        ...previous,
        status: intent.action === 'posts:hide' ? 'hidden' : 'published',
        stateRevision: previous.stateRevision + 1,
        updatedAt: appliedAt,
        current: nextCurrent,
        public: intent.action === 'posts:hide'
          ? null
          : intent.action === 'posts:restore'
            ? restoredPublic
            : intent.action === 'posts:approve'
              ? {
                  revision: current.revision,
                  body: submittedCurrent!.body,
                  cover: submittedCurrent!.cover,
                  attachmentIds: submittedCurrent!.attachmentIds,
                  publicationRule: 'reviewed_replacement',
                  publicationBasis: 'human_approved',
                  submittedPolicy: submittedCurrent!.submittedPolicy!,
                }
              : previous.public,
      };
      const receipt: PostEditModerationReceipt = {
        contractVersion: COMMUNITY_CONTRACT_VERSION,
        schemaVersion: POST_EDIT_SCHEMA_VERSION,
        operationId,
        action: intent.action,
        outcome: 'applied',
        appliedAt,
        replayed: false,
        flagId: intent.action === 'posts:flag' ? operationId : null,
        policyCas: intent.action === 'posts:approve'
          && 'expectedPolicyRevision' in command
          && 'expectedGlobalModerationRevision' in command
          ? {
              performancePolicyRevision: command.expectedPolicyRevision,
              globalModerationRevision: command.expectedGlobalModerationRevision,
            }
          : null,
        post: after,
      };
      const parsed = parsePostEditModerationReceipt(receipt, {
        previous,
        action: intent.action,
        command,
        operationId,
      } as PostEditModerationExpectation, {
        allowAttachments: rawHasAttachments(previous) || rawHasAttachments(after),
      });
      if (!parsed) unavailable('database_unavailable');
      let executionManifest: string;
      try {
        executionManifest = readStepUpExecution(proof).execution.manifestJson;
      } catch {
        return fail('step_up_required');
      }
      const original = parseStepUpChallengeInput(
        JSON.parse(executionManifest),
      );
      if (!original
          || canonicalStepUpCommand(original) !== canonicalStepUpCommand(intent)) {
        fail('step_up_required');
      }
      const digest = await stepUpDigest(intent);
      const expectedPolicy = intent.action === 'posts:approve'
        && 'expectedPolicyRevision' in command
        ? command.expectedPolicyRevision : null;
      const expectedGlobal = intent.action === 'posts:approve'
        && 'expectedGlobalModerationRevision' in command
        ? command.expectedGlobalModerationRevision : null;
      const authorFeedback = 'authorFeedback' in command
        ? command.authorFeedback : null;
      const reasonCode = 'reasonCode' in command ? command.reasonCode : null;
      if (intent.action === 'posts:restore') {
        try {
          const schemaCheck = await primary().prepare(`SELECT
            (SELECT count(*) FROM community_appeal_schema WHERE version=1 AND name='lwcc.appeals.v1') AS marker,
            (SELECT count(*) FROM (SELECT disposition_ref FROM community_post_edit_moderation_operations LIMIT 0)) AS col`)
            .first<{ marker: number; col: number }>();
          if (schemaCheck?.marker !== 1 || schemaCheck.col !== 0) {
            unavailable('schema_missing_or_incompatible');
          }
        } catch {
          unavailable('schema_missing_or_incompatible');
        }
      }
      const dispositionRef = 'dispositionRef' in command
        && command.dispositionRef !== undefined ? command.dispositionRef : null;
      const insertSql = intent.action === 'posts:restore'
        ? `
            INSERT INTO community_post_edit_moderation_operations(
              operation_id,actor_id,actor_role,session_public_id,iam_revision,
              authz_revision,idempotency_key,command_digest,manifest_json,
              action,post_id,content_revision,expected_state_revision,
              expected_policy_revision,expected_global_revision,reason,
              author_feedback,reason_code,previous_json,receipt_json,
              disposition_ref,created_at_ms
            ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
          `
        : `
            INSERT INTO community_post_edit_moderation_operations(
              operation_id,actor_id,actor_role,session_public_id,iam_revision,
              authz_revision,idempotency_key,command_digest,manifest_json,
              action,post_id,content_revision,expected_state_revision,
              expected_policy_revision,expected_global_revision,reason,
              author_feedback,reason_code,previous_json,receipt_json,
              created_at_ms
            ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
          `;
      const insertArgs = [
        operationId,
        actor.userId,
        actor.role,
        actor.sessionPublicId,
        actor.iamRevision,
        actor.authzRevision,
        key,
        digest,
        executionManifest,
        intent.action,
        intent.resource.id,
        command.targetContentRevision,
        command.expectedStateRevision,
        expectedPolicy,
        expectedGlobal,
        command.reason,
        authorFeedback,
        reasonCode,
        JSON.stringify(previous),
        JSON.stringify(receipt),
        ...(intent.action === 'posts:restore' ? [dispositionRef, time] : [time]),
      ];
      try {
        const includeMediaLifecycle = await mediaSchemaReady(primary());
        const stepUpConsumption = await siteStepUpConsumptionStatement(binding, proof, operationId, time, {
          action: intent.action,
          resourceId: intent.resource.id,
        });
        await binding.batch([
          stepUpConsumption,
          binding.prepare(insertSql).bind(...insertArgs),
          ...(includeMediaLifecycle ? buildPostAttachmentLifecycleStatements(binding, intent.resource.id, time) : []),
        ]);
      } catch (error) {
        const replay = await replayModeration(actor, intent, key);
        if (replay) {
          return { ...replay.receipt, replayed: false };
        }
        if (error instanceof Error) {
          if (/contract upgrade required|post edit key conflict|admin key conflict/.test(error.message)) {
            fail('contract_mismatch');
          }
          if (/policy conflict|revision conflict|hold lift incomplete|disposition incomplete|UNIQUE|key conflict/.test(error.message)) {
            fail('conflict');
          }
          if (/forbidden/.test(error.message)) fail('forbidden');
          if (/authorization changed/.test(error.message)) fail('identity_changed');
          if (/proof context/.test(error.message)) fail('step_up_required');
          if (/no such|schema/i.test(error.message)) {
            unavailable('schema_missing_or_incompatible');
          }
        }
        return unavailable('database_unavailable');
      }
      const saved = await replayModeration(actor, intent, key);
      if (!saved) unavailable('database_unavailable');
      return { ...saved.receipt, replayed: false };
    },

    async moderationOperation(actor, lookup, locator) {
      await ready('moderation');
      await actorCurrent(actor);
      if (lookup.action === 'moderation:batch') fail('contract_mismatch');
      const byKey = 'key' in locator;
      if (byKey) {
        if (await postEditBatchKeyExists(
          primary(),
          actor.userId,
          locator.key,
        )) {
          fail('contract_mismatch');
        }
        const keys = await findPostEditLedgerKey(
          primary(),
          actor.userId,
          locator.key,
        );
        if (keys.length > 1) unavailable('database_unavailable');
        if (keys.length === 1 && keys[0]!.family !== 'post_edit_moderation') {
          fail('contract_mismatch');
        }
        if (keys.length === 0) return null;
      } else {
        const old = await primary().prepare(`
          SELECT
            EXISTS(SELECT 1 FROM site_admin_key_projection
              WHERE site_key='hengshan-park' AND operation_id=?)
            OR EXISTS(SELECT 1 FROM community_moderation_operations
              WHERE operation_id=?) AS found
        `).bind(locator.operationId, locator.operationId)
          .first<{ found: number }>();
        if (old?.found === 1) fail('contract_mismatch');
      }
      const column = byKey ? 'idempotency_key' : 'operation_id';
      const value = byKey ? locator.key : locator.operationId;
      const row = await primary().prepare(`
        SELECT operation_id,actor_id,action,post_id,command_digest,
          manifest_json,previous_json,receipt_json,created_at_ms
        FROM community_post_edit_moderation_operations
        WHERE actor_id=? AND ${column}=? LIMIT 1
      `).bind(actor.userId, value).first<Row>();
      await actorCurrent(actor);
      if (!row) return null;
      const registry = await primary().prepare(`
        SELECT count(*) AS found
        FROM community_post_edit_admin_keys
        WHERE actor_id=? AND operation_id=?
      `).bind(actor.userId, row.operation_id).first<{ found: number }>();
      if (row.action !== lookup.action || row.post_id !== lookup.targetId) {
        fail('not_found');
      }
      const intent = parseStepUpChallengeInput(JSON.parse(String(row.manifest_json)));
      if (!intent
          || intent.resource.kind !== 'post'
          || intent.resource.id !== lookup.targetId
          || intent.action !== lookup.action
          || row.command_digest !== await stepUpDigest(intent)) {
        unavailable('database_unavailable');
      }
      if (registry?.found !== 1) unavailable('database_unavailable');
      const previousRaw = JSON.parse(String(row.previous_json));
      const receiptRaw = JSON.parse(String(row.receipt_json));
      const allowAttachments = rawHasAttachments(previousRaw) || rawHasAttachments(receiptRaw);
      const previous = parsePostEditModerationItem(
        previousRaw,
        { postId: lookup.targetId },
        { allowAttachments },
      );
      if (!previous) unavailable('database_unavailable');
      const status = parsePostEditModerationOperationStatus({
        contractVersion: COMMUNITY_CONTRACT_VERSION,
        schemaVersion: POST_EDIT_SCHEMA_VERSION,
        operationId: row.operation_id,
        action: row.action,
        state: 'applied',
        receipt: receiptRaw,
        updatedAt: requiredIso(row.created_at_ms),
      }, {
        previous,
        action: intent.action,
        command: intent.command,
        operationId: String(row.operation_id),
      } as PostEditModerationExpectation, { allowAttachments });
      if (!status) unavailable('database_unavailable');
      return status;
    },
  };
}
