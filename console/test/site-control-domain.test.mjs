import test from 'node:test';
import assert from 'node:assert/strict';
import { COMMUNITY_CONTRACT_VERSION as version, ROLE_CAPABILITY_CEILINGS } from '@lwcc/contracts/v2';
import { consoleHost } from '@lwcc/console-sdk';
import {
  canControlSite, parseSiteControlInput, siteControlEndpoint, siteControlResource,
  confirmSiteControlReceipt, confirmSiteControlOperation,
} from '../src/site-control-domain.ts';

const AdminApiError = consoleHost().AdminApiError;
const stamp = '2026-10-23T00:00:00.000Z';
const identity = {
  user: { id: 'admin-1', displayName: 'Admin' }, sessionPublicId: 'session-1', role: 'admin', iamRevision: 2,
  capabilities: [...ROLE_CAPABILITY_CEILINGS.admin],
  grants: ROLE_CAPABILITY_CEILINGS.admin.map(capability => ({ capability, performanceIds: null })),
  authzRevision: 3, stepUpExpiresAt: null,
};
const commands = {
  'performance:manage': { expectedPolicyRevision: 4, expectedGlobalModerationRevision: 7, moderationMode: null, reason: 'Evidence checked' },
  'moderation:configure': { expectedRevision: 4, moderationMode: 'pre_moderation', reason: 'Evidence checked' },
};
const input = action => ({ action, targetId: action === 'moderation:configure' ? null : 'show-1', command: structuredClone(commands[action]) });
function receipt(action, revision = 5) {
  return { contractVersion: version, operationId: 'operation-1', outcome: 'applied', appliedAt: stamp, replayed: false, action,
    target: action === 'performance:manage' ? { kind: 'performance', performanceId: 'show-1' } : { kind: 'global' }, revision };
}
const invalidInput = value => value instanceof AdminApiError && value.code === 'validation_failed' && value.statusCode === 400;
const invalidResponse = value => value instanceof AdminApiError && value.code === 'invalid_response';

for (const action of Object.keys(commands)) {
  test(`${action} parses on the site control domain and binds the policy receipt`, () => {
    const source = input(action);
    assert.deepEqual(parseSiteControlInput(source, identity), source);
    assert.equal(canControlSite(identity, action, source.targetId), true);
    assert.deepEqual(confirmSiteControlReceipt(receipt(action), source), receipt(action));
    const operation = { operationId: 'operation-1', action, state: 'applied', receipt: receipt(action), updatedAt: stamp };
    assert.deepEqual(confirmSiteControlOperation(operation, source, 'operation-1'), operation);
  });
}

test('site endpoints and resources stay on the first-station policy paths', () => {
  assert.deepEqual(siteControlEndpoint('performance:manage', 'show-1'), { path: '/api/admin/performances/show-1/policy', method: 'PUT' });
  assert.deepEqual(siteControlResource('performance:manage', 'show-1'), { kind: 'performance', id: 'show-1' });
  assert.deepEqual(siteControlEndpoint('moderation:configure', null), { path: '/api/admin/policies/moderation', method: 'PUT' });
  assert.deepEqual(siteControlResource('moderation:configure', null), { kind: 'system' });
  assert.throws(() => siteControlEndpoint('users:ban', 'user-1'), invalidInput);
  assert.throws(() => siteControlEndpoint('moderation:configure', 'show-1'), invalidInput);
});

test('performance scope is exact and empty scopes grant nothing', () => {
  const scoped = { ...identity, capabilities: ['performance:manage'], grants: [{ capability: 'performance:manage', performanceIds: ['show-1'] }] };
  assert.equal(canControlSite(scoped, 'performance:manage', 'show-1'), true);
  assert.equal(canControlSite(scoped, 'performance:manage', 'show-2'), false);
  assert.equal(canControlSite({ ...scoped, grants: [{ capability: 'performance:manage', performanceIds: [] }] }, 'performance:manage', 'show-1'), false);
  assert.equal(canControlSite(scoped, 'moderation:configure', null), false);
});

test('policy commands keep explicit inheritance and same-value revisions', () => {
  assert.equal(parseSiteControlInput(input('performance:manage'), identity).command.moderationMode, null);
  const source = input('performance:manage');
  delete source.command.expectedGlobalModerationRevision;
  assert.throws(() => parseSiteControlInput(source, identity), invalidInput);
  const global = input('moderation:configure');
  global.command.moderationMode = null;
  assert.throws(() => parseSiteControlInput(global, identity), invalidInput);
  assert.equal(confirmSiteControlReceipt(receipt('performance:manage', 4), input('performance:manage')).revision, 4);
  assert.throws(() => confirmSiteControlReceipt(receipt('performance:manage', 6), input('performance:manage')), invalidResponse);
  assert.throws(() => confirmSiteControlReceipt({ ...receipt('performance:manage'), target: { kind: 'global' } }, input('performance:manage')), invalidResponse);
});
