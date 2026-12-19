import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isUnsubmittedCurrent,
  postEditAuthorizationTarget,
  postEditDetailItem,
  postEditRecordId,
  samePostEditSnapshot,
  supportsReplacementBatch,
} from '../src/post-edit-domain.ts';

const base = {
  contractVersion: 'lwcc.community.v2',
  schemaVersion: 'lwcc.posts.edit.v1',
  postId: 'post-replacement',
  performanceId: 'show-1',
  authorId: 'author-1',
  status: 'published',
  stateRevision: 5,
  publicationRule: 'reviewed_replacement',
  firstPublishedAt: '2026-10-15T00:00:00.000Z',
  createdAt: '2026-10-14T00:00:00.000Z',
  updatedAt: '2026-10-16T00:00:00.000Z',
  current: { revision: 2, reviewState: 'not_submitted' },
  public: {
    revision: 1,
    body: 'Published body',
    cover: null,
    attachmentIds: [],
    publicationRule: 'reviewed_replacement',
    publicationBasis: 'human_approved',
    submittedPolicy: {
      mode: 'pre_moderation',
      source: 'global',
      performancePolicyRevision: 1,
      globalModerationRevision: 1,
    },
  },
};

test('mixed revision rows use the backend postId and retain an explicit kind', () => {
  const row = { kind: 'revision', post: structuredClone(base) };
  assert.equal(postEditRecordId(row), 'post-replacement');
  assert.equal(row.kind, 'revision');
});

test('authorization receives only the fields consumed by the existing moderation guard', () => {
  assert.deepEqual(postEditAuthorizationTarget(base), {
    performanceId: 'show-1',
    authorId: 'author-1',
    status: 'published',
    reviewState: 'not_submitted',
  });
});

test('unsubmitted current is detected without reading private content fields', () => {
  assert.equal(isUnsubmittedCurrent(base.current), true);
  assert.equal(isUnsubmittedCurrent({ ...base.current, body: 'must not be trusted' }), false);
});

test('snapshot comparison detects a CAS-relevant detail change', () => {
  assert.equal(samePostEditSnapshot(base, structuredClone(base)), true);
  assert.equal(samePostEditSnapshot(base, { ...structuredClone(base), stateRevision: 6 }), false);
});

test('replacement revisions never enter legacy batch', () => {
  assert.equal(supportsReplacementBatch({ kind: 'revision', post: base }), false);
});

test('Refine detail record id is removed before strict command parsing', () => {
  const item = postEditDetailItem({ ...structuredClone(base), id: base.postId });
  assert.equal(Object.hasOwn(item, 'id'), false);
  assert.equal(item.postId, base.postId);
});
