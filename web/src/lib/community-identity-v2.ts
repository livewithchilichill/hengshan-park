// S6-ID-W2-COMMUNITY identity error domain and port contract.
// Consumes the frozen @lwcc/contracts/identity-v2 face (lwcc.identity.v1) only:
// no field is invented outside the frozen DTOs, and every error code passes
// through parseIdentityError before it reaches the UI. The step-up transport
// face (endpoint, header, intent-bound request/receipt) is single-sourced from
// the frozen contract per review revision 8815805; nothing is redefined here.
import {
  IDENTITY_ENDPOINTS, IDENTITY_PROVIDER_ADAPTERS, IDENTITY_PROVIDER_IDS, IDENTITY_STEPUP_HEADER, parseIdentityError,
} from '@lwcc/contracts/identity-v2';
import type {
  IdentityErrorCode, IdentityLinkItem, IdentityLinkStartReceipt, IdentityLinkStatus,
  IdentityProviderId, IdentityProviderPublic, IdentityStepUpIntent, IdentityUnlinkReceipt,
} from '@lwcc/contracts/identity-v2';

// Localized surface for the frozen code set. Codes arrive exclusively via
// parseIdentityError, so an unfrozen code can never reach this map.
export const IDENTITY_ERROR_MESSAGES: Readonly<Record<IdentityErrorCode, string>> = Object.freeze({
  account_not_linked: '该平台账号未关联本站账号。本站不会按邮箱自动合并账号，请先使用该平台登录本站，再回到这里发起关联。',
  provider_already_linked: '当前账号已绑定此平台；如需更换请先解绑，再重新发起绑定。',
  last_login_method_protected: '这是你当前最后一种登录方式，不能解绑。请先绑定其他平台或设置账号密码后再试。',
  provider_disabled: '该平台暂未启用，无法发起绑定或登录。',
  provider_unknown: '平台标识无法识别，请刷新页面后重试。',
  synthetic_email_not_linkable: '占位邮箱不能作为账号关联依据。请绑定平台登录或设置真实登录方式。',
  identity_revision_conflict: '账号状态刚刚发生变化，绑定信息已过期。已读取最新状态，请重试。',
  precondition_failed: '当前状态不满足解绑前置条件，请刷新后重试。',
  not_authorized: '当前账号没有执行此身份操作的权限。',
  // BA-4 §7: production registration gate (IDENTITY_REGISTRATION_ENABLED=false).
  registration_closed: '注册暂未开放，请稍后再试。',
});

export class CommunityIdentityError extends Error {
  readonly code: IdentityErrorCode;
  readonly status: number;
  readonly requestId?: string;
  readonly detailCode?: string;
  readonly serverMessage?: string;
  constructor(code: IdentityErrorCode, status = 0, requestId?: string, detailCode?: string, serverMessage?: string) {
    super(IDENTITY_ERROR_MESSAGES[code]);
    this.name = 'CommunityIdentityError';
    this.code = code;
    this.status = status;
    if (requestId !== undefined) this.requestId = requestId;
    if (detailCode !== undefined) this.detailCode = detailCode;
    if (serverMessage !== undefined) this.serverMessage = serverMessage;
  }
}

// The single gateway from a raw failure payload to the UI: only bodies accepted
// by the frozen parseIdentityError become CommunityIdentityError; anything else
// returns null so the caller keeps its generic transport handling.
export function parseIdentityFailure(value: unknown, status = 0, requestId?: string): CommunityIdentityError | null {
  const body = parseIdentityError(value);
  if (!body) return null;
  return new CommunityIdentityError(body.error.code, status, requestId, body.error.detailCode ?? undefined, body.error.message);
}

export interface CommunityIdentityOperationOptions {
  expectedAuthorId: string;
  expectedEpoch: number;
  signal?: AbortSignal;
}

export interface CommunityIdentityLinkStartOptions extends CommunityIdentityOperationOptions {
  // ADR §6 hard constraint: linking is an explicit flow gated by a recent
  // password step-up. The proof is minted by port.stepUp (intent-bound to
  // kind 'link' + this provider) and sent opaquely under IDENTITY_STEPUP_HEADER.
  stepUpProof?: string;
}

export interface CommunityIdentityUnlinkOptions extends CommunityIdentityOperationOptions {
  expectedIamRevision: number;
  // Unlink commands carry the same intent-bound proof gate (kind 'unlink').
  stepUpProof?: string;
}

// Step-up proof shape mirror of the frozen parseIdentityStepUpReceipt
// PROOF_PATTERN: opaque dotted token, each side 16..1024 base64url characters.
// Used only for pre-flight client validation of a proof before it is replayed
// in a command header; the receipt itself is always accepted through the
// frozen parser.
const STEP_UP_PROOF_PATTERN = /^[A-Za-z0-9_-]{16,1024}\.[A-Za-z0-9_-]{16,1024}$/;

export function isStepUpProofShape(value: unknown): value is string {
  return typeof value === 'string' && STEP_UP_PROOF_PATTERN.test(value);
}

export { IDENTITY_ENDPOINTS, IDENTITY_STEPUP_HEADER };

export const IDENTITY_STEP_UP_DETAIL_MESSAGES: Readonly<Record<string, string>> = Object.freeze({
  step_up_missing: '此操作需要先完成密码二次验证。',
  step_up_invalid: '密码二次验证已失效，请重新验证。',
  step_up_stale: '密码二次验证已过期，请重新验证。',
  password_mismatch: '密码不正确，请重试。',
});

export function identityStepUpDetailMessage(detailCode: string | undefined): string | null {
  return detailCode ? IDENTITY_STEP_UP_DETAIL_MESSAGES[detailCode] ?? null : null;
}

// Session-bound port implemented by createCommunitySessionV2. All verbs ride
// the session continuity machinery; status and unlink are bound to the trusted
// actor, so the caller never passes an identity by hand. The step-up proof is
// intent-bound: kind 'link' proofs replay only against linkStart, kind 'unlink'
// proofs only against the unlink command for the same provider.
export interface CommunityIdentityPort {
  status(options: CommunityIdentityOperationOptions): Promise<IdentityLinkStatus>;
  stepUp(password: string, intent: IdentityStepUpIntent, options: CommunityIdentityOperationOptions): Promise<string>;
  startLink(provider: IdentityProviderId, options: CommunityIdentityLinkStartOptions): Promise<IdentityLinkStartReceipt>;
  unlink(provider: IdentityProviderId, options: CommunityIdentityUnlinkOptions): Promise<IdentityUnlinkReceipt>;
}

// ---- Provider face helpers (frozen IDENTITY_PROVIDER_IDS order is the UI order) ----

export const IDENTITY_PROVIDER_LABELS: Readonly<Record<IdentityProviderId, string>> = Object.freeze({
  google: 'Google', microsoft: 'Microsoft', bilibili: '哔哩哔哩', qq: 'QQ',
  wechat: '微信', xiaohongshu: '小红书', github: 'GitHub',
});

export const IDENTITY_ADAPTER_LABELS: Readonly<Record<'official' | 'generic' | 'custom', string>> = Object.freeze({
  official: '官方接入', generic: '通用 OAuth', custom: '预留适配',
});

export function identityProviderLabel(provider: IdentityProviderId): string {
  return IDENTITY_PROVIDER_LABELS[provider];
}

export function identityProviderFace(face: readonly IdentityProviderPublic[] | null | undefined, provider: IdentityProviderId): IdentityProviderPublic | null {
  return face?.find(item => item.id === provider) ?? null;
}

export function identityLinkFor(status: IdentityLinkStatus | null, provider: IdentityProviderId): IdentityLinkItem | null {
  return status?.links.find(item => item.provider === provider) ?? null;
}

// The seven buttons always render in frozen order; a provider absent from the
// face reads as "configuration not read yet" instead of being hidden.
export function identityProvidersByOrder(face: readonly IdentityProviderPublic[] | null | undefined): IdentityProviderPublic[] {
  return IDENTITY_PROVIDER_IDS.map(id => identityProviderFace(face, id) ?? {
    id, name: IDENTITY_PROVIDER_LABELS[id], adapter: IDENTITY_PROVIDER_ADAPTERS[id], enabled: false,
    reason: '平台配置尚未读取，暂不可用。',
  });
}

export function identityLinkedProviders(status: IdentityLinkStatus | null): ReadonlySet<IdentityProviderId> {
  return new Set(status ? status.links.map(item => item.provider) : []);
}

// A provider is bindable when it is enabled and not already linked to this actor.
export function identityLinkCandidates(status: IdentityLinkStatus | null): IdentityProviderId[] {
  if (!status) return [];
  const linked = identityLinkedProviders(status);
  return IDENTITY_PROVIDER_IDS.filter(id => {
    const face = identityProviderFace(status.providers, id);
    return !!face && face.enabled && !linked.has(id);
  });
}

// The last login method is unlink-protected server-side (contract §4.1); the UI
// mirrors the same rule so the button is disabled before any request is made.
export function identityUnlinkBlockedReason(item: IdentityLinkItem): string | null {
  return item.isLastLoginMethod ? IDENTITY_ERROR_MESSAGES.last_login_method_protected : null;
}

export function identityErrorCodeTitle(code: IdentityErrorCode): string {
  const titles: Record<IdentityErrorCode, string> = {
    account_not_linked: '平台账号未关联', provider_already_linked: '平台已绑定', last_login_method_protected: '最后登录方式保护',
    provider_disabled: '平台未启用', provider_unknown: '平台无法识别', synthetic_email_not_linkable: '占位邮箱不可关联',
    identity_revision_conflict: '绑定状态已更新', precondition_failed: '前置条件不满足', not_authorized: '没有操作权限',
    registration_closed: '注册暂未开放',
  };
  return titles[code];
}

// ---- Legacy pre-login provider face mapping (anonymous login entry) ----
// The anonymous sign-in entry cannot read the authenticated identity status, so
// it maps the existing /api/auth/providers face into the frozen
// IdentityProviderPublic shape using IDENTITY_PROVIDER_IDS/ADAPTERS. Unknown
// provider ids are dropped; the panel still renders the frozen seven.
export interface LegacyAuthProviderEntry {
  id: string;
  name: string;
  enabled: boolean;
  reason: string | null;
}

export function identityProvidersFaceFromLegacy(value: unknown): IdentityProviderPublic[] | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const providers = (value as { providers?: unknown }).providers;
  if (!Array.isArray(providers)) return null;
  const face: IdentityProviderPublic[] = [];
  for (const entry of providers) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null;
    const item = entry as LegacyAuthProviderEntry;
    if (typeof item.id !== 'string' || typeof item.enabled !== 'boolean') return null;
    if (!(IDENTITY_PROVIDER_IDS as readonly string[]).includes(item.id)) continue;
    if (item.reason !== null && (typeof item.reason !== 'string' || item.reason.trim() !== item.reason)) return null;
    const id = item.id as IdentityProviderId;
    face.push({
      id,
      name: typeof item.name === 'string' && item.name.trim() ? item.name : IDENTITY_PROVIDER_LABELS[id],
      adapter: IDENTITY_PROVIDER_ADAPTERS[id],
      enabled: item.enabled,
      reason: item.reason,
    });
  }
  return face;
}

export function identityLinkedAtLabel(linkedAt: string, formatter: Intl.DateTimeFormat): string {
  const time = Date.parse(linkedAt);
  return Number.isFinite(time) ? formatter.format(time) : linkedAt;
}
