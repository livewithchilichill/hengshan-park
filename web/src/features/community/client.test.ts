import { describe, expect, it, vi } from 'vitest';
import { COMMUNITY_CONTRACT_VERSION } from '@lwcc/contracts';
import type { FeedPage } from '@lwcc/contracts';
import { CommunityError, createCommunityClient, externalVideoHref, isSafeMediaUrl, parseFeedPage } from './client';

describe('live performance policy client', () => {
  const policy = { performanceId: 'test-performance', eligibility: 'held_confirmed', newPostsMode: 'open', commentsMode: 'open',
    allowedAttachmentKinds: [], textPostsEnabled: true, revision: 7, publicNote: '已核验' };
  it('loads a real server policy without credentials or cache and preserves its current revision', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json(policy));
    await expect(createCommunityClient(fetcher).policy('test-performance')).resolves.toEqual(policy);
    expect(fetcher).toHaveBeenCalledWith('/api/community/performances/test-performance/policy', expect.objectContaining({
      credentials: 'omit', cache: 'no-store', method: 'GET',
    }));
  });
  it.each([{ performanceId: 'different' }, { revision: 0 }, { eligibility: 'guessed' }, { newPostsMode: 'unknown' },
    { textPostsEnabled: 1 }, { allowedAttachmentKinds: ['native_video'] }])('rejects malformed policy %j', async (patch) => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ ...policy, ...patch }));
    await expect(createCommunityClient(fetcher).policy('test-performance')).rejects.toMatchObject({ code: 'invalid_response' });
  });
  it('reports a missing policy instead of inferring permission from a tour stop', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ error: { code: 'not_found', message: 'No policy', requestId: 'request-1' } }, { status: 404 }));
    await expect(createCommunityClient(fetcher).policy('test-performance')).rejects.toMatchObject({ code: 'not_found', requestId: 'request-1' });
  });
});

function fixture(): FeedPage {
  return {
    contractVersion: COMMUNITY_CONTRACT_VERSION, nextCursor: null, snapshotAt: '2026-10-12T00:00:00Z',
    items: [{ id: 'test-post', performanceId: 'test-performance', cityId: 'test-city', author: { id: 'test-author', displayName: '测试作者' },
      body: '<script>alert("test")</script>\n可复制的测试正文', cover: {
        schemaVersion: 1, template: 'moon-note', templateVersion: 1, fontVersion: 1, palette: 'cream-moss',
        title: '测试封面', subtitle: null, align: 'start', aspect: '4:5', seed: 'test-seed',
      },
      attachments: [{ id: 'test-image', kind: 'image', previewUrl: '/test/image.webp', width: 800, height: 1000, alt: '测试图片' },
        { id: 'test-motion', kind: 'motion', posterUrl: 'https://media.example.test/poster.webp', playbackUrl: '/test/motion', width: 800, height: 1000, durationMs: 3000 },
        { id: 'test-external', kind: 'external_video', provider: 'youtube', videoId: 'abcdefghijk', title: '测试外链' }],
      publishedAt: '2026-10-12T00:00:00Z', revision: 1, commentCount: 2 }],
  };
}

describe('public feed runtime validation', () => {
  it('accepts approved DTO shapes with mixed media and a controlled cover', () => { expect(parseFeedPage(fixture())).toEqual(fixture()); });
  it('accepts an empty real page', () => { expect(parseFeedPage({ ...fixture(), items: [] }).items).toEqual([]); });
  it('accepts a 512-character opaque cursor independently of post ID limits', () => {
    expect(parseFeedPage({ ...fixture(), nextCursor: 'x'.repeat(512) }).nextCursor).toHaveLength(512);
    expect(() => parseFeedPage({ ...fixture(), items: [{ ...fixture().items[0], id: 'x'.repeat(257) }] })).toThrow(CommunityError);
  });
  it.each(['', 'x'.repeat(513), 'bad cursor', 'bad/cursor', 'bad+cursor', 'bad=cursor', '中文'])('rejects invalid cursor %j', (nextCursor) => {
    expect(() => parseFeedPage({ ...fixture(), nextCursor })).toThrow(CommunityError);
  });
  it('rejects publication times newer than the server snapshot', () => {
    expect(() => parseFeedPage({ ...fixture(), snapshotAt: '2026-10-11T23:59:59Z' })).toThrow(CommunityError);
  });
  it('accepts newest-first sorting and descending IDs for equal timestamps', () => {
    const post = fixture().items[0];
    const page = { ...fixture(), items: [{ ...post, id: 'z' }, { ...post, id: 'a' }, { ...post, id: 'newer-id-but-older-time', publishedAt: '2026-10-11T00:00:00Z' }] };
    expect(parseFeedPage(page)).toEqual(page);
  });
  it('rejects ascending publication times and ascending ID tie-breaks', () => {
    const post = fixture().items[0];
    expect(() => parseFeedPage({ ...fixture(), items: [{ ...post, id: 'z', publishedAt: '2026-10-11T00:00:00Z' }, { ...post, id: 'a' }] })).toThrow(CommunityError);
    expect(() => parseFeedPage({ ...fixture(), items: [{ ...post, id: 'a' }, { ...post, id: 'z' }] })).toThrow(CommunityError);
  });
  it('compares actual timestamp instants rather than offset-bearing strings', () => {
    const post = fixture().items[0];
    const page = { ...fixture(), items: [{ ...post, id: 'z', publishedAt: '2026-10-12T08:00:00+08:00' }, { ...post, id: 'a', publishedAt: '2026-10-12T00:00:00Z' }] };
    expect(parseFeedPage(page)).toEqual(page);
  });
  it.each([null, [], {}, { ...fixture(), contractVersion: 'future' }, { ...fixture(), snapshotAt: 'tomorrow' },
    { ...fixture(), nextCursor: 123 }, { ...fixture(), items: [...fixture().items, ...fixture().items] }])('rejects invalid page %j', (page) => {
    expect(() => parseFeedPage(page)).toThrow(CommunityError);
  });
  it.each([
    { author: { id: 'test', displayName: 5 } }, { revision: 0 }, { commentCount: -1 }, { body: null }, { publishedAt: 'not-a-date' }, { cityId: null },
    { cover: { ...fixture().items[0].cover, palette: 'arbitrary-css' } }, { cover: { ...fixture().items[0].cover, seed: 'contains spaces' } },
    { cover: { ...fixture().items[0].cover, subtitle: 'x'.repeat(97) } }, { cover: { ...fixture().items[0].cover, unknown: true } },
    { cover: { ...fixture().items[0].cover, title: '\ud800' } },
    { attachments: [{ id: 'test-native', kind: 'native_video', url: '/test/video' }] },
    { attachments: [{ id: 'test-bad', kind: 'image', previewUrl: 'javascript:alert(1)', width: 800, height: 1000, alt: 'test' }] },
    { attachments: [{ id: 'test-bad', kind: 'motion', posterUrl: '/poster', playbackUrl: '/video', width: 800, height: 1000, durationMs: 3001 }] },
    { attachments: [{ id: 'test-bad', kind: 'external_video', provider: 'youtube', videoId: '../unsafe', title: 'test' }] },
    { attachments: [{ id: 'test-bad', kind: 'external_video', provider: 'arbitrary', videoId: 'abcdefghijk', title: 'test' }] },
  ])('rejects unsafe post fields %j', (fields) => {
    expect(() => parseFeedPage({ ...fixture(), items: [{ ...fixture().items[0], ...fields }] })).toThrow(CommunityError);
  });
  it.each(['javascript:alert(1)', 'data:image/svg+xml,test', '//evil.example.test/image', '/\\evil.example.test', 'http://example.test/image',
    'https://user:pass@example.test/image', 'https://example.test:444/image', '/test\n/image', 'relative.webp'])('rejects unsafe URL %s', (url) => {
    expect(isSafeMediaUrl(url)).toBe(false);
  });
  it.each(['/media/approved.webp', 'https://media.example.test/approved.webp',
    'https://api.livewith.cc/api/community/media/assets/a1/preview?variant=card',
    'https://api.livewith.cc/api/community/media/assets/a1/motion-preview',
    'http://127.0.0.1:8787/api/community/media/assets/a1/card', 'http://localhost:5173/media/approved.webp'])('accepts a preview URL %s', (url) => { expect(isSafeMediaUrl(url)).toBe(true); });
  it('accepts an explicit staging API origin port without allowing arbitrary HTTPS ports', () => {
    expect(isSafeMediaUrl('https://api.staging.livewith.cc:8443/api/community/media/assets/a1/preview',
      'https://api.staging.livewith.cc:8443')).toBe(true);
    expect(isSafeMediaUrl('https://api.staging.livewith.cc:9443/api/community/media/assets/a1/preview',
      'https://api.staging.livewith.cc:8443')).toBe(false);
  });
  it('builds canonical external links from provider and ID only', () => {
    expect(externalVideoHref({ id: 'test', kind: 'external_video', provider: 'bilibili', videoId: 'BV1xx411c7mD', title: 'test' })).toBe('https://www.bilibili.com/video/BV1xx411c7mD');
  });
});

describe('community client', () => {
  it('requests the stable performance filter without sending identity cookies', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json(fixture()));
    const page = await createCommunityClient(fetcher).feed({ query: { scope: { kind: 'performance', performanceId: 'test-performance' }, q: null, cursor: null, limit: 20 } });
    expect(page.items).toHaveLength(1);
    expect(fetcher).toHaveBeenCalledWith('/api/community/feed?performanceId=test-performance&limit=20', expect.objectContaining({
      method: 'GET', credentials: 'omit', cache: 'no-store', headers: { Accept: 'application/json' }, signal: expect.any(AbortSignal),
    }));
  });
  it('rejects a filter mismatch rather than rendering another performance', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json(fixture()));
    await expect(createCommunityClient(fetcher).feed({ query: { scope: { kind: 'performance', performanceId: 'other-performance' }, q: null, cursor: null, limit: 20 } })).rejects.toMatchObject({ code: 'invalid_response' });
  });
  it('defaults to a server-wide latest feed with no city or performance filter', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json(fixture()));
    await createCommunityClient(fetcher).feed();
    expect(fetcher.mock.calls[0][0]).toBe('/api/community/feed?limit=20');
  });
  it('passes normalized city search to the server and never filters the returned page locally', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json(fixture()));
    const page = await createCommunityClient(fetcher).feed({ query: { scope: { kind: 'city', cityId: 'test-city' }, q: '  全站关键字  ', cursor: null, limit: 20 } });
    const url = new URL(String(fetcher.mock.calls[0][0]), 'https://test.example');
    expect(url.searchParams.get('q')).toBe('全站关键字'); expect(url.searchParams.get('cityId')).toBe('test-city');
    expect(url.searchParams.has('performanceId')).toBe(false); expect(page.items).toHaveLength(1);
  });
  it('rejects a city scope mismatch', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json(fixture()));
    await expect(createCommunityClient(fetcher).feed({ query: { scope: { kind: 'city', cityId: 'other-city' }, q: null, cursor: null, limit: 20 } })).rejects.toMatchObject({ code: 'invalid_response' });
  });
  it('rejects a response exceeding the requested limit', async () => {
    const page = { ...fixture(), items: [{ ...fixture().items[0], id: 'z' }, { ...fixture().items[0], id: 'a' }] };
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json(page));
    await expect(createCommunityClient(fetcher).feed({ query: { scope: { kind: 'all' }, q: null, cursor: null, limit: 1 } })).rejects.toMatchObject({ code: 'invalid_response' });
  });
  it('localizes an unavailable error while retaining the original diagnostic and request ID', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ error: { code: 'service_unavailable', message: '内容存储尚未接通。', requestId: 'test-request' } }, { status: 503 }));
    await expect(createCommunityClient(fetcher).feed()).rejects.toMatchObject({ code: 'service_unavailable',
    message: '笔记服务尚未就绪，请稍后重试。', diagnosticMessage: '内容存储尚未接通。', requestId: 'test-request' });
  });
  it.each([
    ['The community database binding is missing.', '笔记数据库尚未绑定，需配置 D1 数据库。'],
    ['The feed cursor signing secret is missing or invalid.', '信息流游标签名密钥尚未配置或格式有误，需检查服务端签名配置。'],
    ['The community database migration is missing or incompatible.', '笔记数据库迁移尚未执行或版本不兼容，需完成数据库迁移。'],
    ['The community database is unavailable.', '笔记数据库暂时不可用，请稍后重试。'],
    ['The trusted identity bridge is not ready.', '可信身份桥尚未接通，需完成登录关联服务配置。'],
    ['The media storage service is not ready.', '媒体存储服务尚未接通，需完成媒体存储配置。'],
    ['The moderation repository is not ready.', '审核存储服务尚未接通，需完成审核仓库配置。'],
  ])('localizes the known sanitized readiness diagnostic %s', async (diagnosticMessage, message) => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ error: { code: 'service_unavailable', message: diagnosticMessage, requestId: 'test-request' } }, { status: 503 }));
    await expect(createCommunityClient(fetcher).feed()).rejects.toMatchObject({ code: 'service_unavailable', message, diagnosticMessage, requestId: 'test-request' });
  });
  it.each(['Unknown database failure containing private details.', '__proto__', 'The community database binding is missing. private-detail'])('keeps unknown readiness diagnostics out of the user-visible message %s', async (diagnosticMessage) => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ error: { code: 'service_unavailable', message: diagnosticMessage, requestId: 'test-request' } }, { status: 503 }));
    await expect(createCommunityClient(fetcher).feed()).rejects.toMatchObject({ code: 'service_unavailable', message: '笔记服务尚未就绪，请稍后重试。', diagnosticMessage, requestId: 'test-request' });
  });
  it('uses readiness localization only for service_unavailable and keeps other error semantics intact', async () => {
    const diagnosticMessage = 'The community database binding is missing.';
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ error: { code: 'forbidden', message: diagnosticMessage, requestId: 'test-request' } }, { status: 403 }));
    await expect(createCommunityClient(fetcher).feed()).rejects.toMatchObject({ code: 'forbidden', message: '当前账号没有访问此笔记内容的权限。', diagnosticMessage });
  });
  it.each([
    ['validation_failed', '笔记请求参数有误，请重新选择公演后重试。'],
    ['unauthenticated', '请先登录后再访问此笔记内容。'],
    ['forbidden', '当前账号没有访问此笔记内容的权限。'],
    ['step_up_required', '此操作需要再次验证身份，请完成验证后重试。'],
    ['conflict', '笔记内容已更新，请刷新后重试。'],
    ['quota_exceeded', '笔记操作额度已用完，请稍后再试。'],
    ['service_unavailable', '笔记服务尚未就绪，请稍后重试。'],
    ['not_found', '暂未找到对应的公演或笔记内容，请返回地图重新选择。'],
  ])('maps API error %s to Chinese without exposing its English diagnostic', async (code, message) => {
    const diagnosticMessage = 'Community storage is not configured.';
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ error: { code, message: diagnosticMessage, requestId: 'test-request' } }, { status: 503 }));
    await expect(createCommunityClient(fetcher).feed()).rejects.toMatchObject({ code, message, diagnosticMessage, requestId: 'test-request' });
  });
  it('treats a static HTML fallback as unavailable, not as an empty feed', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response('<html>map</html>', { headers: { 'Content-Type': 'text/html' } }));
    await expect(createCommunityClient(fetcher).feed()).rejects.toMatchObject({
      code: 'service_unavailable',
      displayMessage: '笔记服务尚未接通，请稍后重试。（GET /api/community/feed）',
    });
  });
  it('rejects malformed JSON', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response('{', { headers: { 'Content-Type': 'application/json' } }));
    await expect(createCommunityClient(fetcher).feed()).rejects.toBeInstanceOf(CommunityError);
  });
  it('supports a real retry after a connection failure', async () => {
    const fetcher = vi.fn<typeof fetch>().mockRejectedValueOnce(new TypeError('network')).mockResolvedValueOnce(Response.json(fixture()));
    const client = createCommunityClient(fetcher);
    await expect(client.feed()).rejects.toMatchObject({ displayMessage: '笔记服务连接失败，请检查网络后重试。（GET /api/community/feed）' });
    await expect(client.feed()).resolves.toMatchObject({ contractVersion: COMMUNITY_CONTRACT_VERSION });
  });
  it('propagates lifecycle cancellation to the fetch request', async () => {
    const controller = new AbortController();
    const fetcher = vi.fn<typeof fetch>().mockImplementation((_path, init) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true });
    }));
    const request = createCommunityClient(fetcher).feed({ signal: controller.signal });
    controller.abort();
    await expect(request).rejects.toMatchObject({ name: 'AbortError' });
    expect(fetcher.mock.calls[0][1]?.signal?.aborted).toBe(true);
  });
  it('times out the request', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(AbortSignal.abort(new DOMException('timeout', 'TimeoutError')));
    const fetcher = vi.fn<typeof fetch>().mockRejectedValue(new DOMException('timeout', 'TimeoutError'));
    try { await expect(createCommunityClient(fetcher).feed()).rejects.toMatchObject({ message: '笔记请求超时，请重试。' }); }
    finally { timeout.mockRestore(); }
  });
});

