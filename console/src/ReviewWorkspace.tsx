import { lazy, Suspense, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useCustomMutation, useInvalidate, useList } from '@refinedev/core';
import { ADMIN_COMMAND_LIMITS, ADMIN_COMMAND_JSON_SCHEMAS } from '@lwcc/contracts/v2';
import type { AdminIdentity, ModerationItem } from '@lwcc/contracts/v2';
import type { PostEditModerationItem } from '@lwcc/contracts/posts-edit-v2';
import { AdminApiError } from './host-ports.ts';
import { canAccess } from './host-ports.ts';
import type { DashboardLinkPort } from '@lwcc/console-sdk';
import { BatchCommandPanel, updateBatchSelection } from './BatchCommandPanel.tsx';
import type { BatchController } from './batch-controller.ts';
import { ModerationActions } from './ModerationActions.ts';
import type { ReviewAction } from './ModerationActions.ts';
import {
  isUnsubmittedCurrent,
  initialModerationItem,
  POST_EDIT_META,
  postEditAuthorizationTarget,
} from './post-edit-domain.ts';
import type { PostEditReviewRecord } from './post-edit-domain.ts';
import type { PostEditController } from './post-edit-controller.ts';
import type { PostEditSelection } from './PostEditReviewPanel.tsx';
import type { PostEditReviewAction } from './post-edit-transport.ts';
import type { ReviewController } from '@lwcc/console-sdk';
import type { PreparedReview, ReviewInput, ReviewReceipt } from './moderation-transport.ts';
import { PostMediaComparisonPanel } from './PostMediaComparisonPanel.tsx';
import './review.css';
import './post-edit-review.css';

const PostEditReviewPanel = lazy(async () => {
  const module = await import('./PostEditReviewPanel.tsx');
  return { default: module.PostEditReviewPanel };
});

const labels: Record<ReviewAction, string> = { approve: '批准该修订', reject: '驳回该修订', flag: '标记有害内容', hide: '隐藏公开内容', restore: '恢复公开' };
const stages = { idle: '等待选择', preparing: '正在准备命令与二次验证', unavailable: '二次验证尚未就绪', password: '验证操作者密码',
  verified: '等待最终确认', sending: '正在提交原命令', unknown: '结果待确认', conflict: '目标修订已变化', expired: '二次验证已到期', success: '服务端已确认', error: '操作未完成' };
const flagReasons = ADMIN_COMMAND_JSON_SCHEMAS.FlagPostRequest.properties.reasonCode.enum;
type Mode = 'all' | 'pre' | 'post' | 'approved' | 'published' | 'hidden';
type Selection = { item: ModerationItem; action: ReviewAction };
const batchActions: readonly ReviewAction[] = ['approve', 'reject', 'flag'];
const errorLabels: Record<string, string> = {
  validation_failed: '请检查审核理由、作者反馈和输入格式。', forbidden: '当前权限已发生变化，请重新检查工作区。',
  unauthenticated: '管理会话已结束，请重新登录。', identity_changed: '操作者身份已变化，请重新读取当前工作区。',
  step_up_required: '本次命令需要有效的密码二次验证。', conflict: '服务端修订已变化，请读取当前事实后重新确认。',
  expired: '本次二次验证已到期。', binding_expired: '本次二次验证已到期。', timeout: '请求超时，请根据当前操作状态继续确认。',
  invalid_response: '服务端回执未通过核验，请保留原操作确认结果。', service_unavailable: '服务暂时不可用，请稍后检查。',
  quota_exceeded: '请求频率较高，请稍后重试。', session_changed: '管理会话已变化，请重新读取工作区。',
  not_found: '未找到目标记录或接口，请刷新后重试。',
  cancelled: '本地请求已取消。', aborted: '本地请求已取消。', contract_mismatch: '管理服务等待兼容的 v2 契约。',
};

function stateLabel(item: ModerationItem) {
  return item.status === 'hidden' ? '已隐藏 · 待恢复'
    : item.reviewState === 'approved' ? '已公开 · 已批准'
      : item.status === 'published' ? '已公开 · 待核' : '私有 · 待审';
}

function postEditStateLabel(item: PostEditModerationItem) {
  return `${item.current.reviewState} · ${item.status}`;
}

const revisionActionLabels: Record<PostEditReviewAction, string> = {
  approve: '批准当前修订',
  reject: '驳回当前修订',
  flag: '标记有害内容',
  hide: '隐藏帖子',
  restore: '恢复公开',
};
const revisionActionOrder = ['approve', 'reject', 'flag', 'hide', 'restore'] as const;

export function reviewModeFilters(activeMode: Mode) {
  return [
    { field: 'kind', operator: 'eq' as const, value: 'post' },
    ...(activeMode === 'published' || activeMode === 'hidden'
      ? [{ field: 'status', operator: 'eq' as const, value: activeMode }]
      : [
        { field: 'reviewState', operator: 'eq' as const,
          value: activeMode === 'approved' ? 'approved' : 'pending_review' },
        ...(activeMode === 'all' ? [] : [{
          field: 'status',
          operator: 'eq' as const,
          value: activeMode === 'pre' ? 'pending_review' : 'published',
        }]),
      ]),
  ];
}

function RevisionActions({ identity, item, onAction, busy = false }: {
  identity: AdminIdentity;
  item: PostEditModerationItem;
  onAction: (action: PostEditReviewAction) => void;
  busy?: boolean;
}) {
  const target = postEditAuthorizationTarget(item);
  return <div className="actions post-edit-actions">
    {revisionActionOrder.map(action => canAccess(identity, 'moderation', action, target)
      ? <button key={action} type="button" className="button" disabled={busy}
        data-post-edit-action={action} onClick={() => {
          if (!busy && canAccess(identity, 'moderation', action, target)) onAction(action);
        }}>{revisionActionLabels[action]}</button>
      : null)}
  </div>;
}

function normalizeReviewRecord(record: PostEditReviewRecord | ModerationItem): PostEditReviewRecord {
  return record.kind === 'initial' || record.kind === 'revision'
    ? record
    : { kind: 'initial', post: record, id: record.id };
}

const idlePostEditSnapshot: ReturnType<PostEditController['getSnapshot']> = Object.freeze({
  stage: 'idle',
  operation: null,
  input: null,
  expiresAt: null,
  error: null,
  receipt: null,
  finalDispatched: false,
  readinessReason: null,
  historicalReceipt: null,
  lookup: { phase: 'idle' as const, error: null },
});
const subscribeToNothing = () => () => {};
const readIdlePostEditSnapshot = () => idlePostEditSnapshot;

export function ReviewWorkspace({ identity, controller, batchController, postEditController, linkPort }: {
  identity: AdminIdentity;
  controller: ReviewController<ReviewInput, PreparedReview, ReviewReceipt>;
  batchController: BatchController;
  postEditController?: PostEditController;
  // 跨模块端口由壳的模块视图注入；无壳环境（测试/独立渲染）为 undefined。
  linkPort?: DashboardLinkPort | null;
}) {
  const snapshot = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot);
  const batchSnapshot = useSyncExternalStore(batchController.subscribe, batchController.getSnapshot, batchController.getSnapshot);
  const postEditSnapshot = useSyncExternalStore(
    postEditController?.subscribe ?? subscribeToNothing,
    postEditController?.getSnapshot ?? readIdlePostEditSnapshot,
    postEditController?.getSnapshot ?? readIdlePostEditSnapshot,
  );
  const [mode, setMode] = useState<Mode>('all');
  const [page, setPage] = useState(1);
  const [selection, setSelection] = useState<Selection | null>(null);
  const [postEditSelection, setPostEditSelection] = useState<PostEditSelection | null>(null);
  const [selectedIds, setSelectedIds] = useState<readonly string[]>([]);
  const [reason, setReason] = useState('');
  const [feedback, setFeedback] = useState('');
  const [reasonCode, setReasonCode] = useState<'spam' | 'harmful' | 'other'>('harmful');
  const [dispositionRef, setDispositionRef] = useState('');
  const [cancelConfirm, setCancelConfirm] = useState(false);
  const [recovering, setRecovering] = useState(false);
  const [localNotice, setLocalNotice] = useState('');
  const password = useRef<HTMLInputElement>(null);
  const panel = useRef<HTMLElement>(null);
  const batchFocusFallback = useRef<HTMLDivElement>(null);
  const postEditReturnFocus = useRef<HTMLElement | null>(null);
  const mounted = useRef(true);
  const recoveryToken = useRef(0);
  const lastReceipt = useRef<ReviewReceipt | null>(null);
  const invalidate = useInvalidate();
  const finalMutation = useCustomMutation();
  const activeMode = (mode === 'approved' || mode === 'published' || mode === 'hidden') && identity.role !== 'admin' ? 'all' : mode;
  const { query, result } = useList<PostEditReviewRecord | ModerationItem, AdminApiError>({ resource: 'moderation',
    filters: reviewModeFilters(activeMode),
    pagination: { currentPage: page, pageSize: 20 }, sorters: [{ field: 'submittedAt', order: 'asc' }],
    meta: POST_EDIT_META, queryOptions: { retry: false }, errorNotification: false });
  const operation = snapshot.operation;
  const singlePending = controller.hasPending() || snapshot.stage === 'preparing' || snapshot.stage === 'sending';
  const postEditPending = postEditController?.hasPending()
    || postEditSnapshot.stage === 'preparing' || postEditSnapshot.stage === 'sending';
  const batchPending = batchController.hasPending() || batchSnapshot.operation !== null;
  const sharedPending = singlePending || postEditPending || batchPending || recovering;
  const panelActive = Boolean(selection) || Boolean(operation) || Boolean(postEditSelection);
  const rowLocked = sharedPending || panelActive;
  const formLocked = sharedPending || Boolean(operation);
  const target = operation?.item ?? selection?.item;
  const action = operation?.action ?? selection?.action;
  const authorized = Boolean(target && action && canAccess(identity, 'moderation', action, target));
  const canRecover = snapshot.stage === 'conflict' || snapshot.stage === 'expired' && !snapshot.finalDispatched;
  const selectionQueryUpdatedAt = useRef(query.dataUpdatedAt);
  const records = result.data.map(normalizeReviewRecord);
  const selectedItems = result.data.filter((item) => selectedIds.includes(item.id));
  const selectedInitialItems = selectedItems.flatMap((record) => {
    const item = initialModerationItem(normalizeReviewRecord(record));
    return item && selectedIds.includes(item.id) ? [item] : [];
  });

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      ++recoveryToken.current;
      controller.clear();
      postEditController?.clear();
    };
  }, [controller, postEditController]);
  useEffect(() => {
    if (snapshot.stage !== 'password' && password.current) password.current.value = '';
    if (snapshot.stage === 'password') password.current?.focus();
    return () => { if (password.current) password.current.value = ''; };
  }, [snapshot.stage]);
  useEffect(() => {
    if (snapshot.stage !== 'success' || !snapshot.receipt || lastReceipt.current === snapshot.receipt) return;
    lastReceipt.current = snapshot.receipt;
    void invalidate({ resource: 'moderation', invalidates: ['list', 'detail'] });
    if (snapshot.operation) void invalidate({ resource: 'performance-policies', id: snapshot.operation.item.performanceId, invalidates: ['detail'] });
  }, [snapshot.stage, snapshot.receipt, snapshot.operation, invalidate]);
  useEffect(() => {
    if (!selection) return;
    panel.current?.focus();
  }, [selection]);
  useEffect(() => {
    if (selectionQueryUpdatedAt.current === query.dataUpdatedAt) return;
    selectionQueryUpdatedAt.current = query.dataUpdatedAt;
    setSelectedIds([]);
  }, [query.dataUpdatedAt]);
  useEffect(() => {
    setSelectedIds([]);
  }, [activeMode, page]);
  useEffect(() => {
    if (batchSnapshot.operation) setSelectedIds([]);
  }, [batchSnapshot.operation]);

  function select(item: ModerationItem, nextAction: ReviewAction) {
    if (rowLocked || selectedIds.length > 0 || !canAccess(identity, 'moderation', nextAction, item)) return;
    controller.clear(); finalMutation.mutation.reset();
    postEditController?.clear();
    setSelection({ item, action: nextAction }); setReason(''); setFeedback(''); setReasonCode('harmful');
    setDispositionRef(''); setCancelConfirm(false); setLocalNotice('');
  }
  function selectRevision(item: PostEditModerationItem, nextAction: PostEditReviewAction) {
    const target = postEditAuthorizationTarget(item);
    if (!postEditController || rowLocked || selectedIds.length > 0
      || !canAccess(identity, 'moderation', nextAction, target)) return;
    postEditReturnFocus.current = document.activeElement instanceof HTMLElement
      && document.activeElement.isConnected ? document.activeElement : null;
    controller.clear();
    finalMutation.mutation.reset();
    postEditController.clear();
    setSelection(null);
    setPostEditSelection({ item, action: nextAction });
    setCancelConfirm(false);
    setLocalNotice('');
  }
  function toggleBatchSelection(item: ModerationItem, index: number) {
    if (sharedPending || selection || operation || postEditSelection || index >= ADMIN_COMMAND_LIMITS.batchItems
      || !batchActions.some((candidate) => canAccess(identity, 'moderation', candidate, item))) return;
    setSelectedIds((selected) => updateBatchSelection(selected, item.id));
  }
  function close() {
    ++recoveryToken.current;
    setRecovering(false);
    if (password.current) password.current.value = '';
    controller.clear(); finalMutation.mutation.reset(); setSelection(null); setDispositionRef(''); setCancelConfirm(false); setLocalNotice('');
  }
  async function prepare() {
    if (!selection || sharedPending || !canAccess(identity, 'moderation', selection.action, selection.item)) return;
    setLocalNotice('');
    const trimmedRef = dispositionRef.trim();
    await controller.begin({ item: selection.item, action: selection.action, reason,
      ...(selection.action === 'reject' ? { authorFeedback: feedback } : {}),
      ...(selection.action === 'flag' ? { reasonCode } : {}),
      ...(selection.action === 'restore' && trimmedRef ? { dispositionRef: trimmedRef } : {}) });
  }
  async function verify() {
    const input = password.current;
    if (!input || !authorized || snapshot.stage !== 'password') return;
    const value = input.value;
    input.value = '';
    try { await controller.verifyPassword(value); }
    finally { input.value = ''; }
  }
  function sendFinal() {
    if (!authorized || !operation || finalMutation.mutation.isPending || !['verified', 'unknown', 'success'].includes(snapshot.stage)) return;
    finalMutation.mutate({ url: 'moderation-command', method: 'post', values: { handle: operation.handle },
      errorNotification: false, successNotification: false });
  }
  async function reread() {
    if (!canRecover || !operation || recovering) return;
    const captured = operation;
    const token = ++recoveryToken.current;
    const current = () => {
      const state = controller.getSnapshot();
      return mounted.current && token === recoveryToken.current && state.operation === captured
        && (state.stage === 'conflict' || state.stage === 'expired' && !state.finalDispatched);
    };
    setRecovering(true); setLocalNotice('');
    try {
      const refreshed = await query.refetch();
      if (!current()) return;
      if (refreshed.error) { setLocalNotice('读取当前队列失败，请稍后重试。原命令仍保留。'); return; }
      const latestRecord = refreshed.data?.data
        .map(normalizeReviewRecord)
        .find((item) => item.id === captured.item.id && item.kind === 'initial');
      const latest = latestRecord?.kind === 'initial' ? latestRecord.post : undefined;
      if (!latest || !canAccess(identity, 'moderation', captured.action, latest)) {
        setLocalNotice('当前列表中已无可执行的同一目标。可关闭面板，检查最新审核状态。'); return;
      }
      controller.clear(); finalMutation.mutation.reset();
      setSelection({ item: latest, action: captured.action });
      setLocalNotice('已读取当前内容与状态修订，理由和反馈已保留。请重新确认并准备新命令。');
    } catch {
      if (current()) setLocalNotice('读取当前队列失败，请稍后重试。原命令仍保留。');
    } finally { if (mounted.current && token === recoveryToken.current) setRecovering(false); }
  }

  return <>
    <div className="workspace-toolbar review-toolbar" ref={batchFocusFallback} tabIndex={-1}
      data-review-focus-fallback="batch"><div className="segmented" aria-label="审核可见性">
      {([['all', '全部待核'], ['pre', '发布前待审'], ['post', '已公开待核'],
        ...(identity.role === 'admin' ? [['approved', '已批准公开'], ['published', '全部已公开'], ['hidden', '已隐藏']] : [])] as [Mode, string][])
        .map(([value, label]) => <button type="button" key={value} data-review-mode={value}
          aria-pressed={activeMode === value} disabled={rowLocked}
          onClick={() => { setSelectedIds([]); setMode(value); setPage(1); }}>{label}</button>)}
    </div><span className="mono">INITIAL + REPLACEMENT / REVIEW</span></div>
    <p className="fine-print">initial 帖沿用原单项/批量流程；replacement 只在独立面板完整复读。当前服务端页最多批量选择 {ADMIN_COMMAND_LIMITS.batchItems} 个 initial 项。</p>

    <BatchCommandPanel identity={identity} controller={batchController} selectedItems={selectedInitialItems}
      singlePending={Boolean(selection) || Boolean(postEditSelection) || singlePending || postEditPending || recovering}
      onClearSelection={() => setSelectedIds([])}
      fallbackFocus={batchFocusFallback} />

    {(selection || operation) && authorized && <section className="review-command" ref={panel} tabIndex={-1} aria-labelledby="review-command-title" data-review-stage={snapshot.stage}>
      <div className="card-meta"><span className="pill chili">单项审核</span><span className="mono">{stages[snapshot.stage]}</span></div>
      <h2 id="review-command-title">{labels[action!]}</h2>
      <dl className="record-details"><div><dt>目标帖子</dt><dd>{target!.id}</dd></div><div><dt>审核状态</dt><dd>{stateLabel(target!)}</dd></div>
        <div><dt>正文 / 状态修订</dt><dd>{target!.revision} / {target!.stateRevision}</dd></div></dl>
      <PostMediaComparisonPanel postId={target!.id} />
      <form className="review-form" onSubmit={(event) => { event.preventDefault(); void prepare(); }}>
        <label htmlFor="review-reason">审核理由</label>
        <textarea id="review-reason" value={reason} onChange={(event) => setReason(event.target.value)} required maxLength={ADMIN_COMMAND_LIMITS.reasonCharacters} readOnly={formLocked} rows={3} />
        {action === 'reject' && <><label htmlFor="review-feedback">给作者的反馈</label><textarea id="review-feedback" value={feedback}
          onChange={(event) => setFeedback(event.target.value)} required maxLength={ADMIN_COMMAND_LIMITS.authorFeedbackCharacters} readOnly={formLocked} rows={3} /></>}
        {action === 'flag' && <><label htmlFor="review-reason-code">内容标记类别</label><select id="review-reason-code" value={reasonCode} disabled={formLocked}
          onChange={(event) => setReasonCode(event.target.value as typeof reasonCode)}>{flagReasons.map((code) => <option key={code} value={code}>{code === 'spam' ? '垃圾内容' : code === 'harmful' ? '有害内容' : '其他'}</option>)}</select></>}
        {action === 'restore' && <><label htmlFor="review-disposition-ref">关联举报 / 申诉 ID（可选）</label><input id="review-disposition-ref" type="text"
          value={dispositionRef} onChange={(event) => setDispositionRef(event.target.value)} readOnly={formLocked}
          placeholder="如 open appealId 或 triaging reportId" /></>}
        {!sharedPending && snapshot.stage !== 'success' && <button className="button primary" disabled={!reason.trim() || action === 'reject' && !feedback.trim() || recovering}>确认目标并准备二次验证</button>}
      </form>
      {operation && <div className="command-facts"><p className="eyebrow">FROZEN COMMAND / 本次确认</p>
        <dl className="record-details"><div><dt>正文 / 状态 CAS</dt><dd>{operation.command.targetContentRevision} / {operation.command.expectedStateRevision}</dd></div>
          {'expectedPolicyRevision' in operation.command && <><div><dt>公演政策修订</dt><dd>{operation.command.expectedPolicyRevision}</dd></div><div><dt>全局审核修订</dt><dd>{operation.command.expectedGlobalModerationRevision}</dd></div></>}
          <div><dt>原操作键</dt><dd className="review-key">{operation.key}</dd></div>
          {snapshot.expiresAt !== null && <div><dt>固定到期时间</dt><dd><time dateTime={new Date(snapshot.expiresAt).toISOString()}>{new Date(snapshot.expiresAt).toLocaleString()}</time></dd></div>}
        </dl></div>}
      {snapshot.stage === 'password' && <form className="review-form password-form" onSubmit={(event) => { event.preventDefault(); void verify(); }}>
        <label htmlFor="review-password">验证当前操作者密码</label><input ref={password} id="review-password" type="password" name="review-password" autoComplete="current-password" minLength={12} maxLength={128} required />
        <p className="fine-print">原样验证输入的空格和 Unicode；提交后立即清空输入框。</p><button className="button primary">验证密码</button>
      </form>}
      <div className="review-status" role="status" aria-live="polite">
        <strong>{stages[snapshot.stage]}</strong>
        {snapshot.stage === 'preparing' && <p>正在读取当前政策和二次验证服务状态。</p>}
        {snapshot.stage === 'verified' && <p>请核对目标、理由与政策修订，然后提交本次原命令。</p>}
        {snapshot.stage === 'unavailable' && <p>{snapshot.readinessReason === 'password_credentials_unavailable' ? '当前账户未配置可用密码凭据，请联系账户服务。' : '密码二次验证服务尚未就绪，请稍后重试。'} 当前队列仍可只读检查。</p>}
        {snapshot.stage === 'unknown' && <p>提交结果尚待确认。保留本次原命令和原操作键，点击下方按钮向服务端确认；请勿以新操作重复提交。</p>}
        {snapshot.stage === 'expired' && <p>{snapshot.finalDispatched ? '业务命令已派发，请保留原操作确认结果。' : '本次验证已结束。重新读取当前事实后，再明确准备新命令。'}</p>}
        {snapshot.stage === 'conflict' && <p>服务端内容或状态已变化。理由与作者反馈已保留，重新读取当前事实后再次确认。</p>}
        {snapshot.error && <p className="review-error">{errorLabels[snapshot.error.code] ?? '操作暂未完成，请检查当前状态后继续。'}</p>}
        {snapshot.error?.requestId && <p className="request-id">请求编号：{snapshot.error.requestId}</p>}
        {localNotice && <p>{localNotice}</p>}
      </div>
      {snapshot.receipt && snapshot.stage === 'success' && <div className="review-receipt"><p className="eyebrow">PERSISTED RECEIPT / 已确认</p><dl className="record-details">
        <div><dt>操作编号</dt><dd>{snapshot.receipt.operationId}</dd></div><div><dt>服务端动作</dt><dd>{snapshot.receipt.action}</dd></div>
        <div><dt>正文 / 状态修订</dt><dd>{snapshot.receipt.contentRevision} / {snapshot.receipt.stateRevision}</dd></div>
        <div><dt>结果</dt><dd>{snapshot.receipt.status} · {snapshot.receipt.replayed ? '原键重放确认' : '首次持久化'}</dd></div></dl>
        {linkPort !== undefined && linkPort !== null && <button type="button" className="button" onClick={() => {
          // 类型化跨模块链接：目标模块 + 资源类型 + 资源 ID（站点上下文由端口注入）。
          linkPort.open({ module: 'audit', resourceType: 'post', resourceId: snapshot.receipt!.postId });
        }}>查看该帖管理审计 ↗</button>}</div>}
      <div className="actions">
        {(snapshot.stage === 'verified' || snapshot.stage === 'unknown') && <button type="button" className="button primary" disabled={finalMutation.mutation.isPending} onClick={sendFinal}>{snapshot.stage === 'unknown' ? '使用原操作键确认结果' : '最终确认并提交'}</button>}
        {snapshot.stage === 'success' && <button type="button" className="button" disabled={finalMutation.mutation.isPending} onClick={sendFinal}>重新读取原键回执</button>}
        {canRecover && <button type="button" className="button" disabled={recovering} onClick={() => { void reread(); }}>{recovering ? '正在读取当前事实' : '读取当前事实并重新确认'}</button>}
        <button type="button" className="button" onClick={() => { if (sharedPending) setCancelConfirm(true); else close(); }}>{sharedPending ? '取消 / 放弃本地操作' : '关闭操作面板'}</button>
      </div>
      {cancelConfirm && <div className="review-cancel" role="group" aria-label="确认放弃本地操作"><p>{snapshot.finalDispatched ? '命令已派发，退出会清除本地原键确认入口；服务端结果仍需后续检查。确认放弃本地操作？' : '确认取消本次验证并清除本地操作？'}</p>
        <div className="actions"><button type="button" className="button" onClick={() => setCancelConfirm(false)}>继续当前操作</button><button type="button" className="button primary" onClick={close}>确认放弃并清理</button></div></div>}
    </section>}

    {postEditSelection && postEditController && <Suspense fallback={<section className="empty-panel" role="status">
      正在加载帖子修订审核面板...
    </section>}>
      <PostEditReviewPanel identity={identity} controller={postEditController}
        selection={postEditSelection}
        externallyBusy={singlePending || batchPending || recovering || Boolean(selection)}
        onSelectionChange={setPostEditSelection}
        onClose={() => setPostEditSelection(null)}
        returnFocus={postEditReturnFocus}
        fallbackFocus={batchFocusFallback} />
    </Suspense>}

    {query.isFetching ? <section className="empty-panel" role="status">正在读取审核队列...</section> : query.error ? <section className="empty-panel" role="status"><h2>队列读取失败</h2><p>{query.error.message}</p><button type="button" className="button" onClick={() => { void query.refetch(); }}>重新读取队列</button></section>
      : records.length === 0 ? <section className="empty-panel"><p className="eyebrow">QUEUE / EMPTY</p><h2>当前范围没有审核记录</h2><p>此空态来自服务端返回的真实队列。</p></section>
        : <div className="review-list">{records.map((record) => {
          if (record.kind === 'revision') {
            const item = record.post;
            const current = item.current;
            const unsubmitted = isUnsubmittedCurrent(current);
            return <article className="review-card post-edit-review-card"
              key={`${item.postId}:revision:${current.revision}:${item.stateRevision}`}
              data-review-row-kind="revision"
              data-post-edit-controller={postEditController ? 'ready' : 'missing'}>
              <div className="card-meta">
                <span className="pill">{postEditStateLabel(item)}</span>
                <span className="mono">REVISION {current.revision} / STATE {item.stateRevision}</span>
              </div>
              {unsubmitted ? <section className="post-edit-row-note post-edit-skeleton"
                data-unsubmitted-skeleton="true">
                <strong>未提交私稿</strong>
                <p>服务端仅返回 revision 与 reviewState；正文、封面、政策及作者反馈不进入列表。</p>
              </section> : <p className="content-body">{current.body}</p>}
              <dl className="record-details">
                <div><dt>公演 ID</dt><dd>{item.performanceId}</dd></div>
                <div><dt>资源 ID</dt><dd>{item.postId}</dd></div>
                <div><dt>公开修订</dt><dd>{item.public?.revision ?? '无公开内容'}</dd></div>
                <div><dt>首次公开</dt><dd>{item.firstPublishedAt ?? '—'}</dd></div>
              </dl>
              <p className="post-edit-row-note">replacement 只进入独立审核面板，不显示批量选择，也不会写入旧 batch 协议。</p>
              <RevisionActions identity={identity} item={item}
                busy={rowLocked || selectedIds.length > 0}
                onAction={(value) => selectRevision(item, value)} />
            </article>;
          }

          const item = record.post;
          const initialItems = records.flatMap((candidate) => {
            const initial = initialModerationItem(candidate);
            return initial ? [initial] : [];
          });
          const batchIndex = initialItems.findIndex((candidate) => candidate.id === item.id);
          const canBatchSelect = batchActions.some((candidate) => canAccess(identity, 'moderation', candidate, item));
          const batchDisabled = rowLocked || batchIndex >= ADMIN_COMMAND_LIMITS.batchItems
            || !canBatchSelect
            || selectedIds.length >= ADMIN_COMMAND_LIMITS.batchItems && !selectedIds.includes(item.id);
          return <article className={`review-card${selectedIds.includes(item.id) ? ' batch-selected' : ''}`}
            key={`${item.id}:initial:${item.revision}:${item.stateRevision}`}
            data-review-row-kind="initial" data-batch-selected={selectedIds.includes(item.id)}>
            <div className="card-meta"><span className="pill">{stateLabel(item)}</span><span className="mono">CONTENT {item.revision} / STATE {item.stateRevision}</span></div>
            <p className="content-body">{item.body}</p>
            <dl className="record-details"><div><dt>公演 ID</dt><dd>{item.performanceId}</dd></div><div><dt>资源 ID</dt><dd>{item.id}</dd></div><div><dt>提交时间</dt><dd>{item.submittedAt}</dd></div></dl>
            <div className="batch-select-control">
              <label><input type="checkbox" data-batch-select={item.id} checked={selectedIds.includes(item.id)}
                disabled={batchDisabled} onChange={() => toggleBatchSelection(item, batchIndex)} />
                <span>{canBatchSelect ? `选择第 ${batchIndex + 1} 项用于批量审核` : '当前身份没有该项目可用的批量动作'}</span></label>
              {batchIndex >= ADMIN_COMMAND_LIMITS.batchItems && <span className="fine-print">超过当前页批量上限，不可选择。</span>}
            </div>
            <ModerationActions identity={identity} item={item} busy={rowLocked || selectedIds.length > 0}
              onAction={(value) => select(item, value)} />
          </article>;
        })}</div>}
    {query.isSuccess && <div className="pagination"><span>服务端总数 {result.total} · 第 {page} 页</span>
      <button type="button" className="button" data-review-refresh="page"
        disabled={query.isFetching} onClick={() => { void query.refetch(); }}>刷新本页</button>
      <button type="button" className="button" disabled={rowLocked || page === 1 || query.isFetching}
        onClick={() => { setSelectedIds([]); setPage(page - 1); }}>上一页</button>
      <button type="button" className="button" disabled={rowLocked || page * 20 >= (result.total ?? 0) || query.isFetching}
        onClick={() => { setSelectedIds([]); setPage(page + 1); }}>下一页</button></div>}
  </>;
}
