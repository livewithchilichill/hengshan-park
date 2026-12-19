import { COMMENTS_WRITE_SCHEMA_VERSION } from '@lwcc/contracts/comments-write-v2';
import { fail } from '@lwcc/edge-core/errors';
import { isIdentifier } from '@lwcc/edge-core/validation';
import { FEED_CURSOR_TTL_MS, validCursorSecret } from './cursor.ts';

export const OWN_COMMENT_CURSOR_SCHEMA_VERSION = COMMENTS_WRITE_SCHEMA_VERSION;
export const OWN_COMMENT_CURSOR_DOMAIN = 'own-comment-read' as const;
export const OWN_COMMENT_CURSOR_ORDER = 'own_created_desc_id_desc' as const;
export const OWN_COMMENT_CURSOR_TTL_MS = FEED_CURSOR_TTL_MS;

export interface OwnCommentPosition {
  readonly createdAtMs: number;
  readonly id: string;
}

export interface OwnCommentCursorBinding {
  readonly actorId: string;
  readonly postId: string;
  readonly order: typeof OWN_COMMENT_CURSOR_ORDER;
  readonly asOfMs: number;
  readonly expiresAtMs: number;
}

export type OwnCommentCursorLookup = Pick<OwnCommentCursorBinding, 'actorId' | 'postId' | 'order'>;

export interface OwnCommentCursorRead {
  readonly actorId: string;
  readonly postId: string;
  readonly order: typeof OWN_COMMENT_CURSOR_ORDER;
  readonly asOfMs: number;
  readonly expiresAtMs: number;
  readonly position: OwnCommentPosition;
}

interface Payload {
  schemaVersion: typeof OWN_COMMENT_CURSOR_SCHEMA_VERSION;
  domain: typeof OWN_COMMENT_CURSOR_DOMAIN;
  bindingDigest: string;
  asOf: number;
  createdAt: number;
  id: string;
  expiry: number;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false });
const PAYLOAD_KEYS = 'asOf,bindingDigest,createdAt,domain,expiry,id,schemaVersion';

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

function validLookup(value: OwnCommentCursorLookup): boolean {
  return isIdentifier(value.actorId) && isIdentifier(value.postId)
    && value.order === OWN_COMMENT_CURSOR_ORDER;
}

function validBinding(value: OwnCommentCursorBinding): boolean {
  return validLookup(value) && Number.isSafeInteger(value.asOfMs)
    && value.asOfMs >= 0 && value.asOfMs <= Number.MAX_SAFE_INTEGER - OWN_COMMENT_CURSOR_TTL_MS
    && Number.isSafeInteger(value.expiresAtMs)
    && value.expiresAtMs === value.asOfMs + OWN_COMMENT_CURSOR_TTL_MS;
}

function validPosition(position: OwnCommentPosition, asOfMs: number): boolean {
  return Number.isSafeInteger(position.createdAtMs) && position.createdAtMs >= 0
    && position.createdAtMs <= asOfMs
    && isIdentifier(position.id);
}

export class OwnCommentCursor {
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

  private async bindingDigest(binding: OwnCommentCursorBinding): Promise<string> {
    const value = JSON.stringify([
      OWN_COMMENT_CURSOR_SCHEMA_VERSION,
      OWN_COMMENT_CURSOR_DOMAIN,
      binding.actorId,
      binding.postId,
      binding.order,
      binding.asOfMs,
    ]);
    return encode(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(value))));
  }

  async issue(binding: OwnCommentCursorBinding, position: OwnCommentPosition): Promise<string> {
    if (!validBinding(binding) || binding.asOfMs > this.now()
        || binding.expiresAtMs <= this.now() || !validPosition(position, binding.asOfMs)) {
      fail('validation_failed');
    }
    const payload: Payload = {
      schemaVersion: OWN_COMMENT_CURSOR_SCHEMA_VERSION,
      domain: OWN_COMMENT_CURSOR_DOMAIN,
      bindingDigest: await this.bindingDigest(binding),
      asOf: binding.asOfMs,
      createdAt: position.createdAtMs,
      id: position.id,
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

  async read(token: string, expected: OwnCommentCursorLookup): Promise<OwnCommentCursorRead> {
    try {
      if (typeof token !== 'string' || token.length === 0 || token.length > 512
          || !validLookup(expected)) {
        fail('validation_failed');
      }
      const bytes = decode(token);
      if (bytes.byteLength <= 32) fail('validation_failed');
      const body = bytes.slice(0, -32);
      if (!await crypto.subtle.verify('HMAC', await this.key, bytes.slice(-32), body)) {
        fail('validation_failed');
      }

      const payload = JSON.parse(decoder.decode(body)) as Payload;
      if (Object.keys(payload).sort().join(',') !== PAYLOAD_KEYS
          || payload.schemaVersion !== OWN_COMMENT_CURSOR_SCHEMA_VERSION
          || payload.domain !== OWN_COMMENT_CURSOR_DOMAIN) {
        fail('validation_failed');
      }
      const binding: OwnCommentCursorBinding = {
        actorId: expected.actorId,
        postId: expected.postId,
        order: expected.order,
        asOfMs: payload.asOf,
        expiresAtMs: payload.expiry,
      };
      const position: OwnCommentPosition = {
        createdAtMs: payload.createdAt,
        id: payload.id,
      };
      if (!validBinding(binding) || binding.expiresAtMs <= this.now()
          || !validPosition(position, binding.asOfMs)) {
        fail('validation_failed');
      }
      const expectedDigest = await this.bindingDigest(binding);
      if (payload.bindingDigest !== expectedDigest) fail('validation_failed');
      return { ...binding, position };
    } catch {
      return fail('validation_failed');
    }
  }
}
