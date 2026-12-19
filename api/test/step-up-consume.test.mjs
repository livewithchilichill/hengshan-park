import test from 'node:test';
import assert from 'node:assert/strict';
import { ApiFailure } from '@lwcc/edge-core/errors';
import { StepUpAssertionError, signStepUpAssertion } from '@lwcc/identity-protocol/step-up-assertion';
import { assertSiteStepUpTarget, verifyConsumedStepUpAssertion } from '../src/step-up-consume.ts';

const secret = new TextEncoder().encode('c3-step-up-assertion-shared-secret!!');
const digest = 'cd'.repeat(32);
const claims = {
  siteKey: 'hengshan-park',
  action: 'posts:approve',
  resourceId: 'post-1',
  commandDigest: digest,
  authzRevision: 2,
  jti: 'jti-ref-0001',
  subjectId: 'admin-1',
  issuedAt: 1_700_000_000_000,
  expiresAt: 1_700_000_060_000,
};
const globalSnapshot = {
  userId: 'admin-1',
  sessionPublicId: 'session-1',
  denied: false,
  canCreatePosts: true,
  authzRevision: 2,
  grants: [
    { capability: 'content:review', performanceIds: null },
    { capability: 'content:hide', performanceIds: null },
    { capability: 'content:flag', performanceIds: null },
    { capability: 'performance:manage', performanceIds: null },
  ],
};
const targets = {
  async postTarget(id) {
    if (id === 'post-1') return { id, authorId: 'author-1', performanceId: 'show-1' };
    if (id === 'post-self') return { id, authorId: 'admin-1', performanceId: 'show-1' };
    if (id === 'post-other') return { id, authorId: 'author-1', performanceId: 'show-2' };
    return null;
  },
  async performanceExists(id) { return id === 'show-1'; },
  async reportTarget(id) {
    return id === 'report-1' ? { reportId: id, performanceId: 'show-1' } : null;
  },
  async appealTarget(id) {
    if (id === 'appeal-rejected') return { appealId: id, performanceId: 'show-1', authorId: 'author-1', appellantId: 'fan-1', decisionKind: 'rejected' };
    if (id === 'appeal-hidden') return { appealId: id, performanceId: 'show-1', authorId: 'author-1', appellantId: 'fan-1', decisionKind: 'hidden' };
    if (id === 'appeal-self') return { appealId: id, performanceId: 'show-1', authorId: 'author-1', appellantId: 'admin-1', decisionKind: 'rejected' };
    return null;
  },
};

function failure(code) {
  return (error) => error instanceof ApiFailure && error.code === code;
}

test('consumer verifier preserves assertion rejection codes', async () => {
  const token = await signStepUpAssertion(secret, claims);
  await assert.rejects(
    () => verifyConsumedStepUpAssertion(secret, token, { action: claims.action, resourceId: claims.resourceId }, claims.expiresAt + 1),
    (error) => error instanceof StepUpAssertionError && error.code === 'expired',
  );
  const [payload, signature] = token.split('.');
  await assert.rejects(
    () => verifyConsumedStepUpAssertion(secret, `${payload}.${signature.slice(0, -2)}aa`, {}, claims.issuedAt + 1),
    (error) => error instanceof StepUpAssertionError && error.code === 'tampered',
  );
  await assert.rejects(
    () => verifyConsumedStepUpAssertion(secret, token, { action: 'posts:hide' }, claims.issuedAt + 1),
    (error) => error instanceof StepUpAssertionError && error.code === 'action_mismatch',
  );
  await assert.rejects(
    () => verifyConsumedStepUpAssertion(secret, token, { resourceId: 'post-2' }, claims.issuedAt + 1),
    (error) => error instanceof StepUpAssertionError && error.code === 'target_mismatch',
  );
});

test('consume-time target checks cover self-review, scope, and appeal state', async () => {
  await assertSiteStepUpTarget(targets, { userId: 'admin-1', role: 'admin' }, globalSnapshot, 'posts:approve', 'post-1');
  await assert.rejects(
    () => assertSiteStepUpTarget(targets, { userId: 'admin-1', role: 'admin' }, globalSnapshot, 'posts:approve', 'post-self'),
    failure('forbidden'),
  );
  await assert.rejects(
    () => assertSiteStepUpTarget(targets, { userId: 'admin-1', role: 'admin' }, globalSnapshot, 'posts:approve', 'missing'),
    failure('not_found'),
  );
  const scoped = {
    ...globalSnapshot,
    grants: [{ capability: 'content:review', performanceIds: ['show-1'] }],
  };
  await assert.rejects(
    () => assertSiteStepUpTarget(targets, { userId: 'volunteer-1', role: 'volunteer' }, scoped, 'posts:approve', 'post-other'),
    failure('forbidden'),
  );
  await assert.rejects(
    () => assertSiteStepUpTarget(targets, { userId: 'volunteer-1', role: 'volunteer' }, scoped, 'posts:approve', 'missing'),
    failure('forbidden'),
  );
  await assert.rejects(
    () => assertSiteStepUpTarget(targets, { userId: 'admin-1', role: 'admin' }, globalSnapshot, 'appeals:review', 'appeal-hidden'),
    failure('conflict'),
  );
  await assert.rejects(
    () => assertSiteStepUpTarget(targets, { userId: 'admin-1', role: 'admin' }, globalSnapshot, 'appeals:resolve', 'appeal-rejected'),
    failure('conflict'),
  );
  await assert.rejects(
    () => assertSiteStepUpTarget(targets, { userId: 'admin-1', role: 'admin' }, globalSnapshot, 'appeals:triage', 'appeal-self'),
    failure('forbidden'),
  );
  await assert.rejects(
    () => assertSiteStepUpTarget(targets, { userId: 'admin-1', role: 'admin' }, globalSnapshot, 'performance:manage', 'missing-show'),
    failure('not_found'),
  );
});
