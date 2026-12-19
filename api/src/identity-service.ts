// IDENTITY_SERVICE client adapter consumed by the hengshan-park Worker.
//
// The client speaks only the versioned signed internal-service contract from
// @lwcc/identity-protocol. It implements the standard IAMAdapter,
// SubjectSnapshotResolver and StepUpRepository ports so the existing site
// middleware consumes live session/authorization facts, CSRF decisions and
// signed Step-Up material without importing project-60 source.
import { parseTrustedStepUpProof } from '@lwcc/contracts/v2';
import type { TrustedStepUpProof } from '@lwcc/contracts/v2';
import { ApiFailure, fail } from '@lwcc/edge-core/errors';
import {
  HENGSHAN_PARK_SITE_KEY,
} from '@lwcc/identity-protocol/site-key';
import { verifySubjectSnapshot } from '@lwcc/identity-protocol/subject-snapshot';
import type { SignedSubjectSnapshot, SubjectSnapshotClaims, SubjectSnapshotResolver } from '@lwcc/identity-protocol/subject-snapshot';
import { verifyStepUpAssertion, StepUpAssertionError } from '@lwcc/identity-protocol/step-up-assertion';
import { stepUpResourceId, stepUpSiteKey } from '@lwcc/identity-protocol/step-up-assertion-issuer';
import { parseStepUpBinding } from '@lwcc/identity-protocol/step-up-wire';
import type { StepUpBinding } from '@lwcc/identity-protocol/principal';
import type { SiteAwareStepUpRepository, IAMAdapter, Principal } from '@lwcc/identity-protocol/core-ports';
import type { StepUpExecutionRecord } from '@lwcc/identity-protocol/step-up-execution';
import type { SiteActionPolicy } from '@lwcc/identity-protocol/site-action-policy';
import {
  INTERNAL_IDENTITY_SERVICE_PATHS, INTERNAL_SERVICE_VERSION, INTERNAL_SERVICES,
  InternalServiceError, callInternalService, encodeInternalJson, exactInternalKeys,
  isAllowedIdentityProxyPath, parseInternalErrorEnvelope, parseInternalJson, parseInternalPrincipal,
  pickAllowlistedHeaders,
  IDENTITY_PROXY_REQUEST_HEADERS, IDENTITY_PROXY_RESPONSE_HEADERS,
  type InternalServiceFetcher,
} from '@lwcc/identity-protocol/internal-service';
import { HENGSHAN_PARK_SITE_ACTION_POLICY } from './site-action-policy.ts';

export interface IdentityServiceConnectorOptions {
  /** Service Binding fetcher (`IDENTITY_SERVICE`) or a test double. */
  service?: InternalServiceFetcher;
  /** Internal transport secret shared with the project-60 Worker. */
  secret?: string;
  /** Secret used to verify SignedSubjectSnapshot / StepUp Assertion signatures. */
  snapshotSecret?: Uint8Array;
  now?: () => number;
  timeoutMs?: number;
  siteActionPolicy?: SiteActionPolicy;
}

export interface IdentityServiceConnector {
  readonly available: boolean;
  readonly iam: IAMAdapter;
  readonly identityAuthorization: SubjectSnapshotResolver;
  readonly stepUpRepository: SiteAwareStepUpRepository;
  proxy(request: Request): Promise<Response>;
}

const SNAPSHOT_MAX_LIFETIME_MS = 5 * 60 * 1000;
const IDENTITY_ERROR_CODES = new Set<string>([
  'validation_failed', 'unauthenticated', 'identity_changed', 'forbidden', 'step_up_required',
  'conflict', 'contract_mismatch', 'quota_exceeded', 'service_unavailable', 'not_found',
  'content_safety_blocked', 'content_safety_review_required',
]);

function bindingKey(principal: Pick<Principal, 'userId' | 'sessionPublicId' | 'role' | 'iamRevision'>): string {
  return `${principal.userId}\u0000${principal.sessionPublicId}\u0000${principal.role}\u0000${principal.iamRevision}`;
}

function verifyExecutionRecord(
  value: unknown,
  binding: StepUpBinding,
  proof: TrustedStepUpProof,
): value is StepUpExecutionRecord {
  if (!exactInternalKeys(value, [
    'reference', 'actorId', 'sessionPublicId', 'actorRole', 'iamRevision', 'authzRevision',
    'idempotencyKey', 'commandDigest', 'manifestJson', 'verifiedAtMs', 'proofExpiresAtMs',
    'bindingExpiresAtMs', 'action', 'resourceId', 'batchOrdinal',
  ]) && !exactInternalKeys(value, [
    'reference', 'actorId', 'sessionPublicId', 'actorRole', 'iamRevision', 'authzRevision',
    'idempotencyKey', 'commandDigest', 'manifestJson', 'verifiedAtMs', 'proofExpiresAtMs',
    'bindingExpiresAtMs', 'action', 'resourceId',
  ])) return false;
  if (value.batchOrdinal !== undefined
    && (!Number.isSafeInteger(value.batchOrdinal) || (value.batchOrdinal as number) < 0)) return false;
  const expectedResourceId = proof.resource.kind === 'system' ? 'system' : proof.resource.id;
  return value.reference === binding.reference
    && value.actorId === binding.userId && value.actorId === proof.userId
    && value.sessionPublicId === binding.sessionPublicId && value.sessionPublicId === proof.sessionPublicId
    && value.actorRole === binding.role && value.actorRole === proof.role
    && value.iamRevision === binding.iamRevision && value.iamRevision === proof.iamRevision
    && value.authzRevision === binding.authzRevision && value.authzRevision === proof.authzRevision
    && value.idempotencyKey === binding.idempotencyKey
    && value.commandDigest === binding.commandDigest && value.commandDigest === proof.commandDigest
    && value.manifestJson === JSON.stringify(binding.intent)
    && value.verifiedAtMs === proof.verifiedAt
    && value.proofExpiresAtMs === proof.expiresAt
    && value.bindingExpiresAtMs === binding.expiresAt
    && value.action === proof.action
    && value.resourceId === expectedResourceId;
}

function mapIdentityFailure(status: number, body: Uint8Array): never {
  let parsed: unknown;
  try { parsed = parseInternalJson(body); } catch { fail('service_unavailable'); }
  const envelope = parseInternalErrorEnvelope(parsed);
  if (envelope && IDENTITY_ERROR_CODES.has(envelope.code) && status >= 400 && status < 500) {
    const code = envelope.code as ApiFailure['code'];
    if (code === 'unauthenticated' && status === 401) fail('unauthenticated');
    if (code === 'forbidden' && status === 403) fail('forbidden');
    if (code === 'step_up_required' && status === 403) fail('step_up_required');
    if (code === 'identity_changed' && status === 401) fail('identity_changed');
    if (code === 'not_found' && status === 404) fail('not_found');
    if (code === 'conflict' && status === 409) fail('conflict');
    if (code === 'validation_failed' && status === 400) fail('validation_failed');
    if (code === 'quota_exceeded' && status === 429) fail('quota_exceeded');
  }
  fail('service_unavailable');
}

export function createIdentityServiceConnector(options: IdentityServiceConnectorOptions): IdentityServiceConnector {
  const now = options.now ?? Date.now;
  const siteActionPolicy = options.siteActionPolicy ?? HENGSHAN_PARK_SITE_ACTION_POLICY;
  const snapshotSecret = options.snapshotSecret;
  const secret = options.secret;
  const service = options.service;
  const transportConfigured = Boolean(service && typeof secret === 'string'
    && new TextEncoder().encode(secret).byteLength >= 32);
  const configured = transportConfigured && snapshotSecret instanceof Uint8Array && snapshotSecret.byteLength >= 32;
  const storedHeaders = new Map<string, Headers>();

  function requireTransport() {
    if (!transportConfigured || !service || !secret) fail('service_unavailable');
    return { service, secret };
  }
  function requireConfigured() {
    if (!configured || !service || !secret || !snapshotSecret) fail('service_unavailable');
    return { service, secret, snapshotSecret };
  }

  async function call(path: string, body: Uint8Array, headers?: HeadersInit) {
    const runtime = requireConfigured();
    const merged = new Headers(headers);
    merged.set('Content-Type', 'application/json');
    try {
      return await callInternalService({
        service: INTERNAL_SERVICES.identity,
        secret: runtime.secret,
        fetcher: runtime.service,
        now,
        timeoutMs: options.timeoutMs,
      }, {
        method: 'POST',
        path,
        headers: merged,
        body,
      });
    } catch (error) {
      if (error instanceof ApiFailure) throw error;
      if (error instanceof InternalServiceError) {
        if (error.code === 'invalid_request' || error.code === 'body_too_large') fail('validation_failed');
        if (error.code === 'not_found') fail('not_found');
        fail('service_unavailable');
      }
      fail('service_unavailable');
    }
  }

  function okJson(result: { status: number; body: Uint8Array }): unknown {
    if (result.status !== 200) mapIdentityFailure(result.status, result.body);
    try { return parseInternalJson(result.body); }
    catch { return fail('service_unavailable'); }
  }

  async function authorizeSession(headers: HeadersInit): Promise<{ principal: Principal; signed: SignedSubjectSnapshot; claims: SubjectSnapshotClaims }> {
    const runtime = requireConfigured();
    const forwarded = pickAllowlistedHeaders(headers, IDENTITY_PROXY_REQUEST_HEADERS);
    const result = await call(
      INTERNAL_IDENTITY_SERVICE_PATHS.sessionAuthorize,
      encodeInternalJson({ contractVersion: INTERNAL_SERVICE_VERSION }),
      forwarded,
    );
    const value = okJson(result);
    if (!exactInternalKeys(value, ['contractVersion', 'principal', 'snapshot'])
      || value.contractVersion !== INTERNAL_SERVICE_VERSION) fail('service_unavailable');
    const principal = parseInternalPrincipal(value.principal);
    if (!principal) fail('service_unavailable');
    if (!exactInternalKeys(value.snapshot, ['claims', 'signature'])) fail('service_unavailable');
    const signed = value.snapshot as unknown as SignedSubjectSnapshot;
    let claims: SubjectSnapshotClaims;
    try {
      claims = await verifySubjectSnapshot(runtime.snapshotSecret, signed, {
        siteKey: HENGSHAN_PARK_SITE_KEY,
        subjectId: principal.userId,
        sessionPublicId: principal.sessionPublicId,
        role: principal.role,
        iamRevision: principal.iamRevision,
        sessionExpiresAt: principal.sessionExpiresAt,
      }, now());
    } catch {
      return fail('service_unavailable');
    }
    if (claims.expiresAt - claims.issuedAt > SNAPSHOT_MAX_LIFETIME_MS) fail('service_unavailable');
    return { principal, signed: { claims, signature: signed.signature }, claims };
  }

  async function resolveStepUp(request: Request, binding: StepUpBinding): Promise<Principal> {
    const runtime = requireConfigured();
    const forwarded = pickAllowlistedHeaders(request.headers, IDENTITY_PROXY_REQUEST_HEADERS);
    forwarded.set('Idempotency-Key', binding.idempotencyKey);
    forwarded.set('X-LWCC-Step-Up-Reference', binding.reference);
    const result = await call(
      INTERNAL_IDENTITY_SERVICE_PATHS.stepUpResolve,
      encodeInternalJson({ contractVersion: INTERNAL_SERVICE_VERSION, intent: binding.intent, key: binding.idempotencyKey }),
      forwarded,
    );
    const value = okJson(result);
    if (!exactInternalKeys(value, ['contractVersion', 'principal', 'proof', 'binding', 'assertion', 'execution'])
      || value.contractVersion !== INTERNAL_SERVICE_VERSION) fail('service_unavailable');
    const principal = parseInternalPrincipal(value.principal);
    const proof = parseTrustedStepUpProof(value.proof);
    const returnedBinding = parseStepUpBinding(value.binding, siteActionPolicy);
    if (!principal || !proof || !returnedBinding) fail('service_unavailable');
    if (returnedBinding.reference !== binding.reference || returnedBinding.idempotencyKey !== binding.idempotencyKey
      || returnedBinding.commandDigest !== binding.commandDigest || returnedBinding.userId !== binding.userId
      || returnedBinding.sessionPublicId !== binding.sessionPublicId || returnedBinding.role !== binding.role
      || returnedBinding.iamRevision !== binding.iamRevision || returnedBinding.authzRevision !== binding.authzRevision) {
      fail('service_unavailable');
    }
    if (proof.userId !== returnedBinding.userId || proof.sessionPublicId !== returnedBinding.sessionPublicId
      || proof.role !== returnedBinding.role || proof.iamRevision !== returnedBinding.iamRevision
      || proof.authzRevision !== returnedBinding.authzRevision || proof.action !== binding.intent.action
      || proof.commandDigest !== returnedBinding.commandDigest
      || stepUpResourceId(proof.resource) !== stepUpResourceId(binding.intent.resource)
      || proof.resource.kind !== binding.intent.resource.kind) fail('service_unavailable');
    if (typeof value.assertion !== 'string' || !verifyExecutionRecord(value.execution, returnedBinding, proof)) {
      fail('service_unavailable');
    }
    try {
      await verifyStepUpAssertion(runtime.snapshotSecret, value.assertion, {
        siteKey: stepUpSiteKey(proof.action),
        action: proof.action,
        resourceId: stepUpResourceId(proof.resource),
        subjectId: proof.userId,
        commandDigest: proof.commandDigest,
        authzRevision: proof.authzRevision,
      }, now());
    } catch (error) {
      if (error instanceof StepUpAssertionError) fail('service_unavailable');
      fail('service_unavailable');
    }
    if (principal.userId !== proof.userId || principal.sessionPublicId !== proof.sessionPublicId
      || principal.role !== proof.role || principal.iamRevision !== proof.iamRevision) fail('service_unavailable');
    return { ...principal, stepUp: proof };
  }

  const iam: IAMAdapter = {
    async authenticate(request: Request): Promise<Principal | null> {
      try {
        const result = await authorizeSession(request.headers);
        if (result.principal.stepUp !== null) fail('service_unavailable');
        storedHeaders.set(bindingKey(result.principal), pickAllowlistedHeaders(request.headers, IDENTITY_PROXY_REQUEST_HEADERS));
        return result.principal;
      } catch (error) {
        if (error instanceof ApiFailure && error.code === 'unauthenticated') return null;
        throw error;
      }
    },
    async verifyCsrf(principal: Principal, token: string): Promise<boolean> {
      const headers = storedHeaders.get(bindingKey(principal));
      if (!headers) return false;
      if (typeof token !== 'string' || token.length === 0 || token.length > 512) return false;
      const result = await call(
        INTERNAL_IDENTITY_SERVICE_PATHS.csrfVerify,
        encodeInternalJson({ contractVersion: INTERNAL_SERVICE_VERSION, csrfToken: token }),
        headers,
      );
      const value = okJson(result);
      if (!exactInternalKeys(value, ['contractVersion', 'valid'])
        || value.contractVersion !== INTERNAL_SERVICE_VERSION || typeof value.valid !== 'boolean') fail('service_unavailable');
      return value.valid;
    },
    resolveStepUp,
  };

  const identityAuthorization: SubjectSnapshotResolver = {
    async resolve(principal: Principal): Promise<SignedSubjectSnapshot> {
      const headers = storedHeaders.get(bindingKey(principal));
      if (!headers) return fail('service_unavailable');
      const live = await authorizeSession(headers);
      if (live.principal.userId !== principal.userId
        || live.principal.sessionPublicId !== principal.sessionPublicId
        || live.principal.role !== principal.role
        || live.principal.iamRevision !== principal.iamRevision
        || live.principal.sessionExpiresAt !== principal.sessionExpiresAt
        || live.principal.permissions.join(',') !== principal.permissions.join(',')) {
        fail('identity_changed');
      }
      return live.signed;
    },
  };

  async function readBinding(locator: { reference: string } | { key: string }, userId: string): Promise<StepUpBinding | null> {
    const body = 'reference' in locator
      ? { contractVersion: INTERNAL_SERVICE_VERSION, userId, reference: locator.reference }
      : { contractVersion: INTERNAL_SERVICE_VERSION, userId, key: locator.key };
    const result = await call(INTERNAL_IDENTITY_SERVICE_PATHS.stepUpBinding, encodeInternalJson(body));
    const value = okJson(result);
    if (!exactInternalKeys(value, ['contractVersion', 'binding'])
      || value.contractVersion !== INTERNAL_SERVICE_VERSION) fail('service_unavailable');
    if (value.binding === null) return null;
    const binding = parseStepUpBinding(value.binding, siteActionPolicy);
    if (!binding) return fail('service_unavailable');
    return binding;
  }

  const stepUpRepository: SiteAwareStepUpRepository = {
    async readiness() {
      const result = await call(
        INTERNAL_IDENTITY_SERVICE_PATHS.stepUpReadiness,
        encodeInternalJson({ contractVersion: INTERNAL_SERVICE_VERSION }),
      );
      const value = okJson(result);
      if (!exactInternalKeys(value, ['contractVersion', 'ready', 'reasons'])
        || value.contractVersion !== INTERNAL_SERVICE_VERSION
        || typeof value.ready !== 'boolean' || !Array.isArray(value.reasons)
        || value.reasons.some((reason) => typeof reason !== 'string')) fail('service_unavailable');
      return { ready: value.ready, reasons: value.reasons as string[] };
    },
    getByReference: (userId, reference) => readBinding({ reference }, userId),
    getByKey: (userId, key) => readBinding({ key }, userId),
    async create() {
      // Step-Up bindings are issued and mutated only by the identity Worker;
      // hengshan-park receives short-lived signed assertions instead.
      return fail('service_unavailable');
    },
  };

  async function proxy(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const method = request.method.toUpperCase();
    if (!isAllowedIdentityProxyPath(method, url.pathname)) fail('not_found');
    const runtime = requireTransport();
    const headers = pickAllowlistedHeaders(request.headers, IDENTITY_PROXY_REQUEST_HEADERS);
    const body = method === 'GET' || method === 'HEAD' ? undefined : new Uint8Array(await request.arrayBuffer());
    let result;
    try {
      result = await callInternalService({
        service: INTERNAL_SERVICES.identity,
        secret: runtime.secret,
        fetcher: runtime.service,
        now,
        timeoutMs: options.timeoutMs,
      }, {
        method,
        path: `${INTERNAL_IDENTITY_SERVICE_PATHS.proxyPrefix}${url.pathname}${url.search}`,
        headers,
        ...(body === undefined ? {} : { body }),
      });
    } catch (error) {
      if (error instanceof ApiFailure) throw error;
      if (error instanceof InternalServiceError) {
        if (error.code === 'not_found') fail('not_found');
        fail('service_unavailable');
      }
      fail('service_unavailable');
    }
    if (result.status >= 300 && result.status < 400) fail('service_unavailable');
    const responseHeaders = pickAllowlistedHeaders(result.headers, IDENTITY_PROXY_RESPONSE_HEADERS);
    responseHeaders.delete('content-length');
    return new Response(
      result.status === 204 || result.status === 304 ? null : result.body.slice().buffer as ArrayBuffer,
      { status: result.status, headers: responseHeaders },
    );
  }

  return Object.freeze({
    available: configured,
    iam,
    identityAuthorization,
    stepUpRepository,
    proxy,
  });
}
