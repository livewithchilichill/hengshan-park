// Standalone hengshan-park Cloudflare Worker entry.
//
// Hosts: livewith.cc (map), www.livewith.cc (canonical redirect), we.livewith.cc
// (community), media.livewith.cc (public media delivery), api.livewith.cc
// (community/admin APIs; transitional auth/account/step-up passthrough through
// IDENTITY_SERVICE). It consumes only @lwcc/identity-protocol + its own package;
// no project-60 API source or control-plane cron is present.
import { createHengshanWorkerApp } from './worker-app.ts';
import { createIdentityServiceConnector } from './identity-service.ts';
import { createHengshanServiceHandler } from './hengshan-service.ts';
import { createSubjectSnapshotProjection, siteAuthorizationReadiness } from './db/site-authorization.ts';
import { withSiteStepUpTargets } from './db/step-up-targets.ts';
import { HENGSHAN_PARK_SITE_ACTION_POLICY } from './site-action-policy.ts';
import { validCursorSecret } from './db/cursor.ts';
import { createD1Repository, databaseReadiness, databaseWriteReadiness } from './db/repository.ts';
import type { PublicReadReadiness } from './db/repository.ts';
import { createModerationBatchRuntime } from './moderation-batch-http.ts';
import { createContentSafetyService } from '@lwcc/edge-core/content-safety';
import { createImageSanitizer } from '@lwcc/edge-core/media-sanitizer';
import { createLivePhotoSanitizer } from './motion-sanitizer.ts';
import { createMediaRuntime, createR2MediaStorage } from './media-runtime.ts';
import type { MediaQueueMessage } from './media-runtime.ts';
import { errorResponse, type ServiceNotReadyReason } from '@lwcc/edge-core/errors';
import type { ReadinessReason } from '@lwcc/edge-core/readiness';
import { corsTier, preflightResponse, withCors } from '@lwcc/identity-protocol/cors';
import { createInternalReplayCache, isAllowedIdentityProxyPath } from '@lwcc/identity-protocol/internal-service';
import { COMMUNITY_CONTENT_SAFETY_SCENES } from '@lwcc/identity-protocol/content-safety-rules';
import type { AppDependencies } from './ports.ts';

export interface Bindings {
  LOCAL_ONLY?: string;
  PUBLIC_ORIGIN?: string;
  MAP_ORIGIN?: string;
  API_ORIGIN?: string;
  ADMIN_ORIGIN?: string;
  PASSPORT_ORIGIN?: string;
  MEDIA_PUBLIC_BASE_URL?: string;
  COMMUNITY_DB?: D1Database;
  MEDIA_BUCKET?: R2Bucket;
  MEDIA_QUEUE?: Queue<MediaQueueMessage>;
  MEDIA_UPLOADS_ENABLED?: string;
  FEED_CURSOR_SECRET?: string;
  ADMIN_MODERATION_BATCH_ENABLED?: string;
  ADMIN_MODERATION_D1_TIER?: string;
  ASSETS?: Fetcher;
  IDENTITY_SERVICE?: { fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> };
  INTERNAL_SERVICE_SECRET?: string;
  STEP_UP_ASSERTION_SECRET?: string;
}

interface HostOrigins {
  publicOrigin?: string;
  mapOrigin?: string;
  apiOrigin?: string;
  adminOrigin?: string;
  passportOrigin?: string;
  cardsOrigin?: string;
  mediaBaseUrl?: string;
}

export type HengshanHostArea = 'legacy' | 'unknown' | 'api' | 'media' | 'map' | 'community';

const HENGSHAN_REPLAY_CACHE = createInternalReplayCache();

function configuredOrigin(value: string | undefined, request: Request, localOnly: boolean): string | undefined {
  if (!value) return undefined;
  try {
    const origin = new URL(value);
    if (origin.origin !== value) return undefined;
    if (origin.protocol === 'https:') return value;
    const loopback = (hostname: string) => ['127.0.0.1', 'localhost', '[::1]'].includes(hostname)
      || hostname.endsWith('.localhost') || hostname.endsWith('.test');
    if (localOnly && origin.protocol === 'http:' && loopback(origin.hostname) && loopback(new URL(request.url).hostname)) return value;
  } catch { /* Invalid configuration leaves this face unavailable. */ }
  return undefined;
}

function resolveHostOrigins(env: Bindings, request: Request, localOnly: boolean): HostOrigins {
  const publicOrigin = configuredOrigin(env.PUBLIC_ORIGIN, request, localOnly);
  const mapOrigin = configuredOrigin(env.MAP_ORIGIN, request, localOnly);
  const apiOrigin = configuredOrigin(env.API_ORIGIN, request, localOnly) ?? (localOnly ? publicOrigin : undefined);
  return {
    publicOrigin,
    mapOrigin,
    apiOrigin,
    adminOrigin: configuredOrigin(env.ADMIN_ORIGIN, request, localOnly),
    passportOrigin: configuredOrigin(env.PASSPORT_ORIGIN, request, localOnly),
    cardsOrigin: configuredOrigin('https://i.livewith.cc', request, localOnly),
    mediaBaseUrl: configuredOrigin(env.MEDIA_PUBLIC_BASE_URL, request, localOnly),
  };
}

// Runtime dependencies (public/admin origins for credential/origin checks,
// media base URL and CORS) must not depend on the URL a request happened to
// arrive on. Internal Service Binding calls (HENGSHAN_SERVICE -> dashboard
// proxy, projection pushes) arrive on an internal origin that is not a public
// face; deriving the origins from that URL leaves them undefined for loopback
// http deployments and makes every forwarded admin write fail closed with
// service_unavailable. Resolve the configured origins from the environment
// values instead; host routing below still uses the request-derived origins.
export function configuredRuntimeOrigins(env: Bindings, localOnly: boolean): HostOrigins {
  const candidates = [env.API_ORIGIN, env.PUBLIC_ORIGIN, env.MAP_ORIGIN, env.ADMIN_ORIGIN, env.PASSPORT_ORIGIN, env.MEDIA_PUBLIC_BASE_URL];
  for (const candidate of candidates) {
    if (!candidate) continue;
    try {
      const origin = new URL(candidate);
      if (origin.origin !== candidate) continue;
      const resolved = resolveHostOrigins(env, new Request(`${origin.origin}/`), localOnly);
      if (resolved.publicOrigin || resolved.apiOrigin || resolved.mapOrigin || resolved.mediaBaseUrl || resolved.adminOrigin) return resolved;
    } catch { /* try the next configured origin */ }
  }
  return {};
}

export function resolveHengshanHostArea(request: Request, origins: HostOrigins): HengshanHostArea {
  if (!origins.publicOrigin && !origins.mapOrigin && !origins.apiOrigin && !origins.mediaBaseUrl) return 'legacy';
  let host: string;
  try { host = new URL(request.url).host; } catch { return 'unknown'; }
  const hostOf = (value?: string) => { try { return value ? new URL(value).host : null; } catch { return null; } };
  if (host === hostOf(origins.mediaBaseUrl)) return 'media';
  if (host === hostOf(origins.apiOrigin)) return 'api';
  if (host === hostOf(origins.mapOrigin)) return 'map';
  if (host === hostOf(origins.publicOrigin)) return 'community';
  return 'unknown';
}

function json(value: unknown, status = 200, headers?: Record<string, string>): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers },
  });
}
function houseNotFound(): Response {
  return json({ error: { code: 'not_found', message: 'The resource was not found.', requestId: crypto.randomUUID() } }, 404);
}
function cspOrigin(value?: string): string | undefined {
  if (!value) return undefined;
  try { const origin = new URL(value); return origin.origin === value ? value : undefined; }
  catch { return undefined; }
}
function setCspDirective(csp: string, directive: string, sources: readonly string[]): string {
  const unique = [...new Set(sources.filter(Boolean))];
  const replacement = `${directive} ${unique.join(' ')}`;
  const start = csp.indexOf(`${directive} `);
  if (start < 0) return `${csp}; ${replacement}`;
  const end = csp.indexOf(';', start);
  return end < 0 ? `${csp.slice(0, start)}${replacement}` : `${csp.slice(0, start)}${replacement}${csp.slice(end)}`;
}
const STATIC_FACE_CSP_BASE = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
  + "connect-src 'self' https://api.livewith.cc; "
  + "img-src 'self' data: blob: https://media.livewith.cc; media-src 'self' blob: https://media.livewith.cc; "
  + "font-src 'self' https://fonts.gstatic.cn; frame-src https://www.youtube-nocookie.com https://player.bilibili.com; "
  + "frame-ancestors 'none'; form-action 'self'; base-uri 'self'; object-src 'none'";

export function staticFaceCsp(origins: HostOrigins): string {
  const api = cspOrigin(origins.apiOrigin);
  const media = cspOrigin(origins.mediaBaseUrl);
  const passport = cspOrigin(origins.passportOrigin);
  const withConnect = setCspDirective(STATIC_FACE_CSP_BASE, 'connect-src', ["'self'", ...(api ? [api] : [])]);
  const withImages = setCspDirective(withConnect, 'img-src',
    ["'self'", 'data:', 'blob:', ...(api ? [api] : []), ...(media ? [media] : []), ...(passport ? [passport] : [])]);
  return setCspDirective(withImages, 'media-src',
    ["'self'", 'blob:', ...(api ? [api] : []), ...(media ? [media] : [])]);
}

function communityIndex(html: string): string {
  return html.replace(/<head\b[^>]*>[\s\S]*?<\/head>/i, head => head.replace(
    /<!--[\s\S]*?-->|<title\b[^>]*>[\s\S]*?<\/title>|<(?:meta|link)\b[^>]*>/gi,
    tag => {
      if (tag.startsWith('<!--')) return tag;
      const marker = /\sdata-we="([^"]+)"/i.exec(tag);
      if (!marker) return tag;
      const clean = tag.replace(marker[0], '');
      if (/^<title\b/i.test(tag)) return clean.replace(/>[^<]*</, () => `>${marker[1]}<`);
      if (/^<meta\b/i.test(tag) && /\s(?:property="og:title"|name="(?:description|apple-mobile-web-app-title)")/i.test(tag)) {
        return clean.replace(/\scontent="[^"]*"/i, () => ` content="${marker[1]}"`);
      }
      if (/^<link\b/i.test(tag) && /\srel="manifest"/i.test(tag)) {
        return clean.replace(/\shref="[^"]*"/i, () => ` href="${marker[1]}"`);
      }
      return tag;
    },
  ));
}

async function staticFace(
  request: Request,
  env: Bindings,
  origins: HostOrigins,
  area: Extract<HengshanHostArea, 'map' | 'community'>,
): Promise<Response> {
  const url = new URL(request.url);
  const pathname = url.pathname;
  if (pathname.startsWith('/api/')) return houseNotFound();
  if (pathname === '/admin' || pathname.startsWith('/admin/')) return houseNotFound();
  if (request.method !== 'GET' && request.method !== 'HEAD') return houseNotFound();
  if (area === 'community' && (pathname === '/community' || pathname === '/community/')) {
    const target = new URL('/', origins.publicOrigin ?? url.origin);
    target.search = url.search;
    return new Response(null, { status: 301, headers: { Location: target.toString(), 'Cache-Control': 'no-store' } });
  }
  if (!env.ASSETS) return houseNotFound();
  const indexAlias = pathname === '/'
    || (area === 'map' && (pathname === '/community' || pathname === '/community/'))
    || pathname === '/schedule' || pathname === '/schedule/'
    || pathname === '/account' || pathname === '/account/';
  const assetUrl = new URL(url);
  if (indexAlias) assetUrl.pathname = '/index.html';
  const asset = await env.ASSETS.fetch(indexAlias
    ? new Request(assetUrl, { method: request.method, headers: request.headers })
    : request);
  const headers = new Headers(asset.headers);
  headers.set('Content-Security-Policy', staticFaceCsp(origins));
  headers.set('Cache-Control', pathname.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache');
  const useCommunityIndex = area === 'community' && assetUrl.pathname === '/index.html'
    && asset.status === 200 && /^text\/html(?:;|$)/i.test(headers.get('Content-Type') ?? '');
  if (useCommunityIndex) {
    headers.delete('Content-Length');
    headers.delete('ETag');
  }
  const body = request.method === 'HEAD' ? null : useCommunityIndex ? communityIndex(await asset.text()) : asset.body;
  return new Response(body, { status: asset.status, statusText: asset.statusText, headers });
}

const MEDIA_VARIANT_PATH = /^\/api\/community\/media\/assets\/[^/]+\/(?:thumb|card|lightbox|master|motion)$/;

function stripCookie(request: Request): Request {
  if (!request.headers.has('Cookie')) return request;
  const headers = new Headers(request.headers);
  headers.delete('Cookie');
  return new Request(request.url, { method: request.method, headers, body: request.body, redirect: request.redirect });
}

async function mediaFace(request: Request, app: { fetch(request: Request): Promise<Response> | Response }): Promise<Response> {
  const url = new URL(request.url);
  if (!MEDIA_VARIANT_PATH.test(url.pathname)) return houseNotFound();
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return json({ error: { code: 'validation_failed', message: 'Method not allowed.', requestId: crypto.randomUUID() } },
      405, { Allow: 'GET, HEAD' });
  }
  const upstream = await app.fetch(stripCookie(request.method === 'HEAD'
    ? new Request(request.url, { method: 'GET', headers: request.headers })
    : request));
  const response = request.method === 'HEAD'
    ? new Response(null, { status: upstream.status, statusText: upstream.statusText, headers: upstream.headers })
    : upstream;
  const headers = new Headers(response.headers);
  headers.set('Content-Security-Policy', "default-src 'none'; sandbox");
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

function createRuntime(env: Bindings, origins: HostOrigins, localOnly: boolean, ctx?: ExecutionContext) {
  const database = env.COMMUNITY_DB;
  const snapshotSecretRaw = env.STEP_UP_ASSERTION_SECRET;
  const snapshotSecret = snapshotSecretRaw && new TextEncoder().encode(snapshotSecretRaw).byteLength >= 32
    ? new TextEncoder().encode(snapshotSecretRaw) : undefined;
  const mediaStorage = env.MEDIA_BUCKET ? createR2MediaStorage(env.MEDIA_BUCKET) : undefined;
  const connector = createIdentityServiceConnector({
    ...(env.IDENTITY_SERVICE ? { service: env.IDENTITY_SERVICE } : {}),
    ...(env.INTERNAL_SERVICE_SECRET ? { secret: env.INTERNAL_SERVICE_SECRET } : {}),
    ...(snapshotSecret ? { snapshotSecret } : {}),
    now: Date.now,
    siteActionPolicy: HENGSHAN_PARK_SITE_ACTION_POLICY,
  });
  const reasons: ReadinessReason[] = [];
  if (!database) reasons.push('database_binding_missing');
  if (!validCursorSecret(env.FEED_CURSOR_SECRET)) reasons.push('cursor_secret_missing_or_invalid');
  const configured = reasons.length === 0;
  const probeReadiness = async (
    probe: (session: D1DatabaseSession, cacheBinding?: D1Database) => Promise<PublicReadReadiness>,
  ): Promise<PublicReadReadiness> => configured && database
    ? probe(database.withSession('first-primary'), database)
    : { ready: false, reasons };
  const mediaBaseUrl = origins.mediaBaseUrl;
  const repositoryMediaOptions = { mediaStorage, mediaBaseUrl, apiOrigin: origins.apiOrigin, combinedDatabase: false };
  const siteProjection = database && snapshotSecret
    ? createSubjectSnapshotProjection(database, { secret: snapshotSecret }) : undefined;
  const stepUpRepository = database
    ? withSiteStepUpTargets(connector.stepUpRepository, database)
    : connector.stepUpRepository;
  const contentSafety = database ? createContentSafetyService(database, {
    allowMissingSchema: localOnly,
    scenes: COMMUNITY_CONTENT_SAFETY_SCENES,
  }) : undefined;
  const batchReason: ServiceNotReadyReason | undefined = env.ADMIN_MODERATION_BATCH_ENABLED !== 'true' ? 'moderation_batch_disabled'
    : env.ADMIN_MODERATION_D1_TIER !== 'paid' ? 'moderation_batch_paid_tier_required'
      : !database ? 'database_binding_missing' : !connector.available ? 'identity_bridge_not_ready'
        : !origins.adminOrigin ? 'admin_origin_missing_or_invalid' : undefined;
  const deps: AppDependencies = {
    publicOrigin: origins.publicOrigin,
    mapOrigin: origins.mapOrigin,
    apiOrigin: origins.apiOrigin,
    adminOrigin: origins.adminOrigin,
    combinedDatabase: false,
    contentSafety,
    siteActionPolicy: HENGSHAN_PARK_SITE_ACTION_POLICY,
    ...(connector.available ? {
      iam: connector.iam,
      identityAuthorization: connector.identityAuthorization,
    } : {}),
    ...(siteProjection ? { siteProjection } : {}),
    ...(snapshotSecret ? { stepUpAssertionSecret: snapshotSecret } : {}),
    ...(database ? {
      db: database,
      repository: createD1Repository(database, env.FEED_CURSOR_SECRET, Date.now, repositoryMediaOptions),
    } : {}),
    stepUpRepository,
    ...(mediaStorage ? { mediaStorage } : {}),
    ...(env.MEDIA_QUEUE ? { mediaQueue: env.MEDIA_QUEUE } : {}),
    mediaUploadsEnabled: Boolean(mediaStorage) && env.MEDIA_UPLOADS_ENABLED !== 'false',
    ...(ctx ? { mediaExecutionCtx: ctx } : {}),
    ...(mediaBaseUrl ? { mediaBaseUrl } : {}),
    publicReadUnavailableReason: reasons[0],
    publicReadReadiness: () => probeReadiness(databaseReadiness),
    postWriteReadiness: () => probeReadiness(databaseWriteReadiness),
    authorizationReadiness: async () => database
      ? siteAuthorizationReadiness(database.withSession('first-primary'))
      : { ready: false, reasons },
    moderationBatchConfigurationReason: batchReason,
    imageSanitizer: createImageSanitizer(),
    motionSanitizer: createLivePhotoSanitizer(),
  };
  if (!batchReason && database) {
    try { deps.moderationBatch = createModerationBatchRuntime(database, deps); }
    catch { deps.moderationBatchConfigurationReason = 'moderation_batch_runtime_ports_not_ready'; }
  }
  return { deps, connector, siteProjection };
}

export default {
  async fetch(request: Request, env: Bindings, ctx?: ExecutionContext): Promise<Response> {
    const localOnly = env.LOCAL_ONLY === 'true';
    const origins = resolveHostOrigins(env, request, localOnly);
    const runtime = createRuntime(env, configuredRuntimeOrigins(env, localOnly), localOnly, ctx);
    const app = createHengshanWorkerApp(runtime.deps);
    const url = new URL(request.url);
    if (url.pathname.startsWith('/internal/hengshan-service/')) {
      const handler = createHengshanServiceHandler({
        secret: env.INTERNAL_SERVICE_SECRET ?? '',
        siteProjection: runtime.siteProjection,
        replayCache: HENGSHAN_REPLAY_CACHE,
        forward: req => Promise.resolve(app.fetch(req)),
        now: Date.now,
      });
      return handler(request);
    }
    const area = resolveHengshanHostArea(request, origins);
    if (area === 'legacy') return app.fetch(request);
    if (area === 'unknown') {
      if (origins.mapOrigin) {
        try {
          const mapUrl = new URL(origins.mapOrigin);
          if (url.hostname === `www.${mapUrl.hostname}`) {
            return new Response(null, {
              status: 301,
              headers: { Location: `${mapUrl.origin}${url.pathname}${url.search}`, 'Cache-Control': 'no-store' },
            });
          }
        } catch { /* fall through */ }
      }
      return houseNotFound();
    }
    const whitelist = [origins.publicOrigin, origins.mapOrigin, origins.adminOrigin, origins.passportOrigin, origins.cardsOrigin]
      .filter((origin): origin is string => Boolean(origin));
    const effectiveMethod = request.method === 'OPTIONS'
      ? (request.headers.get('Access-Control-Request-Method') ?? request.method)
      : request.method;
    const tier = corsTier(area, url.pathname, effectiveMethod);
    if (tier) {
      const preflight = preflightResponse(request, tier, whitelist);
      if (preflight) return preflight;
    }
    let response: Response;
    if (area === 'media') response = await mediaFace(request, app);
    else if (area === 'map' || area === 'community') response = await staticFace(request, env, origins, area);
    else if (area === 'api') {
      if (!url.pathname.startsWith('/api/')) response = houseNotFound();
      else if (isAllowedIdentityProxyPath(request.method.toUpperCase(), url.pathname)) {
        try { response = await runtime.connector.proxy(request); }
        catch (error) {
          const requestId = crypto.randomUUID();
          response = errorResponse(error, requestId);
          response.headers.set('X-Request-Id', requestId);
        }
      } else response = await app.fetch(request);
    } else response = houseNotFound();
    return tier ? withCors(response, request, tier, whitelist) : response;
  },
  async queue(batch: MessageBatch<MediaQueueMessage>, env: Bindings): Promise<void> {
    if (!env.COMMUNITY_DB || !env.MEDIA_BUCKET) return;
    const runtime = createMediaRuntime({
      db: env.COMMUNITY_DB,
      storage: createR2MediaStorage(env.MEDIA_BUCKET),
      queue: env.MEDIA_QUEUE,
    });
    for (const message of batch.messages) {
      try {
        const result = await runtime.consumeTask(message.body.taskId);
        if (result.status === 'failed_retryable') message.retry();
        else message.ack();
      } catch {
        message.retry();
      }
    }
  },
};
