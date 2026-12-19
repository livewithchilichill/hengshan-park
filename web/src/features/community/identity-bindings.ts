// S6-ID-W2-COMMUNITY account binding controller.
// Reader pattern (own-posts-v2): a subscribable state machine bound to the
// trusted session context; every transport verb goes through the frozen
// CommunityIdentityPort, every error through the frozen identity error domain.
import type {
  IdentityLinkItem, IdentityLinkStatus, IdentityProviderId, IdentityStepUpIntentKind,
} from '@lwcc/contracts/identity-v2';
import { CommunityIdentityError, identityLinkFor, identityUnlinkBlockedReason } from '../../lib/community-identity-v2';
import { CommunitySessionError } from '../../lib/community-session-v2';
import type { CommunityOperationOptions, CommunitySessionPort } from '../../lib/community-session-v2';
import type { CommunityIdentityPort } from '../../lib/community-identity-v2';

export interface IdentityBindingsState {
  status: IdentityLinkStatus | null;
  loading: boolean;
  error: Error | null;
  busyProvider: IdentityProviderId | null;
  // Armed unlink confirmation: the CAS command is only issued on confirmUnlink.
  pendingUnlink: IdentityProviderId | null;
  // Provider whose unlink hit identity_revision_conflict; retried against the
  // freshly reloaded status revision.
  conflictProvider: IdentityProviderId | null;
  notice: string | null;
  // Set once an authorizeUrl redirect has been issued for a link start.
  navigating: boolean;
  identityUnavailable: boolean;
  // ADR §6: explicit commands are step-up gated. When a link start or unlink
  // confirm is rejected for a missing/stale proof, the password re-verification
  // form arms with the command intent (kind + provider) the proof is bound to.
  stepUp: { provider: IdentityProviderId; kind: IdentityStepUpIntentKind } | null;
  stepUpBusy: boolean;
}

function failure(error: unknown): Error {
  return error instanceof Error ? error : new CommunitySessionError('service_unavailable');
}

function current(port: CommunitySessionPort, context: CommunityOperationOptions): boolean {
  const snapshot = port.getSnapshot();
  return snapshot.isAuthenticated && snapshot.author?.id === context.expectedAuthorId && snapshot.epoch === context.expectedEpoch;
}

function immutable<T>(value: T): T {
  if (value && typeof value === 'object') {
    for (const child of Object.values(value)) immutable(child);
    Object.freeze(value);
  }
  return value;
}

export const IDENTITY_BINDINGS_READY_MESSAGE = '绑定状态来自本人账号的实时记录；只展示掩码后的平台指纹，原文不会离开服务端。';

export function createIdentityBindingsReader(port: CommunitySessionPort, context: CommunityOperationOptions,
  options: { navigate?: (authorizeUrl: string) => void } = {}) {
  context = { expectedAuthorId: context.expectedAuthorId, expectedEpoch: context.expectedEpoch, signal: context.signal };
  const navigate = options.navigate ?? ((authorizeUrl: string) => { window.location.assign(authorizeUrl); });
  let state: IdentityBindingsState = {
    status: null, loading: false, error: null, busyProvider: null, pendingUnlink: null,
    conflictProvider: null, notice: null, navigating: false, identityUnavailable: !port.identity,
    stepUp: null, stepUpBusy: false,
  };
  let disposed = false;
  let controller: AbortController | null = null;
  const listeners = new Set<() => void>();
  function publish(update: Partial<IdentityBindingsState>) {
    state = { ...state, ...update };
    for (const listener of listeners) listener();
  }
  function clear() {
    controller?.abort(); controller = null;
    publish({ status: null, loading: false, error: null, busyProvider: null, pendingUnlink: null,
      conflictProvider: null, notice: null, navigating: false, stepUp: null, stepUpBusy: false });
  }
  const unsubscribe = port.subscribe(() => { if (!current(port, context)) clear(); });
  function identityPort(): CommunityIdentityPort | null {
    if (disposed || !port.identity) return null;
    return port.identity;
  }
  async function load() {
    if (disposed || !current(port, context)) return;
    const identity = identityPort();
    if (!identity) { publish({ identityUnavailable: true, loading: false, status: null }); return; }
    controller?.abort();
    const work = new AbortController(); controller = work;
    publish({ loading: true, identityUnavailable: false });
    try {
      const status = immutable(await identity.status({ ...context, signal: work.signal }));
      if (disposed || work.signal.aborted || !current(port, context)) return;
      // A CAS-conflict reload keeps its error and armed retry visible until the
      // next confirm resolves or the user dismisses; plain reloads clear errors.
      const keepConflict = state.conflictProvider;
      publish({ status, loading: false, error: keepConflict ? state.error : null, conflictProvider: keepConflict });
    } catch (error) {
      if (!disposed && !work.signal.aborted && current(port, context)) publish({ loading: false, error: failure(error) });
    }
  }
  // The step-up proof is intent-bound (kind + provider). When a gated command
  // is rejected for a missing/stale proof, the password form arms with exactly
  // the intent the replay will carry; the minted proof is passed explicitly to
  // that replay and never held beyond the submitStepUp call frame.
  function stepUpGate(failed: Error): boolean {
    return failed instanceof CommunityIdentityError && failed.code === 'precondition_failed'
      && !!failed.detailCode && failed.detailCode.startsWith('step_up');
  }
  async function link(provider: IdentityProviderId, replay: { stepUpProof?: string } = {}) {
    if (disposed || !current(port, context)) return;
    const identity = identityPort();
    if (!identity || state.busyProvider || state.stepUpBusy) throw new CommunitySessionError('conflict', 409);
    const work = new AbortController(); controller?.abort(); controller = work;
    publish({ busyProvider: provider, error: null, notice: null });
    try {
      const receipt = await identity.startLink(provider, { ...context, signal: work.signal, ...replay });
      if (disposed || work.signal.aborted || !current(port, context)) return;
      // authorizeUrl is consumed verbatim: no domain is prepended and no path is
      // rewritten, so any site-group callback origin stays the server's choice.
      publish({ busyProvider: null, navigating: true, stepUp: null });
      navigate(receipt.authorizeUrl);
    } catch (error) {
      const failed = failure(error);
      if (!disposed && work.signal.aborted) return;
      if (stepUpGate(failed)) {
        // The password re-verification form takes over; no transport error is shown.
        if (!disposed && current(port, context)) publish({ busyProvider: null, stepUp: { provider, kind: 'link' }, error: null });
        return;
      }
      if (!disposed && current(port, context)) publish({ busyProvider: null, error: failed });
      throw failed;
    }
  }
  async function submitStepUp(password: string) {
    if (disposed || !current(port, context)) return;
    const identity = identityPort();
    if (!identity || !state.stepUp || state.stepUpBusy) throw new CommunitySessionError('conflict', 409);
    const { provider, kind } = state.stepUp;
    const work = new AbortController(); controller?.abort(); controller = work;
    publish({ stepUpBusy: true, error: null, notice: null });
    try {
      const proof = await identity.stepUp(password, { kind, provider }, { ...context, signal: work.signal });
      if (disposed || work.signal.aborted || !current(port, context)) return;
      publish({ stepUp: null, stepUpBusy: false });
      if (kind === 'link') await link(provider, { stepUpProof: proof });
      else await confirmUnlink({ stepUpProof: proof });
    } catch (error) {
      const failed = failure(error);
      if (!disposed && work.signal.aborted) return;
      if (!disposed && current(port, context)) publish({ stepUpBusy: false, error: failed });
      throw failed;
    }
  }
  function requestUnlink(provider: IdentityProviderId) {
    if (disposed || !current(port, context)) return;
    const item = identityLinkFor(state.status, provider);
    if (!item) throw new CommunitySessionError('validation_failed');
    const blocked = identityUnlinkBlockedReason(item);
    if (blocked) { publish({ error: new CommunityIdentityError('last_login_method_protected'), pendingUnlink: null }); return; }
    publish({ pendingUnlink: provider, error: null, notice: null, conflictProvider: null });
  }
  function cancelUnlink() {
    if (disposed) return;
    publish({ pendingUnlink: null, conflictProvider: null });
  }
  async function confirmUnlink(replay: { stepUpProof?: string } = {}) {
    if (disposed || !current(port, context)) return;
    const identity = identityPort();
    const provider = state.pendingUnlink;
    if (!identity || !provider || state.busyProvider) throw new CommunitySessionError('conflict', 409);
    if (!state.status) throw new CommunitySessionError('unauthenticated', 401);
    const item = identityLinkFor(state.status, provider);
    if (!item) { publish({ pendingUnlink: null }); return; }
    const blocked = identityUnlinkBlockedReason(item);
    if (blocked) { publish({ error: new CommunityIdentityError('last_login_method_protected'), pendingUnlink: null }); return; }
    const work = new AbortController(); controller?.abort(); controller = work;
    publish({ busyProvider: provider, error: null, notice: null });
    try {
      const receipt = await identity.unlink(provider, { ...context, expectedIamRevision: state.status.iamRevision, signal: work.signal, ...replay });
      if (disposed || work.signal.aborted || !current(port, context)) return;
      publish({ busyProvider: null, pendingUnlink: null, conflictProvider: null, notice: `已解除绑定：${receipt.provider}（账号状态已更新到第 ${receipt.iamRevision} 版）。` });
      void load();
    } catch (error) {
      const failed = failure(error);
      if (!disposed && work.signal.aborted) return;
      if (!disposed && current(port, context)) {
        if (stepUpGate(failed)) {
          // Unlink is gated too: arm the form with the unlink intent and keep
          // the confirm armed so the verified replay reuses the same provider.
          publish({ busyProvider: null, stepUp: { provider, kind: 'unlink' }, error: null });
          return;
        }
        if (failed instanceof CommunityIdentityError && failed.code === 'identity_revision_conflict') {
          // CAS conflict: reload the authoritative revision and keep the confirm
          // armed so the next confirm issues a command against the fresh IAM revision.
          publish({ busyProvider: null, error: failed, conflictProvider: provider });
          void load();
        } else {
          publish({ busyProvider: null, error: failed });
        }
      }
      throw failed;
    }
  }
  return {
    getSnapshot: () => state,
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    load,
    link,
    requestUnlink,
    cancelUnlink,
    confirmUnlink,
    submitStepUp,
    cancelStepUp() {
      if (disposed) return;
      publish({ stepUp: null, stepUpBusy: false, error: null });
    },
    dismissError() { if (!disposed) publish({ error: null }); },
    dismissNotice() { if (!disposed) publish({ notice: null }); },
    dispose() { disposed = true; unsubscribe(); clear(); listeners.clear(); },
  };
}

// Pure decision helper: what the unlink control for one bound link should do.
export function identityUnlinkControl(item: IdentityLinkItem, state: Pick<IdentityBindingsState, 'pendingUnlink' | 'busyProvider'>): {
  kind: 'protected' | 'confirm' | 'armed' | 'busy';
  reason: string | null;
} {
  const blocked = identityUnlinkBlockedReason(item);
  if (blocked) return { kind: 'protected', reason: blocked };
  if (state.busyProvider === item.provider) return { kind: 'busy', reason: null };
  if (state.pendingUnlink === item.provider) return { kind: 'armed', reason: null };
  return { kind: 'confirm', reason: null };
}
