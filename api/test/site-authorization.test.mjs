import test from 'node:test';
import assert from 'node:assert/strict';
import { ApiFailure } from '@lwcc/edge-core/errors';
import { signSubjectSnapshot } from '@lwcc/identity-protocol/subject-snapshot';
import {
  SUBJECT_SNAPSHOT_MAX_LIFETIME_MS,
  applySignedSubjectSnapshot,
  createSubjectSnapshotProjection,
  readSiteAuthorization,
  requirePrivateSiteActor,
  siteAuthorizationReadiness,
} from '../src/db/site-authorization.ts';
import { siteSqliteD1, seedLocalActor } from './site-local-d1.mjs';

const NOW = 1_800_000_000_000;
const secret = new TextEncoder().encode('c4-site-projection-shared-secret!!');
const otherSecret = new TextEncoder().encode('another-site-projection-secret-0000');
const plain = value => value && { ...value };
const rows = (db, sql, ...params) => db.sqlite.prepare(sql).all(...params).map(plain);
const code = expected => error => error instanceof ApiFailure && error.code === expected;

function claims(overrides = {}) {
  return {
    siteKey: 'hengshan-park',
    subjectId: 'admin-1',
    sessionPublicId: 'session-1',
    role: 'admin',
    iamRevision: 2,
    authzRevision: 2,
    denied: false,
    canCreatePosts: true,
    sessionExpiresAt: NOW + 3_600_000,
    grants: [
      { capability: 'content:review', performanceIds: null },
      { capability: 'content:hide', performanceIds: ['show-1'] },
      { capability: 'content:flag', performanceIds: [] },
    ],
    issuedAt: NOW,
    expiresAt: NOW + 60_000,
    ...overrides,
  };
}

test('signed snapshot projects epoch/user/grants locally and reads back through site tables only', async t => {
  const db = siteSqliteD1();
  t.after(() => db.close());
  assert.deepEqual(await siteAuthorizationReadiness(db), { ready: true, reasons: [] });

  const signed = await signSubjectSnapshot(secret, claims());
  await applySignedSubjectSnapshot(db, signed, { secret, now: () => NOW });

  const projection = rows(db, "SELECT * FROM site_authz_projection WHERE site_key='hengshan-park' ORDER BY subject_kind,user_id");
  assert.deepEqual(projection, [
    { site_key: 'hengshan-park', subject_kind: 'epoch', user_id: '', authz_revision: 2, denied: 0, sync_state: 'completed', role: 'user' },
    { site_key: 'hengshan-park', subject_kind: 'user', user_id: 'admin-1', authz_revision: 2, denied: 0, sync_state: 'completed', role: 'admin' },
  ]);
  assert.deepEqual(rows(db, "SELECT capability,global_scope,resource_id FROM site_authz_grant_projection WHERE site_key='hengshan-park' AND user_id='admin-1' ORDER BY capability,resource_id"), [
    { capability: 'content:flag', global_scope: 0, resource_id: '' },
    { capability: 'content:hide', global_scope: 0, resource_id: 'show-1' },
    { capability: 'content:review', global_scope: 1, resource_id: '' },
  ]);
  assert.deepEqual(await siteAuthorizationReadiness(db), { ready: true, reasons: [] });

  const snapshot = await readSiteAuthorization(db, 'admin-1', 'session-1');
  assert.deepEqual({ ...snapshot, grants: snapshot.grants.map(grant => ({ ...grant })) }, {
    userId: 'admin-1', sessionPublicId: 'session-1', denied: false, canCreatePosts: true, authzRevision: 2,
    grants: [
      { capability: 'content:review', performanceIds: null },
      { capability: 'content:hide', performanceIds: ['show-1'] },
      { capability: 'content:flag', performanceIds: [] },
    ],
  });
  // Absent per-user row is the no-deny-override default, not a schema error.
  const noOverride = await readSiteAuthorization(db, 'other-user', 'session-x');
  assert.equal(noOverride.denied, false);
  assert.equal(noOverride.canCreatePosts, true);
  assert.equal(noOverride.authzRevision, 2);
  assert.deepEqual(noOverride.grants, []);

  // A later snapshot atomically replaces the subject's grants and advances the epoch.
  const next = await signSubjectSnapshot(secret, claims({ authzRevision: 3, grants: [{ capability: 'content:review', performanceIds: ['show-2'] }] }));
  await applySignedSubjectSnapshot(db, next, { secret, now: NOW });
  assert.deepEqual(rows(db, "SELECT capability,global_scope,resource_id FROM site_authz_grant_projection WHERE site_key='hengshan-park' AND user_id='admin-1'"), [
    { capability: 'content:review', global_scope: 0, resource_id: 'show-2' },
  ]);
  const advanced = await readSiteAuthorization(db, 'admin-1', 'session-1');
  assert.equal(advanced.authzRevision, 3);
  assert.deepEqual(advanced.grants.map(grant => ({ ...grant })), [{ capability: 'content:review', performanceIds: ['show-2'] }]);
  assert.equal(rows(db, 'SELECT count(*) AS n FROM site_authz_projection')[0].n, 2);
});

test('tampered, expired, wrong-site, malformed, over-long and stale snapshots fail closed without touching projection', async t => {
  const db = siteSqliteD1();
  t.after(() => db.close());
  seedLocalActor(db, { revision: 5 });
  await applySignedSubjectSnapshot(db, await signSubjectSnapshot(secret, claims({ authzRevision: 5 })), { secret, now: NOW });
  const before = rows(db, 'SELECT * FROM site_authz_projection ORDER BY subject_kind,user_id');
  const grantsBefore = rows(db, 'SELECT * FROM site_authz_grant_projection ORDER BY capability,resource_id');

  const valid = await signSubjectSnapshot(secret, claims({ authzRevision: 6 }));
  const tampered = { claims: { ...valid.claims, denied: true }, signature: valid.signature };
  await assert.rejects(async () => applySignedSubjectSnapshot(db, tampered, { secret, now: NOW }), code('service_unavailable'));

  const tamperedSignature = { claims: valid.claims, signature: `${valid.signature.slice(0, -2)}aa` };
  await assert.rejects(async () => applySignedSubjectSnapshot(db, tamperedSignature, { secret, now: NOW }), code('service_unavailable'));

  const wrongSecret = await signSubjectSnapshot(otherSecret, claims({ authzRevision: 6 }));
  await assert.rejects(async () => applySignedSubjectSnapshot(db, wrongSecret, { secret, now: NOW }), code('service_unavailable'));

  const expired = await signSubjectSnapshot(secret, claims({ authzRevision: 6, issuedAt: NOW - 120_000, expiresAt: NOW - 60_000 }));
  await assert.rejects(async () => applySignedSubjectSnapshot(db, expired, { secret, now: NOW }), code('identity_changed'));

  const wrongSite = await signSubjectSnapshot(secret, claims({ siteKey: 'other-site', authzRevision: 6 }));
  await assert.rejects(async () => applySignedSubjectSnapshot(db, wrongSite, { secret, now: NOW }), code('identity_changed'));

  await assert.rejects(async () => applySignedSubjectSnapshot(db, { claims: null, signature: 'x' }, { secret, now: NOW }), code('service_unavailable'));
  await assert.rejects(async () => applySignedSubjectSnapshot(db, {}, { secret, now: NOW }), code('service_unavailable'));

  const longLived = await signSubjectSnapshot(secret, claims({
    authzRevision: 6, issuedAt: NOW, expiresAt: NOW + SUBJECT_SNAPSHOT_MAX_LIFETIME_MS + 1,
    sessionExpiresAt: NOW + 3_600_000,
  }));
  await assert.rejects(async () => applySignedSubjectSnapshot(db, longLived, { secret, now: NOW }), code('service_unavailable'));

  // Delayed delivery of an older revision must never roll the local projection back.
  const stale = await signSubjectSnapshot(secret, claims({ authzRevision: 4, grants: [] }));
  await assert.rejects(async () => applySignedSubjectSnapshot(db, stale, { secret, now: NOW }), code('identity_changed'));

  assert.deepEqual(rows(db, 'SELECT * FROM site_authz_projection ORDER BY subject_kind,user_id'), before);
  assert.deepEqual(rows(db, 'SELECT * FROM site_authz_grant_projection ORDER BY capability,resource_id'), grantsBefore);
  assert.equal((await readSiteAuthorization(db, 'admin-1', 'session-1')).authzRevision, 5);
});

test('denied or incomplete local control state fails closed and deny projection is persisted', async t => {
  const db = siteSqliteD1();
  t.after(() => db.close());
  await applySignedSubjectSnapshot(db, await signSubjectSnapshot(secret, claims({ denied: true, canCreatePosts: false })), { secret, now: NOW });
  const deniedRow = rows(db, "SELECT denied,sync_state FROM site_authz_projection WHERE site_key='hengshan-park' AND subject_kind='user' AND user_id='admin-1'")[0];
  assert.deepEqual(deniedRow, { denied: 1, sync_state: 'completed' });
  const denied = await readSiteAuthorization(db, 'admin-1', 'session-1');
  assert.equal(denied.denied, true);
  assert.equal(denied.canCreatePosts, false);
  assert.equal(denied.authzRevision, 2);
  await assert.rejects(async () => requirePrivateSiteActor(db, 'admin-1'), code('forbidden'));

  // A completed newer snapshot clears the deny.
  await applySignedSubjectSnapshot(db, await signSubjectSnapshot(secret, claims({ authzRevision: 3 })), { secret, now: NOW });
  assert.equal((await readSiteAuthorization(db, 'admin-1', 'session-1')).denied, false);
  await requirePrivateSiteActor(db, 'admin-1');

  // Local pending sync fails closed even if denied is 0 (CHECK allows the raw row;
  // readers must still deny) and pending requires denied to be the only legal shape.
  db.sqlite.prepare("UPDATE site_authz_projection SET denied=0,sync_state='pending' WHERE site_key='hengshan-park' AND subject_kind='user' AND user_id='admin-1'").run();
  const pending = await readSiteAuthorization(db, 'admin-1', 'session-1');
  assert.equal(pending.denied, true);
  assert.equal(pending.canCreatePosts, false);
  await assert.rejects(async () => requirePrivateSiteActor(db, 'admin-1'), code('forbidden'));
  db.sqlite.prepare("UPDATE site_authz_projection SET denied=1,sync_state='pending' WHERE site_key='hengshan-park' AND subject_kind='user' AND user_id='admin-1'").run();
  await assert.rejects(async () => requirePrivateSiteActor(db, 'admin-1'), code('forbidden'));
});

test('missing schema, missing marker and corrupt local grant rows fail closed', async t => {
  const empty = siteSqliteD1({ schema: null });
  t.after(() => empty.close());
  assert.deepEqual(await siteAuthorizationReadiness(empty), { ready: false, reasons: ['schema_missing_or_incompatible'] });
  await assert.rejects(async () => readSiteAuthorization(empty, 'admin-1', 'session-1'), code('service_unavailable'));
  await assert.rejects(async () => applySignedSubjectSnapshot(empty, { claims: claims(), signature: 'a'.repeat(43) }, { secret, now: NOW }), code('service_unavailable'));

  const noMarker = siteSqliteD1();
  t.after(() => noMarker.close());
  seedLocalActor(noMarker);
  noMarker.sqlite.exec('DELETE FROM site_phase_c4_schema');
  assert.deepEqual(await siteAuthorizationReadiness(noMarker), { ready: false, reasons: ['schema_missing_or_incompatible'] });
  await assert.rejects(async () => readSiteAuthorization(noMarker, 'admin-1', 'session-1'), error => error instanceof ApiFailure && /migration is missing or incompatible/.test(error.message));

  const corrupt = siteSqliteD1();
  t.after(() => corrupt.close());
  seedLocalActor(corrupt);
  corrupt.sqlite.prepare("INSERT INTO site_authz_grant_projection(site_key,user_id,capability,global_scope,resource_id) VALUES('hengshan-park','admin-1','content:review',0,'bad id!')").run();
  await assert.rejects(async () => readSiteAuthorization(corrupt, 'admin-1', 'session-1'), code('service_unavailable'));

  const mixed = siteSqliteD1();
  t.after(() => mixed.close());
  seedLocalActor(mixed);
  mixed.sqlite.prepare("INSERT INTO site_authz_grant_projection(site_key,user_id,capability,global_scope,resource_id) VALUES('hengshan-park','admin-1','content:review',0,'show-1')").run();
  await assert.rejects(async () => readSiteAuthorization(mixed, 'admin-1', 'session-1'), code('service_unavailable'));

  const invalidCapability = siteSqliteD1();
  t.after(() => invalidCapability.close());
  seedLocalActor(invalidCapability, { grants: [] });
  invalidCapability.sqlite.prepare("INSERT INTO site_authz_grant_projection(site_key,user_id,capability,global_scope,resource_id) VALUES('hengshan-park','admin-1','not:a:capability',1,'')").run();
  await assert.rejects(async () => readSiteAuthorization(invalidCapability, 'admin-1', 'session-1'), code('service_unavailable'));
});

test('createSubjectSnapshotProjection implements the protocol port with the shared secret', async t => {
  const db = siteSqliteD1();
  t.after(() => db.close());
  const projection = createSubjectSnapshotProjection(db, { secret, now: () => NOW });
  assert.equal(typeof projection.accept, 'function');
  await projection.accept(await signSubjectSnapshot(secret, claims({ authzRevision: 7 })));
  assert.equal((await readSiteAuthorization(db, 'admin-1', 'session-1')).authzRevision, 7);
  const wrong = createSubjectSnapshotProjection(db, { secret: otherSecret, now: () => NOW });
  await assert.rejects(async () => wrong.accept(await signSubjectSnapshot(secret, claims({ authzRevision: 8 }))), code('service_unavailable'));
  assert.equal((await readSiteAuthorization(db, 'admin-1', 'session-1')).authzRevision, 7);
});
