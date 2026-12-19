import { COMMENTS_MODERATION_SCHEMA_VERSION } from '@lwcc/contracts/comments-moderation-v2';
import type { CommentWriteStatus } from '@lwcc/contracts/comments-write-v2';
import { fail } from '@lwcc/edge-core/errors';
import { isIdentifier } from '@lwcc/edge-core/validation';
import { FEED_CURSOR_TTL_MS, validCursorSecret } from './cursor.ts';

export const COMMENT_MODERATION_QUEUE_CURSOR_SCHEMA_VERSION = COMMENTS_MODERATION_SCHEMA_VERSION;
export const COMMENT_MODERATION_QUEUE_CURSOR_DOMAIN = 'comment-moderation-queue' as const;
export const COMMENT_MODERATION_QUEUE_CURSOR_ORDER = 'created_desc_id_desc' as const;
export const COMMENT_MODERATION_QUEUE_CURSOR_TTL_MS = FEED_CURSOR_TTL_MS;

export interface CommentModerationQueuePosition {
  readonly createdAtMs: number;
  readonly commentId: string;
}

// The binding freezes the authorized scope and state filter so a cursor issued
// for one reviewer/scope/state cannot be replayed against another. The domain
// is distinct from the report queue so tokens never cross domains.
export interface CommentModerationQueueCursorBinding {
  readonly actorId: string;
  readonly scopeKey: string;
  readonly state: CommentWriteStatus | null;
  readonly order: typeof COMMENT_MODERATION_QUEUE_CURSOR_ORDER;
  readonly asOfMs: number;
  readonly expiresAtMs: number;
}

export type CommentModerationQueueCursorLookup = Pick<CommentModerationQueueCursorBinding, 'actorId' | 'scopeKey' | 'state' | 'order'>;

export interface CommentModerationQueueCursorRead {
  readonly actorId: string;
  readonly scopeKey: string;
  readonly state: CommentWriteStatus | null;
  readonly order: typeof COMMENT_MODERATION_QUEUE_CURSOR_ORDER;
  readonly asOfMs: number;
  readonly expiresAtMs: number;
  readonly position: CommentModerationQueuePosition;
}

interface Payload {
  schemaVersion: typeof COMMENT_MODERATION_QUEUE_CURSOR_SCHEMA_VERSION;
  domain: typeof COMMENT_MODERATION_QUEUE_CURSOR_DOMAIN;
  bindingDigest: string;
  asOf: number;
  createdAt: number;
  id: string;
  expiry: number;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false });
const PAYLOAD_KEYS = 'asOf,bindingDigest,createdAt,domain,expiry,id,schemaVersion';
const STATES: readonly CommentWriteStatus[] = ['unpublished', 'published', 'hidden', 'deleted'];

function encode(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

function decode(value: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) throw new Error('Invalid base64url');
  const bytes = Uint8Array.from(
    atob(value.replaceAll('-', '+').replaceAll('_', '/') + '='.repeat((4 - value.length % 4) % 4)),
    (char) => char.charCodeAt(0),
  );
  if (encode(bytes) !== value) throw new Error('Noncanonical base64url');
  return bytes;
}

function validLookup(value: CommentModerationQueueCursorLookup): boolean {
  return isIdentifier(value.actorId) && typeof value.scopeKey === 'string' && value.scopeKey.length > 0
    && value.scopeKey.length <= 512 && (value.state === null || STATES.includes(value.state))
    && value.order === COMMENT_MODERATION_QUEUE_CURSOR_ORDER;
}

function validBinding(value: CommentModerationQueueCursorBinding): boolean {
  return validLookup(value) && Number.isSafeInteger(value.asOfMs)
    && value.asOfMs >= 0 && value.asOfMs <= Number.MAX_SAFE_INTEGER - COMMENT_MODERATION_QUEUE_CURSOR_TTL_MS
    && Number.isSafeInteger(value.expiresAtMs)
    && value.expiresAtMs === value.asOfMs + COMMENT_MODERATION_QUEUE_CURSOR_TTL_MS;
}

function validPosition(position: CommentModerationQueuePosition, asOfMs: number): boolean {
  return Number.isSafeInteger(position.createdAtMs) && position.createdAtMs >= 0
    && position.createdAtMs <= asOfMs && isIdentifier(position.commentId);
}

export class CommentModerationQueueCursor {
  private readonly key: Promise<CryptoKey>;
  private readonly now: () => number;

  constructor(secret: string, now: () => number) {
    this.now = now;
    if (!validCursorSecret(secret)) throw new Error('Cursor signing secret is invalid');
    this.key = crypto.subtle.importKey('raw', decode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
  }

  private async bindingDigest(binding: CommentModerationQueueCursorBinding): Promise<string> {
    const value = JSON.stringify([
      COMMENT_MODERATION_QUEUE_CURSOR_SCHEMA_VERSION,
      COMMENT_MODERATION_QUEUE_CURSOR_DOMAIN,
      binding.actorId,
      binding.scopeKey,
      binding.state,
      binding.order,
      binding.asOfMs,
    ]);
    return encode(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(value))));
  }

  async issue(binding: CommentModerationQueueCursorBinding, position: CommentModerationQueuePosition): Promise<string> {
    if (!validBinding(binding) || binding.asOfMs > this.now()
        || binding.expiresAtMs <= this.now() || !validPosition(position, binding.asOfMs)) {
      fail('validation_failed');
    }
    const payload: Payload = {
      schemaVersion: COMMENT_MODERATION_QUEUE_CURSOR_SCHEMA_VERSION,
      domain: COMMENT_MODERATION_QUEUE_CURSOR_DOMAIN,
      bindingDigest: await this.bindingDigest(binding),
      asOf: binding.asOfMs,
      createdAt: position.createdAtMs,
      id: position.commentId,
      expiry: binding.expiresAtMs,
    };
    const body = encoder.encode(JSON.stringify(payload));
    const signature = new Uint8Array(await crypto.subtle.sign('HMAC', await this.key, body));
    const bytes = new Uint8Array(body.byteLength + signature.byteLength);
    bytes.set(body);
    bytes.set(signature, body.byteLength);
    const token = encode(bytes);
    if (token.length > 512) fail('service_unavailable');
    return token;
  }

  async read(token: string, expected: CommentModerationQueueCursorLookup): Promise<CommentModerationQueueCursorRead> {
    try {
      if (typeof token !== 'string' || token.length === 0 || token.length > 512 || !validLookup(expected)) {
        fail('validation_failed');
      }
      const bytes = decode(token);
      if (bytes.byteLength <= 32) fail('validation_failed');
      const body = bytes.slice(0, -32);
      if (!await crypto.subtle.verify('HMAC', await this.key, bytes.slice(-32), body)) fail('validation_failed');
      const payload = JSON.parse(decoder.decode(body)) as Payload;
      if (Object.keys(payload).sort().join(',') !== PAYLOAD_KEYS
          || payload.schemaVersion !== COMMENT_MODERATION_QUEUE_CURSOR_SCHEMA_VERSION
          || payload.domain !== COMMENT_MODERATION_QUEUE_CURSOR_DOMAIN) {
        fail('validation_failed');
      }
      const binding: CommentModerationQueueCursorBinding = {
        actorId: expected.actorId,
        scopeKey: expected.scopeKey,
        state: expected.state,
        order: expected.order,
        asOfMs: payload.asOf,
        expiresAtMs: payload.expiry,
      };
      const position: CommentModerationQueuePosition = { createdAtMs: payload.createdAt, commentId: payload.id };
      if (!validBinding(binding) || binding.expiresAtMs <= this.now() || !validPosition(position, binding.asOfMs)) {
        fail('validation_failed');
      }
      if (payload.bindingDigest !== await this.bindingDigest(binding)) fail('validation_failed');
      return { ...binding, position };
    } catch {
      return fail('validation_failed');
    }
  }
}