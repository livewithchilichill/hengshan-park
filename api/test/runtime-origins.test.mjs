import test from 'node:test';
import assert from 'node:assert/strict';
import { configuredRuntimeOrigins } from '../src/worker.ts';

// Regression (dual-Worker D-3): requests arriving through HENGSHAN_SERVICE carry
// an internal URL host that is not a public face. Runtime dependencies must be
// built from the configured env origins, otherwise loopback-local origins are
// dropped and every proxied admin write fails closed with service_unavailable.
test('hengshan runtime origins resolve from configured env values, not the request host', () => {
  const env = {
    LOCAL_ONLY: 'true',
    PUBLIC_ORIGIN: 'http://127.0.0.1:5174', MAP_ORIGIN: 'http://127.0.0.1:5173', API_ORIGIN: 'http://127.0.0.1:8787',
    ADMIN_ORIGIN: 'http://127.0.0.1:8788', PASSPORT_ORIGIN: 'http://127.0.0.1:8789', MEDIA_PUBLIC_BASE_URL: 'http://127.0.0.1:8790',
  };
  const origins = configuredRuntimeOrigins(env, true);
  assert.equal(origins.publicOrigin, 'http://127.0.0.1:5174');
  assert.equal(origins.mapOrigin, 'http://127.0.0.1:5173');
  assert.equal(origins.apiOrigin, 'http://127.0.0.1:8787');
  assert.equal(origins.adminOrigin, 'http://127.0.0.1:8788');
  assert.equal(origins.passportOrigin, 'http://127.0.0.1:8789');
  assert.equal(origins.mediaBaseUrl, 'http://127.0.0.1:8790');
  const prod = configuredRuntimeOrigins({
    LOCAL_ONLY: 'false', API_ORIGIN: 'https://api.livewith.cc', PUBLIC_ORIGIN: 'https://we.livewith.cc',
    MAP_ORIGIN: 'https://livewith.cc', ADMIN_ORIGIN: 'https://dashboard.livewith.cc',
    PASSPORT_ORIGIN: 'https://passport.livewith.cc', MEDIA_PUBLIC_BASE_URL: 'https://media.livewith.cc',
  }, false);
  assert.equal(prod.apiOrigin, 'https://api.livewith.cc');
  assert.equal(prod.adminOrigin, 'https://dashboard.livewith.cc');
  assert.equal(prod.publicOrigin, 'https://we.livewith.cc');
  assert.equal(configuredRuntimeOrigins({ LOCAL_ONLY: 'true', ADMIN_ORIGIN: 'http://dashboard.livewith.cc' }, true).adminOrigin, undefined);
  assert.deepEqual(configuredRuntimeOrigins({}, true), {});
});
