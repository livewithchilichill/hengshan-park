// HENGSHAN_SERVICE wire endpoint host (hengshan-park side).
//
// The server accepts only fixed signed internal routes: the first-station
// admin proxy (same-origin dashboard traffic forwarded by the project-60
// Worker) and the instant signed-snapshot projection push. Every end-user
// request is rebuilt from the protocol's allowlisted header set; internal
// credentials never reach the site application.
import { ApiFailure, fail } from '@lwcc/edge-core/errors';
import { HENGSHAN_PARK_SITE_KEY } from '@lwcc/identity-protocol/site-key';
import { validateSubjectSnapshotClaims } from '@lwcc/identity-protocol/subject-snapshot';
import type { SignedSubjectSnapshot, SubjectSnapshotProjection } from '@lwcc/identity-protocol/subject-snapshot';
import {
  HENGSHAN_PROXY_REQUEST_HEADERS, HENGSHAN_PROXY_RESPONSE_HEADERS,
  INTERNAL_SERVICE_LIMITS, INTERNAL_SERVICE_VERSION, INTERNAL_SERVICES,
  InternalServiceError, createInternalReplayCache, createSignedInternalResponse, encodeInternalJson,
  parseHengshanProjectionPushRequest, parseInternalJson, pickAllowlistedHeaders, verifyInternalServiceRequest,
  type InternalReplayCache, type VerifiedInternalRequest,
} from '@lwcc/identity-protocol/internal-service';

export interface HengshanServiceHandlerOptions {
  secret: string | Uint8Array;
  siteProjection?: SubjectSnapshotProjection;
  forward?: (request: Request) => Promise<Response>;
  now?: () => number;
  replayCache?: InternalReplayCache;
  proxyTimeoutMs?: number;
}

const SNAPSHOT_MAX_LIFETIME_MS = 5 * 60 * 1000;

function unsignedError(status: number, code: string, message: string): Response {
  return new Response(JSON.stringify({ error: { code, message } }), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

function errorStatus(error: unknown): { status: number; code: string; message: string } {
  if (error instanceof ApiFailure) return { status: error.status, code: error.code, message: error.message };
  if (error instanceof InternalServiceError && (error.code === 'invalid_request' || error.code === 'body_too_large')) {
    return { status: error.status, code: 'validation_failed', message: error.message };
  }
  return { status: 503, code: 'service_unavailable', message: 'The hengshan service is unavailable.' };
}

function endUserRequest(verified: VerifiedInternalRequest): Request {
  const headers = pickAllowlistedHeaders(verified.headers, HENGSHAN_PROXY_REQUEST_HEADERS);
  const method = verified.method;
  const body = method === 'GET' || method === 'HEAD'
    ? undefined
    : verified.body.slice().buffer as ArrayBuffer;
  return new Request(`https://dashboard.livewith.cc${verified.publicPath ?? ''}${verified.search}`, {
    method,
    headers,
    ...(body === undefined ? {} : { body }),
    redirect: 'manual',
  });
}

async function handleRoute(
  verified: VerifiedInternalRequest,
  options: HengshanServiceHandlerOptions,
  now: number,
): Promise<Response> {
  const reply = (status: number, value: unknown) => createSignedInternalResponse({
    request: verified,
    secret: options.secret,
    status,
    now: () => now,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
    body: encodeInternalJson(value),
  });
  if (verified.operation === 'projection_push') {
    const parsed = parseHengshanProjectionPushRequest(parseInternalJson(verified.body));
    if (!parsed) fail('validation_failed');
    if (!options.siteProjection) fail('service_unavailable');
    const snapshot = parsed.snapshot as unknown as SignedSubjectSnapshot;
    let claims;
    try {
      claims = validateSubjectSnapshotClaims(snapshot, { siteKey: HENGSHAN_PARK_SITE_KEY }, now);
    } catch {
      return fail('validation_failed');
    }
    if (claims.expiresAt - claims.issuedAt > SNAPSHOT_MAX_LIFETIME_MS) fail('validation_failed');
    await options.siteProjection.accept(snapshot);
    return reply(200, {
      contractVersion: INTERNAL_SERVICE_VERSION,
      accepted: true,
      subjectId: claims.subjectId,
      authzRevision: claims.authzRevision,
    });
  }
  if (verified.operation === 'proxy') {
    if (!verified.publicPath || !options.forward) fail('service_unavailable');
    const timeoutMs = options.proxyTimeoutMs ?? INTERNAL_SERVICE_LIMITS.timeoutMs;
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1) fail('service_unavailable');
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new InternalServiceError('timeout')), timeoutMs);
    });
    try {
      let upstream: Response;
      try {
        upstream = await Promise.race([options.forward(endUserRequest(verified)), timeout]);
      } catch {
        return fail('service_unavailable');
      }
      if (upstream.redirected || (upstream.status >= 300 && upstream.status < 400)) {
        void upstream.body?.cancel().catch(() => {});
        fail('service_unavailable', 'The hengshan upstream attempted a redirect.');
      }
      let bytes: Uint8Array;
      try {
        const buffer = await Promise.race([upstream.arrayBuffer(), timeout]);
        if (buffer.byteLength > INTERNAL_SERVICE_LIMITS.responseBytes) fail('service_unavailable');
        bytes = new Uint8Array(buffer);
      } catch (error) {
        if (error instanceof ApiFailure) throw error;
        fail('service_unavailable');
      }
      const headers = pickAllowlistedHeaders(upstream.headers, HENGSHAN_PROXY_RESPONSE_HEADERS);
      headers.delete('content-length');
      return createSignedInternalResponse({
        request: verified, secret: options.secret, status: upstream.status, headers, now: () => now, body: bytes,
      });
    } catch (error) {
      if (error instanceof ApiFailure) throw error;
      return fail('service_unavailable');
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }
  return fail('not_found');
}

export function createHengshanServiceHandler(options: HengshanServiceHandlerOptions): (request: Request) => Promise<Response> {
  const now = options.now ?? Date.now;
  const replayCache = options.replayCache ?? createInternalReplayCache();
  const proxyTimeoutMs = options.proxyTimeoutMs ?? INTERNAL_SERVICE_LIMITS.timeoutMs;
  return async (request: Request): Promise<Response> => {
    let verified: VerifiedInternalRequest;
    try {
      verified = await verifyInternalServiceRequest(request, {
        service: INTERNAL_SERVICES.hengshan,
        secret: options.secret,
        now,
        replayCache,
      });
    } catch (error) {
      const failure = errorStatus(error);
      const internal = error instanceof InternalServiceError ? error : null;
      const status = internal?.code === 'not_found' ? 404
        : internal?.code === 'configuration_invalid' ? 503
          : internal?.code === 'body_too_large' ? 413 : 401;
      const code = status === 404 ? 'not_found' : status === 413 ? 'validation_failed' : 'service_unavailable';
      return unsignedError(status, code, status === 401 ? 'Internal service authentication failed.' : failure.message);
    }
    try {
      return await handleRoute(verified, { ...options, proxyTimeoutMs }, now());
    } catch (error) {
      const failure = errorStatus(error);
      return createSignedInternalResponse({
        request: verified,
        secret: options.secret,
        status: failure.status,
        now,
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
        body: encodeInternalJson({ error: { code: failure.code, message: failure.message } }),
      });
    }
  };
}
