import type { StepUpRepository } from '@lwcc/edge-core/core-ports';
import type { SiteStepUpRepository, SiteStepUpTargetRepository } from '../ports.ts';

type StepUpTargets = Required<Pick<SiteStepUpTargetRepository, 'postTarget' | 'performanceExists' | 'reportTarget' | 'appealTarget'>>;

export function createStepUpTargetRepository(db: D1Database): StepUpTargets {
  const primary = () => db.withSession('first-primary');
  return {
    async postTarget(id) {
      const row = await primary().prepare(`SELECT p.id,p.author_id,p.performance_id FROM posts p
        JOIN performances f ON f.id=p.performance_id WHERE p.id=?`).bind(id).first<{ id: string; author_id: string; performance_id: string }>();
      return row ? { id: row.id, authorId: row.author_id, performanceId: row.performance_id } : null;
    },
    async performanceExists(id) {
      return Boolean(await primary().prepare('SELECT 1 FROM performances WHERE id=?').bind(id).first());
    },
    async reportTarget(id) {
      const row = await primary().prepare(`SELECT r.report_id,
        CASE r.target_kind WHEN 'post' THEN (SELECT performance_id FROM posts WHERE id=r.target_id)
          ELSE (SELECT p.performance_id FROM community_comments c JOIN posts p ON p.id=c.post_id WHERE c.id=r.target_id)
          END AS performance_id
        FROM community_reports r WHERE r.report_id=?`).bind(id).first<{ report_id: string; performance_id: string | null }>();
      return row && row.performance_id !== null ? { reportId: row.report_id, performanceId: row.performance_id } : null;
    },
    async appealTarget(id) {
      const row = await primary().prepare(`SELECT a.appeal_id, a.appellant_id, a.decision_kind,
        a.performance_id,
        CASE a.target_kind WHEN 'post' THEN (SELECT author_id FROM posts WHERE id=a.target_id)
          ELSE (SELECT author_id FROM community_comments WHERE id=a.target_id)
          END AS author_id
        FROM community_appeals a WHERE a.appeal_id=?`).bind(id).first<{
        appeal_id: string;
        appellant_id: string;
        decision_kind: 'rejected' | 'hidden';
        performance_id: string;
        author_id: string | null;
      }>();
      return row && row.author_id !== null
        ? {
            appealId: row.appeal_id,
            performanceId: row.performance_id,
            authorId: row.author_id,
            appellantId: row.appellant_id,
            decisionKind: row.decision_kind,
          }
        : null;
    },
  };
}

// First-station media task lookups used by the identity step-up engine's
// `media:retry` existing-target check. They read only first-station content.
function createSiteMediaTaskTargets(db: D1Database): Required<Pick<SiteStepUpTargetRepository, 'mediaTaskTarget' | 'mediaTaskExists'>> {
  const primary = () => db.withSession('first-primary');
  return {
    async mediaTaskTarget(id) {
      const row = await primary().prepare('SELECT task_id, asset_id FROM media_outbox_events WHERE task_id=?')
        .bind(id).first<{ task_id: string; asset_id: string }>();
      return row ? { taskId: row.task_id, assetId: row.asset_id } : null;
    },
    async mediaTaskExists(id) {
      return Boolean(await primary().prepare('SELECT 1 FROM media_outbox_events WHERE task_id=?').bind(id).first());
    },
  };
}

/**
 * Wrap an identity-owned StepUpRepository with first-station target lookups.
 * The base repository (bindings, readiness, issuance) stays in project-60;
 * this package only contributes reads of its own content tables so the
 * issuer can resolve site targets and verify media tasks exist.
 */
export function withSiteStepUpTargets(base: StepUpRepository, db: D1Database): SiteStepUpRepository {
  const targets = createStepUpTargetRepository(db);
  const media = createSiteMediaTaskTargets(db);
  return {
    readiness: () => base.readiness(),
    getByKey: (userId, key) => base.getByKey(userId, key),
    getByReference: (userId, reference) => base.getByReference(userId, reference),
    create: (value) => base.create(value),
    postTarget: (id) => targets.postTarget(id),
    performanceExists: (id) => targets.performanceExists(id),
    reportTarget: (id) => targets.reportTarget(id),
    appealTarget: (id) => targets.appealTarget(id),
    mediaTaskTarget: (id) => media.mediaTaskTarget(id),
    mediaTaskExists: (id) => media.mediaTaskExists(id),
  };
}
