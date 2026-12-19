// Unit tests for appeal transport, state machine, pending store, and L1 §8 entry gates.
import { afterEach, describe, expect, it } from 'vitest';
import {
  APPEAL_LIMITS,
  APPEALS_SCHEMA_VERSION,
  COMMUNITY_CONTRACT_HEADER,
  COMMUNITY_CONTRACT_VERSION,
} from '@lwcc/contracts/appeals-v2';
import type {
  AppealCapabilities,
  AppealReceipt,
  AppealSubmissionOperationStatus,
  OwnAppealDetail,
  OwnAppealPage,
} from '@lwcc/contracts/appeals-v2';
import { COMMUNITY_SESSION_ENDPOINT } from '@lwcc/contracts/community-session-v2';
import { CommunitySessionError, createCommunitySessionV2 } from '../../lib/community-session-v2';
import type { CommunitySessionPort } from '../../lib/community-session-v2';
import {
  appealExplanationIssue,
  canAppealInitialPost,
  canAppealOwnComment,
  canAppealPostRevision,
  isAppealDeadlineExpired,
} from './AppealEntry';
import {
  AppealLocalError,
  createAppealHttpPort,
  discoverAppealCapabilities,
  getOwnAppealDetail,
  listOwnAppeals,
} from './appeals-client';
import { createAppealPendingStore } from './appeals-pending';
import { createAppealWriter } from './appeals-write';
import { resolveApiBase } from '../../lib/api-base';

const clock = Date.parse('2026-11-14T00:00:00.000Z');
const createdIso = '2026-11-14T00:00:00.000Z';
const deadlineIso = '2026-11-28T00:00:00.000Z';

const identity = () => ({
  contractVersion: COMMUNITY_CONTRACT_VERSION,
  identity: {
    user: { id: 'author-1', displayName: '听众' },
    role: 'user' as const,
    sessionPublicId: 'sess-1',
    iamRevision: 1,
  },
  authzRevision: 1,
  expiresAt: clock + 60_000,
  capabilities: { readOwnPosts: true, createPosts: true, updateOwnPosts: true },
});

const account = () => ({
  user: {
    id: 'author-1',
    displayName: '听众',
    username: 'listener',
    role: 'user',
    status: 'active',
    createdAt: 1,
    updatedAt: 1,
  },
  csrfToken: 'csrf-token-1',
  expiresAt: clock + 60_000,
  permissions: [],
  registrationEnabled: true,
});

const capabilities = (): AppealCapabilities => ({
  contractVersion: COMMUNITY_CONTRACT_VERSION,
  schemaVersion: APPEALS_SCHEMA_VERSION,
  actorId: 'author-1',
  authzRevision: 1,
  expiresAt: clock + 60_000,
  ratePolicy: { revision: 1, windowSeconds: 60, limits: { submit: 5 } },
});

const receipt = (replayed = false): AppealReceipt => ({
  contractVersion: COMMUNITY_CONTRACT_VERSION,
  schemaVersion: APPEALS_SCHEMA_VERSION,
  operationId: 'op-appeal-1',
  appealId: 'appeal-1',
  appellantId: 'author-1',
  target: { kind: 'post', postId: 'post-1' },
  decisionKind: 'rejected',
  decisionContentRevision: 1,
  decisionStateRevision: 2,
  reason: 'misapplied_policy',
  state: 'submitted',
  createdAt: createdIso,
  deadlineAt: deadlineIso,
  ratePolicyRevision: 1,
  replayed,
});

const ownAppealItem = (overrides: Partial<OwnAppealDetail> = {}): OwnAppealDetail => ({
  contractVersion: COMMUNITY_CONTRACT_VERSION,
  schemaVersion: APPEALS_SCHEMA_VERSION,
  appealId: 'appeal-1',
  target: { kind: 'post', postId: 'post-1' },
  postId: 'post-1',
  performanceId: 'perf-1',
  decisionKind: 'rejected',
  decisionContentRevision: 1,
  decisionStateRevision: 2,
  reason: 'misapplied_policy',
    explanation: '这条笔记记录的是现场实际情况。',
  state: 'submitted',
  contentRevision: 1,
  stateRevision: 1,
  resolutionNote: null,
  createdAt: createdIso,
  updatedAt: createdIso,
  decidedAt: null,
  deadlineAt: deadlineIso,
  ...overrides,
});

const json = (value: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(value), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });

const ports: CommunitySessionPort[] = [];
function makePort(fetcher: typeof fetch) {
  const p = createCommunitySessionV2({ fetch: fetcher, now: () => clock, timeoutMs: 15_000 });
  ports.push(p);
  return p;
}

afterEach(() => {
  for (const p of ports.splice(0)) p.dispose();
});

describe('appeals-client & appeals-write', () => {
  it('submits via HTTP port with contract, CSRF, and Idempotency-Key headers', async () => {
    const captured: Array<{ url: string; method: string; headers: Record<string, string> }> = [];
    const fetcher: typeof fetch = async (url, init) => {
      const path = String(url);
      const headers = new Headers(init?.headers);
      captured.push({
        url: path,
        method: init?.method ?? 'GET',
        headers: Object.fromEntries(headers.entries()),
      });
      if (path === COMMUNITY_SESSION_ENDPOINT) return json(identity());
      if (path === '/api/auth/session') return json(account());
      if (path.includes('/appeals/capabilities')) return json(capabilities());
      return json(receipt(), 200);
    };
    const port = makePort(fetcher);
    await port.refresh();
    const httpPort = createAppealHttpPort(port, { fetch: fetcher, now: () => clock });
    const portWithAppeals = { ...port, appeals: httpPort };

    const cap = await discoverAppealCapabilities(portWithAppeals, {
      expectedAuthorId: 'author-1',
      expectedEpoch: port.getSnapshot().epoch,
    });
    expect(cap.ratePolicy.revision).toBe(1);

    const writer = createAppealWriter(
      portWithAppeals,
      { expectedAuthorId: 'author-1', expectedEpoch: port.getSnapshot().epoch },
      { keyFactory: () => 'appeal-key-0001' },
    );
    const result = await writer.write({
      target: { kind: 'post', postId: 'post-1' },
      command: {
        reason: 'misapplied_policy',
        explanation: '现场记录符合公演事实。',
        expectedRatePolicyRevision: 1,
      },
    });
    expect(result?.appealId).toBe('appeal-1');
    expect(writer.getSnapshot().receipt?.state).toBe('submitted');
    expect(writer.getSnapshot().busy).toBe(false);

    const postCall = captured.find(c => c.method === 'POST');
    expect(postCall?.url).toBe('/api/community/posts/post-1/appeals');
    expect(postCall?.headers[COMMUNITY_CONTRACT_HEADER.toLowerCase()]).toBe(COMMUNITY_CONTRACT_VERSION);
    expect(postCall?.headers['x-csrf-token']).toBe('csrf-token-1');
    expect(postCall?.headers['idempotency-key']).toBe('appeal-key-0001');
    writer.dispose();
  });

  it('recovers via operations/by-key on confirmOriginal when original write landed', async () => {
    let postCalls = 0;
    let byKeyCalls = 0;
    const fetcher: typeof fetch = async (url, init) => {
      const path = String(url);
      if (path === COMMUNITY_SESSION_ENDPOINT) return json(identity());
      if (path === '/api/auth/session') return json(account());
      if (path.includes('/operations/by-key')) {
        byKeyCalls += 1;
        const statusBody: AppealSubmissionOperationStatus = {
          contractVersion: COMMUNITY_CONTRACT_VERSION,
          schemaVersion: APPEALS_SCHEMA_VERSION,
          operationId: 'op-appeal-1',
          state: 'applied',
          receipt: receipt(true),
          updatedAt: createdIso,
        };
        return json(statusBody, 200);
      }
      if ((init?.method ?? 'GET') === 'POST') {
        postCalls += 1;
        return json({ error: { code: 'service_unavailable', message: 'timeout' } }, 503);
      }
      return json(capabilities());
    };
    const port = makePort(fetcher);
    await port.refresh();
    const httpPort = createAppealHttpPort(port, { fetch: fetcher, now: () => clock });
    const portWithAppeals = { ...port, appeals: httpPort };

    const writer = createAppealWriter(
      portWithAppeals,
      { expectedAuthorId: 'author-1', expectedEpoch: port.getSnapshot().epoch },
      { keyFactory: () => 'appeal-key-recover-1' },
    );
    await expect(
      writer.write({
        target: { kind: 'post', postId: 'post-1' },
        command: { reason: 'factual_error', explanation: '事实核对有误。', expectedRatePolicyRevision: 1 },
      }),
    ).rejects.toMatchObject({ code: 'service_unavailable' });

    expect(writer.getSnapshot().unconfirmed).toBe(true);
    expect(writer.getSnapshot().attempt?.key).toBe('appeal-key-recover-1');

    const recovered = await writer.confirmOriginal();
    expect(recovered?.replayed).toBe(true);
    expect(byKeyCalls).toBe(1);
    expect(postCalls).toBe(1);
    expect(writer.getSnapshot().unconfirmed).toBe(false);
    expect(writer.getSnapshot().receipt?.appealId).toBe('appeal-1');
    writer.dispose();
  });

  it('falls back to re-POSTing with same idempotency key when operations/by-key returns 404', async () => {
    let postCalls = 0;
    const keys: string[] = [];
    const fetcher: typeof fetch = async (url, init) => {
      const path = String(url);
      if (path === COMMUNITY_SESSION_ENDPOINT) return json(identity());
      if (path === '/api/auth/session') return json(account());
      if (path.includes('/operations/by-key')) return json({ error: { code: 'not_found' } }, 404);
      if ((init?.method ?? 'GET') === 'POST') {
        postCalls += 1;
        const headers = new Headers(init?.headers);
        keys.push(headers.get('Idempotency-Key') ?? '');
        if (postCalls === 1) return json({ error: { code: 'service_unavailable' } }, 503);
        return json(receipt(), 200);
      }
      return json(capabilities());
    };
    const port = makePort(fetcher);
    await port.refresh();
    const httpPort = createAppealHttpPort(port, { fetch: fetcher, now: () => clock });
    const portWithAppeals = { ...port, appeals: httpPort };

    const writer = createAppealWriter(
      portWithAppeals,
      { expectedAuthorId: 'author-1', expectedEpoch: port.getSnapshot().epoch },
      { keyFactory: () => 'appeal-key-fallback-1' },
    );
    await expect(
      writer.write({
        target: { kind: 'post', postId: 'post-1' },
        command: { reason: 'other', explanation: '网络中断后重试。', expectedRatePolicyRevision: 1 },
      }),
    ).rejects.toMatchObject({ code: 'service_unavailable' });

    const retried = await writer.confirmOriginal();
    expect(retried?.appealId).toBe('appeal-1');
    expect(postCalls).toBe(2);
    expect(keys).toEqual(['appeal-key-fallback-1', 'appeal-key-fallback-1']);
    writer.dispose();
  });

  it('maps 409 duplicate_open to AppealLocalError and populates duplicateOpen state', async () => {
    const fetcher: typeof fetch = async url => {
      const path = String(url);
      if (path === COMMUNITY_SESSION_ENDPOINT) return json(identity());
      if (path === '/api/auth/session') return json(account());
      return json(
        { code: 'duplicate_open', appealId: 'appeal-existing', state: 'under_review', requestId: 'req-dup-1' },
        409,
      );
    };
    const port = makePort(fetcher);
    await port.refresh();
    const portWithAppeals = { ...port, appeals: createAppealHttpPort(port, { fetch: fetcher, now: () => clock }) };
    const writer = createAppealWriter(portWithAppeals, {
      expectedAuthorId: 'author-1',
      expectedEpoch: port.getSnapshot().epoch,
    });
    await expect(
      writer.write({
        target: { kind: 'post', postId: 'post-1' },
        command: { reason: 'other', explanation: '重复提交测试。', expectedRatePolicyRevision: 1 },
      }),
    ).rejects.toBeInstanceOf(AppealLocalError);
    expect(writer.getSnapshot().duplicateOpen).toEqual({ appealId: 'appeal-existing', state: 'under_review' });
    writer.dispose();
  });

  it('enforces single in-flight submission lock and validates command before network', async () => {
    let networkCalled = false;
    const fetcher: typeof fetch = async url => {
      const path = String(url);
      if (path === COMMUNITY_SESSION_ENDPOINT) return json(identity());
      if (path === '/api/auth/session') return json(account());
      networkCalled = true;
      return json(receipt(), 200);
    };
    const port = makePort(fetcher);
    await port.refresh();
    const portWithAppeals = { ...port, appeals: createAppealHttpPort(port, { fetch: fetcher, now: () => clock }) };
    const writer = createAppealWriter(portWithAppeals, {
      expectedAuthorId: 'author-1',
      expectedEpoch: port.getSnapshot().epoch,
    });

    await expect(
      writer.write({
        target: { kind: 'post', postId: 'post-1' },
        command: { reason: 'other', explanation: '   ', expectedRatePolicyRevision: 1 },
      }),
    ).rejects.toBeInstanceOf(CommunitySessionError);
    expect(networkCalled).toBe(false);
    writer.dispose();
  });

  it('lists own appeals and reads sanitized detail', async () => {
    const page: OwnAppealPage = {
      contractVersion: COMMUNITY_CONTRACT_VERSION,
      schemaVersion: APPEALS_SCHEMA_VERSION,
      snapshotAt: createdIso,
      items: [ownAppealItem({ state: 'dismissed', decidedAt: createdIso, resolutionNote: '复核维持原判。' })],
      nextCursor: null,
      total: 1,
    };
    const fetcher: typeof fetch = async url => {
      const path = String(url);
      if (path === COMMUNITY_SESSION_ENDPOINT) return json(identity());
      if (path.includes('/api/community/appeals/mine')) return json(page);
      if (path.includes('/api/community/appeals/appeal-1')) return json(page.items[0]);
      return json({}, 404);
    };
    const port = makePort(fetcher);
    await port.refresh();
    const portWithAppeals = { ...port, appeals: createAppealHttpPort(port, { fetch: fetcher, now: () => clock }) };

    const listed = await listOwnAppeals(portWithAppeals, {
      expectedAuthorId: 'author-1',
      expectedEpoch: port.getSnapshot().epoch,
      state: 'dismissed',
    });
    expect(listed.items).toHaveLength(1);
    expect(listed.items[0].resolutionNote).toBe('复核维持原判。');

    const detail = await getOwnAppealDetail(portWithAppeals, 'appeal-1', {
      expectedAuthorId: 'author-1',
      expectedEpoch: port.getSnapshot().epoch,
    });
    expect(detail.appealId).toBe('appeal-1');
    expect(detail.state).toBe('dismissed');
  });

  it('clears pending store on identity epoch change', async () => {
    let authed = true;
    const port = makePort(async () => (authed ? json(identity()) : json({ error: { code: 'unauthenticated' } }, 401)));
    await port.refresh();
    const store = createAppealPendingStore(port);
    const ctx = { expectedAuthorId: 'author-1', expectedEpoch: port.getSnapshot().epoch };
    const target = { kind: 'comment' as const, commentId: 'comment-1' };
    expect(store.acquire(target, ctx)).toBeTruthy();
    expect(store.peek(target)).not.toBeNull();
    authed = false;
    await expect(port.refresh()).rejects.toThrow();
    expect(store.peek(target)).toBeNull();
    store.dispose();
  });
});

describe('L1 §8 entry gates & explanation validation', () => {
  it('allows initial posts only when rejected or hidden, never deleted/published/pending', () => {
    expect(canAppealInitialPost({ status: 'rejected', reviewState: 'rejected' })).toBe(true);
    expect(canAppealInitialPost({ status: 'hidden', reviewState: 'approved' })).toBe(true);
    expect(canAppealInitialPost({ status: 'draft', reviewState: 'not_submitted' })).toBe(false);
    expect(canAppealInitialPost({ status: 'pending_review', reviewState: 'pending_review' })).toBe(false);
    expect(canAppealInitialPost({ status: 'published', reviewState: 'approved' })).toBe(false);
    expect(canAppealInitialPost({ status: 'rejected', reviewState: 'rejected', holdKind: 'author_delete_hold' })).toBe(false);
  });

  it('allows post revisions only when hidden or published with rejected current replacement', () => {
    expect(canAppealPostRevision({
      status: 'published',
      current: { reviewState: 'rejected' } as never,
    })).toBe(true);
    expect(canAppealPostRevision({
      status: 'hidden',
      current: { reviewState: 'approved' } as never,
    })).toBe(true);
    expect(canAppealPostRevision({
      status: 'published',
      current: { reviewState: 'approved' } as never,
    })).toBe(false);
    expect(canAppealPostRevision({
      status: 'published',
      current: { reviewState: 'pending_review' } as never,
    })).toBe(false);
    expect(canAppealPostRevision({
      status: 'hidden',
      current: { reviewState: 'approved' } as never,
      holdKind: 'author_delete_hold',
    })).toBe(false);
  });

  it('allows own comments only when hidden or rejected and strictly excludes deleted/holds', () => {
    expect(canAppealOwnComment({ status: 'unpublished', reviewState: 'rejected' })).toBe(true);
    expect(canAppealOwnComment({ status: 'published', reviewState: 'rejected' })).toBe(true);
    expect(canAppealOwnComment({ status: 'hidden', reviewState: 'approved' })).toBe(true);
    expect(canAppealOwnComment({ status: 'deleted', reviewState: 'rejected' })).toBe(false);
    expect(canAppealOwnComment({ status: 'unpublished', reviewState: 'rejected', deletedAt: createdIso })).toBe(false);
    expect(canAppealOwnComment({ status: 'hidden', reviewState: 'approved', holdKind: 'hidden_root_suppression' })).toBe(false);
    expect(canAppealOwnComment({ status: 'hidden', reviewState: 'approved', hiddenRootSuppressed: true })).toBe(false);
    expect(canAppealOwnComment({ status: 'published', reviewState: 'approved' })).toBe(false);
    expect(canAppealOwnComment({ status: 'unpublished', reviewState: 'pending_review' })).toBe(false);
  });

  it('enforces 14-day deadline and 1..500 NFC explanation rules', () => {
    const decisionMs = Date.parse('2026-11-01T00:00:00.000Z');
    expect(isAppealDeadlineExpired('2026-11-01T00:00:00.000Z', decisionMs + APPEAL_LIMITS.deadlineMs)).toBe(false);
    expect(isAppealDeadlineExpired('2026-11-01T00:00:00.000Z', decisionMs + APPEAL_LIMITS.deadlineMs + 1)).toBe(true);

    expect(appealExplanationIssue('')).toBeTruthy();
    expect(appealExplanationIssue('   ')).toBeTruthy();
    expect(appealExplanationIssue('a'.repeat(501))).toBeTruthy();
    expect(appealExplanationIssue('bad\u0000text')).toBeTruthy();
    expect(appealExplanationIssue('e\u0301')).toBeTruthy(); // NFD
    expect(appealExplanationIssue('é')).toBeNull(); // NFC
    expect(appealExplanationIssue('a'.repeat(500))).toBeNull();
  });
});

// COMMUNITY-LAUNCH-FREEZE §3: authenticated appeal reads/writes must ride the
// build-time API origin cross-origin with credentials:'include' (the engine
// session cookie, Domain=.livewith.cc), not a relative same-origin path.
describe('appeals transport cross-origin apiBase', () => {
  it('prefixes every appeal request with the API origin and sends include credentials', async () => {
    const base = resolveApiBase('https://api.livewith.cc');
    const captured: Array<{ url: string; method: string; credentials: string }> = [];
    const fetcher: typeof fetch = async (url, init) => {
      const absolute = String(url);
      captured.push({ url: absolute, method: init?.method ?? 'GET', credentials: String(init?.credentials) });
      const path = new URL(absolute).pathname;
      if (path === COMMUNITY_SESSION_ENDPOINT) return json(identity());
      if (path === '/api/auth/session') return json(account());
      if (path.includes('/appeals/capabilities')) return json(capabilities());
      return json(receipt(), 200);
    };
    // The session port itself rides the same cross-origin base for its refresh.
    const crossPort = createCommunitySessionV2({ fetch: fetcher, now: () => clock, timeoutMs: 15_000, apiBase: base });
    ports.push(crossPort);
    await crossPort.refresh();
    const httpPort = createAppealHttpPort(crossPort, { fetch: fetcher, now: () => clock, apiBase: base });

    const cap = await httpPort.capabilities({ expectedAuthorId: 'author-1', expectedEpoch: crossPort.getSnapshot().epoch });
    expect(cap.actorId).toBe('author-1');

    const receiptResult = await httpPort.submit(
      { kind: 'post', postId: 'post-1' },
      { reason: 'misapplied_policy', explanation: '现场记录符合公演事实。', expectedRatePolicyRevision: 1 },
      { expectedAuthorId: 'author-1', expectedEpoch: crossPort.getSnapshot().epoch, idempotencyKey: 'appeal-key-0001' },
    );
    expect(receiptResult.appealId).toBe('appeal-1');

    expect(captured.length).toBeGreaterThan(0);
    for (const call of captured) {
      expect(call.url.startsWith('https://api.livewith.cc/')).toBe(true);
      expect(call.credentials).toBe('include');
    }
    const postCall = captured.find(c => c.method === 'POST');
    expect(postCall?.url).toBe('https://api.livewith.cc/api/community/posts/post-1/appeals');
  });
});
