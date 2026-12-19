import test from 'node:test';
import assert from 'node:assert/strict';
import { ApiFailure } from '@lwcc/edge-core/errors';
import { signStepUpAssertion } from '@lwcc/identity-protocol/step-up-assertion';
import { stepUpDigest } from '@lwcc/identity-protocol/step-up-command';
import { registerStepUpExecution } from '@lwcc/identity-protocol/step-up-execution';
import { siteStepUpConsumptionStatement } from '../src/step-up-consume.ts';
import { siteSqliteD1, seedLocalActor } from './site-local-d1.mjs';

const NOW = 1_800_000_000_000;
const secret = new TextEncoder().encode('c3-step-up-assertion-shared-secret!!');
const otherSecret = new TextEncoder().encode('different-step-up-assertion-secret-000');
const plain = value => value && { ...value };
const code = expected => error => error instanceof ApiFailure && error.code === expected;

function controlIntent() {
  return {
    contractVersion: 'lwcc.community.v2',
    action: 'moderation:configure',
    resource: { kind: 'system' },
    command: { expectedRevision: 1, moderationMode: 'post_moderation', reason: 'TEST ONLY configure' },
  };
}

function approveIntent(postId = 'post-1') {
  return {
    contractVersion: 'lwcc.community.v2',
    action: 'posts:approve',
    resource: { kind: 'post', id: postId },
    command: {
      targetContentRevision: 1, expectedStateRevision: 1, reason: 'TEST ONLY moderation',
      expectedPolicyRevision: 1, expectedGlobalModerationRevision: 1,
    },
  };
}

async function makeHandle(intent, {
  reference = 'step-up-reference-0001',
  actorId = 'admin-1', sessionPublicId = 'session-1', role = 'admin',
  iamRevision = 2, authzRevision = 2, key = 'idem-key-0001',
  issuedAt = NOW - 1000, expiresAt = NOW + 240_000,
  proofVerifiedAt = NOW - 1000, proofExpiresAt = NOW + 120_000,
  signingSecret = secret, assertionOverride, batchOrdinal, digestOverride,
} = {}) {
  const digest = digestOverride ?? await stepUpDigest(intent);
  const binding = {
    reference, userId: actorId, sessionPublicId, role, iamRevision, authzRevision,
    idempotencyKey: key, intent, commandDigest: digest, issuedAt, expiresAt,
  };
  const proof = {
    userId: actorId, sessionPublicId, role, iamRevision, authzRevision,
    action: intent.action, resource: intent.resource, commandDigest: digest,
    verifiedAt: proofVerifiedAt, expiresAt: proofExpiresAt,
  };
  const resourceId = intent.resource.kind === 'system' ? 'system' : intent.resource.id;
  const assertion = assertionOverride ?? await signStepUpAssertion(signingSecret, {
    siteKey: 'hengshan-park', action: intent.action, resourceId, commandDigest: digest,
    authzRevision, jti: reference, subjectId: actorId, issuedAt: proofVerifiedAt, expiresAt: proofExpiresAt,
  });
  return registerStepUpExecution({
    binding, proof, assertion, secret,
    ...(batchOrdinal === undefined ? {} : { batchOrdinal }),
  });
}

test('site consumption reads only local snapshot + execution handle and records full material fields', async t => {
  const db = siteSqliteD1();
  t.after(() => db.close());
  seedLocalActor(db, { revision: 2 });
  const intent = controlIntent();
  const handle = await makeHandle(intent);
  const statement = await siteStepUpConsumptionStatement(db, handle, 'operation-0001', NOW, {
    action: 'moderation:configure', resourceId: 'system',
  });
  await statement.run();
  const stored = plain(db.sqlite.prepare("SELECT * FROM site_step_up_consumptions WHERE site_key='hengshan-park'").get());
  assert.deepEqual(stored, {
    site_key: 'hengshan-park',
    reference: 'step-up-reference-0001',
    operation_id: 'operation-0001',
    actor_id: 'admin-1',
    session_public_id: 'session-1',
    actor_role: 'admin',
    iam_revision: 2,
    authz_revision: 2,
    idempotency_key: 'idem-key-0001',
    command_digest: await stepUpDigest(intent),
    manifest_json: JSON.stringify(intent),
    verified_at_ms: NOW - 1000,
    proof_expires_at_ms: NOW + 120_000,
    consumed_at_ms: NOW,
    binding_expires_at_ms: NOW + 240_000,
  });
  assert.equal(db.sqlite.prepare('SELECT count(*) AS n FROM site_authz_projection').get().n, 2);
  // No legacy identity tables exist in this fixture at all: reading them would throw.
  assert.equal(db.sqlite.prepare("SELECT count(*) AS n FROM sqlite_master WHERE name IN ('community_step_up_consumptions','community_step_up_bindings','community_authz_epoch','community_user_controls','community_capability_grants','community_grant_scopes','community_admin_key_registry')").get().n, 0);
});

test('site consumption replay is atomic on reference and operation id and rolls back with the business batch', async t => {
  const db = siteSqliteD1();
  t.after(() => db.close());
  seedLocalActor(db, { revision: 2 });
  const intent = controlIntent();
  const handle = await makeHandle(intent);
  // A business batch that fails after the consumption insert must roll it back entirely.
  const rolledBack = await siteStepUpConsumptionStatement(db, handle, 'operation-atomic', NOW, {
    action: 'moderation:configure', resourceId: 'system',
  });
  await assert.rejects(async () => db.batch([
    rolledBack,
    db.prepare("INSERT INTO site_phase_c4_schema(version,name) VALUES(2,'bad')"),
  ]), /CHECK constraint failed/);
  assert.equal(db.sqlite.prepare('SELECT count(*) AS n FROM site_step_up_consumptions').get().n, 0);

  const first = await siteStepUpConsumptionStatement(db, handle, 'operation-atomic', NOW, {
    action: 'moderation:configure', resourceId: 'system',
  });
  await db.batch([first, db.prepare("INSERT INTO performances(id,title,starts_on,source_included) VALUES('show-1','TEST ONLY','2023-05-21',1)")]);
  assert.equal(db.sqlite.prepare('SELECT count(*) AS n FROM site_step_up_consumptions').get().n, 1);

  // Same signed reference, different operation id: PK / UNIQUE(reference) rejects replay.
  const replayReference = await siteStepUpConsumptionStatement(db, handle, 'operation-other', NOW, {
    action: 'moderation:configure', resourceId: 'system',
  });
  await assert.rejects(async () => replayReference.run(), /UNIQUE constraint failed: site_step_up_consumptions/);

  // Different reference, same operation id: UNIQUE(site_key, operation_id) rejects replay.
  const handleOther = await makeHandle(controlIntent(), { reference: 'step-up-reference-0002' });
  const replayOperation = await siteStepUpConsumptionStatement(db, handleOther, 'operation-atomic', NOW, {
    action: 'moderation:configure', resourceId: 'system',
  });
  await assert.rejects(async () => replayOperation.run(), /UNIQUE constraint failed: site_step_up_consumptions/);

  // The failed replays did not disturb the durable first consumption.
  const rows = db.sqlite.prepare('SELECT reference,operation_id FROM site_step_up_consumptions').all().map(plain);
  assert.deepEqual(rows, [{ reference: 'step-up-reference-0001', operation_id: 'operation-atomic' }]);
});

test('site consumption denies by local snapshot: deny/sync-state, revision mismatch, target and self-review', async t => {
  const db = siteSqliteD1();
  t.after(() => db.close());
  seedLocalActor(db, { revision: 2 });
  const control = controlIntent();
  const consumeControl = async (handle, now = NOW) => siteStepUpConsumptionStatement(db, handle, 'operation-deny', now, {
    action: 'moderation:configure', resourceId: 'system',
  });

  // Deny override (completed) -> forbidden before any statement is built.
  db.sqlite.prepare("UPDATE site_authz_projection SET denied=1 WHERE site_key='hengshan-park' AND subject_kind='user' AND user_id='admin-1'").run();
  await assert.rejects(async () => consumeControl(await makeHandle(control)), code('forbidden'));
  assert.equal(db.sqlite.prepare('SELECT count(*) AS n FROM site_step_up_consumptions').get().n, 0);
  // Pending sync state fails closed even with denied=0, and pending+denied is forbidden too.
  db.sqlite.prepare("UPDATE site_authz_projection SET denied=0,sync_state='pending' WHERE site_key='hengshan-park' AND subject_kind='user' AND user_id='admin-1'").run();
  await assert.rejects(async () => consumeControl(await makeHandle(control)), code('forbidden'));
  db.sqlite.prepare("UPDATE site_authz_projection SET denied=1,sync_state='pending' WHERE site_key='hengshan-park' AND subject_kind='user' AND user_id='admin-1'").run();
  await assert.rejects(async () => consumeControl(await makeHandle(control)), code('forbidden'));
  seedLocalActor(db, { revision: 2 });

  // Forged / batch-child / tampered / expired / mis-targeted handles all fail as step_up_required.
  await assert.rejects(async () => consumeControl(Object.freeze({})), code('step_up_required'));
  await assert.rejects(async () => consumeControl(await makeHandle(control, { batchOrdinal: 0 })), code('step_up_required'));
  const tampered = await makeHandle(control, {
    assertionOverride: await signStepUpAssertion(otherSecret, {
      siteKey: 'hengshan-park', action: control.action, resourceId: 'system',
      commandDigest: await stepUpDigest(control), authzRevision: 2, jti: 'step-up-reference-0001',
      subjectId: 'admin-1', issuedAt: NOW - 1000, expiresAt: NOW + 120_000,
    }),
  });
  await assert.rejects(async () => consumeControl(tampered), code('step_up_required'));
  await assert.rejects(async () => consumeControl(await makeHandle(control), NOW + 120_000), code('step_up_required'));
  await assert.rejects(async () => siteStepUpConsumptionStatement(db, await makeHandle(control), 'operation-wrong-target', NOW, {
    action: 'moderation:configure', resourceId: 'other',
  }), code('step_up_required'));
  assert.equal(db.sqlite.prepare('SELECT count(*) AS n FROM site_step_up_consumptions').get().n, 0);

  // Content target checks against local tables: scope, missing target, self-review.
  db.sqlite.exec("INSERT INTO performances(id,title,starts_on,source_included) VALUES('show-1','TEST ONLY','2023-05-21',1),('show-2','TEST ONLY','2023-05-21',1)");
  db.sqlite.exec("INSERT INTO posts(id,author_id,performance_id) VALUES('post-1','author-1','show-1'),('post-self','admin-1','show-1'),('post-other','author-1','show-2')");
  const scoped = { revision: 2, grants: [{ capability: 'content:review', global: false, ids: ['show-1'] }] };
  seedLocalActor(db, scoped);
  const consumePost = async (postId, handle = makeHandle(approveIntent(postId))) => siteStepUpConsumptionStatement(
    db, await handle, `operation-${postId}`, NOW, { action: 'posts:approve', resourceId: postId },
  );
  await consumePost('post-1'); // in-scope target is accepted (statement built)
  await assert.rejects(async () => consumePost('post-other'), code('forbidden'));
  await assert.rejects(async () => consumePost('missing'), code('forbidden'));
  await assert.rejects(async () => consumePost('post-self'), code('forbidden'));

  seedLocalActor(db, { revision: 2, grants: [{ capability: 'content:review', global: true }] });
  await assert.rejects(async () => consumePost('missing'), code('not_found'));
  await assert.rejects(async () => consumePost('post-self'), code('forbidden'));
  await consumePost('post-other');
});

test('site consumption rejects a signed proof whose revision drifted from the local epoch', async t => {
  const db = siteSqliteD1();
  t.after(() => db.close());
  seedLocalActor(db, { revision: 3 });
  const handle = await makeHandle(controlIntent(), { authzRevision: 2 });
  await assert.rejects(
    async () => siteStepUpConsumptionStatement(db, handle, 'operation-drift', NOW, {
      action: 'moderation:configure', resourceId: 'system',
    }),
    code('identity_changed'),
  );
  assert.equal(db.sqlite.prepare('SELECT count(*) AS n FROM site_step_up_consumptions').get().n, 0);
});
