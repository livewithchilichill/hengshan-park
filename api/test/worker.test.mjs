import test from 'node:test';
import assert from 'node:assert/strict';
import {
  INTERNAL_SERVICE_VERSION, INTERNAL_SERVICES,
  createSignedInternalResponse, encodeInternalJson, pickAllowlistedHeaders,
  verifyInternalServiceRequest, IDENTITY_PROXY_REQUEST_HEADERS,
} from '@lwcc/identity-protocol/internal-service';
import worker from '../src/worker.ts';

const ORIGINS = {
  LOCAL_ONLY: 'true',
  PUBLIC_ORIGIN: 'http://we.localhost:8787',
  MAP_ORIGIN: 'http://map.localhost:8787',
  API_ORIGIN: 'http://api.localhost:8787',
  ADMIN_ORIGIN: 'http://dashboard.localhost:8787',
  PASSPORT_ORIGIN: 'http://passport.localhost:8787',
  MEDIA_PUBLIC_BASE_URL: 'http://media.localhost:8787',
};

function assets() {
  return {
    async fetch(request) {
      const pathname = new URL(request.url).pathname;
      if (pathname === '/index.html') {
        return new Response('<!doctype html><html><head><title data-we="Live with ChiliChill">Map</title><link rel="manifest" href="/x.webmanifest" data-we="/m.webmanifest"></head><body>site</body></html>', {
          status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'public, max-age=60' },
        });
      }
      if (pathname === '/assets/app-test.js') {
        return new Response('export {}', { status: 200, headers: { 'Content-Type': 'text/javascript' } });
      }
      return new Response('missing', { status: 404, headers: { 'Content-Type': 'text/plain' } });
    },
  };
}

test('hengshan-park standalone host faces isolate static/media/api and inject community CSP', async () => {
  const env = { ...ORIGINS, ASSETS: assets() };
  assert.equal(worker.scheduled, undefined, 'community Worker owns no control-plane cron');
  const apiHealthResponse = await worker.fetch(new Request('http://api.localhost:8787/api/community/health'), env);
  assert.equal(apiHealthResponse.status, 200);
  const apiHealth = await apiHealthResponse.json();
  assert.equal(apiHealth.status, 'not_ready');
  assert.equal(apiHealth.capabilities.iam, false);
  assert.equal(apiHealth.capabilities.health, true);

  const map = await worker.fetch(new Request('http://map.localhost:8787/'), env);
  assert.equal(map.status, 200);
  const mapHtml = await map.text();
  assert.ok(mapHtml.includes('Map'));
  assert.ok(mapHtml.includes('data-we'));
  assert.match(map.headers.get('Content-Security-Policy'), /connect-src 'self' http:\/\/api\.localhost:8787/);
  assert.equal(map.headers.get('Cache-Control'), 'no-cache');
  const community = await worker.fetch(new Request('http://we.localhost:8787/'), env);
  assert.equal(community.status, 200);
  assert.ok((await community.text()).includes('<title>Live with ChiliChill</title>'));
  const bundle = await worker.fetch(new Request('http://map.localhost:8787/assets/app-test.js'), env);
  assert.equal(bundle.headers.get('Cache-Control'), 'public, max-age=31536000, immutable');
  assert.equal((await worker.fetch(new Request('http://map.localhost:8787/admin/'), env)).status, 404);
  assert.equal((await worker.fetch(new Request('http://map.localhost:8787/api/community/health'), env)).status, 404);
  const legacy = await worker.fetch(new Request('http://we.localhost:8787/community?x=1'), env);
  assert.equal(legacy.status, 301);
  assert.equal(legacy.headers.get('Location'), 'http://we.localhost:8787/?x=1');
  const www = await worker.fetch(new Request('http://www.map.localhost:8787/foo?bar=1'), env);
  assert.equal(www.status, 301);
  assert.equal(www.headers.get('Location'), 'http://map.localhost:8787/foo?bar=1');
  assert.equal((await worker.fetch(new Request('http://unknown.localhost:8787/'), env)).status, 404);
  assert.equal((await worker.fetch(new Request('http://we.localhost:8787/admin/'), env)).status, 404);
});

test('hengshan-park API host proxies only allowlisted identity paths via IDENTITY_SERVICE', async () => {
  const internalSecret = 'TEST ONLY standalone hp identity proxy secret 0123456789';
  const seen = [];
  const identityService = {
    async fetch(input, init = {}) {
      const request = input instanceof Request ? input : new Request(input, init);
      const verified = await verifyInternalServiceRequest(request, {
        service: INTERNAL_SERVICES.identity, secret: internalSecret, now: Date.now,
      });
      const forwarded = pickAllowlistedHeaders(verified.headers, IDENTITY_PROXY_REQUEST_HEADERS);
      seen.push({ operation: verified.operation, publicPath: verified.publicPath, method: verified.method, headers: forwarded });
      if (verified.operation === 'proxy') {
        return createSignedInternalResponse({
          request: verified, secret: internalSecret, status: 200, now: Date.now,
          headers: { 'Content-Type': 'application/json', 'Set-Cookie': 'lwc_session=new; Path=/', Location: '/no', 'X-Evil': 'drop' },
          body: encodeInternalJson({ ok: true, path: verified.publicPath }),
        });
      }
      return createSignedInternalResponse({
        request: verified, secret: internalSecret, status: 404, now: Date.now,
        headers: { 'Content-Type': 'application/json' },
        body: encodeInternalJson({ error: { code: 'not_found', message: 'not found' } }),
      });
    },
  };
  const env = { ...ORIGINS, ASSETS: assets(), IDENTITY_SERVICE: identityService, INTERNAL_SERVICE_SECRET: internalSecret };
  const auth = await worker.fetch(new Request('http://api.localhost:8787/api/auth/session?x=1', {
    headers: { Cookie: 'lwc_session=old', Origin: 'http://we.localhost:8787', 'X-Evil': 'drop', 'X-Forwarded-Host': 'evil.example' },
  }), env);
  assert.equal(auth.status, 200);
  assert.deepEqual(await auth.json(), { ok: true, path: '/api/auth/session' });
  assert.equal(auth.headers.get('set-cookie'), 'lwc_session=new; Path=/');
  assert.equal(auth.headers.get('location'), null);
  assert.equal(auth.headers.get('x-evil'), null);
  assert.equal(seen[0].operation, 'proxy');
  assert.equal(seen[0].publicPath, '/api/auth/session');
  assert.equal(seen[0].headers.get('cookie'), 'lwc_session=old');
  assert.equal(seen[0].headers.get('x-evil'), null);
  assert.equal(seen[0].headers.get('x-forwarded-host'), null);

  for (const [method, path] of [
    ['PATCH', '/api/account/profile'],
    ['POST', '/api/admin/step-up/challenges'],
    ['GET', '/api/admin/step-up/readiness'],
  ]) {
    const response = await worker.fetch(new Request(`http://api.localhost:8787${path}`, {
      method, headers: { Cookie: 'lwc_session=old', 'Content-Type': 'application/json' }, ...(method === 'POST' ? { body: '{}' } : {}),
    }), env);
    assert.equal(response.status, 200, `${method} ${path}`);
  }
  assert.equal(seen.length, 4);

  const before = seen.length;
  const notAllowed = await worker.fetch(new Request('http://api.localhost:8787/api/admin/users'), env);
  assert.equal(notAllowed.status, 404);
  assert.equal((await notAllowed.json()).error.code, 'not_found');
  assert.equal(seen.length, before, 'non-whitelisted admin path never enters IDENTITY_SERVICE');
  const community = await worker.fetch(new Request('http://api.localhost:8787/api/community/health'), env);
  assert.equal(community.status, 200);
  assert.equal(seen.length, before);
});

test('hengshan-park API host fails closed for identity proxy when IDENTITY_SERVICE is missing', async () => {
  const env = { ...ORIGINS, ASSETS: assets() };
  const response = await worker.fetch(new Request('http://api.localhost:8787/api/auth/session'), env);
  assert.equal(response.status, 503);
  assert.equal((await response.json()).error.code, 'service_unavailable');
});

test('media face never forwards Cookie, enforces GET/HEAD and sandbox CSP', async () => {
  const env = {
    ...ORIGINS,
    ASSETS: assets(),
    COMMUNITY_DB: {
      withSession() { return this; },
      prepare() { return { bind() { return this; }, async first() { return null; } }; },
    },
  };
  const response = await worker.fetch(new Request('http://media.localhost:8787/api/community/media/assets/ma_missing/card', {
    headers: { Cookie: 'lwc_session=secret' },
  }), env);
  assert.equal(response.status, 503);
  assert.equal(response.headers.get('Content-Security-Policy'), "default-src 'none'; sandbox");
  assert.equal(response.headers.get('Access-Control-Allow-Origin'), '*');
  assert.equal(response.headers.get('Access-Control-Allow-Credentials'), 'false');
  const post = await worker.fetch(new Request('http://media.localhost:8787/api/community/media/assets/ma_missing/card', {
    method: 'POST', headers: { Cookie: 'lwc_session=secret' },
  }), env);
  assert.equal(post.status, 405);
  const foreign = await worker.fetch(new Request('http://media.localhost:8787/api/community/health'), env);
  assert.equal(foreign.status, 404);
});

test('queue consumes media tasks and acks skipped/failed outcomes correctly', async () => {
  const messages = [];
  let mode = 'missing';
  const db = {
    withSession() { return this; },
    prepare() {
      return {
        bind() { return this; },
        async first() {
          if (mode === 'throw') throw new Error('db down');
          return null;
        },
      };
    },
  };
  const bucket = {};
  const env = { ...ORIGINS, COMMUNITY_DB: db, MEDIA_BUCKET: bucket };
  const message = () => ({
    body: { taskId: 'mt_test' },
    acked: 0, retried: 0,
    ack() { this.acked++; }, retry() { this.retried++; },
  });
  const a = message();
  messages.push(a);
  await worker.queue({ messages }, env);
  assert.equal(a.acked, 1);
  assert.equal(a.retried, 0);
  mode = 'throw';
  const b = message();
  await worker.queue({ messages: [b] }, env);
  assert.equal(b.acked, 0);
  assert.equal(b.retried, 1);
  assert.equal(typeof worker.queue, 'function');
});
