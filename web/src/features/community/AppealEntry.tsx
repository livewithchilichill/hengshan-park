// Author appeal entry gates, composer validation, and submission UI.
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import type { RefObject } from 'react';
import {
  APPEAL_LIMITS,
  APPEAL_REASONS,
} from '@lwcc/contracts/appeals-v2';
import type {
  AppealCaseState,
  AppealReason,
  AppealReceipt,
  AppealTarget,
  SubmitAppealCommand,
} from '@lwcc/contracts/appeals-v2';
import type { OwnComment } from '@lwcc/contracts/comments-write-v2';
import type { OwnPostRevisionView } from '@lwcc/contracts/posts-edit-v2';
import type { OwnPost } from '@lwcc/contracts/v2';
import type { CommunitySessionPort, CommunitySessionSnapshot } from '../../lib/community-session-v2';
import { AppealLocalError, discoverAppealCapabilities } from './appeals-client';
import { appealTargetKey } from './appeals-pending';
import type { AppealPendingStore, AppealWriter } from './appeals-pending';
import type { AppealWriterState } from './appeals-write';
import { useCommunityFeedback } from './NoteFeedback';
import { trackReceiptFocus } from './receipt-focus';

export const APPEAL_REASON_LABELS: Record<AppealReason, string> = {
  misapplied_policy: '规则适用有误',
  context_misunderstood: '上下文被误解',
  factual_error: '事实认定有误',
  technical_issue: '技术或系统问题',
  other: '其他理由',
};

export const APPEAL_STATE_LABELS: Record<AppealCaseState, string> = {
  submitted: '已提交',
  under_review: '复核中',
  upheld: '申诉支持 · 已恢复',
  dismissed: '申诉驳回 · 终态',
};

export function canAppealInitialPost(
  post: Pick<OwnPost, 'status' | 'reviewState'> & { holdKind?: string | null },
): boolean {
  if ((post.status as string) === 'deleted'
    || post.holdKind === 'author_delete_hold'
    || post.holdKind === 'hidden_root_suppression') {
    return false;
  }
  return post.status === 'rejected' || post.status === 'hidden';
}

export function canAppealPostRevision(
  revision: Pick<OwnPostRevisionView, 'status' | 'current'> & { holdKind?: string | null },
): boolean {
  if ((revision.status as string) === 'deleted'
    || revision.holdKind === 'author_delete_hold'
    || revision.holdKind === 'hidden_root_suppression') {
    return false;
  }
  return revision.status === 'hidden'
    || (revision.status === 'published' && revision.current.reviewState === 'rejected');
}

export function canAppealOwnComment(
  comment: Pick<OwnComment, 'status' | 'reviewState'> & {
    deletedAt?: string | null;
    holdKind?: string | null;
    hiddenRootSuppressed?: boolean;
  },
): boolean {
  if (comment.status === 'deleted'
    || (comment.deletedAt !== undefined && comment.deletedAt !== null)
    || comment.holdKind === 'author_delete_hold'
    || comment.holdKind === 'hidden_root_suppression'
    || comment.hiddenRootSuppressed === true) {
    return false;
  }
  return comment.status === 'hidden' || comment.reviewState === 'rejected';
}

export function isAppealDeadlineExpired(
  decisionAtIso: string | null | undefined,
  nowMs: number = Date.now(),
): boolean {
  if (!decisionAtIso) return false;
  const parsed = Date.parse(decisionAtIso);
  if (!Number.isFinite(parsed)) return false;
  return nowMs - parsed > APPEAL_LIMITS.deadlineMs;
}

export function appealExplanationIssue(explanation: string): string | null {
  if (/[\uD800-\uDFFF]/u.test(explanation)) return '申诉说明含无效代理字符。';
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(explanation)) return '申诉说明含非法控制字符。';
  if (explanation !== explanation.normalize('NFC')) return '申诉说明字符需满足 NFC 规范化。';
  const codePoints = [...explanation].length;
  if (codePoints < 1 || explanation.trim().length === 0) return '申诉说明必填。';
  if (codePoints > APPEAL_LIMITS.explanationCodePoints) {
    return `申诉说明最多 ${APPEAL_LIMITS.explanationCodePoints} 字。`;
  }
  return null;
}

export function appealDuplicateOpenMessage(state: string): string {
  return state === 'under_review'
    ? '该目标已有复核中的申诉案件。'
    : '该目标已有申诉记录，当前状态为“已提交”。';
}

export function appealReceiptMessage(receipt: Pick<AppealReceipt, 'replayed'>): string {
  return receipt.replayed ? '已确认原申诉提交。' : '申诉已提交。';
}

export interface AppealEntryViewProps {
  idPrefix: string;
  label: string;
  expanded: boolean;
  deadlineExpired?: boolean;
  reason: AppealReason | null;
  explanation: string;
  explanationIssue: string | null;
  canSubmit: boolean;
  busy: boolean;
  unconfirmed: boolean;
  receipt: AppealReceipt | null;
  duplicateOpen: Readonly<{ appealId: string; state: string }> | null;
  errorMessage: string | null;
  capabilitiesError: string | null;
  onExpand: () => void;
  onReasonChange: (reason: AppealReason) => void;
  onExplanationChange: (explanation: string) => void;
  onSubmit: (trigger: HTMLButtonElement) => void;
  onConfirmOriginal: (trigger: HTMLButtonElement) => void;
  onAcknowledge: () => void;
  onClose: () => void;
  onDiscard: () => void;
  formRef?: RefObject<HTMLDivElement | null>;
  receiptRef?: RefObject<HTMLElement | null>;
}

export function AppealEntryView({
  idPrefix,
  label,
  expanded,
  deadlineExpired = false,
  reason,
  explanation,
  explanationIssue,
  canSubmit,
  busy,
  unconfirmed,
  receipt,
  duplicateOpen,
  errorMessage,
  capabilitiesError,
  onExpand,
  onReasonChange,
  onExplanationChange,
  onSubmit,
  onConfirmOriginal,
  onAcknowledge,
  onClose,
  onDiscard,
  formRef,
  receiptRef,
}: AppealEntryViewProps) {
  if (!expanded) {
    return (
      <button
        type="button"
        className="community-appeal-trigger"
        onClick={onExpand}
        aria-label={`${label}此内容`}
      >
        {label}
      </button>
    );
  }

  const codePoints = [...explanation].length;
  const radioName = `${idPrefix}-appeal-reason`;
  const explanationId = `${idPrefix}-appeal-explanation`;
  const countId = `${idPrefix}-appeal-count`;

  return (
    <div ref={formRef} className="community-appeal-form" role="group" aria-label="申诉表单" aria-busy={busy}>
      {receipt && (
        <section ref={receiptRef} className="community-appeal-receipt" tabIndex={-1}
          role="status" aria-live="polite" aria-atomic="true"
          aria-labelledby={`${idPrefix}-receipt-title`} data-appeal-receipt>
          <h5 id={`${idPrefix}-receipt-title`}>申诉已提交</h5>
          <p>编号：{receipt.appealId}</p>
          <button type="button" onClick={onClose}>关闭</button>
        </section>
      )}

      {!receipt && deadlineExpired && (
        <div className="community-appeal-expired" role="status">
          <p>已超过 14 天申诉期限，无法针对本次决定提交申诉。</p>
          <button type="button" onClick={onClose}>关闭</button>
        </div>
      )}

      {!receipt && !deadlineExpired && (
        <>
          {duplicateOpen && (
            <div className="community-appeal-duplicate" role="alert">
              <p>
                {appealDuplicateOpenMessage(duplicateOpen.state)}
                （编号：{duplicateOpen.appealId}，状态：
                {duplicateOpen.state === 'under_review' ? '复核中' : '已提交'}）。
              </p>
              <button type="button" onClick={onAcknowledge}>知道了</button>
            </div>
          )}

          {!duplicateOpen && (
            <>
              <fieldset className="community-appeal-reasons" disabled={busy || unconfirmed}>
                <legend>选择申诉理由</legend>
                {APPEAL_REASONS.map(item => (
                  <label key={item} className="community-appeal-reason">
                    <input
                      type="radio"
                      name={radioName}
                      value={item}
                      checked={reason === item}
                      onChange={() => onReasonChange(item)}
                      disabled={busy || unconfirmed}
                    />
                    <span>{APPEAL_REASON_LABELS[item]}</span>
                  </label>
                ))}
              </fieldset>

              <div className="community-appeal-explanation">
                <label htmlFor={explanationId}>申诉说明（必填，纯文本 ≤500 字，不支持附件或链接）</label>
                <textarea
                  id={explanationId}
                  value={explanation}
                  maxLength={APPEAL_LIMITS.explanationCodePoints * 2}
                  onChange={e => onExplanationChange(e.target.value)}
                  disabled={busy || unconfirmed}
                  aria-describedby={countId}
                  rows={3}
                />
                <small id={countId} aria-live="polite">
                  {codePoints}/{APPEAL_LIMITS.explanationCodePoints}
                </small>
                {explanation.length > 0 && explanationIssue && (
                  <p className="community-appeal-error" role="alert">{explanationIssue}</p>
                )}
              </div>

              {capabilitiesError && <p className="community-appeal-error" role="alert">{capabilitiesError}</p>}
              {errorMessage && !unconfirmed && <p className="community-appeal-error" role="alert">{errorMessage}</p>}

              {unconfirmed && (
                <div className="community-appeal-unconfirmed" role="alert">
                  <p>申诉提交结果尚未确认。可使用原操作标识查询结果或重试。</p>
                  <button type="button" onClick={event => onConfirmOriginal(event.currentTarget)}
                    aria-disabled={busy}>{busy ? '确认中…' : '确认重试'}</button>
                  <button type="button" onClick={onDiscard}>放弃</button>
                </div>
              )}

              {!unconfirmed && (
                <div className="community-appeal-actions">
                  <button type="button" onClick={event => onSubmit(event.currentTarget)}
                    disabled={!canSubmit && !busy} aria-disabled={!canSubmit || busy}>
                    {busy ? '提交中…' : '提交申诉'}
                  </button>
                  <button type="button" onClick={onClose} disabled={busy}>取消</button>
                </div>
              )}
            </>
          )}
        </>
      )}
    </div>
  );
}

export interface AppealEntryProps {
  target: AppealTarget;
  port: CommunitySessionPort;
  snapshot: CommunitySessionSnapshot;
  store: AppealPendingStore;
  decisionAt?: string | null;
  label?: string;
}

export function AppealEntry({
  target,
  port,
  snapshot,
  store,
  decisionAt,
  label = '申诉',
}: AppealEntryProps) {
  const idPrefix = useId().replace(/:/g, '');
  const [expanded, setExpanded] = useState(false);
  const [reason, setReason] = useState<AppealReason | null>(null);
  const [explanation, setExplanation] = useState('');
  const [ratePolicyRevision, setRatePolicyRevision] = useState<number | null>(null);
  const [capabilitiesError, setCapabilitiesError] = useState<string | null>(null);
  const [writerState, setWriterState] = useState<AppealWriterState | null>(null);
  const writerRef = useRef<AppealWriter | null>(null);
  const formRef = useRef<HTMLDivElement>(null);
  const receiptRef = useRef<HTMLElement>(null);
  const announcedReceiptRef = useRef<string | null>(null);
  const receiptFocusTrackerRef = useRef<ReturnType<typeof trackReceiptFocus> | null>(null);
  const feedback = useCommunityFeedback();

  const authenticated = snapshot.isAuthenticated && snapshot.status === 'ready' && snapshot.author !== null;
  const key = appealTargetKey(target);
  const hasPending = authenticated && store.peek(target) !== null;
  const needWriter = authenticated && (expanded || hasPending);
  const deadlineExpired = isAppealDeadlineExpired(decisionAt);

  useEffect(() => {
    if (!expanded || !authenticated || deadlineExpired) return;
    let cancelled = false;
    discoverAppealCapabilities(port, { expectedAuthorId: snapshot.author!.id, expectedEpoch: snapshot.epoch })
      .then(cap => {
        if (!cancelled) {
          setRatePolicyRevision(cap.ratePolicy.revision);
          setCapabilitiesError(null);
        }
      })
      .catch(() => {
        if (!cancelled) setCapabilitiesError('申诉服务暂时不可用，请稍后重试。');
      });
    return () => { cancelled = true; };
  }, [expanded, authenticated, deadlineExpired, port, snapshot.author?.id, snapshot.epoch]);

  useEffect(() => {
    if (!needWriter) {
      writerRef.current = null;
      setWriterState(null);
      return;
    }
    const writer = store.acquire(target, { expectedAuthorId: snapshot.author!.id, expectedEpoch: snapshot.epoch });
    writerRef.current = writer;
    const initial = writer.getSnapshot();
    setWriterState(initial);
    if (initial.unconfirmed || initial.receipt || initial.duplicateOpen || initial.busy) setExpanded(true);
    const unsubscribe = writer.subscribe(() => setWriterState(writer.getSnapshot()));
    return () => {
      unsubscribe();
      writerRef.current = null;
    };
  }, [needWriter, store, key, snapshot.author?.id, snapshot.epoch]);

  useEffect(() => {
    if (!expanded || typeof document === 'undefined') return;
    const form = formRef.current;
    if (!form) return;
    const tracker = trackReceiptFocus(form);
    receiptFocusTrackerRef.current = tracker;
    return () => {
      tracker.dispose();
      if (receiptFocusTrackerRef.current === tracker) receiptFocusTrackerRef.current = null;
    };
  }, [authenticated, expanded]);

  useEffect(() => {
    const receipt = writerState?.receipt;
    if (!receipt || announcedReceiptRef.current === receipt.operationId) return;
    announcedReceiptRef.current = receipt.operationId;
    const shouldFocus = expanded && receiptFocusTrackerRef.current?.release() === true;
    feedback.show({ message: appealReceiptMessage(receipt) });
    if (shouldFocus) receiptRef.current?.focus({ preventScroll: true });
  }, [expanded, writerState?.receipt, feedback]);

  const explanationIssue = appealExplanationIssue(explanation);
  const canSubmit = !deadlineExpired
    && reason !== null
    && ratePolicyRevision !== null
    && explanationIssue === null
    && writerState !== null
    && !writerState.busy
    && !writerState.unconfirmed;

  const handleSubmit = useCallback((trigger: HTMLButtonElement) => {
    if (!canSubmit || !writerRef.current || reason === null || ratePolicyRevision === null) return;
    receiptFocusTrackerRef.current?.arm(trigger);
    const command: SubmitAppealCommand = {
      reason,
      explanation: explanation.normalize('NFC'),
      expectedRatePolicyRevision: ratePolicyRevision,
    };
    writerRef.current.write({ target, command }).catch(() => {});
  }, [canSubmit, reason, explanation, ratePolicyRevision, target]);

  const handleConfirmOriginal = useCallback((trigger: HTMLButtonElement) => {
    const writer = writerRef.current;
    if (!writer || writer.getSnapshot().busy) return;
    receiptFocusTrackerRef.current?.arm(trigger);
    writer.confirmOriginal().catch(() => {});
  }, []);

  const handleAcknowledge = useCallback(() => {
    writerRef.current?.acknowledgeRecovery();
  }, []);

  const handleDiscard = useCallback(() => {
    receiptFocusTrackerRef.current?.release();
    store.discard(target);
    setExpanded(false);
    setReason(null);
    setExplanation('');
    setWriterState(null);
  }, [store, target]);

  const handleClose = useCallback(() => {
    receiptFocusTrackerRef.current?.release();
    const snap = writerRef.current?.getSnapshot();
    const keepPending = snap !== null && snap !== undefined && (snap.unconfirmed || snap.busy);
    if (!keepPending) store.discard(target);
    setExpanded(false);
    setReason(null);
    setExplanation('');
    if (!keepPending) setWriterState(null);
  }, [store, target]);

  if (!authenticated) return null;

  const errorMessage = writerState?.error && !writerState.unconfirmed
    && !(writerState.error instanceof AppealLocalError && writerState.error.code === 'duplicate_open')
    ? writerState.error.message
    : null;

  return (
    <AppealEntryView
      idPrefix={idPrefix}
      label={label}
      expanded={expanded}
      deadlineExpired={deadlineExpired}
      reason={reason}
      explanation={explanation}
      explanationIssue={explanationIssue}
      canSubmit={canSubmit}
      busy={writerState?.busy ?? false}
      unconfirmed={writerState?.unconfirmed ?? false}
      receipt={writerState?.receipt ?? null}
      duplicateOpen={writerState?.duplicateOpen ?? null}
      errorMessage={errorMessage}
      capabilitiesError={capabilitiesError}
      onExpand={() => setExpanded(true)}
      onReasonChange={setReason}
      onExplanationChange={setExplanation}
      onSubmit={handleSubmit}
      onConfirmOriginal={handleConfirmOriginal}
      onAcknowledge={handleAcknowledge}
      onClose={handleClose}
      onDiscard={handleDiscard}
      formRef={formRef}
      receiptRef={receiptRef}
    />
  );
}
