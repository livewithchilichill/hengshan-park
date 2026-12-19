// Real workerd + D1 smoke test for the standalone hengshan-park Worker bundle.
// Loads api/dist/worker.js (built by `npm run build`), applies the clean
// community baseline migration directly to a local D1 binding, and checks the
// public read surface, unsigned internal rejection, and fail-closed write path
// without any identity Worker, identity tables, or sibling repository source.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';

const apiRoot = fileURLToPath(new URL('..', import.meta.url));
const workerBundle = path.join(apiRoot, 'dist', 'worker.js');
const migrationPath = path.join(apiRoot, 'migrations', '0001_community_baseline.sql');
const INTERNAL_SERVICE_VERSION = 'lwcc.internal-service.v1';
const BASE = 'https://api.test';

// Split a migration file into complete SQLite statements (including trigger
// bodies with nested semicolons) without relying on wrangler or a sibling repo.
function hasUsefulSql(text) {
  return text.replace(/--[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '').trim().length > 0;
}

const SQL_WORD = /^[A-Za-z0-9_$\u0080-\uffff]$/;

function findStatementEnd(sql, start) {
  let state = 'INVALID';
  for (let index = start; index < sql.length; index++) {
    const char = sql[index];
    let token;
    if (char === ';') token = 'tkSEMI';
    else if (char === ' ' || char === '\r' || char === '\t' || char === '\n' || char === '\f') token = 'tkWS';
    else if (char === '/' && sql[index + 1] === '*') {
      const end = sql.indexOf('*/', index + 2);
      if (end === -1) return undefined;
      index = end + 1;
      token = 'tkWS';
    } else if (char === '-' && sql[index + 1] === '-') {
      const end = sql.indexOf('\n', index + 2);
      if (end === -1) return undefined;
      index = end;
      token = 'tkWS';
    } else if (char === '[') {
      const end = sql.indexOf(']', index + 1);
      if (end === -1) return undefined;
      index = end;
      token = 'tkOTHER';
    } else if (char === "'" || char === '"' || char === '`') {
      let end = index + 1;
      for (;;) {
        end = sql.indexOf(char, end);
        if (end === -1) return undefined;
        if (sql[end + 1] === char) { end += 2; continue; }
        break;
      }
      index = end;
      token = 'tkOTHER';
    } else if (SQL_WORD.test(char)) {
      let end = index + 1;
      while (end < sql.length && SQL_WORD.test(sql[end])) end++;
      const word = sql.slice(index, end).toLowerCase();
      index = end - 1;
      token = word === 'create' ? 'tkCREATE'
        : word === 'temp' || word === 'temporary' ? 'tkTEMP'
          : word === 'trigger' ? 'tkTRIGGER'
            : word === 'end' ? 'tkEND'
              : word === 'explain' ? 'tkEXPLAIN' : 'tkOTHER';
    } else token = 'tkOTHER';
    const transitions = {
      INVALID: { tkSEMI: 'START', tkWS: 'INVALID', tkOTHER: 'NORMAL', tkEXPLAIN: 'EXPLAIN', tkCREATE: 'CREATE', tkTEMP: 'NORMAL', tkTRIGGER: 'NORMAL', tkEND: 'NORMAL' },
      START: { tkSEMI: 'START', tkWS: 'START', tkOTHER: 'NORMAL', tkEXPLAIN: 'EXPLAIN', tkCREATE: 'CREATE', tkTEMP: 'NORMAL', tkTRIGGER: 'NORMAL', tkEND: 'NORMAL' },
      NORMAL: { tkSEMI: 'START', tkWS: 'NORMAL', tkOTHER: 'NORMAL', tkEXPLAIN: 'NORMAL', tkCREATE: 'NORMAL', tkTEMP: 'NORMAL', tkTRIGGER: 'NORMAL', tkEND: 'NORMAL' },
      EXPLAIN: { tkSEMI: 'START', tkWS: 'EXPLAIN', tkOTHER: 'EXPLAIN', tkEXPLAIN: 'NORMAL', tkCREATE: 'CREATE', tkTEMP: 'NORMAL', tkTRIGGER: 'NORMAL', tkEND: 'NORMAL' },
      CREATE: { tkSEMI: 'START', tkWS: 'CREATE', tkOTHER: 'NORMAL', tkEXPLAIN: 'NORMAL', tkCREATE: 'NORMAL', tkTEMP: 'CREATE', tkTRIGGER: 'TRIGGER', tkEND: 'NORMAL' },
      TRIGGER: { tkSEMI: 'SEMI', tkWS: 'TRIGGER', tkOTHER: 'TRIGGER', tkEXPLAIN: 'TRIGGER', tkCREATE: 'TRIGGER', tkTEMP: 'TRIGGER', tkTRIGGER: 'TRIGGER', tkEND: 'TRIGGER' },
      SEMI: { tkSEMI: 'SEMI', tkWS: 'SEMI', tkOTHER: 'TRIGGER', tkEXPLAIN: 'TRIGGER', tkCREATE: 'TRIGGER', tkTEMP: 'TRIGGER', tkTRIGGER: 'TRIGGER', tkEND: 'END' },
      END: { tkSEMI: 'START', tkWS: 'END', tkOTHER: 'TRIGGER', tkEXPLAIN: 'TRIGGER', tkCREATE: 'TRIGGER', tkTEMP: 'TRIGGER', tkTRIGGER: 'TRIGGER', tkEND: 'TRIGGER' },
    };
    state = transitions[state][token];
    if (state === 'START') return index + 1;
  }
  return undefined;
}

function splitSqlStatements(sql) {
  const statements = [];
  let start = 0;
  while (start < sql.length) {
    const end = findStatementEnd(sql, start);
    if (end === undefined) {
      const tail = sql.slice(start).trim();
      if (hasUsefulSql(tail)) statements.push(tail);
      break;
    }
    const statement = sql.slice(start, end - 1).trim();
    if (hasUsefulSql(statement)) statements.push(statement);
    start = end;
  }
  return statements;
}

async function readWorkerBundle() {
  try {
    return await readFile(workerBundle, 'utf8');
  } catch (error) {
    if (error?.code === 'ENOENT') {
      throw new Error(`Missing built Worker bundle ${workerBundle}. Run \`npm run build\` before the workerd smoke test.`);
    }
    throw error;
  }
}

function json(text) {
  return JSON.parse(text);
}

test('hengshan-park standalone Worker runs real workerd + D1 community baseline', { timeout: 60_000 }, async t => {
  const [bundle, migrationSql] = await Promise.all([
    readWorkerBundle(),
    readFile(migrationPath, 'utf8'),
  ]);
  const mf = new Miniflare(convertV4MiniflareOptions({
    modules: [{ type: 'ESModule', path: workerBundle, contents: bundle }],
    modulesRoot: path.dirname(workerBundle),
    compatibilityDate: '2026-10-06',
    compatibilityFlags: ['nodejs_compat'],
    d1Databases: { COMMUNITY_DB: '00000000-0000-0000-0000-000000000002' },
    bindings: {
      PUBLIC_ORIGIN: 'https://we.test',
      MAP_ORIGIN: 'https://map.test',
      API_ORIGIN: BASE,
      ADMIN_ORIGIN: 'https://dashboard.test',
      PASSPORT_ORIGIN: 'https://passport.test',
      MEDIA_PUBLIC_BASE_URL: 'https://media.test',
      FEED_CURSOR_SECRET: Buffer.alloc(32, 7).toString('base64url'),
      STEP_UP_ASSERTION_SECRET: 'TEST ONLY hengshan-park workerd smoke step-up secret 0123456789',
      INTERNAL_SERVICE_SECRET: 'TEST ONLY hengshan-park workerd smoke internal service secret 0123456789',
    },
  }));
  t.after(async () => { await mf.dispose(); });

  // Apply the real baseline migration directly to the local D1 binding.
  const db = await mf.getD1Database('COMMUNITY_DB');
  const statements = splitSqlStatements(migrationSql);
  assert.ok(statements.length > 400, `expected the full community baseline, got ${statements.length} statements`);
  const applied = await db.batch(statements.map(statement => db.prepare(statement)));
  assert.equal(applied.some(result => result.success === false), false);
  const schema = await db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table'
    AND name IN ('community_schema', 'community_publication_schema', 'community_comment_schema', 'posts', 'site_authz_projection')
    ORDER BY name`).all();
  assert.deepEqual((schema.results ?? []).map(row => row.name), [
    'community_comment_schema', 'community_publication_schema', 'community_schema', 'posts', 'site_authz_projection',
  ]);

  // a) Public read and health work on the empty community baseline alone.
  const feedResponse = await mf.dispatchFetch(`${BASE}/api/community/feed?limit=20`);
  const feedText = await feedResponse.text();
  assert.equal(feedResponse.status, 200, feedText);
  assert.match(feedResponse.headers.get('Content-Type') ?? '', /^application\/json\b/);
  const feed = json(feedText);
  assert.equal(feed.contractVersion, 'lwcc.community.v1');
  assert.deepEqual(feed.items, []);
  assert.equal(feed.nextCursor, null);
  assert.ok(Number.isFinite(Date.parse(feed.snapshotAt)), `invalid snapshotAt: ${feed.snapshotAt}`);

  const healthResponse = await mf.dispatchFetch(`${BASE}/api/community/health`);
  const healthText = await healthResponse.text();
  assert.equal(healthResponse.status, 200, healthText);
  const health = json(healthText);
  assert.equal(health.status, 'read_ready');
  assert.equal(health.capabilities.repository, true);
  assert.equal(health.capabilities.publicFeed, true);
  assert.equal(health.capabilities.iam, false);
  assert.equal(health.capabilities.postSubmission, false);
  assert.equal(health.capabilities.moderationCommands, false);
  assert.equal(health.readiness.publicRead, 'ready');
  assert.deepEqual(health.readiness.reasons, []);

  // b) Unsigned internal HENGSHAN_SERVICE access is rejected.
  const unsignedResponse = await mf.dispatchFetch(`${BASE}/internal/hengshan-service/projection/push`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contractVersion: INTERNAL_SERVICE_VERSION,
      snapshot: { claims: {}, signature: '0'.repeat(64) },
    }),
  });
  const unsignedText = await unsignedResponse.text();
  assert.equal(unsignedResponse.status, 401, unsignedText);
  assert.deepEqual(json(unsignedText), {
    error: { code: 'service_unavailable', message: 'Internal service authentication failed.' },
  });

  // c) Without IDENTITY_SERVICE, an unauthenticated write fails closed with a
  // structured JSON error from the application (never an uncaught Worker fault).
  const writeResponse = await mf.dispatchFetch(`${BASE}/api/community/posts`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: 'https://we.test',
      'X-LWCC-Contract-Version': 'lwcc.community.v2',
      'Idempotency-Key': 'smoke-key-0001',
      'X-Expected-UserId': 'smoke-user',
      'X-Expected-Session-Id': 'smoke-session',
      'X-Expected-IAM-Revision': '1',
      'X-Expected-Authz-Revision': '1',
    },
    body: JSON.stringify({
      performanceId: 'smoke-performance',
      body: 'smoke post',
      cover: null,
      attachmentIds: [],
      expectedPolicyRevision: 1,
      intent: 'save_draft',
    }),
  });
  const writeText = await writeResponse.text();
  assert.equal(writeResponse.status, 503, writeText);
  assert.match(writeResponse.headers.get('Content-Type') ?? '', /^application\/json\b/);
  const writeBody = json(writeText);
  assert.equal(writeBody.error?.code, 'service_unavailable');
  assert.equal(typeof writeBody.error?.message, 'string');
  assert.match(writeBody.error?.requestId ?? '', /^[0-9a-f-]{36}$/i);
});
