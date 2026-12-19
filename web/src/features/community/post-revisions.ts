import {
  POST_EDIT_PAGE_LIMITS,
  parseOwnPostRevisionView,
  parsePostEditOwnPage,
  parsePostRevisionWriteReceipt,
  parseSavePostRevisionCommand,
} from '@lwcc/contracts/posts-edit-v2';
import type {
  OwnPostRevisionView,
  PostEditOwnItem,
  PostEditOwnPage,
  PostRevisionWriteReceipt,
  SavePostRevisionCommand,
} from '@lwcc/contracts/posts-edit-v2';
import { COMMUNITY_IDENTIFIER_PATTERN } from '@lwcc/contracts/v2';
import { CommunitySessionError } from '../../lib/community-session-v2';
import type {
  CommunityOperationOptions,
  CommunityPostRevisionsPort,
  CommunitySessionPort,
} from '../../lib/community-session-v2';

export type PostRevisionControllerCode = 'post_revisions_unavailable';

export class PostRevisionControllerError extends Error {
  readonly code: PostRevisionControllerCode;

  constructor(code: PostRevisionControllerCode, message: string) {
    super(message);
    this.name = 'PostRevisionControllerError';
    this.code = code;
  }
}

export interface MixedOwnReaderState {
  readonly page: PostEditOwnPage | null;
  readonly loading: boolean;
  readonly error: Error | null;
}

export interface PostRevisionWriterState {
  readonly view: OwnPostRevisionView | null;
  readonly busy: boolean;
  readonly unconfirmed: boolean;
  readonly needsRefresh: boolean;
  readonly refreshing: boolean;
  readonly receipt: PostRevisionWriteReceipt | null;
  readonly error: Error | null;
  readonly readError: Error | null;
}

export interface MixedOwnReader {
  getSnapshot(): MixedOwnReaderState;
  subscribe(listener: () => void): () => void;
  load(more?: boolean): Promise<void>;
  dispose(): void;
}

export interface PostRevisionWriter {
  getSnapshot(): PostRevisionWriterState;
  subscribe(listener: () => void): () => void;
  write(command: SavePostRevisionCommand): Promise<PostRevisionWriteReceipt | null>;
  confirmOriginal(): Promise<PostRevisionWriteReceipt | null>;
  refreshCurrent(): Promise<OwnPostRevisionView | null>;
  replaceCurrent(view: OwnPostRevisionView): OwnPostRevisionView | null;
  dispose(): void;
}

interface RevisionIdentityContext {
  readonly expectedAuthorId: string;
  readonly expectedEpoch: number;
}

interface RevisionWriteAttempt {
  readonly postId: string;
  readonly command: SavePostRevisionCommand;
  readonly previous: OwnPostRevisionView;
  readonly key: string;
  readonly identity: RevisionIdentityContext;
}

function identifier(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 128
    && COMMUNITY_IDENTIFIER_PATTERN.exec(value)?.[0] === value;
}

function idempotencyKey(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/.test(value);
}

function immutable<T>(value: T): T {
  if (value && typeof value === 'object') {
    for (const child of Object.values(value)) immutable(child);
    Object.freeze(value);
  }
  return value;
}

function copyAndFreeze<T>(value: T): T {
  return immutable(structuredClone(value));
}

function asError(value: unknown): Error {
  return value instanceof Error ? value : new CommunitySessionError('service_unavailable');
}

function errorCode(error: Error): string | null {
  return 'code' in error && typeof error.code === 'string' ? error.code : null;
}

function errorStatus(error: Error): number | null {
  return 'status' in error && typeof error.status === 'number' ? error.status : null;
}

function current(port: CommunitySessionPort, context: RevisionIdentityContext): boolean {
  const snapshot = port.getSnapshot();
  return snapshot.status === 'ready' && snapshot.isAuthenticated
    && snapshot.author?.id === context.expectedAuthorId
    && snapshot.epoch === context.expectedEpoch;
}

function revisionsPort(port: CommunitySessionPort): CommunityPostRevisionsPort {
  if (!port.postRevisions) {
    throw new PostRevisionControllerError(
      'post_revisions_unavailable',
      '笔记修订服务尚未就绪，请稍后重试。',
    );
  }
  return port.postRevisions;
}

function normalizedIdentity(context: CommunityOperationOptions): RevisionIdentityContext {
  const identity = copyAndFreeze({
    expectedAuthorId: context.expectedAuthorId,
    expectedEpoch: context.expectedEpoch,
  });
  if (!identifier(identity.expectedAuthorId)
    || !Number.isSafeInteger(identity.expectedEpoch)
    || identity.expectedEpoch < 0) {
    throw new CommunitySessionError('validation_failed');
  }
  return identity;
}

function ownItemIdentity(item: PostEditOwnItem): { id: string; updatedAt: string } {
  return item.kind === 'initial'
    ? { id: item.post.id, updatedAt: item.post.updatedAt }
    : { id: item.post.postId, updatedAt: item.post.updatedAt };
}

function strictlyDescending(
  previous: { id: string; updatedAt: string },
  next: { id: string; updatedAt: string },
): boolean {
  return previous.updatedAt > next.updatedAt
    || (previous.updatedAt === next.updatedAt && previous.id > next.id);
}

function emptyReaderState(): MixedOwnReaderState {
  return Object.freeze({ page: null, loading: false, error: null });
}

function emptyWriterState(): PostRevisionWriterState {
  return Object.freeze({
    view: null,
    busy: false,
    unconfirmed: false,
    needsRefresh: false,
    refreshing: false,
    receipt: null,
    error: null,
    readError: null,
  });
}

export function createMixedOwnReader(
  port: CommunitySessionPort,
  context: Pick<CommunityOperationOptions, 'expectedAuthorId' | 'expectedEpoch'>,
): MixedOwnReader {
  const identity = normalizedIdentity(context);
  const limit = POST_EDIT_PAGE_LIMITS.default;
  const listeners = new Set<() => void>();
  const seenIds = new Set<string>();
  const seenNextCursors = new Set<string>();
  let state: MixedOwnReaderState = emptyReaderState();
  let controller: AbortController | null = null;
  let disposed = false;

  function publish(next: MixedOwnReaderState): void {
    state = Object.freeze(next);
    for (const listener of [...listeners]) {
      try {
        listener();
      } catch {
        // A view listener cannot alter reader completion.
      }
    }
  }

  function clear(): void {
    controller?.abort();
    controller = null;
    seenIds.clear();
    seenNextCursors.clear();
    publish(emptyReaderState());
  }

  const unsubscribe = port.subscribe(() => {
    if (!current(port, identity)) clear();
  });

  async function load(more = false): Promise<void> {
    if (disposed) return;
    if (!current(port, identity)) {
      clear();
      return;
    }

    const prior = state.page;
    const previous = more ? prior : null;
    if (more && (!previous || previous.nextCursor === null)) {
      publish({
        page: prior,
        loading: false,
        error: new CommunitySessionError('conflict', 409),
      });
      return;
    }

    let revisions: CommunityPostRevisionsPort;
    try {
      revisions = revisionsPort(port);
    } catch (error) {
      publish({ page: prior, loading: false, error: asError(error) });
      return;
    }

    const requestedCursor = more ? previous!.nextCursor : null;
    const requestedSnapshotAt = more ? previous!.snapshotAt : undefined;
    controller?.abort();
    const work = new AbortController();
    controller = work;
    publish({ page: prior, loading: true, error: null });

    try {
      const received = parsePostEditOwnPage(
        await revisions.own({
          ...identity,
          cursor: requestedCursor,
          limit,
          signal: work.signal,
          ...(requestedSnapshotAt === undefined ? {} : { snapshotAt: requestedSnapshotAt }),
        }),
        {
          authorId: identity.expectedAuthorId,
          limit,
          ...(requestedSnapshotAt === undefined ? {} : { snapshotAt: requestedSnapshotAt }),
        },
        { allowAttachments: true },
      );
      if (disposed || work.signal.aborted || controller !== work) return;
      if (!current(port, identity)) {
        clear();
        return;
      }
      if (!received) throw new CommunitySessionError('invalid_response');

      if (previous) {
        const previousLast = previous.items.at(-1);
        const receivedFirst = received.items[0];
        if (received.authorId !== previous.authorId
          || received.snapshotAt !== previous.snapshotAt
          || (received.nextCursor !== null
            && (received.nextCursor === requestedCursor
              || seenNextCursors.has(received.nextCursor)))
          || (previousLast && receivedFirst
            && !strictlyDescending(ownItemIdentity(previousLast), ownItemIdentity(receivedFirst)))
          || received.items.some(item => seenIds.has(ownItemIdentity(item).id))) {
          throw new CommunitySessionError('conflict', 409);
        }
      }

      const page = previous
        ? copyAndFreeze({
            ...received,
            items: [...previous.items, ...received.items],
          })
        : copyAndFreeze(received);
      if (!previous) {
        seenIds.clear();
        seenNextCursors.clear();
      }
      for (const item of received.items) seenIds.add(ownItemIdentity(item).id);
      if (received.nextCursor !== null) seenNextCursors.add(received.nextCursor);
      publish({ page, loading: false, error: null });
    } catch (error) {
      if (disposed || work.signal.aborted || controller !== work) return;
      if (!current(port, identity)) {
        clear();
        return;
      }
      publish({ page: prior, loading: false, error: asError(error) });
    } finally {
      if (controller === work) controller = null;
    }
  }

  return {
    getSnapshot: () => state,
    subscribe(listener: () => void): () => void {
      if (disposed) return () => {};
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    load,
    dispose(): void {
      if (disposed) return;
      disposed = true;
      unsubscribe();
      clear();
      listeners.clear();
    },
  };
}

export function createPostRevisionWriter(
  port: CommunitySessionPort,
  context: CommunityOperationOptions,
  initial: OwnPostRevisionView,
  keyFactory: () => string = () => crypto.randomUUID(),
): PostRevisionWriter {
  const identity = normalizedIdentity(context);
  const externalSignal = context.signal;
  if (!identifier(initial?.postId)) throw new CommunitySessionError('validation_failed');
  const postId = initial.postId;
  const parsedInitial = parseOwnPostRevisionView(initial, {
    authorId: identity.expectedAuthorId,
    postId,
  }, { allowAttachments: true });
  if (!parsedInitial) throw new CommunitySessionError('validation_failed');

  const listeners = new Set<() => void>();
  let state: PostRevisionWriterState = Object.freeze({
    ...emptyWriterState(),
    view: copyAndFreeze(parsedInitial),
  });
  let operation: RevisionWriteAttempt | null = null;
  let controller: AbortController | null = null;
  let disposed = false;

  function publish(update: Partial<PostRevisionWriterState>): void {
    state = Object.freeze({ ...state, ...update });
    for (const listener of [...listeners]) {
      try {
        listener();
      } catch {
        // A view listener cannot alter writer completion.
      }
    }
  }

  function clear(): void {
    controller?.abort();
    controller = null;
    operation = null;
    publish(emptyWriterState());
  }

  const unsubscribe = port.subscribe(() => {
    if (!current(port, identity)) clear();
  });
  const abort = () => {
    if (!disposed) clear();
  };
  externalSignal?.addEventListener('abort', abort, { once: true });
  if (externalSignal?.aborted) clear();

  function checkedView(value: OwnPostRevisionView): OwnPostRevisionView {
    const parsed = parseOwnPostRevisionView(value, {
      authorId: identity.expectedAuthorId,
      postId,
    }, { allowAttachments: true });
    if (!parsed) throw new CommunitySessionError('validation_failed');
    return copyAndFreeze(parsed);
  }

  function attemptFor(command: SavePostRevisionCommand): RevisionWriteAttempt {
    const parsedCommand = parseSavePostRevisionCommand(command, { allowAttachments: true });
    if (!parsedCommand || !state.view) throw new CommunitySessionError('validation_failed');
    const previous = checkedView(state.view);
    if (previous.status !== 'published'
      || !previous.capabilities.editPublishedRevisions
      || previous.current.reviewState === 'pending_review'
      || parsedCommand.expectedRevision !== previous.current.revision
      || parsedCommand.expectedStateRevision !== previous.stateRevision) {
      throw new CommunitySessionError('validation_failed');
    }

    const key = keyFactory();
    if (!idempotencyKey(key)) throw new CommunitySessionError('validation_failed');
    if (disposed || !current(port, identity)) {
      clear();
      throw new CommunitySessionError('identity_changed', 401);
    }
    return copyAndFreeze({
      postId,
      command: parsedCommand,
      previous,
      key,
      identity: copyAndFreeze(identity),
    });
  }

  function signalFor(work: AbortController): AbortSignal {
    return externalSignal
      ? AbortSignal.any([externalSignal, work.signal])
      : work.signal;
  }

  async function execute(
    revisions: CommunityPostRevisionsPort,
    attempt: RevisionWriteAttempt,
  ): Promise<PostRevisionWriteReceipt | null> {
    if (disposed || externalSignal?.aborted) {
      clear();
      return null;
    }
    if (!current(port, attempt.identity)) {
      clear();
      return null;
    }
    if (controller || state.busy || state.refreshing) {
      throw new CommunitySessionError('conflict', 409);
    }

    const work = new AbortController();
    const signal = signalFor(work);
    controller = work;
    publish({ busy: true, error: null });

    try {
      signal.throwIfAborted();
      const writeOptions = Object.freeze({
        expectedAuthorId: attempt.identity.expectedAuthorId,
        expectedEpoch: attempt.identity.expectedEpoch,
        idempotencyKey: attempt.key,
        signal,
      });
      const result = await revisions.save(
        attempt.postId,
        attempt.command,
        attempt.previous,
        writeOptions,
      );
      if (disposed || signal.aborted || controller !== work) return null;
      if (!current(port, attempt.identity)) {
        clear();
        return null;
      }

      const receipt = parsePostRevisionWriteReceipt(result, {
        command: attempt.command,
        previous: attempt.previous,
      }, { allowAttachments: true });
      if (!receipt) throw new CommunitySessionError('invalid_response');

      operation = null;
      publish({
        unconfirmed: false,
        needsRefresh: true,
        receipt: copyAndFreeze(receipt),
        error: null,
      });
      return receipt;
    } catch (error) {
      if (disposed || signal.aborted || controller !== work) return null;
      if (!current(port, attempt.identity)) {
        clear();
        return null;
      }

      const failed = asError(error);
      const code = errorCode(failed);
      if (code === 'unauthenticated' || code === 'identity_changed') {
        clear();
        return null;
      }
      if (code === 'conflict' || errorStatus(failed) === 409) {
        operation = null;
        publish({
          unconfirmed: false,
          needsRefresh: true,
          error: failed,
        });
      } else if (code === 'validation_failed' || code === 'forbidden'
        || code === 'not_found' || code === 'quota_exceeded') {
        operation = null;
        publish({
          unconfirmed: false,
          needsRefresh: code === 'forbidden' || code === 'not_found',
          error: failed,
        });
      } else {
        operation = attempt;
        publish({
          unconfirmed: true,
          needsRefresh: false,
          error: failed,
        });
      }
      throw failed;
    } finally {
      if (controller === work) controller = null;
      if (!disposed && !signal.aborted && current(port, attempt.identity)) {
        publish({ busy: false });
      }
    }
  }

  const writer: PostRevisionWriter = {
    getSnapshot: () => state,
    subscribe(listener: () => void): () => void {
      if (disposed) return () => {};
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    async write(command: SavePostRevisionCommand): Promise<PostRevisionWriteReceipt | null> {
      if (disposed || externalSignal?.aborted) {
        clear();
        return null;
      }
      if (!current(port, identity)) {
        clear();
        return null;
      }
      if (state.busy || state.refreshing || controller || operation || state.unconfirmed) {
        throw new CommunitySessionError('conflict', 409);
      }
      if (state.needsRefresh) throw new CommunitySessionError('conflict', 409);

      let revisions: CommunityPostRevisionsPort;
      try {
        const attempt = attemptFor(command);
        revisions = revisionsPort(port);
        operation = attempt;
        publish({ unconfirmed: false, error: null });
        return await execute(revisions, attempt);
      } catch (error) {
        if (error instanceof CommunitySessionError && error.code === 'identity_changed') {
          return null;
        }
        if (!(error instanceof Error && 'code' in error
          && error.code === 'post_revisions_unavailable')) {
          throw error;
        }
        const failed = asError(error);
        if (!disposed && current(port, identity)) publish({ error: failed });
        throw failed;
      }
    },
    async confirmOriginal(): Promise<PostRevisionWriteReceipt | null> {
      if (disposed || externalSignal?.aborted) {
        clear();
        return null;
      }
      if (!current(port, identity)) {
        clear();
        return null;
      }
      if (state.busy || state.refreshing || controller
        || !operation || !state.unconfirmed) {
        throw new CommunitySessionError('conflict', 409);
      }

      const retained = operation;
      const attempt = copyAndFreeze(retained);
      operation = attempt;
      let revisions: CommunityPostRevisionsPort;
      try {
        revisions = revisionsPort(port);
      } catch (error) {
        const failed = asError(error);
        if (!disposed && current(port, identity)) publish({ error: failed });
        throw failed;
      }
      return execute(revisions, attempt);
    },
    async refreshCurrent(): Promise<OwnPostRevisionView | null> {
      if (disposed || externalSignal?.aborted) {
        clear();
        return null;
      }
      if (!current(port, identity)) {
        clear();
        return null;
      }
      if (state.busy) throw new CommunitySessionError('conflict', 409);

      let revisions: CommunityPostRevisionsPort;
      try {
        revisions = revisionsPort(port);
      } catch (error) {
        const failed = asError(error);
        if (!disposed && current(port, identity)) publish({ readError: failed });
        throw failed;
      }

      if (state.refreshing) controller?.abort();
      const work = new AbortController();
      const signal = signalFor(work);
      controller = work;
      publish({ refreshing: true, readError: null });

      try {
        signal.throwIfAborted();
        const received = parseOwnPostRevisionView(
          await revisions.get(postId, Object.freeze({
            expectedAuthorId: identity.expectedAuthorId,
            expectedEpoch: identity.expectedEpoch,
            signal,
          })),
          { authorId: identity.expectedAuthorId, postId },
          { allowAttachments: true },
        );
        if (disposed || signal.aborted || controller !== work) return null;
        if (!current(port, identity)) {
          clear();
          return null;
        }
        if (!received) throw new CommunitySessionError('invalid_response');

        const view = copyAndFreeze(received);
        publish({ view, needsRefresh: false, error: null, readError: null });
        return view;
      } catch (error) {
        if (disposed || signal.aborted || controller !== work) return null;
        if (!current(port, identity)) {
          clear();
          return null;
        }
        const failed = asError(error);
        const code = errorCode(failed);
        if (code === 'unauthenticated' || code === 'identity_changed') {
          clear();
          return null;
        }
        publish({ readError: failed });
        throw failed;
      } finally {
        if (controller === work) controller = null;
        if (!disposed && !signal.aborted && current(port, identity)) {
          publish({ refreshing: false });
        }
      }
    },
    replaceCurrent(view: OwnPostRevisionView): OwnPostRevisionView | null {
      if (disposed || externalSignal?.aborted) {
        clear();
        return null;
      }
      if (!current(port, identity)) {
        clear();
        return null;
      }
      if (state.busy || state.refreshing || controller || operation || state.unconfirmed) {
        throw new CommunitySessionError('conflict', 409);
      }

      const replacement = checkedView(view);
      publish({
        view: replacement,
        needsRefresh: false,
        error: null,
        readError: null,
      });
      return replacement;
    },
    dispose(): void {
      if (disposed) return;
      disposed = true;
      externalSignal?.removeEventListener('abort', abort);
      unsubscribe();
      clear();
      listeners.clear();
    },
  };
  return writer;
}
