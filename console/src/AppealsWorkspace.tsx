// Admin appeals workspace: queue filtering, masked detail inspection, and capability-gated step-up adjudication.
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useCustomMutation, useInvalidate, useList, useOne } from '@refinedev/core';
import type { AdminIdentity } from '@lwcc/contracts/v2';
import {
  APPEAL_CASE_STATES, APPEAL_DECISION_KINDS, APPEAL_LIMITS,
} from '@lwcc/contracts/appeals-v2';
import type {
  AdminAppealCapabilities, AdminAppealDetail, AppealActionReceipt,
  AppealAdminAction, AppealCaseState, AppealDecisionKind, AppealReason,
} from '@lwcc/contracts/appeals-v2';
import { AdminApiError } from './host-ports.ts';
import { canAccess } from './host-ports.ts';
import { sameAppealSnapshot } from './appeals-transport.ts';
import type { AppealsController } from './appeals-controller.ts';
import { PostMediaComparisonPanel } from './PostMediaComparisonPanel.tsx';
import './review.css';

type StateFilter = AppealCaseState | 'all';
type DecisionKindFilter = AppealDecisionKind | 'all';
type TargetKindFilter = 'post' | 'comment' | 'all';
type AppealRecord = AdminAppealDetail & { id: string };

const actionLabels: Record<AppealAdminAction, string> = {
  'appeals:triage': '认领入审',
  'appeals:review': '驳回申诉复审',
  'appeals:resolve': '隐藏申诉裁决',
};
const capabilityKeys: Record<AppealAdminAction, keyof AdminAppealCapabilities['capabilities']> = {
  'appeals:triage': 'triageAppeals',
  'appeals:review': 'reviewRejectedAppeals',
  'appeals:resolve': 'resolveHiddenAppeals',
};
const stageLabels = {
  idle: '等待选择裁决参数', preparing: '正在复读详情并准备命令', unavailable: '密码二次验证尚未就绪',
  password: '验证操作者密码', verified: '等待最终确认', sending: '正在提交原命令',
  unknown: '提交结果待确认', conflict: '当前详情已变化', expired: '二次验证已到期',
  success: '服务端已确认', error: '操作未完成',
} as const;
const errorLabels: Record<string, string> = {
  validation_failed: '请检查裁决理由、备注与输入格式。', forbidden: '当前权限或回避规则不允许此操作，请重新检查工作区。',
  unauthenticated: '管理会话已结束，请重新登录。', identity_changed: '操作者身份已变化，请重新读取工作区。',
  step_up_required: '本次命令需要有效的密码二次验证。', conflict: '服务端案件、目标或政策修订已变化，请读取当前详情后重新确认。',
  expired: '本次二次验证已到期。', binding_expired: '本次二次验证已到期。',
  timeout: '请求超时，请根据当前操作状态继续确认。', invalid_response: '服务端回执未通过核验，原操作仍需确认。',
  service_unavailable: '服务暂时不可用，稍后可继续确认原操作。', quota_exceeded: '请求频率较高，请稍后重试。',
  session_changed: '管理会话已变化，请重新读取工作区。', cancelled: '本地请求已取消。', aborted: '本地请求已取消。',
  contract_mismatch: '管理服务等待兼容的 v2 契约。', not_found: '当前操作或申诉案件尚未找到，原操作仍保留。',
};
const stateLabels: Record<AppealCaseState, string> = {
  submitted: '已提交', under_review: '审理中', upheld: '已支持', dismissed: '已驳回',
};
const decisionKindLabels: Record<AppealDecisionKind, string> = {
  rejected: '审核驳回申诉', hidden: '隐藏决定申诉',
};
const reasonLabels: Record<AppealReason, string> = {
  misapplied_policy: '政策适用偏差', context_misunderstood: '语境理解偏差',
  factual_error: '事实认定有误', technical_issue: '技术或系统问题', other: '其他理由',
};

function actionsForAppeal(item: AdminAppealDetail): readonly AppealAdminAction[] {
  if (item.state === 'submitted') {
    return item.decisionKind === 'rejected'
      ? ['appeals:triage', 'appeals:review']
      : ['appeals:triage', 'appeals:resolve'];
  }
  if (item.state === 'under_review') {
    return item.decisionKind === 'rejected' ? ['appeals:review'] : ['appeals:resolve'];
  }
  return [];
}

function targetLabel(target: AdminAppealDetail['target']): string {
  return target.kind === 'post' ? `帖子 ${target.postId}` : `评论 ${target.commentId}`;
}

export function AppealActionPanel({ identity, controller, selection, externallyBusy, onClose }: {
  identity: AdminIdentity;
  controller: AppealsController;
  selection: { item: AppealRecord; action: AppealAdminAction };
  externallyBusy: boolean;
  onClose: () => void;
}) {
  const snapshot = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot);
  const [displayed, setDisplayed] = useState<AdminAppealDetail>(selection.item);
  const [decision, setDecision] = useState<'uphold' | 'dismiss'>('uphold');
  const [note, setNote] = useState('');
  const [reason, setReason] = useState('');
  const [adoptRequired, setAdoptRequired] = useState(false);
  const [recovering, setRecovering] = useState(false);
  const [localNotice, setLocalNotice] = useState('');
  const [cancelConfirm, setCancelConfirm] = useState(false);
  const password = useRef<HTMLInputElement>(null);
  const panel = useRef<HTMLElement>(null);
  const lastReceipt = useRef<AppealActionReceipt | null>(null);
  const invalidate = useInvalidate();
  const finalMutation = useCustomMutation();
  const { query, result } = useOne<AppealRecord, AdminApiError>({
    resource: 'appeals',
    id: selection.item.appealId,
    queryOptions: { retry: false },
    errorNotification: false,
  });
  const latest = result ?? undefined;
  const operation = snapshot.operation;
  const action = operation?.action ?? selection.action;
  const capabilityGranted = snapshot.capabilities.phase === 'ready'
    && snapshot.capabilities.value !== null
    && snapshot.capabilities.value.capabilities[capabilityKeys[action]];
  const authorized = canAccess(identity, 'appeals', action, displayed) && capabilityGranted;
  const commandPending = snapshot.stage === 'preparing' || snapshot.stage === 'sending';
  const locked = externallyBusy || commandPending || recovering;
  const closeNeedsConfirmation = locked || Boolean(operation && snapshot.stage !== 'success');
  const formLocked = locked || Boolean(operation) || adoptRequired;
  const historicalReceipt = snapshot.historicalReceipt;
  const needsDecision = action === 'appeals:review' || action === 'appeals:resolve';
  const requiredText = needsDecision ? reason.trim().length > 0 : true;

  useEffect(() => { panel.current?.focus(); }, []);
  useEffect(() => {
    if (snapshot.stage !== 'password' && password.current) password.current.value = '';
    if (snapshot.stage === 'password') password.current?.focus();
    return () => { if (password.current) password.current.value = ''; };
  }, [snapshot.stage]);
  useEffect(() => {
    if (!latest || snapshot.stage === 'conflict') return;
    if (snapshot.stage === 'success') {
      setDisplayed(latest);
      setAdoptRequired(false);
      return;
    }
    setAdoptRequired(!sameAppealSnapshot(displayed, latest));
  }, [latest, snapshot.stage]);
  useEffect(() => {
    if (snapshot.stage !== 'success' || !historicalReceipt || lastReceipt.current === historicalReceipt) return;
    lastReceipt.current = historicalReceipt;
    void invalidate({ resource: 'appeals', invalidates: ['list'] });
    void query.refetch();
  }, [snapshot.stage, historicalReceipt, invalidate, query]);

  async function prepare() {
    if (locked || adoptRequired || !authorized || !latest || !requiredText
      || !canAccess(identity, 'appeals', selection.action, latest)) return;
    setLocalNotice('');
    const trimmedNote = note.trim();
    const trimmedReason = reason.trim();
    await controller.begin({
      item: latest,
      action: selection.action,
      ...(selection.action === 'appeals:triage' && trimmedNote ? { note: trimmedNote } : {}),
      ...(needsDecision ? { decision, reason: trimmedReason } : {}),
    });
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
    if (!authorized || !operation || finalMutation.mutation.isPending
      || !['verified', 'unknown', 'success'].includes(snapshot.stage)) return;
    finalMutation.mutate({
      url: 'appeals-command', method: 'post', values: { handle: operation.handle },
      errorNotification: false, successNotification: false,
    });
  }
  async function reread() {
    if (recovering) return;
    setRecovering(true);
    setLocalNotice('');
    try {
      const refreshed = await query.refetch();
      if (refreshed.error) {
        setLocalNotice('读取当前详情失败。原命令仍保留，服务端结果可在确认区继续查询。');
        return;
      }
      const next = refreshed.data?.data as AdminAppealDetail | undefined;
      if (!next || !canAccess(identity, 'appeals', action, next)) {
        setLocalNotice('当前详情不可见或当前身份已无对应权限。原命令仍保留。');
        return;
      }
      const nextConflict = !sameAppealSnapshot(displayed, next);
      setAdoptRequired(snapshot.stage === 'conflict' || nextConflict);
      setLocalNotice(nextConflict
        ? '已读取当前详情。请核对后明确采用该详情，再重新准备新命令。'
        : '当前详情与已展示快照一致。');
    } catch {
      setLocalNotice('读取当前详情失败。原命令仍保留。');
    } finally { setRecovering(false); }
  }
  function adoptLatest() {
    if (!latest || locked || !canAccess(identity, 'appeals', action, latest)) return;
    controller.clear();
    finalMutation.mutation.reset();
    setDisplayed(latest);
    setAdoptRequired(false);
    setLocalNotice('已显式采用当前详情。请核对后重新准备命令。');
  }
  function close() {
    if (password.current) password.current.value = '';
    controller.clear();
    finalMutation.mutation.reset();
    onClose();
  }

  return <section className="review-command" ref={panel} tabIndex={-1}
    aria-labelledby="appeal-command-title" data-appeal-stage={snapshot.stage}
    data-appeal-action={action}>
    <div className="card-meta"><span className="pill chili">申诉案件处理</span>
      <span className="mono">{stageLabels[snapshot.stage]}</span></div>
    <h2 id="appeal-command-title">{actionLabels[action]}</h2>

    {query.isFetching ? <section className="empty-panel" role="status">正在读取最新申诉详情...</section>
      : query.error ? <section className="empty-panel" role="alert">
        <strong>详情读取失败</strong><p>{query.error.message}</p>
        <button type="button" className="button" onClick={() => { void query.refetch(); }}>重新读取详情</button>
      </section>
        : latest ? <>
          {adoptRequired && <section className="empty-panel" role="alert" data-appeal-snapshot-conflict="true">
            <p className="eyebrow">SNAPSHOT CONFLICT</p>
            <h3>列表快照与当前详情不同</h3>
            <p>系统没有自动替换 CAS。请核对服务端当前详情，再明确采用它并重新准备命令。</p>
            <button type="button" className="button primary" disabled={recovering || locked} onClick={adoptLatest}>
              查看并采用当前详情
            </button>
          </section>}
          <dl className="record-details">
            <div><dt>申诉 ID</dt><dd>{latest.appealId}</dd></div>
            <div><dt>申诉目标</dt><dd>{targetLabel(latest.target)}</dd></div>
            <div><dt>所属帖子</dt><dd>{latest.postId}</dd></div>
            <div><dt>所属公演</dt><dd>{latest.performanceId}</dd></div>
            <div><dt>内容作者</dt><dd>{latest.authorId}</dd></div>
            <div><dt>决定类型</dt><dd>{decisionKindLabels[latest.decisionKind]}</dd></div>
            <div><dt>决定依据修订</dt><dd>{latest.decisionContentRevision} / {latest.decisionStateRevision}</dd></div>
            <div><dt>申诉理由</dt><dd>{reasonLabels[latest.reason]}</dd></div>
            <div><dt>案件状态</dt><dd>{stateLabels[latest.state]}</dd></div>
            <div><dt>案件 CAS</dt><dd>{latest.contentRevision} / {latest.stateRevision}</dd></div>
            <div><dt>目标当前状态</dt><dd>{latest.targetCurrentStatus} · {latest.targetCurrentReviewState}</dd></div>
            <div><dt>目标 CAS</dt><dd>{latest.targetContentRevision} / {latest.targetStateRevision}</dd></div>
            <div><dt>政策版本</dt><dd>P{latest.currentPerformancePolicyRevision} / G{latest.currentGlobalModerationRevision}</dd></div>
            <div><dt>创建时间</dt><dd><time dateTime={latest.createdAt}>{latest.createdAt}</time></dd></div>
            <div><dt>更新时间</dt><dd><time dateTime={latest.updatedAt}>{latest.updatedAt}</time></dd></div>
            <div><dt>申诉截止</dt><dd><time dateTime={latest.deadlineAt}>{latest.deadlineAt}</time></dd></div>
            {latest.decidedAt && <div><dt>裁决时间</dt><dd><time dateTime={latest.decidedAt}>{latest.decidedAt}</time></dd></div>}
            {latest.dispositionRef && <div><dt>关联处置单</dt><dd>{latest.dispositionRef}</dd></div>}
          </dl>
          <p className="appeal-explanation" data-appeal-explanation><strong>申诉说明：</strong>{latest.explanation}</p>
          <p className="appeal-target-snapshot" data-appeal-target-snapshot>
            <strong>目标正文快照：</strong>{latest.targetBodySnapshot ?? '（目标正文不可见或已删除）'}
          </p>
          {latest.targetAuthorFeedback && <p><strong>原驳回反馈：</strong>{latest.targetAuthorFeedback}</p>}
          {latest.resolutionNote && <p><strong>裁决/入审备注：</strong>{latest.resolutionNote}</p>}
          {latest.target.kind === 'post' && <PostMediaComparisonPanel postId={latest.postId} />}
        </> : null}

    {!adoptRequired && <form className="review-form" onSubmit={event => { event.preventDefault(); void prepare(); }}>
      {needsDecision && <>
        <label htmlFor="appeal-decision">复核裁决</label>
        <select id="appeal-decision" value={decision} disabled={formLocked}
          onChange={event => setDecision(event.target.value as 'uphold' | 'dismiss')}>
          <option value="uphold">{action === 'appeals:review' ? '支持申诉并重批准发布 (uphold)' : '支持申诉并解除隐藏恢复公开 (uphold)'}</option>
          <option value="dismiss">驳回申诉维持原决定 (dismiss)</option>
        </select>
        <label htmlFor="appeal-reason">裁决理由</label>
        <textarea id="appeal-reason" rows={3} required maxLength={APPEAL_LIMITS.reasonCodePoints}
          value={reason} onChange={event => setReason(event.target.value)} readOnly={formLocked} />
      </>}
      {action === 'appeals:triage' && <>
        <label htmlFor="appeal-note">入审备注（可选）</label>
        <textarea id="appeal-note" rows={3} maxLength={APPEAL_LIMITS.noteCodePoints}
          value={note} onChange={event => setNote(event.target.value)} readOnly={formLocked} />
      </>}
      {(!operation || ['unavailable', 'error', 'success'].includes(snapshot.stage)) &&
        <button className="button primary" disabled={locked || !authorized || !latest || !requiredText}>
          复读当前详情并准备二次验证
        </button>}
    </form>}

    {operation && <div className="command-facts">
      <p className="eyebrow">FROZEN COMMAND / 本次确认</p>
      <dl className="record-details">
        <div><dt>原操作键</dt><dd className="review-key">{operation.key}</dd></div>
        <div><dt>动作</dt><dd>{operation.action}</dd></div>
        <div><dt>案件 CAS</dt><dd>{operation.command.expectedContentRevision} / {operation.command.expectedStateRevision}</dd></div>
        {'targetExpectedContentRevision' in operation.command && <>
          <div><dt>目标 CAS</dt><dd>{operation.command.targetExpectedContentRevision} / {operation.command.targetExpectedStateRevision}</dd></div>
        </>}
        {snapshot.expiresAt !== null && <div><dt>固定到期时间</dt><dd><time dateTime={new Date(snapshot.expiresAt).toISOString()}>
          {new Date(snapshot.expiresAt).toLocaleString()}</time></dd></div>}
      </dl>
    </div>}

    {snapshot.stage === 'password' && authorized && <form className="review-form" onSubmit={event => { event.preventDefault(); void verify(); }}>
      <label htmlFor="appeal-password">输入管理密码以完成二次验证</label>
      <input id="appeal-password" ref={password} type="password" autoComplete="current-password" required />
      <button className="button primary">验证密码</button>
    </form>}

    {snapshot.stage === 'unavailable' && <p className="review-notice" role="status">
      {snapshot.readinessReason ?? '管理员密码二次验证尚未就绪，请联系系统管理员或稍后重试。'}
    </p>}

    {snapshot.error && <div className="review-error" role="alert" data-appeal-error={snapshot.error.code}>
      <strong>{errorLabels[snapshot.error.code] ?? '请求未能完成，请重试。'}</strong>
      <p>{snapshot.error.message}</p>
      {snapshot.error.requestId && <p className="request-id">请求编号：{snapshot.error.requestId}</p>}
    </div>}

    {snapshot.lookup.phase !== 'idle' && <div className="review-notice" role="status" data-appeal-lookup={snapshot.lookup.phase}>
      {snapshot.lookup.phase === 'checking' && '正在通过原操作键向服务端查询结果...'}
      {snapshot.lookup.phase === 'confirmed' && '原操作结果已从服务端确认。'}
      {snapshot.lookup.phase === 'failed' && `原操作结果查询未确认：${snapshot.lookup.error?.message ?? '请稍后继续使用原操作键查询。'}`}
    </div>}

    {localNotice && <p className="review-notice" role="status">{localNotice}</p>}

    {historicalReceipt && <div className="review-receipt" role="status" data-appeal-receipt={historicalReceipt.operationId}>
      <p className="eyebrow">RECEIPT / 服务端已确认</p>
      <dl className="record-details">
        <div><dt>操作编号</dt><dd>{historicalReceipt.operationId}</dd></div>
        <div><dt>申诉 ID</dt><dd>{historicalReceipt.appealId}</dd></div>
        <div><dt>案件状态</dt><dd>{stateLabels[historicalReceipt.state]}</dd></div>
        <div><dt>新案件修订</dt><dd>{historicalReceipt.contentRevision} / {historicalReceipt.stateRevision}</dd></div>
        <div><dt>目标状态</dt><dd>{historicalReceipt.targetStatus} · {historicalReceipt.targetReviewState}</dd></div>
        <div><dt>是否重放</dt><dd>{historicalReceipt.replayed ? '是（幂等重放）' : '否（首次应用）'}</dd></div>
      </dl>
    </div>}

    <div className="actions">
      {(snapshot.stage === 'verified' || snapshot.stage === 'unknown') &&
        <button type="button" className="button primary"
          disabled={finalMutation.mutation.isPending || !authorized} onClick={sendFinal}>
          {snapshot.stage === 'unknown' ? '使用原操作键确认结果' : '最终确认并提交'}
        </button>}
      {snapshot.stage === 'success' &&
        <button type="button" className="button"
          disabled={finalMutation.mutation.isPending || !authorized} onClick={sendFinal}>
          重新读取原操作回执
        </button>}
      {(['conflict', 'expired'].includes(snapshot.stage) || adoptRequired) &&
        <button type="button" className="button" disabled={recovering} onClick={() => { void reread(); }}>
          {recovering ? '正在读取当前详情' : '读取当前详情'}
        </button>}
      <button type="button" className="button"
        onClick={() => { if (closeNeedsConfirmation) setCancelConfirm(true); else close(); }}>
        {closeNeedsConfirmation ? '取消 / 放弃本地操作' : '关闭处理面板'}
      </button>
    </div>
    {cancelConfirm && <div className="review-cancel" role="group" aria-label="确认放弃申诉处理操作">
      <p>{snapshot.finalDispatched
        ? '命令已派发，关闭会清除本地原操作入口；服务端结果仍需后续查询。'
        : '确认放弃本次本地验证和操作键？'}</p>
      <div className="actions"><button type="button" className="button" onClick={() => setCancelConfirm(false)}>继续操作</button>
        <button type="button" className="button primary" onClick={close}>确认放弃并关闭</button></div>
    </div>}
  </section>;
}

export function AppealsWorkspace({ identity, controller }: {
  identity: AdminIdentity;
  controller: AppealsController;
}) {
  const snapshot = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot);
  const [stateFilter, setStateFilter] = useState<StateFilter>('all');
  const [decisionKindFilter, setDecisionKindFilter] = useState<DecisionKindFilter>('all');
  const [targetKindFilter, setTargetKindFilter] = useState<TargetKindFilter>('all');
  const [cursor, setCursor] = useState<string | null>(null);
  const [cursorStack, setCursorStack] = useState<readonly (string | null)[]>([]);
  const [selection, setSelection] = useState<{ item: AppealRecord; action: AppealAdminAction } | null>(null);

  const filters = [
    ...(stateFilter === 'all' ? [] : [{ field: 'state', operator: 'eq' as const, value: stateFilter }]),
    ...(decisionKindFilter === 'all' ? [] : [{ field: 'decisionKind', operator: 'eq' as const, value: decisionKindFilter }]),
    ...(targetKindFilter === 'all' ? [] : [{ field: 'targetKind', operator: 'eq' as const, value: targetKindFilter }]),
  ];
  const { query, result } = useList<AppealRecord, AdminApiError>({
    resource: 'appeals',
    filters,
    pagination: { mode: 'off' },
    meta: { cursor, limit: 20 },
    queryOptions: { retry: false },
    errorNotification: false,
  });
  const records = result.data;
  const nextCursor = (result as { nextCursor?: string | null }).nextCursor ?? null;
  const commandPending = controller.hasPending() || snapshot.stage === 'preparing' || snapshot.stage === 'sending';
  const rowLocked = commandPending || Boolean(selection);
  const capabilities = snapshot.capabilities;

  useEffect(() => {
    return () => { controller.clear(); };
  }, [controller]);
  useEffect(() => {
    if (capabilities.phase === 'idle') void controller.refreshCapabilities();
  }, [controller, capabilities.phase, identity.user.id, identity.authzRevision]);

  function capabilityGranted(action: AppealAdminAction): boolean {
    return capabilities.phase === 'ready' && capabilities.value !== null
      && capabilities.value.capabilities[capabilityKeys[action]];
  }
  function select(item: AppealRecord, action: AppealAdminAction) {
    if (rowLocked || !canAccess(identity, 'appeals', action, item) || !capabilityGranted(action)) return;
    controller.clear();
    setSelection({ item, action });
  }
  function resetCursor() {
    setCursor(null);
    setCursorStack([]);
    setSelection(null);
  }
  function changeState(value: StateFilter) { setStateFilter(value); resetCursor(); }
  function changeDecisionKind(value: DecisionKindFilter) { setDecisionKindFilter(value); resetCursor(); }
  function changeTargetKind(value: TargetKindFilter) { setTargetKindFilter(value); resetCursor(); }
  function nextPage() {
    if (nextCursor === null || rowLocked) return;
    setCursorStack(stack => [...stack, cursor]);
    setCursor(nextCursor);
  }
  function previousPage() {
    if (cursorStack.length === 0 || rowLocked) return;
    const previous = cursorStack[cursorStack.length - 1];
    setCursorStack(stack => stack.slice(0, -1));
    setCursor(previous);
  }

  return <>
    <div className="workspace-toolbar appeal-toolbar">
      <div className="segmented" aria-label="申诉状态过滤">
        {([['all', '全部状态'], ...APPEAL_CASE_STATES.map(state => [state, stateLabels[state]])] as [StateFilter, string][])
          .map(([value, label]) => <button type="button" key={value} data-appeal-state={value}
            aria-pressed={stateFilter === value} disabled={rowLocked}
            onClick={() => changeState(value)}>{label}</button>)}
      </div>
      <div className="segmented" aria-label="决定类型过滤">
        {([['all', '全部决定'], ...APPEAL_DECISION_KINDS.map(kind => [kind, decisionKindLabels[kind]])] as [DecisionKindFilter, string][])
          .map(([value, label]) => <button type="button" key={value} data-appeal-decision-kind={value}
            aria-pressed={decisionKindFilter === value} disabled={rowLocked}
            onClick={() => changeDecisionKind(value)}>{label}</button>)}
      </div>
      <div className="segmented" aria-label="目标类型过滤">
        {([['all', '全部目标'], ['post', '帖子'], ['comment', '评论']] as [TargetKindFilter, string][])
          .map(([value, label]) => <button type="button" key={value} data-appeal-target-kind={value}
            aria-pressed={targetKindFilter === value} disabled={rowLocked}
            onClick={() => changeTargetKind(value)}>{label}</button>)}
      </div>
      <span className="mono">APPEAL / ADJUDICATION</span>
    </div>

    {capabilities.phase === 'loading' && <section className="empty-panel" role="status">正在读取申诉审核能力...</section>}
    {capabilities.phase === 'error' && <section className="empty-panel" role="alert" data-appeal-capabilities="error">
      <h2>申诉能力读取失败</h2>
      <p>{capabilities.error?.message ?? '能力发现服务暂时不可用。'}</p>
      <button type="button" className="button" onClick={() => { void controller.refreshCapabilities(); }}>重新读取能力</button>
    </section>}

    {selection && <AppealActionPanel identity={identity} controller={controller}
      selection={selection} externallyBusy={commandPending}
      onClose={() => setSelection(null)} />}

    {query.isFetching ? <section className="empty-panel" role="status">正在读取申诉队列...</section>
      : query.error ? <section className="empty-panel" role="status"><h2>队列读取失败</h2><p>{query.error.message}</p>
        <button type="button" className="button" onClick={() => { void query.refetch(); }}>重新读取队列</button></section>
        : records.length === 0 ? <section className="empty-panel"><p className="eyebrow">QUEUE / EMPTY</p>
          <h2>当前范围没有申诉案件</h2><p>此空态来自服务端返回的真实队列。</p></section>
          : <div className="review-list appeal-list">{records.map(item => {
            const available = actionsForAppeal(item);
            const own = item.authorId === identity.user.id;
            return <article className="review-card appeal-card" key={`${item.appealId}:${item.stateRevision}`}
              data-appeal-row={item.appealId} data-appeal-state={item.state} data-appeal-decision={item.decisionKind}>
              <div className="card-meta">
                <span className="pill">{stateLabels[item.state]}</span>
                <span className="pill">{decisionKindLabels[item.decisionKind]}</span>
                <span className="mono">CASE {item.contentRevision}/{item.stateRevision} · TARGET {item.targetContentRevision}/{item.targetStateRevision}</span>
              </div>
              <dl className="record-details">
                <div><dt>申诉 ID</dt><dd>{item.appealId}</dd></div>
                <div><dt>申诉目标</dt><dd>{targetLabel(item.target)}</dd></div>
                <div><dt>所属公演</dt><dd>{item.performanceId}</dd></div>
                <div><dt>作者 ID</dt><dd>{item.authorId}</dd></div>
                <div><dt>申诉理由</dt><dd>{reasonLabels[item.reason]}</dd></div>
                <div><dt>截止时间</dt><dd><time dateTime={item.deadlineAt}>{item.deadlineAt}</time></dd></div>
              </dl>
              <p className="appeal-explanation" data-appeal-explanation>{item.explanation}</p>
              <div className="actions appeal-actions">
                {available.map(action => canAccess(identity, 'appeals', action, item) && capabilityGranted(action)
                  ? <button key={action} type="button" className="button" disabled={rowLocked}
                    data-appeal-action={action} onClick={() => select(item, action)}>{actionLabels[action]}</button>
                  : null)}
                {own && <span className="fine-print">本人提交或创作的内容需回避，不可执行申诉审理操作。</span>}
                {!own && available.length === 0 && <span className="fine-print">终态申诉不可再转移。</span>}
              </div>
            </article>;
          })}</div>}
    {query.isSuccess && <div className="pagination">
      <span>服务端总数 {result.total} · 游标分页</span>
      <button type="button" className="button" data-appeal-refresh="page"
        disabled={query.isFetching} onClick={() => { void query.refetch(); }}>刷新本页</button>
      <button type="button" className="button" disabled={rowLocked || cursorStack.length === 0 || query.isFetching}
        onClick={previousPage}>上一页</button>
      <button type="button" className="button" disabled={rowLocked || nextCursor === null || query.isFetching}
        onClick={nextPage}>下一页</button>
    </div>}
  </>;
}
