// First-station content safety administration routes. Moved here from
// project-60 so the dashboard contract and content_safety tables stay with the
// owning site; authentication/authorization still rides the shared route seam.
import type { Hono } from 'hono';
import { COMMUNITY_CONTRACT_VERSION } from '@lwcc/contracts/v2';
import { CONTENT_SAFETY_SCENES, type ContentSafetyDecision, type ContentSafetyReadiness } from '@lwcc/edge-core/core-ports';
import {
  CONTENT_SAFETY_FALLBACKS, CONTENT_SAFETY_PROVIDERS, CONTENT_SAFETY_RULE_KINDS, CONTENT_SAFETY_RULE_LIMIT,
  unconfiguredContentSafetyProvider, validContentSafetyPattern, validContentSafetySceneScope,
  type ContentSafetyPolicyRow, type ContentSafetyRuleRow,
} from '@lwcc/edge-core/content-safety';
import { fail } from '@lwcc/edge-core/errors';
import { identifier, readJson } from '@lwcc/edge-core/validation';
import { authorizePassportSettings } from '@lwcc/identity-protocol/authz';
import type { AppDependencies } from './ports.ts';

const PATH = '/api/admin/content-safety';
const HEADERS = { 'Cache-Control': 'no-store', 'X-LWCC-Contract-Version': COMMUNITY_CONTRACT_VERSION };
const DECISIONS = ['allow', 'review', 'block'] as const;

function choice<T extends string>(choices: readonly T[], value: unknown): T {
  const selected = choices.find(candidate => candidate === value);
  if (selected === undefined) fail('validation_failed');
  return selected;
}

function fields(value: unknown, allowed: readonly string[]): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)
      || Object.keys(value).some(key => !allowed.includes(key))) fail('validation_failed');
  return value as Record<string, unknown>;
}

function integer(value: unknown, max: number): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1 || value > max) fail('validation_failed');
  return value;
}

function policyView(row: ContentSafetyPolicyRow) {
  return {
    scene: row.scene, enabled: row.enabled === 1, blockThreshold: row.block_threshold,
    reviewThreshold: row.review_threshold, fallbackMode: row.fallback_mode, providerMode: row.provider_mode,
    updatedAt: row.updated_at, updatedBy: row.updated_by,
  };
}

function ruleView(row: ContentSafetyRuleRow) {
  return {
    id: row.id, kind: row.kind, pattern: row.pattern, action: row.action, sceneScope: row.scene_scope,
    label: row.label, enabled: row.enabled === 1, createdAt: row.created_at, updatedAt: row.updated_at,
  };
}

function audit(
  db: D1DatabaseSession, actorId: string, action: 'policy_update' | 'rule_create' | 'rule_delete',
  targetId: string, at: number, metadata: Record<string, unknown>,
): D1PreparedStatement {
  return db.prepare(`INSERT INTO site_content_safety_audit
    (audit_id, actor_id, actor_role, action, target_kind, target_id, reason, metadata_json, created_at)
    SELECT ?, ?, 'admin', 'identity:system:update', 'identity_system', ?, 'Content safety settings', ?, ?
    WHERE changes() = 1`).bind(crypto.randomUUID(), actorId, targetId,
    JSON.stringify({ resource: 'content_safety', operation: action, ...metadata }), at);
}

async function policies(db: D1DatabaseSession) {
  const result = await db.prepare('SELECT * FROM content_safety_policies ORDER BY scene').all<ContentSafetyPolicyRow>();
  return result.results.map(policyView);
}

interface AssessmentRow {
  id: string;
  scene: ContentSafetyPolicyRow['scene'];
  target_kind: string;
  target_id: string;
  target_revision: number | null;
  content_sha256: string;
  decision: ContentSafetyDecision;
  risk_score: number;
  labels_json: string;
  provider: string;
  policy_version: string;
  created_at: string;
}

export function mountContentSafetyAdminRoutes<E extends { Variables: { requestId: string } }>(app: Hono<E>, deps: AppDependencies): void {
  const now = deps.now ?? Date.now;
  const readiness = (): Promise<ContentSafetyReadiness> => deps.contentSafety?.getReadiness() ?? Promise.resolve({
    localBaseline: 'not_ready', localReason: 'database_binding_missing', ...unconfiguredContentSafetyProvider,
  });
  const authorize = async (request: Request, write = false) => {
    const { db, actorId } = await authorizePassportSettings(deps, request, write);
    return { db: db.withSession('first-primary'), actorId };
  };

  app.get(`${PATH}/status`, async c => {
    const { db } = await authorize(c.req.raw);
    const engines = await readiness();
    if (engines.localBaseline !== 'ready') {
      return c.json({ readiness: engines, policies: null, last24h: null, queueBacklog: null }, 200, HEADERS);
    }
    const at = now();
    const start = new Date(at - 86_400_000).toISOString();
    const end = new Date(at).toISOString();
    const summary = await db.prepare(`SELECT
      count(CASE WHEN decision='block' THEN 1 END) AS blocked,
      count(CASE WHEN decision='review' THEN 1 END) AS review
      FROM content_safety_assessments WHERE created_at>=? AND created_at<=? AND decision IN ('review','block')`)
      .bind(start, end).first<{ blocked: number; review: number }>();
    const queueBacklog = await db.prepare("SELECT count(*) AS total FROM content_safety_jobs WHERE status IN ('queued','processing')")
      .first<number>('total');
    if (!summary || queueBacklog === null) fail('service_unavailable');
    return c.json({ readiness: engines, policies: await policies(db), last24h: summary, queueBacklog }, 200, HEADERS);
  });

  app.get(`${PATH}/policies`, async c => {
    const { db } = await authorize(c.req.raw);
    return c.json({ policies: await policies(db) }, 200, HEADERS);
  });

  app.put(`${PATH}/policies/:scene`, async c => {
    const { db, actorId } = await authorize(c.req.raw, true);
    const scene = choice(CONTENT_SAFETY_SCENES, c.req.param('scene'));
    const body = fields(await readJson(c.req.raw), ['enabled', 'blockThreshold', 'reviewThreshold', 'fallbackMode', 'providerMode']);
    if (typeof body.enabled !== 'boolean') fail('validation_failed');
    const blockThreshold = integer(body.blockThreshold, 100);
    const reviewThreshold = integer(body.reviewThreshold, 100);
    if (reviewThreshold >= blockThreshold) fail('validation_failed');
    const fallbackMode = choice(CONTENT_SAFETY_FALLBACKS, body.fallbackMode);
    const providerMode = choice(CONTENT_SAFETY_PROVIDERS, body.providerMode);
    const time = now();
    const updatedAt = new Date(time).toISOString();
    const setting = { scene, enabled: body.enabled, blockThreshold, reviewThreshold, fallbackMode, providerMode, updatedAt, updatedBy: actorId };
    const [changed] = await db.batch([
      db.prepare(`UPDATE content_safety_policies SET enabled=?,block_threshold=?,review_threshold=?,
        fallback_mode=?,provider_mode=?,updated_at=?,updated_by=? WHERE scene=?`)
        .bind(Number(body.enabled), blockThreshold, reviewThreshold, fallbackMode, providerMode, updatedAt, actorId, scene),
      audit(db, actorId, 'policy_update', `content-safety:${scene}`, time, setting),
    ]);
    if (changed?.meta.changes !== 1) fail('service_unavailable');
    return c.json(setting, 200, HEADERS);
  });

  app.get(`${PATH}/rules`, async c => {
    const { db } = await authorize(c.req.raw);
    const rows = await db.prepare('SELECT * FROM content_safety_rules ORDER BY created_at DESC,id DESC LIMIT ?')
      .bind(CONTENT_SAFETY_RULE_LIMIT + 1).all<ContentSafetyRuleRow>();
    if (rows.results.length > CONTENT_SAFETY_RULE_LIMIT) fail('service_unavailable');
    return c.json({ rules: rows.results.map(ruleView) }, 200, HEADERS);
  });

  app.post(`${PATH}/rules`, async c => {
    const { db, actorId } = await authorize(c.req.raw, true);
    const body = fields(await readJson(c.req.raw), ['kind', 'pattern', 'action', 'sceneScope', 'label', 'enabled']);
    const kind = choice(CONTENT_SAFETY_RULE_KINDS, body.kind);
    const action = choice(['block', 'review'] as const, body.action);
    const sceneScope = body.sceneScope === undefined ? '*' : body.sceneScope;
    const label = body.label === undefined ? '' : body.label;
    const enabled = body.enabled === undefined ? true : body.enabled;
    if (typeof body.pattern !== 'string' || !validContentSafetyPattern(kind, body.pattern)
        || typeof sceneScope !== 'string' || sceneScope.length > 64 || !validContentSafetySceneScope(sceneScope)
        || typeof label !== 'string' || label.length > 80 || /[\p{Cc}\p{Cf}\p{Cs}]/u.test(label)
        || typeof enabled !== 'boolean') fail('validation_failed');
    const id = crypto.randomUUID();
    const time = now();
    const at = new Date(time).toISOString();
    const [changed] = await db.batch([
      db.prepare(`INSERT INTO content_safety_rules (id,kind,pattern,action,scene_scope,label,enabled,created_at,updated_at)
        SELECT ?,?,?,?,?,?,?,?,? WHERE (SELECT count(*) FROM content_safety_rules)<?`)
        .bind(id, kind, body.pattern, action, sceneScope, label, Number(enabled), at, at, CONTENT_SAFETY_RULE_LIMIT),
      audit(db, actorId, 'rule_create', id, time, { kind, action, sceneScope, label, enabled }),
    ]);
    if (changed?.meta.changes !== 1) fail('conflict', 'The content safety rule limit was reached.');
    return c.json({ id, kind, pattern: body.pattern, action, sceneScope, label, enabled, createdAt: at, updatedAt: at }, 201, HEADERS);
  });

  app.delete(`${PATH}/rules/:id`, async c => {
    const { db, actorId } = await authorize(c.req.raw, true);
    const id = identifier(c.req.param('id'));
    const [changed] = await db.batch([
      db.prepare('DELETE FROM content_safety_rules WHERE id=?').bind(id),
      audit(db, actorId, 'rule_delete', id, now(), {}),
    ]);
    if (changed?.meta.changes !== 1) fail('not_found');
    return c.json({ id, deleted: true }, 200, HEADERS);
  });

  app.get(`${PATH}/assessments`, async c => {
    const { db } = await authorize(c.req.raw);
    const query = new URL(c.req.url).searchParams;
    for (const key of query.keys()) {
      if (!['scene', 'decision', 'page', 'pageSize'].includes(key) || query.getAll(key).length !== 1) fail('validation_failed');
    }
    const params: (string | number)[] = [];
    const filters: string[] = [];
    if (query.has('scene')) {
      params.push(choice(CONTENT_SAFETY_SCENES, query.get('scene')));
      filters.push('scene=?');
    }
    if (query.has('decision')) {
      params.push(choice(DECISIONS, query.get('decision')));
      filters.push('decision=?');
    }
    const pageNumber = (key: 'page' | 'pageSize', fallback: number, max: number) => {
      const value = query.get(key);
      if (value === null) return fallback;
      if (!/^[1-9][0-9]*$/.test(value)) fail('validation_failed');
      return integer(Number(value), max);
    };
    const page = pageNumber('page', 1, 10_000);
    const pageSize = pageNumber('pageSize', 20, 50);
    const rows = await db.prepare(`SELECT * FROM content_safety_assessments ${filters.length ? `WHERE ${filters.join(' AND ')}` : ''}
      ORDER BY created_at DESC,id DESC LIMIT ? OFFSET ?`).bind(...params, pageSize + 1, (page - 1) * pageSize).all<AssessmentRow>();
    const assessments = rows.results.slice(0, pageSize).map(row => ({
      id: row.id, scene: row.scene, targetKind: row.target_kind, targetId: row.target_id, targetRevision: row.target_revision,
      contentSha256: row.content_sha256, decision: row.decision, riskScore: row.risk_score,
      labels: JSON.parse(row.labels_json) as unknown, provider: row.provider, policyVersion: row.policy_version, createdAt: row.created_at,
    }));
    return c.json({ assessments, page, pageSize, hasMore: rows.results.length > pageSize }, 200, HEADERS);
  });
}
