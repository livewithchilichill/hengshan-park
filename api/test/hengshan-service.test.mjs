import test from 'node:test';
import assert from 'node:assert/strict';
import { ApiFailure } from '@lwcc/edge-core/errors';
import { HENGSHAN_PARK_SITE_KEY } from '@lwcc/identity-protocol/site-key';
import { signSubjectSnapshot, verifySubjectSnapshot } from '@lwcc/identity-protocol/subject-snapshot';
import {
  INTERNAL_HENGSHAN_SERVICE_PATHS, INTERNAL_SERVICE_HEADERS, INTERNAL_SERVICES,
  createSignedInternalRequest, encodeInternalJson, parseInternalJson,
  verifyInternalServiceRequest,
} from '@lwcc/identity-protocol/internal-service';
import { createHengshanServiceHandler } from '../src/hengshan-service.ts';

const NOW = 1_800_000_000_000;
const SECRET = 'TEST ONLY hengshan service transport secret 0123456789';
const SNAPSHOT_SECRET = new TextEncoder().encode('TEST ONLY hengshan snapshot signing secret 0123456');
const OTHER_SECRET = new TextEncoder().encode('TEST ONLY wrong hengshan snapshot secret 00000000000');

function claims(overrides = {}) {
  return {
    siteKey: HENGSHAN_PARK_SITE_KEY,
    subjectId: 'user-1',
    sessionPublicId: 'projection',
    role: 'user',
    iamRevision: 1,
    authzRevision: 7,
    denied: true,
    canCreatePosts: false,
    sessionExpiresAt: NOW + 30_000,
    grants: [],
    issuedAt: NOW,
    expiresAt: NOW + 30_000,
    ...overrides,
  };
}

async function signedRequest(method, publicOrInternalPath, body, extraHeaders = {}, options = {}) {
  const path = options.internalPath
    ? publicOrInternalPath
    : `${INTERNAL_HENGSHAN_SERVICE_PATHS.proxyPrefix}${publicOrInternalPath}`;
  return createSignedInternalRequest({
    service: INTERNAL_SERVICES.hengshan,
    secret: options.secret ?? SECRET,
    method,
    path,
    headers: {
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...extraHeaders,
    },
    ...(body === undefined ? {} : { body: encodeInternalJson(body) }),
    now: options.now ?? (() => NOW),
  });
}

async function readJson(response) {
  return parseInternalJson(new Uint8Array(await response.arrayBuffer()));
}

test('HENGSHAN_SERVICE projection push verifies signed snapshot and applies local projection', async () => {
  const accepted = [];
  const siteProjection = {
    async accept(snapshot) {
      try {
        await verifySubjectSnapshot(SNAPSHOT_SECRET, snapshot, { siteKey: HENGSHAN_PARK_SITE_KEY }, NOW);
      } catch {
        throw new ApiFailure('service_unavailable');
      }
      accepted.push(snapshot);
    },
  };
  const handler = createHengshanServiceHandler({ secret: SECRET, siteProjection, now: () => NOW });
  const signed = await signSubjectSnapshot(SNAPSHOT_SECRET, claims());
  const path = INTERNAL_HENGSHAN_SERVICE_PATHS.projectionPush;
  const ok = await handler(await signedRequest('POST', path, {
    contractVersion: 'lwcc.internal-service.v1', snapshot: signed,
  }, {}, { internalPath: true }));
  assert.equal(ok.status, 200);
  assert.deepEqual(await readJson(ok), {
    contractVersion: 'lwcc.internal-service.v1', accepted: true, subjectId: 'user-1', authzRevision: 7,
  });
  assert.equal(accepted.length, 1);
  assert.equal(accepted[0].claims.denied, true);

  const tampered = { claims: { ...signed.claims, authzRevision: 8 }, signature: signed.signature };
  const bad = await handler(await signedRequest('POST', path, {
    contractVersion: 'lwcc.internal-service.v1', snapshot: tampered,
  }, {}, { internalPath: true }));
  assert.equal(bad.status, 503);
  assert.equal((await readJson(bad)).error.code, 'service_unavailable');
  assert.equal(accepted.length, 1);
  const other = await signSubjectSnapshot(OTHER_SECRET, claims());
  const otherResponse = await handler(await signedRequest('POST', path, {
    contractVersion: 'lwcc.internal-service.v1', snapshot: other,
  }, {}, { internalPath: true }));
  assert.equal(otherResponse.status, 503);
  assert.equal(accepted.length, 1);
});

test('HENGSHAN_SERVICE projection endpoint rejects forged auth, wrong paths, replay and missing projection', async () => {
  const handler = createHengshanServiceHandler({ secret: SECRET, now: () => NOW });
  const signed = await signSubjectSnapshot(SNAPSHOT_SECRET, claims());
  const path = INTERNAL_HENGSHAN_SERVICE_PATHS.projectionPush;
  const body = { contractVersion: 'lwcc.internal-service.v1', snapshot: signed };
  const first = await signedRequest('POST', path, body, {}, { internalPath: true });
  assert.equal((await handler(first.clone())).status, 503, 'signed request reaches missing projection and fails closed');
  assert.equal((await handler(first)).status, 401, 'same nonce replay is rejected');

  assert.equal((await handler(await signedRequest('POST', path, body, {}, { internalPath: true }))).status, 503);
  const noAuth = new Request('https://hengshan-service.internal' + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: encodeInternalJson(body),
  });
  assert.equal((await handler(noAuth)).status, 401);
  const headers = new Headers((await signedRequest('POST', path, body, {}, { internalPath: true })).headers);
  headers.set(INTERNAL_SERVICE_HEADERS.signature, '00'.repeat(32));
  headers.set(INTERNAL_SERVICE_HEADERS.nonce, 'A'.repeat(43));
  const forged = new Request('https://hengshan-service.internal' + path, {
    method: 'POST', headers, body: encodeInternalJson(body),
  });
  assert.equal((await handler(forged)).status, 401);
  const wrongService = await createSignedInternalRequest({
    service: INTERNAL_SERVICES.identity, secret: SECRET, method: 'POST',
    path: '/internal/identity-service/session/authorize',
    headers: { 'Content-Type': 'application/json' },
    body: encodeInternalJson({ contractVersion: 'lwcc.internal-service.v1' }),
    now: () => NOW,
  });
  assert.equal((await handler(wrongService)).status, 404);
  const wrongPath = new Request('https://hengshan-service.internal/internal/hengshan-service/proxy/api/admin/users', {
    method: 'GET', headers: { 'X-LWCC-Internal-Version': 'lwcc.internal-service.v1' },
  });
  assert.equal((await handler(wrongPath)).status, 404);
});

test('HENGSHAN_SERVICE admin proxy forwards only allowlisted evidence headers and strips secrets from responses', async () => {
  const seen = [];
  const handler = createHengshanServiceHandler({
    secret: SECRET, now: () => NOW,
    forward: async request => {
      seen.push(request);
      return new Response(JSON.stringify({ data: [], total: 0 }), {
        status: 200,
        headers: {
          'Content-Type': 'application/json', 'Cache-Control': 'no-store',
          'X-LWCC-Contract-Version': 'lwcc.community.v2', 'Set-Cookie': 'leak=1',
          Location: '/should-not-pass', 'X-Evil': 'drop',
        },
      });
    },
  });
  const response = await handler(await signedRequest('GET', '/api/admin/moderation?page=1', undefined, {
    Cookie: 'lwc_session=valid', Origin: 'https://dashboard.livewith.cc',
    'X-CSRF-Token': 'csrf', 'X-Expected-UserId': 'admin-1', 'X-Expected-Session-Id': 'session-1',
    'X-Expected-IAM-Revision': '2', 'X-Expected-Authz-Revision': '5',
    'X-LWCC-Step-Up-Reference': 'a'.repeat(43), 'X-LWCC-Step-Up-Proof': 'proof',
    Authorization: 'Bearer browser-bearer', 'X-Evil': 'drop', 'X-Forwarded-Host': 'evil.example',
    'X-LWCC-Internal-Signature': 'never-forward',
  }));
  assert.equal(response.status, 200);
  assert.deepEqual(await readJson(response), { data: [], total: 0 });
  assert.equal(response.headers.get('set-cookie'), null);
  assert.equal(response.headers.get('location'), null);
  assert.equal(response.headers.get('x-evil'), null);
  assert.equal(response.headers.get('x-lwcc-contract-version'), 'lwcc.community.v2');
  assert.equal(seen.length, 1);
  const forwarded = seen[0];
  assert.equal(forwarded.url, 'https://dashboard.livewith.cc/api/admin/moderation?page=1');
  assert.equal(forwarded.headers.get('cookie'), 'lwc_session=valid');
  assert.equal(forwarded.headers.get('origin'), 'https://dashboard.livewith.cc');
  assert.equal(forwarded.headers.get('x-csrf-token'), 'csrf');
  assert.equal(forwarded.headers.get('x-expected-userid'), 'admin-1');
  assert.equal(forwarded.headers.get('x-expected-session-id'), 'session-1');
  assert.equal(forwarded.headers.get('x-lwcc-step-up-reference'), 'a'.repeat(43));
  assert.equal(forwarded.headers.get('authorization'), null);
  assert.equal(forwarded.headers.get('x-evil'), null);
  assert.equal(forwarded.headers.get('x-forwarded-host'), null);
  assert.ok([...forwarded.headers.keys()].every(name => !name.startsWith('x-lwcc-internal-')));
});

test('HENGSHAN_SERVICE admin proxy rejects unknown paths, redirects and upstream failures', async () => {
  let mode = 'redirect';
  const handler = createHengshanServiceHandler({
    secret: SECRET, now: () => NOW, proxyTimeoutMs: 20,
    forward: async () => {
      if (mode === 'redirect') return new Response(null, { status: 302, headers: { Location: 'https://evil.example/' } });
      if (mode === 'error') return new Response(JSON.stringify({ error: { code: 'service_unavailable', message: 'down' } }), {
        status: 503, headers: { 'Content-Type': 'application/json' },
      });
      return new Promise(() => {});
    },
  });
  for (const path of ['/api/admin/users', '/api/community/posts', '/api/auth/session', '/api/admin/posts/../users']) {
    await assert.rejects(signedRequest('GET', path, undefined, {}, { internalPath: false }).then((req) => handler(req)),
      error => error && (error.code === 'not_found' || error.code === 'invalid_request'), path);
  }
  const redirect = await handler(await signedRequest('GET', '/api/admin/moderation'));
  assert.equal(redirect.status, 503);
  assert.equal(redirect.headers.get('location'), null);
  mode = 'error';
  const error = await handler(await signedRequest('GET', '/api/admin/moderation'));
  assert.equal(error.status, 503);
  assert.equal((await readJson(error)).error.code, 'service_unavailable');
  mode = 'timeout';
  const timeout = await handler(await signedRequest('GET', '/api/admin/moderation'));
  assert.equal(timeout.status, 503);
});
