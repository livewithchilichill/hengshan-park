import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useCustomMutation, useInvalidate, useList } from '@refinedev/core';
import { ADMIN_COMMAND_LIMITS } from '@lwcc/contracts/v2';
import type { AdminIdentity } from '@lwcc/contracts/v2';
import {
  MEDIA_OUTBOX_STATES,
  MEDIA_OUTBOX_TASK_TYPES,
} from '@lwcc/contracts/media-v2';
import type {
  MediaDlqItemView,
  MediaOutboxState,
  MediaOutboxTaskType,
  MediaOutboxTaskView,
} from '@lwcc/contracts/media-v2';
import type { AdminApiError } from './host-ports.ts';
import { canAccess } from './host-ports.ts';
import type { MediaOpsController } from './media-ops-controller.ts';
import './review.css';

type StateFilter = MediaOutboxState | 'all';
type TaskTypeFilter = MediaOutboxTaskType | 'all';

const stateLabels: Record<MediaOutboxState, string> = {
  pending: '待入队 (pending)',
  queued: '已入队 (queued)',
  processing: '处理中 (processing)',
  succeeded: '已完成 (succeeded)',
  failed_retryable: '可重试失败 (failed_retryable)',
  dlq: '死信队列 (dlq)',
};

const taskTypeLabels: Record<MediaOutboxTaskType, string> = {
  'media.derive_variants': '变体派生',
  'media.stage_cleanup': '暂存清理',
  'media.gc_reconcile': '对账回收',
};

const stageLabels = {
  idle: '等待操作',
  preparing: '正在准备命令与二次验证',
  unavailable: '密码二次验证尚未就绪',
  password: '验证操作者密码',
  verified: '等待最终确认',
  sending: '正在提交原命令',
  unknown: '提交结果待确认',
  conflict: '状态已变化',
  expired: '二次验证已到期',
  success: '服务端已确认',
  error: '操作未完成',
} as const;

const errorLabels: Record<string, string> = {
  validation_failed: '请检查任务 ID、scopeId 或操作理由格式。',
  forbidden: '当前权限不允许执行媒体运维命令。',
  unauthenticated: '管理会话已结束，请重新登录。',
  identity_changed: '操作者身份已变化，请重新读取工作区。',
  step_up_required: '本次命令需要有效的密码二次验证。',
  conflict: '服务端任务状态已变化，请刷新后重试。',
  expired: '本次二次验证已到期。',
  binding_expired: '本次二次验证已到期。',
  timeout: '请求超时，请使用原操作键确认结果。',
  invalid_response: '服务端回执未通过核验。',
  service_unavailable: '媒体运维服务暂时不可用。',
  quota_exceeded: '请求频率较高，请稍后重试。',
  session_changed: '管理会话已变化，请重新读取工作区。',
  cancelled: '本地请求已取消。',
  aborted: '本地请求已取消。',
  not_found: '目标媒体任务不存在或不可重放。',
};

export function MediaOpsWorkspace({
  identity,
  controller,
}: {
  identity: AdminIdentity;
  controller: MediaOpsController;
}) {
  if (!canAccess(identity, 'media-ops', 'list')) return null;
  return <MediaOpsContent identity={identity} controller={controller} />;
}

function MediaOpsContent({
  identity,
  controller,
}: {
  identity: AdminIdentity;
  controller: MediaOpsController;
}) {
  const snapshot = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot);
  const [stateFilter, setStateFilter] = useState<StateFilter>('all');
  const [taskTypeFilter, setTaskTypeFilter] = useState<TaskTypeFilter>('all');
  const [page, setPage] = useState(1);
  const [retryTarget, setRetryTarget] = useState<string | null>(null);
  const [retryReason, setRetryReason] = useState('');
  const [reconcileScopeId, setReconcileScopeId] = useState('all');
  const [reconcileReason, setReconcileReason] = useState('');
  const [reconcileDryRun, setReconcileDryRun] = useState(false);
  const password = useRef<HTMLInputElement>(null);
  const lastReceipt = useRef(snapshot.receipt);
  const invalidate = useInvalidate();
  const finalMutation = useCustomMutation();

  const filters = [
    ...(stateFilter === 'all' ? [] : [{ field: 'state', operator: 'eq' as const, value: stateFilter }]),
    ...(taskTypeFilter === 'all' ? [] : [{ field: 'taskType', operator: 'eq' as const, value: taskTypeFilter }]),
  ];

  const { query, result } = useList<MediaOutboxTaskView & { id: string }, AdminApiError>({
    resource: 'media-ops',
    filters,
    pagination: { currentPage: page, pageSize: 20 },
    queryOptions: { retry: false },
    errorNotification: false,
  });

  const extra = result as unknown as {
    dlqItems?: readonly MediaDlqItemView[];
    counts?: Record<MediaOutboxState, number>;
  };
  const items = result.data;
  const dlqItems = extra.dlqItems ?? [];
  const counts: Record<MediaOutboxState, number> = extra.counts ?? {
    pending: 0,
    queued: 0,
    processing: 0,
    succeeded: 0,
    failed_retryable: 0,
    dlq: 0,
  };

  const canRetry = canAccess(identity, 'media-ops', 'media:retry');
  const canReconcile = canAccess(identity, 'media-ops', 'media:reconcile');
  const operation = snapshot.operation;
  const operationAuthorized = Boolean(operation && (operation.action === 'media:retry' ? canRetry : canReconcile));
  const commandPending = controller.hasPending() || snapshot.stage === 'preparing' || snapshot.stage === 'sending';
  const formLocked = commandPending || Boolean(operation);

  useEffect(() => () => {
    controller.clear();
  }, [controller]);

  useEffect(() => {
    if (snapshot.stage !== 'password' && password.current) password.current.value = '';
    if (snapshot.stage === 'password') password.current?.focus();
    return () => { if (password.current) password.current.value = ''; };
  }, [snapshot.stage]);

  useEffect(() => {
    if (snapshot.stage !== 'success' || !snapshot.receipt || lastReceipt.current === snapshot.receipt) return;
    lastReceipt.current = snapshot.receipt;
    void invalidate({ resource: 'media-ops', invalidates: ['list'] });
    void query.refetch();
  }, [snapshot.stage, snapshot.receipt, invalidate, query]);

  async function startRetry() {
    if (!canRetry || !retryTarget || formLocked || !retryReason.trim()) return;
    await controller.begin({
      action: 'media:retry',
      taskId: retryTarget,
      reason: retryReason.trim(),
    });
  }

  async function startReconcile() {
    if (!canReconcile || formLocked || !reconcileScopeId.trim() || !reconcileReason.trim()) return;
    await controller.begin({
      action: 'media:reconcile',
      scopeId: reconcileScopeId.trim(),
      reason: reconcileReason.trim(),
      dryRun: reconcileDryRun,
    });
  }

  async function verify() {
    const input = password.current;
    if (!input || snapshot.stage !== 'password') return;
    const value = input.value;
    input.value = '';
    try { await controller.verifyPassword(value); }
    finally { input.value = ''; }
  }

  function sendFinal() {
    if (!operation || !operationAuthorized || finalMutation.mutation.isPending || !['verified', 'unknown', 'success'].includes(snapshot.stage)) return;
    finalMutation.mutate({
      url: 'media-ops-command',
      method: 'post',
      values: { handle: operation.handle },
      errorNotification: false,
      successNotification: false,
    });
  }

  function clearCommand() {
    if (password.current) password.current.value = '';
    controller.clear();
    finalMutation.mutation.reset();
    setRetryTarget(null);
  }

  return <div className="media-ops-workspace" data-media-ops-workspace="ready">
    <section className="media-ops-counts" aria-label="Outbox 状态统计">
      {MEDIA_OUTBOX_STATES.map(state => <article key={state} className="policy-card" data-media-count-state={state}>
        <p className="eyebrow">{state.toUpperCase()}</p>
        <h3>{counts[state]}</h3>
        <p className="fine-print">{stateLabels[state]}</p>
      </article>)}
    </section>

    <div className="workspace-toolbar media-ops-toolbar">
      <div className="segmented" aria-label="任务状态筛选">
        <button type="button" data-media-state-filter="all" aria-pressed={stateFilter === 'all'}
          disabled={formLocked} onClick={() => { setStateFilter('all'); setPage(1); }}>全部状态</button>
        {MEDIA_OUTBOX_STATES.map(state => <button type="button" key={state} data-media-state-filter={state}
          aria-pressed={stateFilter === state} disabled={formLocked}
          onClick={() => { setStateFilter(state); setPage(1); }}>{state}</button>)}
      </div>
      <div className="segmented" aria-label="任务类型筛选">
        <button type="button" data-media-type-filter="all" aria-pressed={taskTypeFilter === 'all'}
          disabled={formLocked} onClick={() => { setTaskTypeFilter('all'); setPage(1); }}>全部类型</button>
        {MEDIA_OUTBOX_TASK_TYPES.map(taskType => <button type="button" key={taskType} data-media-type-filter={taskType}
          aria-pressed={taskTypeFilter === taskType} disabled={formLocked}
          onClick={() => { setTaskTypeFilter(taskType); setPage(1); }}>{taskTypeLabels[taskType]}</button>)}
      </div>
    </div>

    {retryTarget && canRetry && <section className="review-command" data-media-retry-panel={retryTarget}>
      <div className="card-meta"><span className="pill chili">DLQ / 失败任务重试</span><span className="mono">{retryTarget}</span></div>
      <h3>重放媒体任务 {retryTarget}</h3>
      <form className="review-form" onSubmit={(event) => { event.preventDefault(); void startRetry(); }}>
        <label htmlFor="media-retry-reason">重试理由</label>
        <textarea id="media-retry-reason" rows={2} required maxLength={ADMIN_COMMAND_LIMITS.reasonCharacters}
          value={retryReason} onChange={(event) => setRetryReason(event.target.value)} readOnly={formLocked} />
        <div className="actions">
          {(!operation || ['unavailable', 'error', 'success'].includes(snapshot.stage)) &&
            <button type="submit" className="button primary" disabled={formLocked || !retryReason.trim()}>
              确认重试并准备二次验证
            </button>}
          <button type="button" className="button" disabled={commandPending} onClick={clearCommand}>取消重试</button>
        </div>
      </form>
    </section>}

    {canReconcile && <section className="policy-card control-form" data-media-reconcile-panel="ready">
      <div className="card-meta"><span className="pill">RECONCILE / 对账清理</span><span className="mono">media:reconcile</span></div>
      <h3>媒体暂存清理与变体对账</h3>
      <form className="review-form" onSubmit={(event) => { event.preventDefault(); void startReconcile(); }}>
        <label htmlFor="media-reconcile-scope">范围 ID (scopeId)</label>
        <input id="media-reconcile-scope" type="text" required value={reconcileScopeId}
          onChange={(event) => setReconcileScopeId(event.target.value)} readOnly={formLocked} />
        <label htmlFor="media-reconcile-reason">对账理由</label>
        <textarea id="media-reconcile-reason" rows={2} required maxLength={ADMIN_COMMAND_LIMITS.reasonCharacters}
          value={reconcileReason} onChange={(event) => setReconcileReason(event.target.value)} readOnly={formLocked} />
        <label className="checkbox-inline">
          <input id="media-reconcile-dryrun" type="checkbox" checked={reconcileDryRun}
            disabled={formLocked} onChange={(event) => setReconcileDryRun(event.target.checked)} />
          <span>仅演练不写入 (dryRun)</span>
        </label>
        {(!operation || ['unavailable', 'error', 'success'].includes(snapshot.stage)) &&
          <button type="submit" className="button primary" disabled={formLocked || !reconcileScopeId.trim() || !reconcileReason.trim()}>
            准备对账清理二次验证
          </button>}
      </form>
    </section>}

    {(operation || snapshot.stage !== 'idle') && <section className="review-command" data-media-ops-stage={snapshot.stage}>
      <div className="card-meta">
        <span className="pill chili">STEP-UP / 媒体运维命令</span>
        <span className="mono">{stageLabels[snapshot.stage]}</span>
      </div>
      {operation && <div className="command-facts">
        <dl className="record-details">
          <div><dt>动作</dt><dd>{operation.action}</dd></div>
          <div><dt>目标</dt><dd>{operation.action === 'media:retry' ? operation.taskId : operation.scopeId}</dd></div>
          <div><dt>原操作键</dt><dd className="review-key">{operation.key}</dd></div>
        </dl>
      </div>}
      {snapshot.stage === 'password' && <form className="review-form password-form" onSubmit={(event) => { event.preventDefault(); void verify(); }}>
        <label htmlFor="media-ops-password">验证当前操作者密码</label>
        <input ref={password} id="media-ops-password" type="password" autoComplete="current-password" minLength={12} maxLength={128} required />
        <button type="submit" className="button primary">验证密码</button>
      </form>}
      <div className="review-status" role="status" aria-live="polite">
        <strong>{stageLabels[snapshot.stage]}</strong>
        {snapshot.stage === 'unavailable' && <p>{snapshot.readinessReason ?? '密码二次验证尚未就绪。'}</p>}
        {snapshot.error && <p className="review-error">{errorLabels[snapshot.error.code] ?? '操作暂未完成。'}</p>}
        {snapshot.error?.requestId && <p className="request-id">请求编号：{snapshot.error.requestId}</p>}
      </div>
      {snapshot.receipt && snapshot.stage === 'success' && <div className="review-receipt" data-media-ops-receipt={snapshot.receipt.action}>
        <p className="eyebrow">RECEIPT / 服务端已确认</p>
        {snapshot.receipt.action === 'media:retry'
          ? <dl className="record-details">
            <div><dt>动作</dt><dd>media:retry</dd></div>
            <div><dt>任务 ID</dt><dd>{snapshot.receipt.taskId}</dd></div>
            <div><dt>资产 ID</dt><dd>{snapshot.receipt.assetId}</dd></div>
            <div><dt>状态变更</dt><dd>{snapshot.receipt.previousState} → {snapshot.receipt.state}</dd></div>
            <div><dt>立即消费</dt><dd>{snapshot.receipt.consumedImmediately ? '是' : '否'}</dd></div>
            <div><dt>重试时间</dt><dd>{snapshot.receipt.retriedAt}</dd></div>
          </dl>
          : <dl className="record-details">
            <div><dt>动作</dt><dd>media:reconcile</dd></div>
            <div><dt>范围</dt><dd>{snapshot.receipt.scopeId}</dd></div>
            <div><dt>演练模式</dt><dd>{snapshot.receipt.dryRun ? '是' : '否'}</dd></div>
            <div><dt>清理过期暂存</dt><dd>{snapshot.receipt.expiredStagesCleaned}</dd></div>
            <div><dt>解锁陈旧租约</dt><dd>{snapshot.receipt.staleLeasesReleased}</dd></div>
            <div><dt>补派生变体入队</dt><dd>{snapshot.receipt.missingVariantsEnqueued}</dd></div>
            <div><dt>对账时间</dt><dd>{snapshot.receipt.reconciledAt}</dd></div>
          </dl>}
      </div>}
      <div className="actions">
        {(snapshot.stage === 'verified' || snapshot.stage === 'unknown') &&
          <button type="button" className="button primary" disabled={finalMutation.mutation.isPending || !operationAuthorized} onClick={sendFinal}>
            {snapshot.stage === 'unknown' ? '使用原操作键确认结果' : '最终确认并提交'}
          </button>}
        <button type="button" className="button" disabled={commandPending} onClick={clearCommand}>清除命令面板</button>
      </div>
    </section>}

    <section className="media-ops-section">
      <h3>Outbox 任务队列</h3>
      {query.isFetching ? <section className="empty-panel" role="status">正在读取媒体任务队列...</section>
        : query.error ? <section className="empty-panel" role="alert">
          <h2>媒体任务读取失败</h2><p>{query.error.message}</p>
          <button type="button" className="button" onClick={() => { void query.refetch(); }}>重新读取</button>
        </section>
          : items.length === 0 ? <section className="empty-panel"><p className="eyebrow">OUTBOX / EMPTY</p><p>当前筛选条件下没有媒体 Outbox 任务。</p></section>
            : <table className="media-ops-table" data-media-tasks-table>
              <thead>
                <tr>
                  <th>taskId</th>
                  <th>assetId</th>
                  <th>taskType</th>
                  <th>state</th>
                  <th>attempts / maxAttempts</th>
                  <th>lastError</th>
                  <th>updatedAt</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {items.map(task => <tr key={task.taskId} data-media-task-row={task.taskId}>
                  <td className="mono">{task.taskId}</td>
                  <td className="mono">{task.assetId}</td>
                  <td>{task.taskType}</td>
                  <td><span className="pill">{task.state}</span></td>
                  <td>{task.attempts} / {task.maxAttempts}</td>
                  <td>{task.lastError ?? '—'}</td>
                  <td><time dateTime={task.updatedAt}>{task.updatedAt}</time></td>
                  <td>
                    {canRetry && (task.state === 'failed_retryable' || task.state === 'dlq')
                      ? <button type="button" className="button" data-media-retry-task={task.taskId}
                        disabled={formLocked} onClick={() => {
                          setRetryTarget(task.taskId);
                          setRetryReason('');
                        }}>重试</button>
                      : <span className="fine-print">—</span>}
                  </td>
                </tr>)}
              </tbody>
            </table>}
      {query.isSuccess && <div className="pagination">
        <span>服务端总数 {result.total} · 第 {page} 页</span>
        <button type="button" className="button" disabled={query.isFetching} onClick={() => { void query.refetch(); }}>刷新</button>
        <button type="button" className="button" disabled={formLocked || page === 1 || query.isFetching}
          onClick={() => setPage(page - 1)}>上一页</button>
        <button type="button" className="button" disabled={formLocked || page * 20 >= (result.total ?? 0) || query.isFetching}
          onClick={() => setPage(page + 1)}>下一页</button>
      </div>}
    </section>

    <section className="media-ops-section" data-media-dlq-section>
      <h3>DLQ 死信列表</h3>
      {dlqItems.length === 0
        ? <section className="empty-panel"><p className="eyebrow">DLQ / EMPTY</p><p>当前没有媒体死信记录。</p></section>
        : <table className="media-ops-table" data-media-dlq-table>
          <thead>
            <tr>
              <th>dlqId</th>
              <th>taskId</th>
              <th>assetId</th>
              <th>failureCode</th>
              <th>failureDetail</th>
              <th>replayedAt / replayedBy</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            {dlqItems.map(dlq => <tr key={dlq.dlqId} data-media-dlq-row={dlq.dlqId}>
              <td className="mono">{dlq.dlqId}</td>
              <td className="mono">{dlq.taskId}</td>
              <td className="mono">{dlq.assetId}</td>
              <td>{dlq.failureCode}</td>
              <td>{dlq.failureDetail || '—'}</td>
              <td>{dlq.replayedAt ? `${dlq.replayedAt} (${dlq.replayedBy ?? '—'})` : '未重放'}</td>
              <td>
                {canRetry
                  ? <button type="button" className="button" data-media-retry-dlq={dlq.taskId}
                    disabled={formLocked} onClick={() => {
                      setRetryTarget(dlq.taskId);
                      setRetryReason('');
                    }}>重放</button>
                  : <span className="fine-print">—</span>}
              </td>
            </tr>)}
          </tbody>
        </table>}
    </section>
  </div>;
}
