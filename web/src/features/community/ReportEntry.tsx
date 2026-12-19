import { useCallback, useEffect, useId, useRef, useState } from 'react';
import type { RefObject } from 'react';
import { REPORT_REASONS, REPORT_EVIDENCE_LIMITS } from '@lwcc/contracts/reports-v2';
import type { ReportReason, ReportReceipt, ReportTarget, SubmitReportCommand } from '@lwcc/contracts/reports-v2';
import type { CommunitySessionPort, CommunitySessionSnapshot } from '../../lib/community-session-v2';
import type { ReportWriterState } from './reports-write';
import { discoverReportCapabilities, ReportLocalError } from './reports-client';
import { reportTargetKey } from './reports-pending';
import type { ReportPendingStore, ReportWriter } from './reports-pending';
import { useCommunityFeedback } from './NoteFeedback';
import { trackReceiptFocus } from './receipt-focus';

const REASON_LABELS: Record<ReportReason, string> = {
  spam: '垃圾信息', harassment: '骚扰', hate: '仇恨言论', violence: '暴力',
  sexual: '色情', misinformation: '虚假信息', other: '其他',
};

export function reportNoteIssue(note: string): string | null {
  const codePoints = [...note].length;
  if (codePoints < 1) return '补充说明必填。';
  if (codePoints > REPORT_EVIDENCE_LIMITS.noteCodePoints) return `补充说明最多 ${REPORT_EVIDENCE_LIMITS.noteCodePoints} 字。`;
  if (note.includes('\u0000')) return '补充说明含非法字符。';
  if (note !== note.normalize('NFC')) return '补充说明字符需规范化。';
  return null;
}

export function reportDuplicateOpenMessage(state: string): string {
  if (state === 'triaging') return '该目标已有正在处理的举报案件，请勿重复提交。';
  if (state === 'received') return '该目标已有举报记录，当前状态为“已收到”，请勿重复提交。';
  return '该目标已有未结束的举报案件，请勿重复提交。';
}

export function reportReceiptMessage(receipt: Pick<ReportReceipt, 'state'>): string {
  return receipt.state === 'received' ? '举报已收到。' : '举报回执已确认。';
}

// Stateless view (P3-2) so form/receipt/duplicate/unconfirmed states are testable
// via renderToStaticMarkup with real DTO shapes, mirroring CommentWriterView.
export interface ReportEntryViewProps {
  idPrefix: string;
  label: string;
  expanded: boolean;
  reason: ReportReason | null;
  note: string;
  canSubmit: boolean;
  busy: boolean;
  unconfirmed: boolean;
  receipt: ReportReceipt | null;
  duplicateOpen: Readonly<{ reportId: string; state: string }> | null;
  errorMessage: string | null;
  capabilitiesError: string | null;
  onExpand: () => void;
  onReasonChange: (reason: ReportReason) => void;
  onNoteChange: (note: string) => void;
  onSubmit: (trigger: HTMLButtonElement) => void;
  onConfirmOriginal: (trigger: HTMLButtonElement) => void;
  onAcknowledge: () => void;
  onClose: () => void;
  onDiscard: () => void;
  formRef?: RefObject<HTMLDivElement | null>;
  receiptRef?: RefObject<HTMLElement | null>;
}

export function ReportEntryView({
  idPrefix, label, expanded, reason, note, canSubmit, busy, unconfirmed,
  receipt, duplicateOpen, errorMessage, capabilitiesError,
  onExpand, onReasonChange, onNoteChange, onSubmit, onConfirmOriginal, onAcknowledge, onClose, onDiscard,
  formRef, receiptRef,
}: ReportEntryViewProps) {
  if (!expanded) {
    return <button type="button" className="community-report-trigger" onClick={onExpand}
      aria-label={`${label}此内容`}>{label}</button>;
  }
  const noteCodePoints = [...note].length;
  const radioName = `${idPrefix}-reason`;
  const noteId = `${idPrefix}-evidence-note`;
  const noteCountId = `${idPrefix}-note-count`;

  return <div ref={formRef} className="community-report-form" role="group" aria-label="举报表单" aria-busy={busy}>
    {receipt && <section ref={receiptRef} className="community-report-receipt" tabIndex={-1}
      role="status" aria-live="polite" aria-atomic="true"
      aria-labelledby={`${idPrefix}-receipt-title`} data-report-receipt>
      <h5 id={`${idPrefix}-receipt-title`}>举报已收到</h5>
      <small>操作编号：{receipt.operationId}</small>
      <button type="button" onClick={onClose}>关闭</button>
    </section>}

    {!receipt && <>
      {duplicateOpen && <div className="community-report-duplicate" role="alert">
        <p>{reportDuplicateOpenMessage(duplicateOpen.state)}</p>
        <button type="button" onClick={onAcknowledge}>知道了</button>
      </div>}

      {!duplicateOpen && <>
        <fieldset className="community-report-reasons" disabled={busy || unconfirmed}>
          <legend>举报理由</legend>
          {REPORT_REASONS.map(r => {
            const id = `${radioName}-${r}`;
            return <label key={r} htmlFor={id} className="community-report-reason">
              <input id={id} type="radio" name={radioName} value={r} checked={reason === r}
                onChange={() => onReasonChange(r)} />
              <span>{REASON_LABELS[r]}</span>
            </label>;
          })}
        </fieldset>

        {reason === 'other' && <div className="community-report-evidence">
          <label htmlFor={noteId}>补充说明（必填，≤500字）</label>
          <textarea id={noteId} value={note} maxLength={REPORT_EVIDENCE_LIMITS.noteCodePoints * 2}
            onChange={e => onNoteChange(e.target.value)} disabled={busy || unconfirmed}
            aria-describedby={noteCountId} rows={3} />
          <small id={noteCountId} aria-live="polite">{noteCodePoints}/{REPORT_EVIDENCE_LIMITS.noteCodePoints}</small>
        </div>}

        {capabilitiesError && <p className="community-report-error" role="alert">{capabilitiesError}</p>}
        {errorMessage && !unconfirmed && <p className="community-report-error" role="alert">{errorMessage}</p>}

        {unconfirmed && <div className="community-report-unconfirmed" role="alert">
          <p>提交结果尚未确认。您可以使用原操作标识重试。</p>
          <button type="button" onClick={event => onConfirmOriginal(event.currentTarget)}
            aria-disabled={busy}>{busy ? '确认中…' : '确认重试'}</button>
          <button type="button" onClick={onDiscard}>放弃</button>
        </div>}

        {!unconfirmed && <div className="community-report-actions">
          <button type="button" onClick={event => onSubmit(event.currentTarget)}
            disabled={!canSubmit && !busy} aria-disabled={!canSubmit || busy}>
            {busy ? '提交中…' : '提交举报'}
          </button>
          <button type="button" onClick={onClose} disabled={busy}>取消</button>
        </div>}
      </>}
    </>}
  </div>;
}

export interface ReportEntryProps {
  target: ReportTarget;
  port: CommunitySessionPort;
  snapshot: CommunitySessionSnapshot;
  store: ReportPendingStore;
  label?: string;
}

export function ReportEntry({ target, port, snapshot, store, label = '举报' }: ReportEntryProps) {
  const idPrefix = useId();
  const [expanded, setExpanded] = useState(false);
  const [reason, setReason] = useState<ReportReason | null>(null);
  const [note, setNote] = useState('');
  const [ratePolicyRevision, setRatePolicyRevision] = useState<number | null>(null);
  const [capabilitiesError, setCapabilitiesError] = useState<string | null>(null);
  const [writerState, setWriterState] = useState<ReportWriterState | null>(null);
  const writerRef = useRef<ReportWriter | null>(null);
  const formRef = useRef<HTMLDivElement>(null);
  const receiptRef = useRef<HTMLElement>(null);
  const announcedReceiptRef = useRef<string | null>(null);
  const receiptFocusTrackerRef = useRef<ReturnType<typeof trackReceiptFocus> | null>(null);
  const feedback = useCommunityFeedback();

  const authenticated = snapshot.isAuthenticated && snapshot.status === 'ready' && snapshot.author !== null;
  const key = reportTargetKey(target);
  const hasPending = authenticated && store.peek(target) !== null;
  const needWriter = authenticated && (expanded || hasPending);

  useEffect(() => {
    if (!expanded || !authenticated) return;
    let cancelled = false;
    discoverReportCapabilities(port, { expectedAuthorId: snapshot.author!.id, expectedEpoch: snapshot.epoch })
      .then(cap => { if (!cancelled) { setRatePolicyRevision(cap.ratePolicy.revision); setCapabilitiesError(null); } })
      .catch(() => { if (!cancelled) setCapabilitiesError('举报服务暂时不可用，请稍后重试。'); });
    return () => { cancelled = true; };
  }, [expanded, authenticated, port, snapshot.author?.id, snapshot.epoch]);

  // P2-1: the store owns the writer lifecycle. Detaching here (unmount on window
  // collapse / scope change / return-to-feed) never disposes the pending command
  // or its Idempotency-Key; only trusted identity loss clears it via the store.
  useEffect(() => {
    if (!needWriter) { writerRef.current = null; setWriterState(null); return; }
    const writer = store.acquire(target, { expectedAuthorId: snapshot.author!.id, expectedEpoch: snapshot.epoch });
    writerRef.current = writer;
    const initial = writer.getSnapshot();
    setWriterState(initial);
    if (initial.unconfirmed || initial.receipt || initial.duplicateOpen || initial.busy) setExpanded(true);
    const unsubscribe = writer.subscribe(() => setWriterState(writer.getSnapshot()));
    return () => { unsubscribe(); writerRef.current = null; };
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
    feedback.show({ message: reportReceiptMessage(receipt) });
    if (shouldFocus) receiptRef.current?.focus({ preventScroll: true });
  }, [expanded, writerState?.receipt, feedback]);

  const noteValid = reportNoteIssue(note) === null;
  const canSubmit = reason !== null && ratePolicyRevision !== null
    && (reason !== 'other' || noteValid)
    && writerState !== null && !writerState.busy && !writerState.unconfirmed;

  const handleSubmit = useCallback((trigger: HTMLButtonElement) => {
    if (!canSubmit || !writerRef.current || reason === null || ratePolicyRevision === null) return;
    receiptFocusTrackerRef.current?.arm(trigger);
    const command: SubmitReportCommand = {
      reason,
      ...(reason === 'other' ? { evidence: { note: note.normalize('NFC') } } : {}),
      expectedRatePolicyRevision: ratePolicyRevision,
    };
    writerRef.current.write({ target, command }).catch(() => {});
  }, [canSubmit, reason, note, ratePolicyRevision, target]);

  const handleConfirmOriginal = useCallback((trigger: HTMLButtonElement) => {
    const writer = writerRef.current;
    if (!writer || writer.getSnapshot().busy) return;
    receiptFocusTrackerRef.current?.arm(trigger);
    writer.confirmOriginal().catch(() => {});
  }, []);
  const handleAcknowledge = useCallback(() => { writerRef.current?.acknowledgeRecovery(); }, []);

  const handleDiscard = useCallback(() => {
    receiptFocusTrackerRef.current?.release();
    store.discard(target);
    setExpanded(false); setReason(null); setNote(''); setWriterState(null);
  }, [store, target]);

  const handleClose = useCallback(() => {
    receiptFocusTrackerRef.current?.release();
    const snap = writerRef.current?.getSnapshot();
    const keepPending = snap !== null && snap !== undefined && (snap.unconfirmed || snap.busy);
    if (!keepPending) store.discard(target);
    setExpanded(false); setReason(null); setNote('');
    if (!keepPending) setWriterState(null);
  }, [store, target]);

  if (!authenticated) return null;

  const errorMessage = writerState?.error && !writerState.unconfirmed
    && !(writerState.error instanceof ReportLocalError && writerState.error.code === 'duplicate_open')
    ? writerState.error.message : null;

  return <ReportEntryView
    idPrefix={idPrefix} label={label} expanded={expanded} reason={reason} note={note}
    canSubmit={canSubmit} busy={writerState?.busy ?? false} unconfirmed={writerState?.unconfirmed ?? false}
    receipt={writerState?.receipt ?? null} duplicateOpen={writerState?.duplicateOpen ?? null}
    errorMessage={errorMessage} capabilitiesError={capabilitiesError}
    onExpand={() => setExpanded(true)} onReasonChange={setReason} onNoteChange={setNote}
    onSubmit={handleSubmit} onConfirmOriginal={handleConfirmOriginal} onAcknowledge={handleAcknowledge}
    onClose={handleClose} onDiscard={handleDiscard} formRef={formRef} receiptRef={receiptRef} />;
}
