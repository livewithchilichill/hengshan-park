import { fail } from '@lwcc/edge-core/errors';
import { isIdentifier } from '@lwcc/edge-core/validation';
import { FEED_CURSOR_TTL_MS, validCursorSecret } from './cursor.ts';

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

interface Payload { v: number; u: string; s: number; e: number; t: number; i: string }
export interface OwnPostPosition { snapshotAtMs: number; expiresAtMs: number; updatedAtMs: number; id: string }

export class OwnPostCursor {
  private readonly key: Promise<CryptoKey>;
  private readonly now: () => number;
  private readonly version: number;
  constructor(secret: string, now: () => number, version = 1) {
    this.now = now;
    this.version = version;
    if (!validCursorSecret(secret)) throw new Error('Cursor signing secret is invalid');
    const secretBytes = decode(secret);
    this.key = crypto.subtle.importKey('raw', secretBytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
  }

  async issue(userId: string, position: OwnPostPosition): Promise<string> {
    const payload: Payload = { v: this.version, u: userId, s: position.snapshotAtMs, e: position.expiresAtMs, t: position.updatedAtMs, i: position.id };
    const body = encoder.encode(JSON.stringify(payload));
    const signature = new Uint8Array(await crypto.subtle.sign('HMAC', await this.key, body));
    const bytes = new Uint8Array(body.byteLength + signature.byteLength);
    bytes.set(body); bytes.set(signature, body.byteLength);
    const token = encode(bytes);
    if (token.length > 512) fail('service_unavailable');
    return token;
  }

  async read(token: string, userId: string): Promise<OwnPostPosition> {
    try {
      if (token.length > 512) fail('validation_failed');
      const bytes = decode(token);
      if (bytes.byteLength <= 32) fail('validation_failed');
      const body = bytes.slice(0, -32);
      if (!await crypto.subtle.verify('HMAC', await this.key, bytes.slice(-32), body)) fail('validation_failed');
      const payload = JSON.parse(decoder.decode(body)) as Payload;
      const now = this.now();
      if (Object.keys(payload).sort().join(',') !== 'e,i,s,t,u,v' || payload.v !== this.version || payload.u !== userId
          || !isIdentifier(payload.i) || !Number.isSafeInteger(payload.s) || payload.s < 0 || payload.s > now
          || !Number.isSafeInteger(payload.e) || payload.e !== payload.s + FEED_CURSOR_TTL_MS || payload.e <= now
          || !Number.isSafeInteger(payload.t) || payload.t < 0 || payload.t > payload.s) fail('validation_failed');
      return { snapshotAtMs: payload.s, expiresAtMs: payload.e, updatedAtMs: payload.t, id: payload.i };
    } catch { return fail('validation_failed'); }
  }
}
