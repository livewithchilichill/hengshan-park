import { COMMUNITY_CONTRACT_VERSION, COMMUNITY_ENDPOINTS, INITIAL_MOTION_POLICY } from '@lwcc/contracts';
import type { ApiError, CoverSpec, FeedPage, FeedQuery, PerformancePolicy, PublicAttachment, PublicPost } from '@lwcc/contracts';
import { apiBase } from '../../lib/api-base';
import { validateCoverSpecDraft } from './cover-spec';
import { isFeedCursor, serializeFeedQuery } from './query';

export class CommunityError extends Error {
  readonly code: string;
  readonly requestId?: string;
  readonly diagnosticMessage?: string;
  readonly retryAfterSeconds?: number;
  private endpoint?: string;
  constructor(message: string, code = 'service_unavailable', requestId?: string, diagnosticMessage?: string, retryAfterSeconds?: number) {
    super(message);
    this.name = 'CommunityError';
    this.code = code;
    this.requestId = requestId;
    this.diagnosticMessage = diagnosticMessage;
    if (retryAfterSeconds !== undefined) this.retryAfterSeconds = retryAfterSeconds;
  }

  withReadEndpoint(path: string): this {
    // Use only the locally constructed route, never search terms, cursors or server diagnostics.
    if (this.code === 'service_unavailable') this.endpoint = `GET ${path.split(/[?#]/, 1)[0]}`;
    return this;
  }

  get displayMessage(): string {
    return this.endpoint ? `${this.message}（${this.endpoint}）` : this.message;
  }
}

type RecordValue = Record<string, unknown>;
function record(value: unknown): value is RecordValue { return typeof value === 'object' && value !== null && !Array.isArray(value); }
function text(value: unknown, max = 20_000): value is string { return typeof value === 'string' && value.length <= max; }
function id(value: unknown): value is string { return text(value, 256) && value.trim().length > 0; }
function integer(value: unknown, minimum = 0): value is number { return typeof value === 'number' && Number.isSafeInteger(value) && value >= minimum; }
function timestamp(value: unknown): value is string { return text(value, 64) && /^\d{4}-\d{2}-\d{2}T/.test(value) && Number.isFinite(Date.parse(value)); }

function isLoopbackHost(hostname: string): boolean {
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]';
}

export function isSafeMediaUrl(value: unknown, configuredApiOrigin = apiBase.origin): value is string {
  if (!text(value, 4096) || !value || /[\s\\\u0000-\u001f]/.test(value)) return false;
  if (value.startsWith('/') && !value.startsWith('//')) return true;
  try {
    const url = new URL(value);
    if (url.username || url.password) return false;
    if (url.protocol === 'https:') {
      if (!url.port || isLoopbackHost(url.hostname)) return true;
      try {
        return configuredApiOrigin !== '' && url.origin === new URL(configuredApiOrigin).origin;
      } catch {
        return false;
      }
    }
    return url.protocol === 'http:' && isLoopbackHost(url.hostname);
  } catch { return false; }
}

function isCover(value: unknown): value is CoverSpec {
  try {
    validateCoverSpecDraft(value);
    return true;
  } catch {
    return false;
  }
}

export function externalVideoHref(attachment: Extract<PublicAttachment, { kind: 'external_video' }>): string {
  return attachment.provider === 'youtube'
    ? `https://www.youtube.com/watch?v=${encodeURIComponent(attachment.videoId)}`
    : `https://www.bilibili.com/video/${encodeURIComponent(attachment.videoId)}`;
}

export function externalVideoCoverUrl(attachment: Extract<PublicAttachment, { kind: 'external_video' }>): string {
  const base = apiBase.origin ? apiBase.origin.replace(/\/+$/, '') : '';
  return `${base}/api/community/external-video/cover/${attachment.provider}/${encodeURIComponent(attachment.videoId)}`;
}

function isAttachment(value: unknown): value is PublicAttachment {
  if (!record(value) || !id(value.id)) return false;
  if (value.kind === 'external_video') {
    return text(value.title, 1000) && text(value.videoId, 128)
      && (value.provider === 'youtube' ? /^[A-Za-z0-9_-]{11}$/.test(value.videoId)
        : value.provider === 'bilibili' && /^(BV[A-Za-z0-9]{10}|av[1-9][0-9]{0,19})$/.test(value.videoId));
  }
  if (!integer(value.width, 1) || !integer(value.height, 1) || value.width > 32768 || value.height > 32768) return false;
  if (value.kind === 'image') return isSafeMediaUrl(value.previewUrl) && text(value.alt, 1000);
  return value.kind === 'motion' && isSafeMediaUrl(value.posterUrl) && isSafeMediaUrl(value.playbackUrl)
    && integer(value.durationMs, 1) && value.durationMs <= INITIAL_MOTION_POLICY.maxDurationMs;
}

function isPost(value: unknown): value is PublicPost {
  return record(value) && id(value.id) && id(value.performanceId) && id(value.cityId) && record(value.author)
    && id(value.author.id) && text(value.author.displayName, 256) && text(value.body)
    && (value.cover === null || isCover(value.cover)) && Array.isArray(value.attachments)
    && value.attachments.length <= 20 && value.attachments.every(isAttachment)
    && new Set(value.attachments.map((attachment) => attachment.id)).size === value.attachments.length
    && timestamp(value.publishedAt) && integer(value.revision, 1) && integer(value.commentCount);
}

export function parseFeedPage(value: unknown): FeedPage {
  if (!record(value) || value.contractVersion !== COMMUNITY_CONTRACT_VERSION || !Array.isArray(value.items)
    || value.items.length > 50 || !value.items.every(isPost)
    || new Set(value.items.map((post) => post.id)).size !== value.items.length
    || !(value.nextCursor === null || isFeedCursor(value.nextCursor)) || !timestamp(value.snapshotAt)) {
    throw new CommunityError('笔记响应格式有误，请重试。', 'invalid_response');
  }
  const page = value as unknown as FeedPage;
  if (page.items.some((post) => Date.parse(post.publishedAt) > Date.parse(page.snapshotAt))) {
    throw new CommunityError('笔记内容超出读取快照，请刷新后重试。', 'invalid_response');
  }
  if (page.items.some((post, index) => {
    if (!index) return false;
    const previous = page.items[index - 1];
    const previousTime = Date.parse(previous.publishedAt);
    const time = Date.parse(post.publishedAt);
    return previousTime < time || (previousTime === time && previous.id <= post.id);
  })) throw new CommunityError('笔记内容排序有误，请刷新后重试。', 'invalid_response');
  return page;
}

const apiErrorMessages: Record<ApiError['error']['code'], string> = {
  validation_failed: '笔记请求参数有误，请重新选择公演后重试。',
  unauthenticated: '请先登录后再访问此笔记内容。',
  identity_changed: '当前账号已切换，请重新打开我的笔记。',
  forbidden: '当前账号没有访问此笔记内容的权限。',
  step_up_required: '此操作需要再次验证身份，请完成验证后重试。',
  conflict: '笔记内容已更新，请刷新后重试。',
  quota_exceeded: '笔记操作额度已用完，请稍后再试。',
  service_unavailable: '笔记服务尚未就绪，请稍后重试。',
  not_found: '暂未找到对应的公演或笔记内容，请返回地图重新选择。',
};
const readinessMessages = new Map<string, string>([
  ['The community database binding is missing.', '笔记数据库尚未绑定，需配置 D1 数据库。'],
  ['The feed cursor signing secret is missing or invalid.', '信息流游标签名密钥尚未配置或格式有误，需检查服务端签名配置。'],
  ['The community database migration is missing or incompatible.', '笔记数据库迁移尚未执行或版本不兼容，需完成数据库迁移。'],
  ['The community database is unavailable.', '笔记数据库暂时不可用，请稍后重试。'],
  ['The trusted identity bridge is not ready.', '可信身份桥尚未接通，需完成登录关联服务配置。'],
  ['The media storage service is not ready.', '媒体存储服务尚未接通，需完成媒体存储配置。'],
  ['The moderation repository is not ready.', '审核存储服务尚未接通，需完成审核仓库配置。'],
]);
const errorCodes = Object.keys(apiErrorMessages);
export function parseCommunityError(value: unknown): CommunityError | null {
  if (!record(value) || !record(value.error)) return null;
  const error = value.error;
  if (!text(error.code, 64) || !errorCodes.includes(error.code)
    || !text(error.message, 1000) || !id(error.requestId)) return null;
  const message = error.code === 'service_unavailable' ? readinessMessages.get(error.message) : undefined;
  return new CommunityError(message ?? apiErrorMessages[error.code as ApiError['error']['code']], error.code, error.requestId, error.message);
}

export function createCommunityClient(fetcher: typeof fetch = fetch) {
  return {
    async feed(options: { query?: FeedQuery; signal?: AbortSignal } = {}): Promise<FeedPage> {
      const query = options.query ?? { scope: { kind: 'all' }, q: null, cursor: null, limit: 20 };
      const params = serializeFeedQuery(query);
      const path = `${COMMUNITY_ENDPOINTS.feed}?${params}`;
      const signal = options.signal ? AbortSignal.any([options.signal, AbortSignal.timeout(15_000)]) : AbortSignal.timeout(15_000);
      try {
        const response = await fetcher(apiBase.url(path), {
          method: 'GET', credentials: 'omit', cache: 'no-store', signal, headers: { Accept: 'application/json' },
        });
        if (!response.headers.get('content-type')?.includes('application/json')) {
          throw new CommunityError('笔记服务尚未接通，请稍后重试。');
        }
        const data: unknown = await response.json();
        if (!response.ok) throw parseCommunityError(data) ?? new CommunityError('笔记服务暂时不可用，请稍后重试。');
        const page = parseFeedPage(data);
        const scope = query.scope;
        if (page.items.length > query.limit || page.items.some((post) => scope.kind === 'city' ? post.cityId !== scope.cityId
          : scope.kind === 'performance' && post.performanceId !== scope.performanceId)) throw new CommunityError('笔记返回的内容超出当前范围，请重试。', 'invalid_response');
        return page;
      } catch (error) {
        if (options.signal?.aborted) throw error;
        const failure = error instanceof CommunityError ? error
          : new CommunityError(signal.aborted ? '笔记请求超时，请重试。' : '笔记服务连接失败，请检查网络后重试。');
        throw failure.withReadEndpoint(path);
      }
    },
    async policy(performanceId: string, signal?: AbortSignal): Promise<PerformancePolicy> {
      if (!/^[A-Za-z0-9][A-Za-z0-9_:-]{0,127}$/.test(performanceId)) throw new CommunityError('请重新选择具体公演。', 'validation_failed');
      const policyPath = `/api/community/performances/${encodeURIComponent(performanceId)}/policy`;
      const requestSignal = signal ? AbortSignal.any([signal, AbortSignal.timeout(15_000)]) : AbortSignal.timeout(15_000);
      try {
        const response = await fetcher(apiBase.url(policyPath), {
          method: 'GET', credentials: 'omit', cache: 'no-store', signal: requestSignal, headers: { Accept: 'application/json' },
        });
        if (!response.headers.get('content-type')?.includes('application/json')) throw new CommunityError('公演政策服务尚未接通，请稍后重试。');
        const data: unknown = await response.json();
        if (!response.ok) throw parseCommunityError(data) ?? new CommunityError('公演政策读取失败，请重试。');
        if (!record(data) || data.performanceId !== performanceId || !integer(data.revision, 1)
          || !['held_confirmed', 'announced_confirmed', 'needs_verification', 'cancelled'].includes(String(data.eligibility))
          || !['open', 'frozen'].includes(String(data.newPostsMode)) || !['open', 'frozen'].includes(String(data.commentsMode))
          || typeof data.textPostsEnabled !== 'boolean' || !text(data.publicNote, 1000) || !Array.isArray(data.allowedAttachmentKinds)
          || data.allowedAttachmentKinds.some((kind) => !['image', 'motion', 'external_video'].includes(String(kind)))) {
          throw new CommunityError('公演政策响应格式有误，请重试。', 'invalid_response');
        }
        return data as unknown as PerformancePolicy;
      } catch (error) {
        if (signal?.aborted) throw error;
        const failure = error instanceof CommunityError ? error
          : new CommunityError(requestSignal.aborted ? '公演政策请求超时，请重试。' : '公演政策连接失败，请检查网络后重试。');
        throw failure.withReadEndpoint(policyPath);
      }
    },
  };
}

export const communityClient = createCommunityClient();
