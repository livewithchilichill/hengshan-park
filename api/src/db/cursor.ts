import type { FeedQuery } from '@lwcc/contracts';
import { fail } from '@lwcc/edge-core/errors';
import { isIdentifier } from '@lwcc/edge-core/validation';

export const FEED_CURSOR_TTL_MS = 15 * 60 * 1000;
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false });

function encode(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

function decode(value: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) throw new Error('Invalid base64url');
  const bytes = Uint8Array.from(atob(value.replaceAll('-', '+').replaceAll('_', '/') + '='.repeat((4 - value.length % 4) % 4)), (char) => char.charCodeAt(0));
  if (encode(bytes) !== value) throw new Error('Noncanonical base64url');
  return bytes;
}

export function validCursorSecret(secret: string | undefined): secret is string {
  if (!secret || secret.length > 171) return false;
  try { const size = decode(secret).byteLength; return size >= 32 && size <= 128; }
  catch { return false; }
}

interface Payload { v: 1; k: string; s: number; e: number; p: number; i: string }
export interface FeedPosition { snapshotAtMs: number; expiresAtMs: number; publishedAtMs: number; id: string }

// The outer token is a single base64url string to retain the v1 <=512-character contract.
export class FeedCursor {
  private readonly key: Promise<CryptoKey>;
  private readonly now: () => number;
  constructor(secret: string, now: () => number) {
    this.now = now;
    if (!validCursorSecret(secret)) throw new Error('Cursor signing secret is invalid');
    this.key = crypto.subtle.importKey('raw', decode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
  }

  private async binding(query: FeedQuery): Promise<string> {
    const scope = query.scope.kind === 'all' ? ['all'] : query.scope.kind === 'city'
      ? ['city', query.scope.cityId] : ['performance', query.scope.performanceId];
    const value = JSON.stringify(['lwcc.community.v1', 'publishedAt_desc_id_desc', scope, query.q]);
    return encode(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(value))));
  }

  async issue(query: FeedQuery, position: FeedPosition): Promise<string> {
    const payload: Payload = { v: 1, k: await this.binding(query), s: position.snapshotAtMs, e: position.expiresAtMs, p: position.publishedAtMs, i: position.id };
    const bytes = encoder.encode(JSON.stringify(payload));
    const signature = new Uint8Array(await crypto.subtle.sign('HMAC', await this.key, bytes));
    const result = new Uint8Array(bytes.byteLength + signature.byteLength);
    result.set(bytes); result.set(signature, bytes.byteLength);
    const token = encode(result);
    if (token.length > 512) fail('service_unavailable');
    return token;
  }

  async read(token: string, query: FeedQuery): Promise<FeedPosition> {
    try {
      if (token.length > 512) fail('validation_failed');
      const bytes = decode(token);
      if (bytes.byteLength <= 32) fail('validation_failed');
      const body = bytes.slice(0, -32);
      if (!await crypto.subtle.verify('HMAC', await this.key, bytes.slice(-32), body)) fail('validation_failed');
      const payload = JSON.parse(decoder.decode(body)) as Payload;
      const now = this.now();
      if (Object.keys(payload).sort().join(',') !== 'e,i,k,p,s,v' || payload.v !== 1
          || payload.k !== await this.binding(query) || !isIdentifier(payload.i)
          || !Number.isSafeInteger(payload.s) || payload.s < 0 || payload.s > now
          || !Number.isSafeInteger(payload.e) || payload.e !== payload.s + FEED_CURSOR_TTL_MS || payload.e <= now
          || !Number.isSafeInteger(payload.p) || payload.p < 0 || payload.p > payload.s) fail('validation_failed');
      return { snapshotAtMs: payload.s, expiresAtMs: payload.e, publishedAtMs: payload.p, id: payload.i };
    } catch { return fail('validation_failed'); }
  }
}
