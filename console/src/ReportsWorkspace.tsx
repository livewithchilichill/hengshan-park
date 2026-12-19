import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useCustomMutation, useInvalidate, useList, useOne } from '@refinedev/core';
import type { AdminIdentity } from '@lwcc/contracts/v2';
import type { ReportCaseDetail, ReportCaseState, ReportTriageAction, ReportTriageReceipt } from '@lwcc/contracts/reports-v2';
import { REPORT_CASE_STATES } from '@lwcc/contracts/reports-v2';
import { AdminApiError } from './host-ports.ts';
import { canAccess } from './host-ports.ts';
import { sameReportSnapshot } from './reports-transport.ts';
import type { ReportsController } from './reports-controller.ts';
import './review.css';

type StateFilter = ReportCaseState | 'all';
type ReportRecord = ReportCaseDetail & { id: string };

const actionLabels: Record<ReportTriageAction, string> = {
  start_triage: '开始处理',
  resolve: '标记已解决',
  dismiss: '驳回举报',
};
const stageLabels = {
  idle: '等待选择动作', preparing: '正在复读详情并准备命令', unavailable: '密码二次验证尚未就绪',
  password: '验证操作者密码', verified: '等待最终确认', sending: '正在提交原命令',
  unknown: '提交结果待确认', conflict: '当前详情已变化', expired: '二次验证已到期',
  success: '服务端已确认', error: '操作未完成',
} as const;
const errorLabels: Record<string, string> = {
  validation_failed: '请检查处理备注与输入格式。', forbidden: '当前权限已发生变化，请重新检查工作区。',
  unauthenticated: '管理会话已结束，请重新登录。', identity_changed: '操作者身份已变化，请重新读取工作区。',
  step_up_required: '本次命令需要有效的密码二次验证。', conflict: '服务端内容或状态已变化，请读取当前详情后重新确认。',
  expired: '本次二次验证已到期。', binding_expired: '本次二次验证已到期。',
  timeout: '请求超时，请根据当前操作状态继续确认。', invalid_response: '服务端回执未通过核验，原操作仍需确认。',
  service_unavailable: '服务暂时不可用，稍后可继续确认原操作。', quota_exceeded: '请求频率较高，请稍后重试。',
  session_changed: '管理会话已变化，请重新读取工作区。', cancelled: '本地请求已取消。', aborted: '本地请求已取消。',
  contract_mismatch: '管理服务等待兼容的 v2 契约。', not_found: '当前操作或目标尚未找到，原操作仍保留。',
};
const stateLabels: Record<ReportCaseState, string> = {
  received: '已收件', triaging: '处理中', resolved: '已解决', dismissed: '已驳回',
};
const reasonLabels: Record<string, string> = {
  spam: '垃圾内容', harassment: '骚扰', hate: '仇恨', violence: '暴力',
  sexual: '色情', misinformation: '不实信息', other: '其他',
};

// Actions available from each state (D7 state machine); terminal states offer none.
function actionsForState(state: ReportCaseState): readonly ReportTriageAction[] {
  if (state === 'received') return ['start_triage'];
  if (state === 'triaging') return ['resolve', 'dismiss'];
  return [];
}

function targetLabel(target: ReportCaseDetail['target']): string {
  return target.kind === 'post' ? `帖子 ${target.postId}` : `评论 ${target.commentId}`;
}

export function ReportTriagePanel({ identity, controller, selection, externallyBusy, onClose }: {
  identity: AdminIdentity;
  controller: ReportsController;
  selection: { item: ReportRecord; action: ReportTriageAction };
  externallyBusy: boolean;
  onClose: () => void;
}) {
  const snapshot = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot);
  const [displayed, setDisplayed] = useState<ReportCaseDetail>(selection.item);
  const [note, setNote] = useState('');
  const [adoptRequired, setAdoptRequired] = useState(false);
  const [recovering, setRecovering] = useState(false);
  const [localNotice, setLocalNotice] = useState('');
  const [cancelConfirm, setCancelConfirm] = useState(false);
  const password = useRef<HTMLInputElement>(null);
  const panel = useRef<HTMLElement>(null);
  const lastReceipt = useRef<ReportTriageReceipt | null>(null);
  const invalidate = useInvalidate();
  const finalMutation = useCustomMutation();
  const { query, result } = useOne<ReportRecord, AdminApiError>({
    resource: 'reports',
    id: selection.item.reportId,
    queryOptions: { retry: false },
    errorNotification: false,
  });
  const latest = result ?? undefined;
  const operation = snapshot.operation;
  const action = operation?.action ?? selection.action;
  const authorized = canAccess(identity, 'reports', action, displayed);
  const commandPending = snapshot.stage === 'preparing' || snapshot.stage === 'sending';
  const locked = externallyBusy || commandPending || recovering;
  const closeNeedsConfirmation = locked || Boolean(operation && snapshot.stage !== 'success');
  const formLocked = locked || Boolean(operation) || adoptRequired;
  const historicalReceipt = snapshot.historicalReceipt;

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
    setAdoptRequired(!sameReportSnapshot(displayed, latest));
  }, [latest, snapshot.stage]);
  useEffect(() => {
    if (snapshot.stage !== 'success' || !historicalReceipt || lastReceipt.current === historicalReceipt) return;
    lastReceipt.current = historicalReceipt;
    void invalidate({ resource: 'reports', invalidates: ['list'] });
    void query.refetch();
  }, [snapshot.stage, historicalReceipt, invalidate, query]);

  async function prepare() {
    if (locked || adoptRequired || !authorized || !latest
      || !canAccess(identity, 'reports', selection.action, latest)) return;
    setLocalNotice('');
    await controller.begin({
      item: latest,
      action: selection.action,
      ...(note.trim() ? { note: note.trim() } : {}),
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
      url: 'reports-command', method: 'post', values: { handle: operation.handle },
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
      const next = refreshed.data?.data as ReportCaseDetail | undefined;
      if (!next || !canAccess(identity, 'reports', action, next)) {
        setLocalNotice('当前详情不可见或当前身份已无对应权限。原命令仍保留。');
        return;
      }
      const nextConflict = !sameReportSnapshot(displayed, next);
      setAdoptRequired(snapshot.stage === 'conflict' || nextConflict);
      setLocalNotice(nextConflict
        ? '已读取当前详情。请核对后明确采用该详情，再重新准备新命令。'
        : '当前详情与已展示快照一致。');
    } catch {
      setLocalNotice('读取当前详情失败。原命令仍保留。');
    } finally { setRecovering(false); }
  }
  function adoptLatest() {
    if (!latest || locked || !canAccess(identity, 'reports', action, latest)) return;
    controller.clear();
    finalMutation.mutation.reset();
    setDisplayed(latest);
    setAdoptRequired(false);
    setLocalNotice('已显式采用当前详情。备注保留，请重新确认并准备新命令。');
  }
  function close() {
    if (password.current) password.current.value = '';
    controller.clear();
    finalMutation.mutation.reset();
    onClose();
  }

  return <section className="review-command report-command" ref={panel} tabIndex={-1}
    aria-labelledby="report-command-title" data-report-stage={snapshot.stage} data-report-action={action}>
    <div className="card-meta"><span className="pill chili">举报处理</span>
      <span className="mono">{stageLabels[snapshot.stage]}</span></div>
    <h2 id="report-command-title">{actionLabels[action]}</h2>

    {query.isFetching ? <section className="report-detail-state" role="status">正在读取当前详情...</section>
      : query.error ? <section className="report-detail-state report-detail-error" role="alert">
        <strong>详情读取失败</strong><p>{query.error.message}</p>
        <button type="button" className="button" onClick={() => { void query.refetch(); }}>重新读取详情</button>
      </section>
        : latest ? <>
          {adoptRequired && <section className="report-conflict" role="alert" data-snapshot-conflict="true">
            <p className="eyebrow">SNAPSHOT CONFLICT</p>
            <h3>列表快照与当前详情不同</h3>
            <p>系统没有自动替换 CAS。请核对服务端当前详情，再明确采用它并重新准备命令。</p>
            <button type="button" className="button primary" disabled={recovering || locked} onClick={adoptLatest}>
              查看并采用当前详情
            </button>
          </section>}
          <dl className="record-details report-facts" data-report-detail="restricted">
            <div><dt>举报 ID</dt><dd>{latest.reportId}</dd></div>
            <div><dt>目标</dt><dd>{targetLabel(latest.target)}</dd></div>
            <div><dt>举报人 ID</dt><dd>{latest.reporterId}</dd></div>
            <div><dt>理由</dt><dd>{reasonLabels[latest.reason] ?? latest.reason}</dd></div>
            <div><dt>证据说明</dt><dd data-report-evidence>{latest.evidence?.note ?? '无'}</dd></div>
            <div><dt>状态</dt><dd>{stateLabels[latest.state]}</dd></div>
            <div><dt>内容 / 状态修订</dt><dd>{latest.contentRevision} / {latest.stateRevision}</dd></div>
            <div><dt>收件时间</dt><dd><time dateTime={latest.createdAt}>{latest.createdAt}</time></dd></div>
            <div><dt>更新时间</dt><dd><time dateTime={latest.updatedAt}>{latest.updatedAt}</time></dd></div>
            <div><dt>处置引用</dt><dd>{latest.dispositionRef ?? '无'}</dd></div>
          </dl>
          <p className="fine-print">受限投影：仅展示举报理由与证据说明；目标正文、作者身份与凭据不进入管理台。</p>
        </> : null}

    {!adoptRequired && <form className="review-form report-form" onSubmit={event => {
      event.preventDefault();
      void prepare();
    }}>
      <label htmlFor="report-note">处理备注（可选）</label>
      <textarea id="report-note" rows={3} maxLength={500}
        value={note} onChange={event => setNote(event.target.value)} readOnly={formLocked} />
      {(!operation || ['unavailable', 'error', 'success'].includes(snapshot.stage)) &&
        <button className="button primary" disabled={locked || !authorized || !latest}>复读当前详情并准备二次验证</button>}
    </form>}

    {operation && <div className="command-facts">
      <p className="eyebrow">FROZEN COMMAND / 本次确认</p>
      <dl className="record-details">
        <div><dt>原操作键</dt><dd className="review-key">{operation.key}</dd></div>
        <div><dt>动作</dt><dd>{`reports:triage / ${operation.action}`}</dd></div>
        <div><dt>内容 / 状态 CAS</dt><dd>{operation.command.expectedContentRevision} / {operation.command.expectedStateRevision}</dd></div>
        {snapshot.expiresAt !== null && <div><dt>固定到期时间</dt><dd><time dateTime={new Date(snapshot.expiresAt).toISOString()}>{new Date(snapshot.expiresAt).toLocaleString()}</time></dd></div>}
      </dl>
    </div>}

    {snapshot.stage === 'password' && <form className="review-form password-form" onSubmit={event => {
      event.preventDefault();
      void verify();
    }}>
      <label htmlFor="report-password">验证当前操作者密码</label>
      <input ref={password} id="report-password" type="password"
        autoComplete="current-password" minLength={12} maxLength={128} required />
      <p className="fine-print">密码仅用于当前固定二次验证，不写入命令或本地快照。</p>
      <button className="button primary">验证密码</button>
    </form>}

    <div className="review-status report-status" role="status" aria-live="polite">
      <strong>{stageLabels[snapshot.stage]}</strong>
      {snapshot.stage === 'unknown' && <p>已派发请求仍未得到可确认回执。再次确认只读取原操作结果，不会重新提交业务命令。</p>}
      {snapshot.stage === 'conflict' && <p>服务端内容或状态已变化。历史命令保留；读取当前详情后必须显式采用并重新准备。</p>}
      {snapshot.stage === 'expired' && <p>{snapshot.finalDispatched
        ? '业务命令已派发，可继续用原操作查询确认。'
        : '验证已到期，原命令未派发。读取当前详情后重新准备。'}</p>}
      {snapshot.stage === 'unavailable' && <p>{snapshot.readinessReason === 'password_credentials_unavailable'
        ? '当前账户没有可用的密码凭据。' : '二次验证服务尚未就绪。'}</p>}
      {snapshot.error && <p className="review-error">{errorLabels[snapshot.error.code] ?? '操作暂未完成。'}</p>}
      {snapshot.error?.requestId && <p className="request-id">请求编号：{snapshot.error.requestId}</p>}
      {localNotice && <p>{localNotice}</p>}
    </div>

    {historicalReceipt && <div className="review-receipt report-receipt" data-report-history="confirmed">
      <p className="eyebrow">PERSISTED OPERATION / 历史回执</p>
      <dl className="record-details">
        <div><dt>操作编号</dt><dd>{historicalReceipt.operationId}</dd></div>
        <div><dt>动作</dt><dd>{historicalReceipt.action}</dd></div>
        <div><dt>状态</dt><dd>{stateLabels[historicalReceipt.state]}</dd></div>
        <div><dt>内容 / 状态修订</dt><dd>{historicalReceipt.contentRevision} / {historicalReceipt.stateRevision}</dd></div>
        <div><dt>结果</dt><dd>{historicalReceipt.replayed ? '原键重放确认' : '首次持久化'}</dd></div>
      </dl>
    </div>}
    {snapshot.lookup.phase === 'failed' && snapshot.lookup.error && <section
      className="report-detail-state report-detail-error report-lookup-error"
      role="alert" data-report-lookup-state="failed">
      <strong>原操作回执复核未完成</strong>
      <p>{errorLabels[snapshot.lookup.error.code] ?? '原操作结果暂时无法重新确认。'}</p>
      {snapshot.lookup.error.requestId && <p className="request-id">请求编号：{snapshot.lookup.error.requestId}</p>}
    </section>}

    <div className="actions report-panel-actions">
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
    {cancelConfirm && <div className="review-cancel" role="group" aria-label="确认放弃举报处理操作">
      <p>{snapshot.finalDispatched
        ? '命令已派发，关闭会清除本地原操作入口；服务端结果仍需后续查询。'
        : '确认放弃本次本地验证和操作键？'}</p>
      <div className="actions"><button type="button" className="button" onClick={() => setCancelConfirm(false)}>继续操作</button>
        <button type="button" className="button primary" onClick={close}>确认放弃并关闭</button></div>
    </div>}
  </section>;
}

export function ReportsWorkspace({ identity, controller }: {
  identity: AdminIdentity;
  controller: ReportsController;
}) {
  const snapshot = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot);
  const [stateFilter, setStateFilter] = useState<StateFilter>('all');
  const [cursor, setCursor] = useState<string | null>(null);
  const [cursorStack, setCursorStack] = useState<readonly (string | null)[]>([]);
  const [selection, setSelection] = useState<{ item: ReportRecord; action: ReportTriageAction } | null>(null);
  const mounted = useRef(true);
  const filters = stateFilter === 'all' ? [] : [{ field: 'state', operator: 'eq' as const, value: stateFilter }];
  const { query, result } = useList<ReportRecord, AdminApiError>({
    resource: 'reports',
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

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; controller.clear(); };
  }, [controller]);

  function select(item: ReportRecord, action: ReportTriageAction) {
    if (rowLocked || !canAccess(identity, 'reports', action, item)) return;
    controller.clear();
    setSelection({ item, action });
  }
  function changeState(value: StateFilter) {
    setStateFilter(value);
    setCursor(null);
    setCursorStack([]);
    setSelection(null);
  }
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
    <div className="workspace-toolbar report-toolbar">
      <div className="segmented" aria-label="举报状态过滤">
        {([['all', '全部'], ...REPORT_CASE_STATES.map(state => [state, stateLabels[state]])] as [StateFilter, string][])
          .map(([value, label]) => <button type="button" key={value} data-report-state={value}
            aria-pressed={stateFilter === value} disabled={rowLocked}
            onClick={() => changeState(value)}>{label}</button>)}
      </div>
      <span className="mono">REPORT / TRIAGE</span>
    </div>

    {selection && <ReportTriagePanel identity={identity} controller={controller}
      selection={selection} externallyBusy={commandPending}
      onClose={() => setSelection(null)} />}

    {query.isFetching ? <section className="empty-panel" role="status">正在读取举报队列...</section>
      : query.error ? <section className="empty-panel" role="status"><h2>队列读取失败</h2><p>{query.error.message}</p>
        <button type="button" className="button" onClick={() => { void query.refetch(); }}>重新读取队列</button></section>
        : records.length === 0 ? <section className="empty-panel"><p className="eyebrow">QUEUE / EMPTY</p>
          <h2>当前范围没有举报记录</h2><p>此空态来自服务端返回的真实队列。</p></section>
          : <div className="review-list report-list">{records.map(item => {
            const available = actionsForState(item.state);
            return <article className="review-card report-card" key={`${item.reportId}:${item.stateRevision}`}
              data-report-row={item.reportId} data-report-state={item.state}>
              <div className="card-meta">
                <span className="pill">{stateLabels[item.state]}</span>
                <span className="mono">CONTENT {item.contentRevision} / STATE {item.stateRevision}</span>
              </div>
              <dl className="record-details">
                <div><dt>举报 ID</dt><dd>{item.reportId}</dd></div>
                <div><dt>目标</dt><dd>{targetLabel(item.target)}</dd></div>
                <div><dt>理由</dt><dd>{reasonLabels[item.reason] ?? item.reason}</dd></div>
                <div><dt>收件时间</dt><dd><time dateTime={item.createdAt}>{item.createdAt}</time></dd></div>
              </dl>
              <div className="actions report-actions">
                {available.map(action => canAccess(identity, 'reports', action, item)
                  ? <button key={action} type="button" className="button" disabled={rowLocked}
                    data-report-action={action} onClick={() => select(item, action)}>{actionLabels[action]}</button>
                  : null)}
                {available.length === 0 && <span className="fine-print">终态案件不可再转移。</span>}
              </div>
            </article>;
          })}</div>}
    {query.isSuccess && <div className="pagination">
      <span>服务端总数 {result.total} · 游标分页</span>
      <button type="button" className="button" data-report-refresh="page"
        disabled={query.isFetching} onClick={() => { void query.refetch(); }}>刷新本页</button>
      <button type="button" className="button" disabled={rowLocked || cursorStack.length === 0 || query.isFetching}
        onClick={previousPage}>上一页</button>
      <button type="button" className="button" disabled={rowLocked || nextCursor === null || query.isFetching}
        onClick={nextPage}>下一页</button>
    </div>}
  </>;
}