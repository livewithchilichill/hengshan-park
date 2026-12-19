import type { Context, Hono } from 'hono';
import {
  acceptsCommentsWriteContract,
  decodeOwnCommentParameters,
  parseCommentWriteCapabilities,
  parseCommentWriteReceipt,
  parseCreateRootCommentCommand,
  parseDeleteCommentCommand,
  parseEditCommentCommand,
  parseOwnCommentPage,
  parseReplyCommentCommand,
} from '@lwcc/contracts/comments-write-v2';
import type {
  CommentWriteCapabilities,
  CommentWriteReceipt,
  CreateRootCommentCommand,
  DeleteCommentCommand,
  EditCommentCommand,
  OwnCommentPage,
  OwnCommentQuery,
  ReplyCommentCommand,
} from '@lwcc/contracts/comments-write-v2';
import { COMMUNITY_CONTINUITY_HEADERS } from '@lwcc/contracts/community-session-v2';
import { authenticate, authenticateWrite, privateAuthorization, requireCommunityPermission } from '@lwcc/identity-protocol/authz';
import { fail } from '@lwcc/edge-core/errors';
import type { AppDependencies, AuthorizationSnapshot, ContentSafetyPort, Principal } from './ports.ts';
import type { PublicReadReadiness } from './db/repository.ts';
import {
  identifier, readJson, validateIdempotencyKey, validateJsonHeaders,
} from '@lwcc/edge-core/validation';

export interface CommentWriteActor {
  userId: string;
  displayName: string;
  sessionPublicId: string;
  sessionExpiresAt: number;
  iamRevision: number;
  authzRevision: number;
  permissions: readonly string[];
  canCreatePosts: boolean;
}

export type CommentWriteInput =
  | { action: 'create_root'; pathTargetId: string; command: CreateRootCommentCommand }
  | { action: 'reply'; pathTargetId: string; command: ReplyCommentCommand }
  | { action: 'edit'; pathTargetId: string; command: EditCommentCommand }
  | { action: 'delete'; pathTargetId: string; command: DeleteCommentCommand };

export interface CommentsWriteRepository {
  readiness(): Promise<PublicReadReadiness>;
  capabilities(actor: CommentWriteActor): Promise<CommentWriteCapabilities>;
  own(actor: CommentWriteActor, query: OwnCommentQuery): Promise<OwnCommentPage>;
  write(actor: CommentWriteActor, input: CommentWriteInput, key: string, contentSafety?: ContentSafetyPort): Promise<CommentWriteReceipt>;
}

type State = {
  principal: Principal;
  snapshot: AuthorizationSnapshot;
};

function requireContract(request: Request): void {
  if (!acceptsCommentsWriteContract(request.headers.get('X-LWCC-Contract-Version'))) {
    fail('contract_mismatch', 'Comment writes require lwcc.community.v2. Upgrade the client and retry the original command and key.');
  }
}

function requireExpected(request: Request): void {
  for (const header of Object.values(COMMUNITY_CONTINUITY_HEADERS)) {
    if (!request.headers.has(header)) fail('validation_failed');
  }
}

function capture(principal: Principal): Principal {
  return { ...principal, permissions: [...principal.permissions] };
}

async function context(deps: AppDependencies, request: Request, write: boolean): Promise<State> {
  const principal = capture(write
    ? await authenticateWrite(deps, request, 'community')
    : await authenticate(deps, request));
  const snapshot = await privateAuthorization(deps, request, principal);
  if (request.headers.get('Sec-Fetch-Site') === 'cross-site') fail('forbidden');
  return { principal, snapshot };
}

function sameIdentity(left: Principal, right: Principal): boolean {
  return left.userId === right.userId && left.sessionPublicId === right.sessionPublicId
    && left.role === right.role && left.iamRevision === right.iamRevision
    && left.permissions.join(',') === right.permissions.join(',');
}

async function current(deps: AppDependencies, request: Request, before: State, write: boolean): Promise<void> {
  const after = await context(deps, request, write);
  if (!sameIdentity(before.principal, after.principal)
      || before.snapshot.authzRevision !== after.snapshot.authzRevision) fail('identity_changed');
}

function repository(deps: AppDependencies): CommentsWriteRepository {
  const repo = deps.repository?.commentWrites;
  if (!repo) fail('service_unavailable');
  return repo;
}

async function requireReady(repo: CommentsWriteRepository): Promise<void> {
  const readiness = await repo.readiness();
  if (!readiness.ready) fail('service_unavailable');
}

function actor(state: State): CommentWriteActor {
  return {
    userId: state.principal.userId,
    displayName: state.principal.displayName,
    sessionPublicId: state.principal.sessionPublicId,
    sessionExpiresAt: state.principal.sessionExpiresAt,
    iamRevision: state.principal.iamRevision,
    authzRevision: state.snapshot.authzRevision,
    permissions: [...state.principal.permissions],
    canCreatePosts: state.snapshot.canCreatePosts,
  };
}

function noQuery(request: Request): void {
  if (new URL(request.url).searchParams.size !== 0) fail('validation_failed');
}

function validated<T>(value: T | null): T {
  if (value === null) fail('validation_failed');
  return value;
}

function writeAcl(action: CommentWriteInput['action']): (state: State) => void {
  return state => {
    if (action === 'create_root' || action === 'reply') {
      requireCommunityPermission(state.principal, 'ugc:create');
      if (!state.snapshot.canCreatePosts) fail('forbidden');
    } else {
      requireCommunityPermission(state.principal, 'ugc:manage-own');
    }
  };
}

function receiptExpected(actorId: string, input: CommentWriteInput, receipt: CommentWriteReceipt) {
  switch (input.action) {
    case 'create_root':
      return { actorId, postId: input.pathTargetId, action: input.action, command: input.command } as const;
    case 'reply':
      return { actorId, postId: receipt.postId, action: input.action, rootId: input.pathTargetId, command: input.command } as const;
    case 'edit':
      return { actorId, postId: receipt.postId, action: input.action, commentId: input.pathTargetId, command: input.command } as const;
    case 'delete':
      return { actorId, postId: receipt.postId, action: input.action, commentId: input.pathTargetId, command: input.command } as const;
  }
}

export function mountCommentsWriteRoutes(
  app: Hono<{ Variables: { requestId: string } }>,
  deps: AppDependencies,
): void {
  app.get('/api/community/comments/capabilities', async c => {
    requireContract(c.req.raw);
    requireExpected(c.req.raw);
    noQuery(c.req.raw);
    const state = await context(deps, c.req.raw, false);
    const repo = repository(deps);
    await requireReady(repo);
    const value = await repo.capabilities(actor(state));
    await current(deps, c.req.raw, state, false);
    const decodedCapabilities = parseCommentWriteCapabilities(value, {
      actorId: state.principal.userId,
      authzRevision: state.snapshot.authzRevision,
      sessionExpiresAt: state.principal.sessionExpiresAt,
    });
    if (!decodedCapabilities || decodedCapabilities.expiresAt <= (deps.now?.() ?? Date.now())) {
      fail('service_unavailable');
    }
    return c.json(decodedCapabilities);
  });

  app.get('/api/community/comments/mine', async c => {
    requireContract(c.req.raw);
    requireExpected(c.req.raw);
    const query = decodeOwnCommentParameters(new URL(c.req.url).searchParams);
    if (!query) fail('validation_failed');
    const state = await context(deps, c.req.raw, false);
    requireCommunityPermission(state.principal, 'ugc:read');
    const repo = repository(deps);
    await requireReady(repo);
    const page = await repo.own(actor(state), query);
    await current(deps, c.req.raw, state, false);
    const decodedPage = parseOwnCommentPage(page, {
      actorId: state.principal.userId,
      postId: query.postId,
      limit: query.limit,
    });
    if (!decodedPage) fail('service_unavailable');
    return c.json(decodedPage);
  });

  async function write(
    c: Context<{ Variables: { requestId: string } }>,
    action: CommentWriteInput['action'],
  ): Promise<Response> {
    requireContract(c.req.raw);
    requireExpected(c.req.raw);
    noQuery(c.req.raw);
    validateJsonHeaders(c.req.raw);
    const state = await context(deps, c.req.raw, true);
    const acl = writeAcl(action);
    acl(state);
    const raw = await readJson(c.req.raw);
    const key = validateIdempotencyKey(c.req.header('Idempotency-Key') ?? null);
    let input: CommentWriteInput;
    if (action === 'create_root') {
      const command = validated(parseCreateRootCommentCommand(raw));
      input = { action, pathTargetId: identifier(c.req.param('postId')), command };
    } else if (action === 'reply') {
      const command = validated(parseReplyCommentCommand(raw));
      input = { action, pathTargetId: identifier(c.req.param('rootId')), command };
    } else if (action === 'edit') {
      const command = validated(parseEditCommentCommand(raw));
      input = { action, pathTargetId: identifier(c.req.param('commentId')), command };
    } else {
      const command = validated(parseDeleteCommentCommand(raw));
      input = { action, pathTargetId: identifier(c.req.param('commentId')), command };
    }
    const repo = repository(deps);
    await requireReady(repo);
    await current(deps, c.req.raw, state, true);
    let receipt: CommentWriteReceipt;
    try {
      receipt = await repo.write(actor(state), input, key, deps.contentSafety);
    } finally {
      await current(deps, c.req.raw, state, true);
    }
    const parsed = parseCommentWriteReceipt(receipt, receiptExpected(state.principal.userId, input, receipt));
    if (!parsed) fail('service_unavailable');
    return c.json(parsed, action === 'create_root' || action === 'reply'
      ? parsed.replayed ? 200 : 201
      : 200);
  }

  app.post('/api/community/posts/:postId/comments', c => write(c, 'create_root'));
  app.post('/api/community/comments/:rootId/replies', c => write(c, 'reply'));
  app.patch('/api/community/comments/:commentId', c => write(c, 'edit'));
  app.delete('/api/community/comments/:commentId', c => write(c, 'delete'));
}
