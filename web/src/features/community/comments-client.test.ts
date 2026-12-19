import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  COMMENTS_SCHEMA_VERSION,
  COMMUNITY_CONTRACT_HEADER,
  COMMUNITY_CONTRACT_VERSION,
} from '@lwcc/contracts/comments-v2';
import type { CommentReplyPage, CommentRootPage, PostDetail } from '@lwcc/contracts/comments-v2';
import { CommunityError } from './client';
import {
  COMMENTS_REQUEST_TIMEOUT_MS,
  createCommentsClient,
} from './comments-client';
import { resolveApiBase } from '../../lib/api-base';

const snapshotAt = '2026-11-02T00:00:00.000Z';
const createdAt = '2026-11-01T00:00:00.000Z';
const firstPublishedAt = '2026-11-01T01:00:00.000Z';
const version = {
  contractVersion: COMMUNITY_CONTRACT_VERSION,
  schemaVersion: COMMENTS_SCHEMA_VERSION,
  snapshotAt,
} as const;
const author = { id: 'author-1', displayName: '现场听众' };
const post = {
  id: 'post-1',
  performanceId: 'performance-1',
  cityId: 'city-1',
  author,
  body: '现场笔记',
  cover: null,
  attachments: [],
  publishedAt: createdAt,
  revision: 1,
  commentCount: 1,
};
const root = {
  state: 'visible' as const,
  id: 'root-1',
  postId: post.id,
  threadRootId: null,
  replyTargetId: null,
  createdAt,
  firstPublishedAt,
  author,
  body: '今晚的现场',
  revision: 1,
  visibleReplyCount: 0,
};
const reply = {
  state: 'visible' as const,
  id: 'reply-1',
  postId: post.id,
  threadRootId: root.id,
  replyTargetId: 'opaque-target',
  createdAt,
  firstPublishedAt,
  author,
  body: '一起唱',
  revision: 2,
};
const counts = { visibleCommentCount: 1, threadCount: 1 };
const detail: PostDetail = { ...version, post, counts };
const rootsPage: CommentRootPage = {
  ...version,
  postId: post.id,
  counts,
  items: [root],
  nextCursor: 'next_roots',
};
const repliesPage: CommentReplyPage = {
  ...version,
  postId: post.id,
  rootId: root.id,
  visibleReplyCount: 1,
  items: [reply],
  nextCursor: null,
};

afterEach(() => {
  vi.useRealTimers();
});

describe('anonymous comments v2 requests', () => {
  it('requests detail, roots and replies with explicit v2, anonymous no-store options', async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json(detail))
      .mockResolvedValueOnce(Response.json(rootsPage))
      .mockResolvedValueOnce(Response.json(repliesPage));
    const client = createCommentsClient(fetcher);

    await expect(client.detail(post.id)).resolves.toEqual(detail);
    await expect(client.roots(post.id, { cursor: 'roots_cursor', limit: 20 }, { snapshotAt }))
      .resolves.toEqual(rootsPage);
    await expect(client.replies(post.id, root.id, { cursor: null, limit: 20 }))
      .resolves.toEqual(repliesPage);

    expect(fetcher.mock.calls[0][0]).toBe('/api/community/posts/post-1');
    expect(fetcher.mock.calls[1][0]).toBe('/api/community/posts/post-1/comments?cursor=roots_cursor&limit=20');
    expect(fetcher.mock.calls[2][0]).toBe('/api/community/comments/root-1/replies?limit=20');
    for (const [, init] of fetcher.mock.calls) {
      expect(init).toEqual(expect.objectContaining({
        method: 'GET',
        credentials: 'omit',
        cache: 'no-store',
        signal: expect.any(AbortSignal),
        headers: {
          Accept: 'application/json',
          [COMMUNITY_CONTRACT_HEADER]: COMMUNITY_CONTRACT_VERSION,
        },
      }));
    }
  });

  it('keeps an opaque cursor out of route authority and encodes only path identifiers', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json(rootsPage));
    await createCommentsClient(fetcher).roots('post-1', { cursor: 'abc_09-XYZ', limit: 1 });
    const url = new URL(String(fetcher.mock.calls[0][0]), 'https://livewith.test');
    expect(url.pathname).toBe('/api/community/posts/post-1/comments');
    expect(url.searchParams.get('cursor')).toBe('abc_09-XYZ');
    expect(url.searchParams.get('limit')).toBe('1');
    expect(url.searchParams.has('postId')).toBe(false);
  });

  it('does not call fetch for malformed identifiers or page queries', async () => {
    const fetcher = vi.fn<typeof fetch>();
    const client = createCommentsClient(fetcher);
    await expect(client.detail('bad.id')).rejects.toMatchObject({ code: 'validation_failed' });
    await expect(client.roots(post.id, { cursor: 'bad cursor', limit: 20 }))
      .rejects.toMatchObject({ code: 'validation_failed' });
    await expect(client.replies(post.id, 'bad/root', { cursor: null, limit: 20 }))
      .rejects.toMatchObject({ code: 'validation_failed' });
    expect(fetcher).not.toHaveBeenCalled();
  });
});

describe('frozen comment parser binding', () => {
  it('rejects a 200 detail for another post', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({
      ...detail,
      post: { ...post, id: 'post-2' },
    }));
    await expect(createCommentsClient(fetcher).detail(post.id))
      .rejects.toMatchObject({ code: 'invalid_response' });
  });

  it('binds roots to post, requested limit and continuation snapshot', async () => {
    const wrongPost = vi.fn<typeof fetch>().mockResolvedValue(Response.json({
      ...rootsPage,
      postId: 'post-2',
    }));
    await expect(createCommentsClient(wrongPost).roots(post.id, { cursor: null, limit: 20 }))
      .rejects.toMatchObject({ code: 'invalid_response' });

    const secondRoot = { ...root, id: 'root-2' };
    const overLimit = vi.fn<typeof fetch>().mockResolvedValue(Response.json({
      ...rootsPage,
      counts: { visibleCommentCount: 2, threadCount: 2 },
      items: [secondRoot, root],
    }));
    await expect(createCommentsClient(overLimit).roots(post.id, { cursor: null, limit: 1 }))
      .rejects.toMatchObject({ code: 'invalid_response' });

    const changedSnapshot = vi.fn<typeof fetch>().mockResolvedValue(Response.json({
      ...rootsPage,
      snapshotAt: '2026-11-02T00:00:01.000Z',
    }));
    await expect(createCommentsClient(changedSnapshot).roots(
      post.id,
      { cursor: 'next_roots', limit: 20 },
      { snapshotAt },
    )).rejects.toMatchObject({ code: 'invalid_response' });
  });

  it('binds replies to authoritative post, root and continuation snapshot', async () => {
    const wrongRoot = vi.fn<typeof fetch>().mockResolvedValue(Response.json({
      ...repliesPage,
      rootId: 'root-2',
    }));
    await expect(createCommentsClient(wrongRoot).replies(
      post.id,
      root.id,
      { cursor: null, limit: 20 },
    )).rejects.toMatchObject({ code: 'invalid_response' });

    const wrongPost = vi.fn<typeof fetch>().mockResolvedValue(Response.json({
      ...repliesPage,
      postId: 'post-2',
    }));
    await expect(createCommentsClient(wrongPost).replies(
      post.id,
      root.id,
      { cursor: null, limit: 20 },
    )).rejects.toMatchObject({ code: 'invalid_response' });

    const changedSnapshot = vi.fn<typeof fetch>().mockResolvedValue(Response.json({
      ...repliesPage,
      snapshotAt: '2026-11-02T00:00:01.000Z',
    }));
    await expect(createCommentsClient(changedSnapshot).replies(
      post.id,
      root.id,
      { cursor: 'next_replies', limit: 20 },
      { snapshotAt },
    )).rejects.toMatchObject({ code: 'invalid_response' });
  });

  it('accepts empty pages and server-approved tombstones without inventing old content', async () => {
    const tombstoneRoot = {
      state: 'tombstone' as const,
      id: root.id,
      postId: post.id,
      threadRootId: null,
      replyTargetId: null,
      createdAt,
      firstPublishedAt,
      deletedAt: '2026-11-03T00:00:00.000Z',
      visibleReplyCount: 1,
    };
    const tombstoneReply = {
      state: 'tombstone' as const,
      id: reply.id,
      postId: post.id,
      threadRootId: root.id,
      replyTargetId: null,
      createdAt,
      firstPublishedAt,
      deletedAt: '2026-11-03T00:00:00.000Z',
    };
    const emptyRoots = {
      ...rootsPage,
      counts: { visibleCommentCount: 0, threadCount: 0 },
      items: [],
      nextCursor: null,
    };
    const tombstoneRoots = {
      ...rootsPage,
      counts: { visibleCommentCount: 2, threadCount: 1 },
      items: [tombstoneRoot],
      nextCursor: null,
    };
    const tombstoneReplies = {
      ...repliesPage,
      visibleReplyCount: 0,
      items: [tombstoneReply],
      nextCursor: null,
    };

    await expect(createCommentsClient(vi.fn<typeof fetch>().mockResolvedValue(Response.json(emptyRoots)))
      .roots(post.id, { cursor: null, limit: 20 })).resolves.toEqual(emptyRoots);
    await expect(createCommentsClient(vi.fn<typeof fetch>().mockResolvedValue(Response.json(tombstoneRoots)))
      .roots(post.id, { cursor: null, limit: 20 })).resolves.toEqual(tombstoneRoots);
    await expect(createCommentsClient(vi.fn<typeof fetch>().mockResolvedValue(Response.json(tombstoneReplies)))
      .replies(post.id, root.id, { cursor: null, limit: 20 })).resolves.toEqual(tombstoneReplies);
  });
});

describe('comments HTTP and deadline failures', () => {
  it.each([
    [404, 'not_found'],
    [503, 'service_unavailable'],
  ] as const)('returns parsed HTTP %s errors', async (status, code) => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({
      error: { code, message: 'Server detail', requestId: 'request-1' },
    }, { status }));
    await expect(createCommentsClient(fetcher).detail(post.id)).rejects.toMatchObject({
      code,
      requestId: 'request-1',
      diagnosticMessage: 'Server detail',
    });
  });

  it('returns invalid or expired cursor as the server validation error', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({
      error: { code: 'validation_failed', message: 'cursor expired', requestId: 'request-cursor' },
    }, { status: 400 }));
    await expect(createCommentsClient(fetcher).roots(
      post.id,
      { cursor: 'expired_cursor', limit: 20 },
      { snapshotAt },
    )).rejects.toMatchObject({
      code: 'validation_failed',
      requestId: 'request-cursor',
      diagnosticMessage: 'cursor expired',
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher.mock.calls[0][0]).toContain('cursor=expired_cursor');
  });

  it('rejects non-JSON fallbacks and malformed successful JSON', async () => {
    const html = vi.fn<typeof fetch>().mockResolvedValue(new Response('<html>fallback</html>', {
      headers: { 'Content-Type': 'text/html' },
    }));
    await expect(createCommentsClient(html).detail(post.id))
      .rejects.toMatchObject({ code: 'service_unavailable' });

    const misleadingType = vi.fn<typeof fetch>().mockResolvedValue(new Response('{}', {
      headers: { 'Content-Type': 'text/application/json' },
    }));
    await expect(createCommentsClient(misleadingType).detail(post.id))
      .rejects.toMatchObject({ code: 'service_unavailable' });

    const malformed = vi.fn<typeof fetch>().mockResolvedValue(new Response('{', {
      headers: { 'Content-Type': 'application/json' },
    }));
    await expect(createCommentsClient(malformed).detail(post.id))
      .rejects.toMatchObject({ code: 'invalid_response' });
  });

  it('maps a network rejection to CommunityError', async () => {
    const fetcher = vi.fn<typeof fetch>().mockRejectedValue(new TypeError('network down'));
    await expect(createCommentsClient(fetcher).detail(post.id))
      .rejects.toBeInstanceOf(CommunityError);
  });

  it('enforces the 15 second deadline through response body parsing', async () => {
    vi.useFakeTimers();
    const hangingBody = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{'));
      },
    });
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(hangingBody, {
      headers: { 'Content-Type': 'application/json' },
    }));
    const request = createCommentsClient(fetcher).detail(post.id);
    const rejection = expect(request).rejects.toMatchObject({
      code: 'service_unavailable',
    message: '笔记评论请求超时，请重试。',
    });
    await Promise.resolve();
    await vi.advanceTimersByTimeAsync(COMMENTS_REQUEST_TIMEOUT_MS);
    await rejection;
    expect(fetcher.mock.calls[0][1]?.signal?.aborted).toBe(true);
  });

  it('cancels immediately from the caller signal even if a synthetic body ignores it', async () => {
    const hangingBody = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{'));
      },
    });
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(hangingBody, {
      headers: { 'Content-Type': 'application/json' },
    }));
    const controller = new AbortController();
    const reason = new DOMException('closed detail', 'AbortError');
    const request = createCommentsClient(fetcher).detail(post.id, { signal: controller.signal });
    const rejection = expect(request).rejects.toBe(reason);
    await Promise.resolve();
    controller.abort(reason);
    await rejection;
    expect(fetcher.mock.calls[0][1]?.signal?.aborted).toBe(true);
  });
});

// COMMUNITY-LAUNCH-FREEZE §3: public comment reads ride the build-time API origin
// cross-origin and stay cookie-less ('omit'), never a relative same-origin path.
describe('comments transport cross-origin apiBase', () => {
  it('prefixes detail, roots and replies with the API origin and keeps omit credentials', async () => {
    const base = resolveApiBase('https://api.livewith.cc');
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json(detail))
      .mockResolvedValueOnce(Response.json(rootsPage))
      .mockResolvedValueOnce(Response.json(repliesPage));
    const client = createCommentsClient(fetcher, base);

    await client.detail(post.id);
    await client.roots(post.id, { cursor: null, limit: 20 });
    await client.replies(post.id, root.id, { cursor: null, limit: 20 });

    expect(fetcher.mock.calls[0][0]).toBe('https://api.livewith.cc/api/community/posts/post-1');
    expect(fetcher.mock.calls[1][0]).toBe('https://api.livewith.cc/api/community/posts/post-1/comments?limit=20');
    expect(fetcher.mock.calls[2][0]).toBe('https://api.livewith.cc/api/community/comments/root-1/replies?limit=20');
    for (const [, init] of fetcher.mock.calls) {
      expect(init?.credentials).toBe('omit');
      expect(init?.method).toBe('GET');
    }
  });

  it('defaults to the same-origin singleton base when no base is injected', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json(detail));
    await createCommentsClient(fetcher).detail(post.id);
    expect(fetcher.mock.calls[0][0]).toBe('/api/community/posts/post-1');
    expect(fetcher.mock.calls[0][1]?.credentials).toBe('omit');
  });
});
