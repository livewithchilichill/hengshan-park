import { DatabaseSync } from 'node:sqlite';

// Local site_* projection schema matching 0039, plus the first-station content
// tables touched by consume-time target/self-review checks.
export const SITE_LOCAL_SCHEMA_SQL = `
CREATE TABLE site_grant_scopes (
  site_key TEXT NOT NULL CHECK(length(site_key) BETWEEN 1 AND 64),
  user_id TEXT NOT NULL,
  capability TEXT NOT NULL CHECK(capability IN ('content:review','content:flag','content:hide','performance:manage')),
  resource_id TEXT NOT NULL CHECK(length(resource_id) BETWEEN 1 AND 128),
  PRIMARY KEY (site_key, user_id, capability, resource_id)
);
CREATE TABLE site_authz_projection (
  site_key TEXT NOT NULL CHECK(site_key = 'hengshan-park'),
  subject_kind TEXT NOT NULL CHECK(subject_kind IN ('epoch','user')),
  user_id TEXT NOT NULL DEFAULT '',
  authz_revision INTEGER NOT NULL CHECK(authz_revision >= 1),
  denied INTEGER NOT NULL DEFAULT 0 CHECK(denied IN (0,1)),
  sync_state TEXT NOT NULL DEFAULT 'completed' CHECK(sync_state IN ('pending','completed')),
  role TEXT NOT NULL DEFAULT 'user' CHECK(role IN ('user','volunteer','admin')),
  PRIMARY KEY (site_key, subject_kind, user_id)
);
CREATE TABLE site_authz_grant_projection (
  site_key TEXT NOT NULL CHECK(site_key = 'hengshan-park'),
  user_id TEXT NOT NULL,
  capability TEXT NOT NULL,
  global_scope INTEGER NOT NULL CHECK(global_scope IN (0,1)),
  resource_id TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (site_key, user_id, capability, resource_id)
);
CREATE TABLE site_step_up_consumptions (
  site_key TEXT NOT NULL CHECK(site_key = 'hengshan-park'),
  reference TEXT NOT NULL,
  operation_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  session_public_id TEXT NOT NULL,
  actor_role TEXT NOT NULL,
  iam_revision INTEGER NOT NULL,
  authz_revision INTEGER NOT NULL,
  idempotency_key TEXT NOT NULL,
  command_digest TEXT NOT NULL,
  manifest_json TEXT NOT NULL,
  verified_at_ms INTEGER NOT NULL,
  proof_expires_at_ms INTEGER NOT NULL,
  consumed_at_ms INTEGER NOT NULL,
  binding_expires_at_ms INTEGER NOT NULL,
  PRIMARY KEY (site_key, reference),
  UNIQUE (reference),
  UNIQUE (site_key, operation_id)
);
CREATE TABLE site_admin_key_projection (
  site_key TEXT NOT NULL CHECK(site_key = 'hengshan-park'),
  actor_id TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  operation_id TEXT NOT NULL,
  family TEXT NOT NULL CHECK(family IN ('moderation','control')),
  action TEXT NOT NULL,
  target_id TEXT NOT NULL,
  command_digest TEXT NOT NULL,
  manifest_json TEXT NOT NULL,
  accepted_at_ms INTEGER NOT NULL,
  PRIMARY KEY (site_key, actor_id, idempotency_key),
  UNIQUE (site_key, operation_id)
);
CREATE TABLE site_phase_c4_schema (
  version INTEGER PRIMARY KEY CHECK(version = 1),
  name TEXT NOT NULL CHECK(name = 'lwcc.site.phase-c4.v1')
);
INSERT OR IGNORE INTO site_phase_c4_schema(version, name) VALUES (1, 'lwcc.site.phase-c4.v1');
CREATE TRIGGER site_authz_projection_revision_guard BEFORE UPDATE OF authz_revision ON site_authz_projection
WHEN NEW.authz_revision < OLD.authz_revision
BEGIN SELECT RAISE(ABORT,'site authz revision rollback'); END;
CREATE TABLE performances (
  id TEXT PRIMARY KEY, title TEXT NOT NULL DEFAULT 'TEST ONLY', starts_on TEXT NOT NULL DEFAULT '2023-05-21',
  source_included INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE posts (id TEXT PRIMARY KEY, author_id TEXT NOT NULL, performance_id TEXT NOT NULL);
CREATE TABLE community_reports (report_id TEXT PRIMARY KEY, target_kind TEXT NOT NULL, target_id TEXT NOT NULL);
CREATE TABLE community_appeals (
  appeal_id TEXT PRIMARY KEY, appellant_id TEXT NOT NULL, decision_kind TEXT NOT NULL, performance_id TEXT NOT NULL,
  target_kind TEXT NOT NULL, target_id TEXT NOT NULL
);
`;

export function siteSqliteD1({ schema = SITE_LOCAL_SCHEMA_SQL } = {}) {
  const sqlite = new DatabaseSync(':memory:');
  if (schema) sqlite.exec(schema);
  let primaryReads = 0;
  function statement(sql, parameters = []) {
    const prepared = sqlite.prepare(sql);
    async function run() {
      if (prepared.columns().length === 0) {
        return { success: true, results: [], meta: { changes: Number(prepared.run(...parameters).changes) } };
      }
      const results = prepared.all(...parameters);
      const readonly = /^\s*(?:SELECT|PRAGMA)\b/i.test(sql);
      const changes = readonly ? 0 : sqlite.prepare('SELECT changes() AS n').get().n;
      return { success: true, results, meta: { changes } };
    }
    return {
      bind(...values) { return statement(sql, values); },
      async first(column) { const row = prepared.get(...parameters); return column ? row?.[column] ?? null : row ?? null; },
      all: run,
      run,
    };
  }
  const db = {
    sqlite,
    prepare: statement,
    withSession(constraint) {
      if (constraint !== 'first-primary') throw new Error('Primary session required');
      primaryReads++;
      return db;
    },
    get primaryReads() { return primaryReads; },
    async batch(statements) {
      sqlite.exec('BEGIN');
      try {
        const result = [];
        for (const item of statements) result.push(await item.run());
        sqlite.exec('COMMIT');
        return result;
      } catch (error) {
        sqlite.exec('ROLLBACK');
        throw error;
      }
    },
    close() { sqlite.close(); },
  };
  return db;
}

export function seedLocalActor(db, {
  actorId = 'admin-1', sessionPublicId = 'session-1', revision = 2, role = 'admin', denied = 0,
  syncState = 'completed', grants = [{ capability: 'content:review', global: true }],
} = {}) {
  const sqlite = db.sqlite;
  sqlite.prepare(`INSERT INTO site_authz_projection(site_key,subject_kind,user_id,authz_revision,denied,sync_state,role)
    VALUES('hengshan-park','epoch','',?,0,'completed','user')
    ON CONFLICT(site_key,subject_kind,user_id) DO UPDATE SET authz_revision=excluded.authz_revision`).run(revision);
  sqlite.prepare(`INSERT INTO site_authz_projection(site_key,subject_kind,user_id,authz_revision,denied,sync_state,role)
    VALUES('hengshan-park','user',?,?,?,?,?)
    ON CONFLICT(site_key,subject_kind,user_id) DO UPDATE SET authz_revision=excluded.authz_revision,
      denied=excluded.denied,sync_state=excluded.sync_state,role=excluded.role`)
    .run(actorId, revision, denied, syncState, role);
  sqlite.prepare("DELETE FROM site_authz_grant_projection WHERE site_key='hengshan-park' AND user_id=?").run(actorId);
  for (const grant of grants) {
    if (grant.global) {
      sqlite.prepare(`INSERT INTO site_authz_grant_projection(site_key,user_id,capability,global_scope,resource_id)
        VALUES('hengshan-park',?,?,1,'')`).run(actorId, grant.capability);
    } else {
      const ids = grant.ids ?? [];
      if (ids.length === 0) {
        sqlite.prepare(`INSERT INTO site_authz_grant_projection(site_key,user_id,capability,global_scope,resource_id)
          VALUES('hengshan-park',?,?,0,'')`).run(actorId, grant.capability);
      } else {
        for (const id of ids) {
          sqlite.prepare(`INSERT INTO site_authz_grant_projection(site_key,user_id,capability,global_scope,resource_id)
            VALUES('hengshan-park',?,?,0,?)`).run(actorId, grant.capability, id);
        }
      }
    }
  }
}
