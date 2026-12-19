import { REPORTS_SCHEMA_VERSION } from '@lwcc/contracts/reports-v2';
import type { ReportCaseState } from '@lwcc/contracts/reports-v2';
import { fail } from '@lwcc/edge-core/errors';
import { isIdentifier } from '@lwcc/edge-core/validation';
import { FEED_CURSOR_TTL_MS, validCursorSecret } from './cursor.ts';

export const REPORT_QUEUE_CURSOR_SCHEMA_VERSION = REPORTS_SCHEMA_VERSION;
export const REPORT_QUEUE_CURSOR_DOMAIN = 'report-queue' as const;
export const REPORT_QUEUE_CURSOR_ORDER = 'created_desc_id_desc' as const;
export const REPORT_QUEUE_CURSOR_TTL_MS = FEED_CURSOR_TTL_MS;

export interface ReportQueuePosition {
  readonly createdAtMs: number;
  readonly reportId: string;
}

// The binding freezes the authorized scope and state filter so a cursor issued
// for one reviewer/scope/state cannot be replayed against another.
export interface ReportQueueCursorBinding {
  readonly actorId: string;
  readonly scopeKey: string;
  readonly state: ReportCaseState | null;
  readonly order: typeof REPORT_QUEUE_CURSOR_ORDER;
  readonly asOfMs: number;
  readonly expiresAtMs: number;
}

export type ReportQueueCursorLookup = Pick<ReportQueueCursorBinding, 'actorId' | 'scopeKey' | 'state' | 'order'>;

export interface ReportQueueCursorRead {
  readonly actorId: string;
  readonly scopeKey: string;
  readonly state: ReportCaseState | null;
  readonly order: typeof REPORT_QUEUE_CURSOR_ORDER;
  readonly asOfMs: number;
  readonly expiresAtMs: number;
  readonly position: ReportQueuePosition;
}

interface Payload {
  schemaVersion: typeof REPORT_QUEUE_CURSOR_SCHEMA_VERSION;
  domain: typeof REPORT_QUEUE_CURSOR_DOMAIN;
  bindingDigest: string;
  asOf: number;
  createdAt: number;
  id: string;
  expiry: number;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false });
const PAYLOAD_KEYS = 'asOf,bindingDigest,createdAt,domain,expiry,id,schemaVersion';
const STATES: readonly ReportCaseState[] = ['received', 'triaging', 'resolved', 'dismissed'];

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

function validLookup(value: ReportQueueCursorLookup): boolean {
  return isIdentifier(value.actorId) && typeof value.scopeKey === 'string' && value.scopeKey.length > 0
    && value.scopeKey.length <= 512 && (value.state === null || STATES.includes(value.state))
    && value.order === REPORT_QUEUE_CURSOR_ORDER;
}

function validBinding(value: ReportQueueCursorBinding): boolean {
  return validLookup(value) && Number.isSafeInteger(value.asOfMs)
    && value.asOfMs >= 0 && value.asOfMs <= Number.MAX_SAFE_INTEGER - REPORT_QUEUE_CURSOR_TTL_MS
    && Number.isSafeInteger(value.expiresAtMs)
    && value.expiresAtMs === value.asOfMs + REPORT_QUEUE_CURSOR_TTL_MS;
}

function validPosition(position: ReportQueuePosition, asOfMs: number): boolean {
  return Number.isSafeInteger(position.createdAtMs) && position.createdAtMs >= 0
    && position.createdAtMs <= asOfMs && isIdentifier(position.reportId);
}

export class ReportQueueCursor {
  private readonly key: Promise<CryptoKey>;
  private readonly now: () => number;

  constructor(secret: string, now: () => number) {
    this.now = now;
    if (!validCursorSecret(secret)) throw new Error('Cursor signing secret is invalid');
    this.key = crypto.subtle.importKey('raw', decode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
  }

  private async bindingDigest(binding: ReportQueueCursorBinding): Promise<string> {
    const value = JSON.stringify([
      REPORT_QUEUE_CURSOR_SCHEMA_VERSION,
      REPORT_QUEUE_CURSOR_DOMAIN,
      binding.actorId,
      binding.scopeKey,
      binding.state,
      binding.order,
      binding.asOfMs,
    ]);
    return encode(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(value))));
  }

  async issue(binding: ReportQueueCursorBinding, position: ReportQueuePosition): Promise<string> {
    if (!validBinding(binding) || binding.asOfMs > this.now()
        || binding.expiresAtMs <= this.now() || !validPosition(position, binding.asOfMs)) {
      fail('validation_failed');
    }
    const payload: Payload = {
      schemaVersion: REPORT_QUEUE_CURSOR_SCHEMA_VERSION,
      domain: REPORT_QUEUE_CURSOR_DOMAIN,
      bindingDigest: await this.bindingDigest(binding),
      asOf: binding.asOfMs,
      createdAt: position.createdAtMs,
      id: position.reportId,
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

  async read(token: string, expected: ReportQueueCursorLookup): Promise<ReportQueueCursorRead> {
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
          || payload.schemaVersion !== REPORT_QUEUE_CURSOR_SCHEMA_VERSION
          || payload.domain !== REPORT_QUEUE_CURSOR_DOMAIN) {
        fail('validation_failed');
      }
      const binding: ReportQueueCursorBinding = {
        actorId: expected.actorId,
        scopeKey: expected.scopeKey,
        state: expected.state,
        order: expected.order,
        asOfMs: payload.asOf,
        expiresAtMs: payload.expiry,
      };
      const position: ReportQueuePosition = { createdAtMs: payload.createdAt, reportId: payload.id };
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