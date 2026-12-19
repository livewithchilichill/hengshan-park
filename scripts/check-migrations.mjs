// Standalone hengshan-park migration baseline precheck.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const dir = join(root, 'api', 'migrations');
const BASELINE = '0001_community_baseline.sql';
const files = readdirSync(dir).filter(name => /^\d{4}_.*\.sql$/.test(name)).sort();
assert.deepEqual(files, [BASELINE], 'hengshan-park must ship exactly the clean community baseline');
const db = new DatabaseSync(':memory:');
try {
  db.exec(readFileSync(join(dir, BASELINE), 'utf8'));
  const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(row => row.name));
  const triggers = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='trigger'").all().map(row => row.name));
  for (const table of [
    'performances', 'posts', 'post_revisions', 'community_comments', 'community_reports', 'community_appeals',
    'community_moderation_policy', 'community_post_states', 'community_moderation_operations',
    'community_moderation_audit', 'community_moderation_batches', 'media_assets', 'live_photo_assets',
    'motion_quota_ledger', 'site_authz_projection', 'site_authz_grant_projection', 'site_step_up_consumptions',
    'site_content_safety_audit', 'content_safety_policies', 'content_safety_rules', 'community_schema',
    'community_publication_schema', 'community_moderation_schema', 'community_comment_schema',
    'community_media_schema', 'schedule_source', 'public_authors',
  ]) assert.ok(tables.has(table), `missing community baseline table ${table}`);
  assert.ok(triggers.size > 0, 'community baseline must install its domain triggers');
  assert.deepEqual({ ...db.prepare('SELECT version, name FROM community_publication_schema').get() },
    { version: 2, name: 'lwcc.community.publication.v2' });
  assert.deepEqual({ ...db.prepare('SELECT version, name FROM community_moderation_schema').get() },
    { version: 1, name: 'lwcc.community.moderation.v2' });
  assert.deepEqual({ ...db.prepare('SELECT version, name FROM site_phase_c4_schema').get() },
    { version: 1, name: 'lwcc.site.phase-c4.v1' });
  console.log(JSON.stringify({
    precheck: 'PASS', repo: 'hengshan-park', migrations: files.length, baseline: BASELINE,
    tables: tables.size, triggers: triggers.size,
  }));
} finally {
  db.close();
}
