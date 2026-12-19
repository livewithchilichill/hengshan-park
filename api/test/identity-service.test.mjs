import test from 'node:test';
import assert from 'node:assert/strict';
import { IAM_BRIDGE_VERSION } from '@lwcc/contracts/v2';
import { ApiFailure } from '@lwcc/edge-core/errors';
import { HENGSHAN_PARK_SITE_KEY } from '@lwcc/identity-protocol/site-key';
import { signSubjectSnapshot } from '@lwcc/identity-protocol/subject-snapshot';
import { signStepUpAssertion } from '@lwcc/identity-protocol/step-up-assertion';
import { stepUpAssertionJti } from '@lwcc/identity-protocol/step-up-assertion-issuer';
import { stepUpDigest } from '@lwcc/identity-protocol/step-up-wire';
import {
  INTERNAL_IDENTITY_SERVICE_PATHS, INTERNAL_SERVICE_VERSION, INTERNAL_SERVICES,
  createSignedInternalResponse, encodeInternalJson, parseInternalJson,
  pickAllowlistedHeaders, verifyInternalServiceRequest, IDENTITY_PROXY_REQUEST_HEADERS,
} from '@lwcc/identity-protocol/internal-service';
import { createIdentityServiceConnector } from '../src/identity-service.ts';

const NOW = 1_800_000_000_000;
const INTERNAL_SECRET = 'TEST ONLY identity client transport secret 0123456789';
const SNAPSHOT_SECRET = new TextEncoder().encode('TEST ONLY identity client snapshot secret 0123456789!!');
const COOKIE = 'lwc_session=valid-session';
const REFERENCE = 'a'.repeat(42) + 'A';
const KEY = 'identity-service-key-0001';
const CSRF = 'csrf-token-valid';

function principal(overrides = {}) {
  return {
    bridgeVersion: IAM_BRIDGE_VERSION,
    userId: 'admin-1',
    displayName: 'Admin One',
    sessionPublicId: 'session-1',
    role: 'admin',
    active: true,
    sessionExpiresAt: NOW + 3_600_000,
    iamRevision: 2,
    permissions: ['ugc:read', 'ugc:create', 'ugc:manage-own'],
    stepUp: null,
    ...overrides,
  };
}

function banIntent() {
  return {
    contractVersion: 'lwcc.community.v2',
    action: 'users:ban',
    resource: { kind: 'user', id: 'target-1' },
    command: { expectedUserControlRevision: 0, reason: 'TEST ONLY identity client' },
  };
}

function fetcherFor(handler) {
  return {
    async fetch(input, init = {}) {
      const request = input instanceof Request ? input : new Request(input, init);
      return handler(request);
    },
  };
}

async function fixture() {
  const intent = banIntent();
  const digest = await stepUpDigest(intent);
  const binding = {
    reference: REFERENCE, userId: 'admin-1', sessionPublicId: 'session-1', role: 'admin',
    iamRevision: 2, authzRevision: 5, idempotencyKey: KEY, intent, commandDigest: digest,
    issuedAt: NOW - 10_000, expiresAt: NOW + 240_000,
  };
  const proof = {
    userId: 'admin-1', sessionPublicId: 'session-1', role: 'admin', iamRevision: 2, authzRevision: 5,
    action: intent.action, resource: intent.resource, commandDigest: digest,
    verifiedAt: NOW - 1_000, expiresAt: NOW + 120_000,
  };
  const assertion = await signStepUpAssertion(SNAPSHOT_SECRET, {
    siteKey: 'passport', action: intent.action, resourceId: 'target-1', commandDigest: digest,
    authzRevision: 5, jti: stepUpAssertionJti(REFERENCE), subjectId: 'admin-1',
    issuedAt: NOW - 1_000, expiresAt: NOW + 120_000,
  });
  const execution = {
    reference: REFERENCE, actorId: 'admin-1', sessionPublicId: 'session-1', actorRole: 'admin',
    iamRevision: 2, authzRevision: 5, idempotencyKey: KEY, commandDigest: digest,
    manifestJson: JSON.stringify(intent), verifiedAtMs: NOW - 1_000,
    proofExpiresAtMs: NOW + 120_000, bindingExpiresAtMs: NOW + 240_000,
    action: intent.action, resourceId: 'target-1',
  };
  const state = {
    current: principal(),
    snapshotClaims: {
      siteKey: HENGSHAN_PARK_SITE_KEY, subjectId: 'admin-1', sessionPublicId: 'session-1',
      role: 'admin', iamRevision: 2, authzRevision: 5, denied: false, canCreatePosts: true,
      sessionExpiresAt: NOW + 3_600_000, grants: [{ capability: 'users:suspend', performanceIds: null }],
      issuedAt: NOW, expiresAt: NOW + 30_000,
    },
    binding, proof, assertion, execution, intent,
    tamperSnapshot: false, tamperAssertion: false, badExecution: false,
    fail500: false, redirectProxy: false, neverResolve: false,
    calls: { session: 0, csrf: 0, stepUpResolve: 0, binding: 0, readiness: 0, proxy: 0 },
    seenProxy: null,
  };
  const handler = async request => {
    const verified = await verifyInternalServiceRequest(request, {
      service: INTERNAL_SERVICES.identity, secret: INTERNAL_SECRET, now: () => NOW,
    });
    const reply = (status, value) => createSignedInternalResponse({
      request: verified, secret: INTERNAL_SECRET, status, now: () => NOW,
      headers: { 'Content-Type': 'application/json' }, body: encodeInternalJson(value),
    });
    switch (verified.operation) {
      case 'session_authorize': {
        state.calls.session++;
        if (state.fail500) return reply(503, { error: { code: 'service_unavailable', message: 'down' } });
        if (verified.headers.get('cookie') !== COOKIE) {
          return reply(401, { error: { code: 'unauthenticated', message: 'Sign in is required.' } });
        }
        let snapshot = await signSubjectSnapshot(SNAPSHOT_SECRET, state.snapshotClaims);
        if (state.tamperSnapshot) snapshot = { ...snapshot, signature: snapshot.signature.slice(0, -2) + (snapshot.signature.endsWith('AA') ? 'BB' : 'AA') };
        return reply(200, { contractVersion: INTERNAL_SERVICE_VERSION, principal: state.current, snapshot });
      }
      case 'csrf_verify': {
        state.calls.csrf++;
        if (state.fail500) return reply(503, { error: { code: 'service_unavailable', message: 'down' } });
        const body = parseInternalJson(verified.body);
        return reply(200, {
          contractVersion: INTERNAL_SERVICE_VERSION,
          valid: verified.headers.get('cookie') === COOKIE && body.csrfToken === CSRF,
        });
      }
      case 'step_up_resolve': {
        state.calls.stepUpResolve++;
        if (state.fail500) return reply(503, { error: { code: 'service_unavailable', message: 'down' } });
        const assertion = state.tamperAssertion ? state.assertion.slice(0, -2) + 'aa' : state.assertion;
        const execution = state.badExecution ? { ...state.execution, commandDigest: '0'.repeat(64) } : state.execution;
        return reply(200, {
          contractVersion: INTERNAL_SERVICE_VERSION,
          principal: { ...state.current, stepUp: state.proof },
          proof: state.proof, binding: state.binding, assertion, execution,
        });
      }
      case 'step_up_binding': {
        state.calls.binding++;
        if (state.fail500) return reply(503, { error: { code: 'service_unavailable', message: 'down' } });
        const body = parseInternalJson(verified.body);
        const match = body.reference === REFERENCE || body.key === KEY;
        return reply(200, { contractVersion: INTERNAL_SERVICE_VERSION, binding: match ? state.binding : null });
      }
      case 'step_up_readiness': {
        state.calls.readiness++;
        if (state.fail500) return reply(503, { error: { code: 'service_unavailable', message: 'down' } });
        return reply(200, { contractVersion: INTERNAL_SERVICE_VERSION, ready: true, reasons: [] });
      }
      case 'proxy': {
        state.calls.proxy++;
        state.seenProxy = {
          method: verified.method, path: verified.publicPath, search: verified.search,
          headers: pickAllowlistedHeaders(verified.headers, IDENTITY_PROXY_REQUEST_HEADERS), body: verified.body,
        };
        if (state.redirectProxy) return new Response(null, { status: 302, headers: { Location: 'https://evil.example/' } });
        if (state.fail500) return reply(503, { error: { code: 'service_unavailable', message: 'down' } });
        return createSignedInternalResponse({
          request: verified, secret: INTERNAL_SECRET, status: 200, now: () => NOW,
          headers: {
            'Content-Type': 'application/json', 'Set-Cookie': 'lwc_session=new; Path=/',
            'Cache-Control': 'no-store', Location: '/should-not-pass', 'X-Evil': 'drop',
          },
          body: encodeInternalJson({ ok: true }),
        });
      }
      default:
        return reply(404, { error: { code: 'not_found', message: 'missing' } });
    }
  };
  return { state, handler };
}

test('identity connector fails closed when the Service Binding or secrets are missing', async () => {
  const missing = createIdentityServiceConnector({});
  assert.equal(missing.available, false);
  await assert.rejects(missing.iam.authenticate(new Request('https://api.livewith.cc/api/community/me')),
    error => error instanceof ApiFailure && error.code === 'service_unavailable');
  await assert.rejects(missing.stepUpRepository.readiness(), error => error instanceof ApiFailure && error.code === 'service_unavailable');
  await assert.rejects(missing.proxy(new Request('https://api.livewith.cc/api/auth/session')),
    error => error instanceof ApiFailure && error.code === 'service_unavailable');
  const shortSecret = createIdentityServiceConnector({
    service: { async fetch() { return new Response(); } }, secret: 'short', snapshotSecret: new Uint8Array(8),
  });
  assert.equal(shortSecret.available, false);
});

test('identity connector authenticates live session, verifies signed snapshot and refreshes on every resolve', async () => {
  const { state, handler } = await fixture();
  const connector = createIdentityServiceConnector({
    service: fetcherFor(handler), secret: INTERNAL_SECRET, snapshotSecret: SNAPSHOT_SECRET, now: () => NOW,
  });
  assert.equal(connector.available, true);
  const request = new Request('https://api.livewith.cc/api/admin/moderation', {
    headers: { Cookie: COOKIE, Origin: 'https://dashboard.livewith.cc', 'X-Evil': 'drop' },
  });
  const p = await connector.iam.authenticate(request);
  assert.equal(p?.userId, 'admin-1');
  assert.equal(p?.stepUp, null);
  assert.equal(state.calls.session, 1);
  const signed = await connector.identityAuthorization.resolve(p);
  assert.equal(signed.claims.authzRevision, 5);
  assert.equal(state.calls.session, 2, 'snapshot resolution performs another live identity call');

  // Canonical revision / revocation changes are returned immediately without cache reuse.
  state.snapshotClaims = { ...state.snapshotClaims, authzRevision: 8, denied: true, canCreatePosts: false, expiresAt: NOW + 60_000 };
  const next = await connector.identityAuthorization.resolve(p);
  assert.equal(next.claims.authzRevision, 8);
  assert.equal(next.claims.denied, true);
  assert.equal(state.calls.session, 3);

  // A live role change invalidates the bound principal.
  state.current = principal({ role: 'user' });
  state.snapshotClaims = { ...state.snapshotClaims, role: 'user', expiresAt: NOW + 60_000 };
  await assert.rejects(connector.identityAuthorization.resolve(p),
    error => error instanceof ApiFailure && error.code === 'identity_changed');
});

test('identity connector rejects tampered/expired snapshots, bad signatures, unavailable upstreams and timeouts', async () => {
  const { state, handler } = await fixture();
  const connector = createIdentityServiceConnector({
    service: fetcherFor(handler), secret: INTERNAL_SECRET, snapshotSecret: SNAPSHOT_SECRET, now: () => NOW,
  });
  assert.equal(await connector.iam.authenticate(new Request('https://api.livewith.cc/', { headers: { Cookie: 'bad' } })), null);
  assert.equal(await connector.iam.authenticate(new Request('https://api.livewith.cc/', { headers: { Cookie: 'bad', Origin: 'https://evil.example' } })), null);
  const good = await connector.iam.authenticate(new Request('https://api.livewith.cc/', { headers: { Cookie: COOKIE } }));
  assert.ok(good);
  state.tamperSnapshot = true;
  await assert.rejects(connector.iam.authenticate(new Request('https://api.livewith.cc/', { headers: { Cookie: COOKIE } })),
    error => error instanceof ApiFailure && error.code === 'service_unavailable');
  state.tamperSnapshot = false;
  state.fail500 = true;
  await assert.rejects(connector.iam.authenticate(new Request('https://api.livewith.cc/', { headers: { Cookie: COOKIE } })),
    error => error instanceof ApiFailure && error.code === 'service_unavailable');
  state.fail500 = false;
  const timeout = createIdentityServiceConnector({
    service: { fetch: () => new Promise(() => {}) }, secret: INTERNAL_SECRET,
    snapshotSecret: SNAPSHOT_SECRET, now: () => NOW, timeoutMs: 10,
  });
  await assert.rejects(timeout.iam.authenticate(new Request('https://api.livewith.cc/', { headers: { Cookie: COOKIE } })),
    error => error instanceof ApiFailure && error.code === 'service_unavailable');
  const wrongSnapshot = createIdentityServiceConnector({
    service: fetcherFor(handler), secret: INTERNAL_SECRET,
    snapshotSecret: new TextEncoder().encode('TEST ONLY wrong client snapshot secret 00000000000'),
    now: () => NOW,
  });
  await assert.rejects(wrongSnapshot.iam.authenticate(new Request('https://api.livewith.cc/', { headers: { Cookie: COOKIE } })),
    error => error instanceof ApiFailure && error.code === 'service_unavailable');
});

test('identity connector CSRF, Step-Up binding/readiness and Step-Up resolution are strict and fail-closed', async () => {
  const { state, handler } = await fixture();
  const connector = createIdentityServiceConnector({
    service: fetcherFor(handler), secret: INTERNAL_SECRET, snapshotSecret: SNAPSHOT_SECRET, now: () => NOW,
  });
  const request = new Request('https://api.livewith.cc/api/admin/moderation', { headers: { Cookie: COOKIE } });
  const p = await connector.iam.authenticate(request);
  assert.equal(await connector.iam.verifyCsrf(p, CSRF), true);
  assert.equal(await connector.iam.verifyCsrf(p, 'wrong'), false);
  assert.equal(await connector.iam.verifyCsrf(principal({ userId: 'other' }), CSRF), false);
  state.fail500 = true;
  await assert.rejects(connector.iam.verifyCsrf(p, CSRF), error => error instanceof ApiFailure && error.code === 'service_unavailable');
  state.fail500 = false;

  assert.deepEqual(await connector.stepUpRepository.readiness(), { ready: true, reasons: [] });
  assert.equal((await connector.stepUpRepository.getByReference('admin-1', REFERENCE))?.reference, REFERENCE);
  assert.equal((await connector.stepUpRepository.getByKey('admin-1', KEY))?.idempotencyKey, KEY);
  assert.equal(await connector.stepUpRepository.getByReference('admin-1', 'b'.repeat(42) + 'A'), null);
  await assert.rejects(connector.stepUpRepository.create({}), error => error instanceof ApiFailure && error.code === 'service_unavailable');

  const stepUpRequest = new Request('https://api.livewith.cc/api/admin/users/target-1/ban', {
    method: 'POST',
    headers: {
      Cookie: COOKIE, Origin: 'https://dashboard.livewith.cc', 'X-CSRF-Token': CSRF,
      'Idempotency-Key': KEY, 'X-LWCC-Step-Up-Reference': REFERENCE,
      'X-Expected-UserId': 'admin-1', 'X-Expected-Session-Id': 'session-1',
      'X-Expected-IAM-Revision': '2', 'X-Expected-Authz-Revision': '5',
    },
  });
  const binding = await connector.stepUpRepository.getByReference('admin-1', REFERENCE);
  const resolved = await connector.iam.resolveStepUp(stepUpRequest, binding);
  assert.equal(resolved.userId, 'admin-1');
  assert.equal(resolved.stepUp?.action, 'users:ban');
  assert.equal(state.calls.stepUpResolve, 1);

  state.tamperAssertion = true;
  await assert.rejects(connector.iam.resolveStepUp(stepUpRequest, binding), error => error instanceof ApiFailure && error.code === 'service_unavailable');
  state.tamperAssertion = false;
  state.badExecution = true;
  await assert.rejects(connector.iam.resolveStepUp(stepUpRequest, binding), error => error instanceof ApiFailure && error.code === 'service_unavailable');
  state.badExecution = false;
  state.fail500 = true;
  await assert.rejects(connector.iam.resolveStepUp(stepUpRequest, binding), error => error instanceof ApiFailure && error.code === 'service_unavailable');
});

test('identity connector proxy allowlists request/response headers and maps redirects/failures to service_unavailable', async () => {
  const { state, handler } = await fixture();
  const connector = createIdentityServiceConnector({
    service: fetcherFor(handler), secret: INTERNAL_SECRET, snapshotSecret: SNAPSHOT_SECRET, now: () => NOW,
  });
  const response = await connector.proxy(new Request('https://api.livewith.cc/api/auth/session?x=1', {
    headers: {
      Cookie: COOKIE, Origin: 'https://we.livewith.cc', 'X-CSRF-Token': CSRF,
      'X-Expected-UserId': 'admin-1', 'X-Evil': 'drop', 'X-Forwarded-Host': 'evil.example',
      'X-LWCC-Internal-Signature': 'never-forward', Authorization: 'Bearer browser-token',
    },
  }));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true });
  assert.equal(response.headers.get('set-cookie'), 'lwc_session=new; Path=/');
  assert.equal(response.headers.get('location'), null);
  assert.equal(response.headers.get('x-evil'), null);
  assert.equal(state.seenProxy.path, '/api/auth/session');
  assert.equal(state.seenProxy.search, '?x=1');
  assert.equal(state.seenProxy.headers.get('cookie'), COOKIE);
  assert.equal(state.seenProxy.headers.get('origin'), 'https://we.livewith.cc');
  assert.equal(state.seenProxy.headers.get('x-expected-userid'), 'admin-1');
  assert.equal(state.seenProxy.headers.get('x-evil'), null);
  assert.equal(state.seenProxy.headers.get('x-forwarded-host'), null);
  assert.ok([...state.seenProxy.headers.keys()].every(name => !name.startsWith('x-lwcc-internal-')));

  state.redirectProxy = true;
  await assert.rejects(connector.proxy(new Request('https://api.livewith.cc/api/auth/session', { headers: { Cookie: COOKIE } })),
    error => error instanceof ApiFailure && error.code === 'service_unavailable');
  state.redirectProxy = false;
  state.fail500 = true;
  const failed = await connector.proxy(new Request('https://api.livewith.cc/api/auth/session', { headers: { Cookie: COOKIE } }));
  assert.equal(failed.status, 503);
  assert.equal((await failed.json()).error.code, 'service_unavailable');
  await assert.rejects(connector.proxy(new Request('https://api.livewith.cc/api/admin/users')),
    error => error instanceof ApiFailure && error.code === 'not_found');
  await assert.rejects(connector.proxy(new Request('https://api.livewith.cc/api/account/../admin/users')),
    error => error instanceof ApiFailure && error.code === 'not_found');
});
