// HMAC-signed pagination cursors for author and admin appeal queues.
import { APPEAL_CASE_STATES, APPEAL_DECISION_KINDS, APPEALS_SCHEMA_VERSION } from '@lwcc/contracts/appeals-v2';
import type { AppealCaseState, AppealDecisionKind } from '@lwcc/contracts/appeals-v2';
import { fail } from '@lwcc/edge-core/errors';
import { isIdentifier } from '@lwcc/edge-core/validation';
import { FEED_CURSOR_TTL_MS, validCursorSecret } from './cursor.ts';

export const APPEAL_CURSOR_TTL_MS = FEED_CURSOR_TTL_MS;
const OWN_DOMAIN = 'appeal-own' as const;
const ADMIN_DOMAIN = 'appeal-admin' as const;
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false });
const OWN_KEYS = 'asOf,bindingDigest,domain,expiry,id,schemaVersion,updatedAt';
const ADMIN_KEYS = 'asOf,bindingDigest,createdAt,domain,expiry,id,schemaVersion';

function encode(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

function decode(value: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) throw new Error('Invalid base64url');
  const bytes = Uint8Array.from(
    atob(value.replaceAll('-', '+').replaceAll('_', '/') + '='.repeat((4 - value.length % 4) % 4)),
    char => char.charCodeAt(0),
  );
  if (encode(bytes) !== value) throw new Error('Noncanonical base64url');
  return bytes;
}

async function sha256B64(parts: readonly unknown[]): Promise<string> {
  const bytes = await crypto.subtle.digest('SHA-256', encoder.encode(JSON.stringify(parts)));
  return encode(new Uint8Array(bytes));
}

function validTime(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0 && value <= Number.MAX_SAFE_INTEGER - APPEAL_CURSOR_TTL_MS;
}

class SignedAppealCursor {
  private readonly key: Promise<CryptoKey> | null;
  readonly now: () => number;

  constructor(secret: string | undefined, now: () => number) {
    this.now = now;
    this.key = secret !== undefined && validCursorSecret(secret)
      ? crypto.subtle.importKey('raw', decode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify'])
      : null;
  }

  async seal(payload: Record<string, unknown>): Promise<string> {
    if (!this.key) fail('service_unavailable');
    const body = encoder.encode(JSON.stringify(payload));
    const sig = new Uint8Array(await crypto.subtle.sign('HMAC', await this.key, body));
    const combined = new Uint8Array(body.byteLength + sig.byteLength);
    combined.set(body);
    combined.set(sig, body.byteLength);
    const token = encode(combined);
    if (token.length > 512) fail('service_unavailable');
    return token;
  }

  async open(token: string, expectedKeys: string): Promise<Record<string, unknown>> {
    if (!this.key) fail('service_unavailable');
    if (typeof token !== 'string' || token.length === 0 || token.length > 512) fail('validation_failed');
    const bytes = decode(token);
    if (bytes.byteLength <= 32) fail('validation_failed');
    const body = bytes.slice(0, -32);
    if (!await crypto.subtle.verify('HMAC', await this.key, bytes.slice(-32), body)) fail('validation_failed');
    const payload = JSON.parse(decoder.decode(body)) as Record<string, unknown>;
    if (!payload || typeof payload !== 'object' || Object.keys(payload).sort().join(',') !== expectedKeys
        || payload.schemaVersion !== APPEALS_SCHEMA_VERSION) {
      fail('validation_failed');
    }
    return payload;
  }
}

export interface OwnAppealCursorLookup {
  readonly actorId: string;
  readonly state: AppealCaseState | null;
}

export interface OwnAppealCursorRead extends OwnAppealCursorLookup {
  readonly asOfMs: number;
  readonly expiresAtMs: number;
  readonly position: { readonly updatedAtMs: number; readonly appealId: string };
}

export class OwnAppealCursor extends SignedAppealCursor {
  async issue(
    binding: OwnAppealCursorLookup & { readonly asOfMs: number; readonly expiresAtMs: number },
    position: { readonly updatedAtMs: number; readonly appealId: string },
  ): Promise<string> {
    if (!isIdentifier(binding.actorId) || (binding.state !== null && !APPEAL_CASE_STATES.includes(binding.state))
        || !validTime(binding.asOfMs) || binding.asOfMs > this.now()
        || binding.expiresAtMs !== binding.asOfMs + APPEAL_CURSOR_TTL_MS || binding.expiresAtMs <= this.now()
        || !Number.isSafeInteger(position.updatedAtMs) || position.updatedAtMs < 0
        || position.updatedAtMs > binding.asOfMs || !isIdentifier(position.appealId)) {
      fail('validation_failed');
    }
    const bindingDigest = await sha256B64([
      APPEALS_SCHEMA_VERSION, OWN_DOMAIN, binding.actorId, binding.state, binding.asOfMs,
    ]);
    return this.seal({
      schemaVersion: APPEALS_SCHEMA_VERSION,
      domain: OWN_DOMAIN,
      bindingDigest,
      asOf: binding.asOfMs,
      updatedAt: position.updatedAtMs,
      id: position.appealId,
      expiry: binding.expiresAtMs,
    });
  }

  async read(token: string, expected: OwnAppealCursorLookup): Promise<OwnAppealCursorRead> {
    try {
      if (!isIdentifier(expected.actorId) || (expected.state !== null && !APPEAL_CASE_STATES.includes(expected.state))) {
        fail('validation_failed');
      }
      const payload = await this.open(token, OWN_KEYS);
      if (payload.domain !== OWN_DOMAIN) fail('validation_failed');
      const asOfMs = payload.asOf as number;
      const expiresAtMs = payload.expiry as number;
      const updatedAtMs = payload.updatedAt as number;
      const appealId = payload.id as string;
      if (!validTime(asOfMs) || expiresAtMs !== asOfMs + APPEAL_CURSOR_TTL_MS || expiresAtMs <= this.now()
          || !Number.isSafeInteger(updatedAtMs) || updatedAtMs < 0 || updatedAtMs > asOfMs || !isIdentifier(appealId)) {
        fail('validation_failed');
      }
      const digest = await sha256B64([
        APPEALS_SCHEMA_VERSION, OWN_DOMAIN, expected.actorId, expected.state, asOfMs,
      ]);
      if (payload.bindingDigest !== digest) fail('validation_failed');
      return { ...expected, asOfMs, expiresAtMs, position: { updatedAtMs, appealId } };
    } catch {
      return fail('validation_failed');
    }
  }
}

export interface AdminAppealCursorLookup {
  readonly actorId: string;
  readonly scopeKey: string;
  readonly state: AppealCaseState | null;
  readonly decisionKind: AppealDecisionKind | null;
  readonly targetKind: 'post' | 'comment' | null;
}

export interface AdminAppealCursorRead extends AdminAppealCursorLookup {
  readonly asOfMs: number;
  readonly expiresAtMs: number;
  readonly position: { readonly createdAtMs: number; readonly appealId: string };
}

export class AdminAppealCursor extends SignedAppealCursor {
  private validLookup(value: AdminAppealCursorLookup): boolean {
    return isIdentifier(value.actorId)
      && typeof value.scopeKey === 'string' && value.scopeKey.length > 0 && value.scopeKey.length <= 512
      && (value.state === null || APPEAL_CASE_STATES.includes(value.state))
      && (value.decisionKind === null || APPEAL_DECISION_KINDS.includes(value.decisionKind))
      && (value.targetKind === null || value.targetKind === 'post' || value.targetKind === 'comment');
  }

  async issue(
    binding: AdminAppealCursorLookup & { readonly asOfMs: number; readonly expiresAtMs: number },
    position: { readonly createdAtMs: number; readonly appealId: string },
  ): Promise<string> {
    if (!this.validLookup(binding) || !validTime(binding.asOfMs) || binding.asOfMs > this.now()
        || binding.expiresAtMs !== binding.asOfMs + APPEAL_CURSOR_TTL_MS || binding.expiresAtMs <= this.now()
        || !Number.isSafeInteger(position.createdAtMs) || position.createdAtMs < 0
        || position.createdAtMs > binding.asOfMs || !isIdentifier(position.appealId)) {
      fail('validation_failed');
    }
    const bindingDigest = await sha256B64([
      APPEALS_SCHEMA_VERSION, ADMIN_DOMAIN, binding.actorId, binding.scopeKey,
      binding.state, binding.decisionKind, binding.targetKind, binding.asOfMs,
    ]);
    return this.seal({
      schemaVersion: APPEALS_SCHEMA_VERSION,
      domain: ADMIN_DOMAIN,
      bindingDigest,
      asOf: binding.asOfMs,
      createdAt: position.createdAtMs,
      id: position.appealId,
      expiry: binding.expiresAtMs,
    });
  }

  async read(token: string, expected: AdminAppealCursorLookup): Promise<AdminAppealCursorRead> {
    try {
      if (!this.validLookup(expected)) fail('validation_failed');
      const payload = await this.open(token, ADMIN_KEYS);
      if (payload.domain !== ADMIN_DOMAIN) fail('validation_failed');
      const asOfMs = payload.asOf as number;
      const expiresAtMs = payload.expiry as number;
      const createdAtMs = payload.createdAt as number;
      const appealId = payload.id as string;
      if (!validTime(asOfMs) || expiresAtMs !== asOfMs + APPEAL_CURSOR_TTL_MS || expiresAtMs <= this.now()
          || !Number.isSafeInteger(createdAtMs) || createdAtMs < 0 || createdAtMs > asOfMs || !isIdentifier(appealId)) {
        fail('validation_failed');
      }
      const digest = await sha256B64([
        APPEALS_SCHEMA_VERSION, ADMIN_DOMAIN, expected.actorId, expected.scopeKey,
        expected.state, expected.decisionKind, expected.targetKind, asOfMs,
      ]);
      if (payload.bindingDigest !== digest) fail('validation_failed');
      return { ...expected, asOfMs, expiresAtMs, position: { createdAtMs, appealId } };
    } catch {
      return fail('validation_failed');
    }
  }
}
