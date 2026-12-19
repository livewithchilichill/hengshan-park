import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Hono } from 'hono';
import { mountMotionRoutes } from '../src/motion.ts';
import type { AppDependencies } from '../src/ports.ts';

const TINY_JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0xff, 0xd9]);

function createFakeDb(refs: Array<{ provider: string; videoId: string }>) {
  const db = {
    withSession() {
      return db;
    },
    prepare(sql: string) {
      let bindings: unknown[] = [];
      return {
        bind(...args: unknown[]) {
          bindings = args;
          return this;
        },
        async first<T>() {
          if (sql.includes("name='community_motion_schema'")) {
            return { ok: 1 } as T;
          }
          if (sql.includes('AS schema_ok')) {
            const tableCount = sql.match(/type='table' AND name IN \(([^)]+)\)/)?.[1].split(',').length ?? 0;
            const guardCount = sql.match(/type='trigger' AND name IN \(([^)]+)\)/)?.[1].split(',').length ?? 0;
            return { schema_ok: 1, tables_ok: tableCount, guards_ok: guardCount, policy_ok: 1 } as T;
          }
          if (sql.includes('FROM external_video_refs')) {
            const [provider, videoId] = bindings;
            const found = refs.some((r) => r.provider === provider && r.videoId === videoId);
            return (found ? { found: 1 } : null) as T | null;
          }
          return null;
        },
        async all() {
          // Schema readiness checks query sqlite_master / pragma_table_info
          if (sql.includes('sqlite_master')) {
            return {
              results: [
                'media_assets',
                'media_variants',
                'media_upload_attempts',
                'media_gc_jobs',
                'post_revision_media',
                'live_photo_assets',
                'motion_upload_attempts',
                'motion_policy_versions',
                'motion_quota_ledger',
                'motion_admin_audit_logs',
                'external_video_refs',
                'post_revision_external_videos',
              ].map((name) => ({ name })),
            };
          }
          return { results: [] };
        },
      };
    },
  };
  return db as unknown as D1Database;
}

function createTestApp(
  refs: Array<{ provider: string; videoId: string }>,
  fakeFetch: typeof fetch,
) {
  const app = new Hono<{ Variables: { requestId: string } }>();
  const deps: AppDependencies = {
    db: createFakeDb(refs),
    fetch: fakeFetch,
  };
  mountMotionRoutes(app, deps);
  return app;
}

describe('GET /api/community/external-video/cover/:provider/:videoId', () => {
  it('fetches YouTube mqdefault cover and falls back to hqdefault when mqdefault fails', async () => {
    const requestedUrls: string[] = [];
    const app = createTestApp([{ provider: 'youtube', videoId: 'dQw4w9WgXcQ' }], async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      requestedUrls.push(url);
      if (url.endsWith('/mqdefault.jpg')) {
        return new Response(null, { status: 404 });
      }
      if (url.endsWith('/hqdefault.jpg')) {
        return new Response(TINY_JPEG, { status: 200, headers: { 'Content-Type': 'image/jpeg' } });
      }
      return new Response(null, { status: 500 });
    });

    const res = await app.request('/api/community/external-video/cover/youtube/dQw4w9WgXcQ');
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('Content-Type'), 'image/jpeg');
    assert.equal(res.headers.get('Cache-Control'), 'public, max-age=86400, stale-while-revalidate=604800');
    assert.equal(res.headers.get('Cross-Origin-Resource-Policy'), 'cross-origin');
    assert.equal(res.headers.get('X-Content-Type-Options'), 'nosniff');
    const body = new Uint8Array(await res.arrayBuffer());
    assert.deepEqual(body, TINY_JPEG);
    assert.deepEqual(requestedUrls, [
      'https://i.ytimg.com/vi/dQw4w9WgXcQ/mqdefault.jpg',
      'https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg',
    ]);
  });

  it('fetches Bilibili cover via view API, upgrades http to https, and returns image bytes', async () => {
    const requestedUrls: string[] = [];
    const app = createTestApp([{ provider: 'bilibili', videoId: 'BV1xx411c7mD' }], async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      requestedUrls.push(url);
      if (url === 'https://api.bilibili.com/x/web-interface/view?bvid=BV1xx411c7mD') {
        const headers = new Headers(init?.headers);
        assert.equal(headers.get('Accept'), 'application/json');
        assert.equal(headers.get('Referer'), 'https://www.bilibili.com/');
        return new Response(JSON.stringify({ code: 0, data: { pic: 'http://i0.hdslb.com/bfs/archive/cover.jpg' } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url === 'https://i0.hdslb.com/bfs/archive/cover.jpg') {
        return new Response(TINY_JPEG, { status: 200, headers: { 'Content-Type': 'image/jpeg' } });
      }
      return new Response(null, { status: 500 });
    });

    const res = await app.request('/api/community/external-video/cover/bilibili/BV1xx411c7mD');
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('Content-Type'), 'image/jpeg');
    const body = new Uint8Array(await res.arrayBuffer());
    assert.deepEqual(body, TINY_JPEG);
    assert.deepEqual(requestedUrls, [
      'https://api.bilibili.com/x/web-interface/view?bvid=BV1xx411c7mD',
      'https://i0.hdslb.com/bfs/archive/cover.jpg',
    ]);
  });

  it('returns 404 with no-store when video is not referenced in D1', async () => {
    let fetchCalled = false;
    const app = createTestApp([], async () => {
      fetchCalled = true;
      return new Response(TINY_JPEG, { status: 200, headers: { 'Content-Type': 'image/jpeg' } });
    });

    const res = await app.request('/api/community/external-video/cover/youtube/dQw4w9WgXcQ');
    assert.equal(res.status, 404);
    assert.equal(res.headers.get('Cache-Control'), 'no-store');
    assert.equal(fetchCalled, false);
  });

  it('returns 400 on invalid provider or invalid videoId', async () => {
    const app = createTestApp([], async () => new Response(null, { status: 500 }));
    const badProvider = await app.request('/api/community/external-video/cover/vimeo/123456');
    assert.equal(badProvider.status, 400);

    const badYt = await app.request('/api/community/external-video/cover/youtube/short');
    assert.equal(badYt.status, 400);

    const badBili = await app.request('/api/community/external-video/cover/bilibili/notabvid');
    assert.equal(badBili.status, 400);
  });

  it('rejects non-hdslb.com Bilibili pic URLs (SSRF protection) with 404', async () => {
    const requestedUrls: string[] = [];
    const app = createTestApp([{ provider: 'bilibili', videoId: 'BV1xx411c7mD' }], async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      requestedUrls.push(url);
      return new Response(JSON.stringify({ code: 0, data: { pic: 'https://169.254.169.254/latest/meta-data/' } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    const res = await app.request('/api/community/external-video/cover/bilibili/BV1xx411c7mD');
    assert.equal(res.status, 404);
    assert.equal(res.headers.get('Cache-Control'), 'no-store');
    assert.deepEqual(requestedUrls, [
      'https://api.bilibili.com/x/web-interface/view?bvid=BV1xx411c7mD',
    ]);
  });

  it('returns 404 when upstream fails or returns non-image content', async () => {
    const app = createTestApp([{ provider: 'youtube', videoId: 'dQw4w9WgXcQ' }], async () => {
      return new Response('<html>not an image</html>', { status: 200, headers: { 'Content-Type': 'text/html' } });
    });

    const res = await app.request('/api/community/external-video/cover/youtube/dQw4w9WgXcQ');
    assert.equal(res.status, 404);
    assert.equal(res.headers.get('Cache-Control'), 'no-store');
  });
});
