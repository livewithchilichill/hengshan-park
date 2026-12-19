import { COMMENTS_SCHEMA_VERSION } from '@lwcc/contracts/comments-v2';
import { COMMUNITY_IDENTIFIER_PATTERN } from '@lwcc/contracts/v2';
import { fail } from '@lwcc/edge-core/errors';
import { FEED_CURSOR_TTL_MS, validCursorSecret } from './cursor.ts';

export const COMMENT_CURSOR_TTL_MS = FEED_CURSOR_TTL_MS;
export const COMMENT_CURSOR_ORDERS = Object.freeze({
  roots: 'createdAt_desc_id_desc',
  replies: 'createdAt_asc_id_asc',
} as const);

export type CommentCursorLane = keyof typeof COMMENT_CURSOR_ORDERS;
export type CommentCursorOrder = (typeof COMMENT_CURSOR_ORDERS)[CommentCursorLane];

export interface CommentRootCursorBinding {
  readonly lane: 'roots';
  readonly postId: string;
  readonly rootId: null;
  readonly order: typeof COMMENT_CURSOR_ORDERS.roots;
  readonly asOfMs: number;
}

export interface CommentReplyCursorBinding {
  readonly lane: 'replies';
  readonly postId: string;
  readonly rootId: string;
  readonly order: typeof COMMENT_CURSOR_ORDERS.replies;
  readonly asOfMs: number;
}

export type CommentCursorBinding = CommentRootCursorBinding | CommentReplyCursorBinding;

export interface CommentReplyCursorLookup {
  readonly lane: 'replies';
  readonly postId?: string | null;
  readonly rootId: string;
  readonly order: typeof COMMENT_CURSOR_ORDERS.replies;
}

export interface CommentRootCursorLookup {
  readonly lane: 'roots';
  readonly postId: string;
  readonly rootId: null;
  readonly order: typeof COMMENT_CURSOR_ORDERS.roots;
}

export type CommentCursorLookup = CommentRootCursorLookup | CommentReplyCursorLookup;

export interface CommentCursorPosition {
  readonly asOfMs: number;
  readonly expiresAtMs: number;
  readonly createdAtMs: number;
  readonly id: string;
}

export interface CommentCursorRead extends CommentCursorPosition {
  readonly bindingDigest: string;
}

interface Payload {
  v: 1;
  d: 'comment-read';
  b: string;
  u: string;
  a: number;
  e: number;
  c: number;
  i: string;
}

type BindingStage = 'full' | 'partial';

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false });
const PAYLOAD_KEYS = 'a,b,c,d,e,i,u,v';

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

function identifier(value: unknown): value is string {
  return typeof value === 'string' && COMMUNITY_IDENTIFIER_PATTERN.exec(value)?.[0] === value;
}

function validBinding(binding: CommentCursorBinding): boolean {
  if (!identifier(binding.postId) || !Number.isSafeInteger(binding.asOfMs) || binding.asOfMs < 0) return false;
  if (binding.lane === 'roots') {
    return binding.rootId === null && binding.order === COMMENT_CURSOR_ORDERS.roots;
  }
  return binding.lane === 'replies' && identifier(binding.rootId)
    && binding.order === COMMENT_CURSOR_ORDERS.replies;
}

function validLookup(binding: CommentCursorLookup): boolean {
  if (binding.lane === 'roots') {
    return identifier(binding.postId) && binding.rootId === null
      && binding.order === COMMENT_CURSOR_ORDERS.roots;
  }
  return binding.lane === 'replies' && identifier(binding.rootId)
    && binding.order === COMMENT_CURSOR_ORDERS.replies
    && (binding.postId === undefined || binding.postId === null || identifier(binding.postId));
}

function validPosition(position: CommentCursorPosition, now: number): boolean {
  return Number.isSafeInteger(position.asOfMs) && position.asOfMs >= 0 && position.asOfMs <= now
    && Number.isSafeInteger(position.expiresAtMs)
    && position.asOfMs <= Number.MAX_SAFE_INTEGER - COMMENT_CURSOR_TTL_MS
    && position.expiresAtMs === position.asOfMs + COMMENT_CURSOR_TTL_MS && position.expiresAtMs > now
    && Number.isSafeInteger(position.createdAtMs) && position.createdAtMs >= 0
    && position.createdAtMs <= position.asOfMs && identifier(position.id);
}

export class CommentCursor {
  private readonly key: Promise<CryptoKey>;
  private readonly now: () => number;

  constructor(secret: string, now: () => number) {
    this.now = now;
    if (!validCursorSecret(secret)) throw new Error('Cursor signing secret is invalid');
    this.key = crypto.subtle.importKey(
      'raw',
      decode(secret),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign', 'verify'],
    );
  }

  private async bindingDigest(
    stage: BindingStage,
    lane: CommentCursorLane,
    postId: string | null,
    rootId: string | null,
    order: CommentCursorOrder,
    position: CommentCursorPosition,
  ): Promise<string> {
    const value = JSON.stringify([
      COMMENTS_SCHEMA_VERSION,
      stage,
      lane,
      postId,
      rootId,
      order,
      position.asOfMs,
      position.createdAtMs,
      position.id,
      position.expiresAtMs,
    ]);
    return encode(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(value))));
  }

  async issue(binding: CommentCursorBinding, position: CommentCursorPosition): Promise<string> {
    if (!validBinding(binding) || !validPosition(position, this.now())) fail('validation_failed');
    const digest = await this.bindingDigest(
      'full',
      binding.lane,
      binding.postId,
      binding.rootId,
      binding.order,
      position,
    );
    const partialDigest = await this.bindingDigest(
      'partial',
      binding.lane,
      null,
      binding.rootId,
      binding.order,
      position,
    );
    const payload: Payload = {
      v: 1,
      d: 'comment-read',
      b: digest,
      u: partialDigest,
      a: position.asOfMs,
      e: position.expiresAtMs,
      c: position.createdAtMs,
      i: position.id,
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

  async read(token: string, binding: CommentCursorLookup): Promise<CommentCursorRead> {
    try {
      if (token.length > 512) fail('validation_failed');
      const bytes = decode(token);
      if (bytes.byteLength <= 32) fail('validation_failed');
      const body = bytes.slice(0, -32);
      if (!await crypto.subtle.verify('HMAC', await this.key, bytes.slice(-32), body)) fail('validation_failed');

      const payload = JSON.parse(decoder.decode(body)) as Payload;
      if (Object.keys(payload).sort().join(',') !== PAYLOAD_KEYS || payload.v !== 1
          || payload.d !== 'comment-read' || !validLookup(binding)) fail('validation_failed');

      const position: CommentCursorPosition = {
        asOfMs: payload.a,
        expiresAtMs: payload.e,
        createdAtMs: payload.c,
        id: payload.i,
      };
      if (!validPosition(position, this.now())) fail('validation_failed');

      const partialDigest = await this.bindingDigest(
        'partial',
        binding.lane,
        null,
        binding.rootId,
        binding.order,
        position,
      );
      if (payload.u !== partialDigest) fail('validation_failed');

      if (binding.lane === 'roots' || binding.postId !== undefined && binding.postId !== null) {
        const postId = binding.lane === 'roots' ? binding.postId : binding.postId;
        if (postId === undefined || postId === null) fail('validation_failed');
        const fullDigest = await this.bindingDigest(
          'full',
          binding.lane,
          postId,
          binding.rootId,
          binding.order,
          position,
        );
        if (payload.b !== fullDigest) fail('validation_failed');
      }

      if (typeof payload.b !== 'string' || decode(payload.b).byteLength !== 32
          || typeof payload.u !== 'string' || decode(payload.u).byteLength !== 32) fail('validation_failed');
      return { ...position, bindingDigest: payload.b };
    } catch {
      return fail('validation_failed');
    }
  }

  async verifyBinding(read: CommentCursorRead, binding: CommentCursorBinding): Promise<void> {
    try {
      if (!validBinding(binding) || binding.asOfMs !== read.asOfMs || !validPosition(read, this.now())) {
        fail('validation_failed');
      }
      const fullDigest = await this.bindingDigest(
        'full',
        binding.lane,
        binding.postId,
        binding.rootId,
        binding.order,
        read,
      );
      if (read.bindingDigest !== fullDigest) fail('validation_failed');
    } catch {
      fail('validation_failed');
    }
  }
}
