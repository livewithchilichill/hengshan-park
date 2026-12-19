import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { FormEvent, RefObject } from 'react';
import { useCustomMutation, useInvalidate } from '@refinedev/core';
import { ADMIN_COMMAND_JSON_SCHEMAS, ADMIN_COMMAND_LIMITS } from '@lwcc/contracts/v2';
import type {
  AdminIdentity,
  BatchModerationItemResult,
  ModerationItem,
} from '@lwcc/contracts/v2';
import { canAccess } from './host-ports.ts';
import { canReadBatchHistory, canReadModerationFacts } from './batch-domain.ts';
import type { BatchReviewAction } from './batch-domain.ts';
import type { BatchController, BatchStage } from './batch-controller.ts';
import type { BatchTarget } from './batch-domain.ts';
import './review.css';

const stageLabels: Record<BatchStage, string> = {
  idle: '等待选择',
  preparing: '正在准备批次与二次验证',
  unavailable: '二次验证尚未就绪',
  password: '验证操作者密码',
  verified: '等待最终确认',
  sending: '正在提交原批次命令',
  running: '服务端正在运行',
  unknown: '结果待确认',
  completed: '完整逐项结果已返回',
  conflict: '批次目标已变化',
  expired: '二次验证已到期',
  error: '批次操作未完成',
  recovery: '已恢复只读批次记录',
};
const panelFocusStages: ReadonlySet<BatchStage> = new Set([
  'preparing', 'unavailable', 'verified', 'sending', 'running', 'unknown',
  'completed', 'conflict', 'expired', 'error', 'recovery',
]);
const actionLabels: Record<BatchReviewAction, string> = {
  approve: '批准所选修订',
  reject: '驳回所选修订',
  flag: '标记所选内容',
};
const outcomeLabels: Record<BatchModerationItemResult['outcome'], string> = {
  applied: '已应用',
  failed: '失败',
  not_attempted: '未尝试',
};
const flagReasons = ADMIN_COMMAND_JSON_SCHEMAS.FlagPostRequest.properties.reasonCode.enum;
type FlagReason = typeof flagReasons[number];

const errorCopy: Record<string, string> = {
  validation_failed: '请检查批次理由、作者反馈、类别和输入格式。',
  forbidden: '当前权限已不允许本次批次操作；原回执不会据此改为成功或失败。',
  unauthenticated: '管理会话已结束，请重新登录后检查恢复记录。',
  identity_changed: '正在核对当前身份与原批次。写操作已停止，恢复记录只读保留。',
  step_up_required: '本次批次命令需要有效的密码二次验证。',
  conflict: '批次目标或服务端事实已变化。请按逐项回执读取授权范围内的新事实。',
  expired: '本次二次验证已到期，不再提供写确认。',
  binding_expired: '本次二次验证已到期，不再提供写确认。',
  timeout: '请求在收到完整结果前超时。请显式查询原批次，不要新建等价批次。',
  invalid_response: '服务端响应未通过批次 manifest 或回执核验，请保留原确认入口。',
  service_unavailable: '批次服务暂时不可用；原命令和恢复记录保持不变。',
  not_found: '历史查询尚未找到已持久化批次。该结果不等同于批次未受理。',
  quota_exceeded: '请求频率较高，请稍后显式查询原批次。',
  session_changed: '管理会话上下文已变化，写操作已停止。',
  cancelled: '本地请求已取消；若命令已经派发，服务端结果仍需查询。',
  aborted: '本地请求已取消；若命令已经派发，服务端结果仍需查询。',
  contract_mismatch: '管理服务等待兼容的 v2 契约。',
};

function actionForTarget(target: BatchTarget): BatchReviewAction {
  return target.action === 'posts:approve' ? 'approve'
    : target.action === 'posts:reject' ? 'reject' : 'flag';
}

function errorMessage(code: string): string {
  return errorCopy[code] ?? '当前批次操作未完成，请按原命令状态继续核对。';
}

function factErrorMessage(code: string): string {
  if (code === 'forbidden') return '读取该项新事实所需的能力或公演 scope 已被服务端拒绝';
  if (code === 'not_found') return '服务端当前无法取得该项的有效审核事实';
  if (code === 'service_unavailable') return '单帖事实服务暂时不可用';
  if (code === 'unauthenticated' || code === 'identity_changed' || code === 'session_changed') {
    return '当前身份或会话已变化，该项事实未发布';
  }
  return '该项新事实读取暂未完成';
}

function isComposing(event: FormEvent<HTMLFormElement>) {
  return (event.nativeEvent as Event & { isComposing?: boolean }).isComposing === true;
}

function isVisibleConnected(element: HTMLElement | null): element is HTMLElement {
  if (!element?.isConnected) return false;
  const style = element.ownerDocument.defaultView?.getComputedStyle(element);
  return style?.display !== 'none' && style?.visibility !== 'hidden' && element.getClientRects().length > 0;
}

export function updateBatchSelection(
  selectedIds: readonly string[],
  itemId: string,
): readonly string[] {
  if (selectedIds.includes(itemId)) return selectedIds.filter(id => id !== itemId);
  if (selectedIds.length >= ADMIN_COMMAND_LIMITS.batchItems) return selectedIds;
  return [...selectedIds, itemId];
}

export function BatchCommandPanel({
  identity,
  controller,
  selectedItems,
  singlePending,
  onClearSelection,
  fallbackFocus,
}: {
  identity: AdminIdentity;
  controller: BatchController;
  selectedItems: readonly ModerationItem[];
  singlePending: boolean;
  onClearSelection: () => void;
  fallbackFocus: RefObject<HTMLDivElement | null>;
}) {
  const snapshot = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot);
  const mutation = useCustomMutation();
  const invalidate = useInvalidate();
  const [action, setAction] = useState<BatchReviewAction>('approve');
  const [reason, setReason] = useState('');
  const [feedback, setFeedback] = useState('');
  const [reasonCode, setReasonCode] = useState<FlagReason>('harmful');
  const [cancelConfirm, setCancelConfirm] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const panel = useRef<HTMLElement>(null);
  const password = useRef<HTMLInputElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  const wasVisible = useRef(false);
  const lastReceipt = useRef<unknown>(null);

  const operation = snapshot.operation;
  const recoveryRecord = snapshot.recovery.record;
  const command = operation?.command ?? recoveryRecord?.command ?? null;
  const targets = operation?.targets ?? recoveryRecord?.targets ?? Object.freeze([]) as readonly BatchTarget[];
  const historyPermitted = targets.length > 0 && canReadBatchHistory(identity, targets);
  const receipt = historyPermitted ? snapshot.firstReceipt : null;
  const visible = selectedItems.length > 0 || snapshot.stage !== 'idle' || receipt !== null;
  const busy = snapshot.stage === 'preparing' || snapshot.stage === 'sending' || snapshot.recovering
    || mutation.mutation.isPending;
  const draftEditable = !singlePending && command === null && recoveryRecord === null
    && !snapshot.recovery.sealed && (snapshot.stage === 'idle' || snapshot.stage === 'error');
  const actionAuthorized = selectedItems.length > 0
    && selectedItems.every((item) => canAccess(identity, 'moderation', action, item));
  const canPrepare = draftEditable && !busy && actionAuthorized && reason.trim().length > 0
    && (action !== 'reject' || feedback.trim().length > 0);
  const liveBinding = operation !== null && snapshot.expiresAt !== null && now < snapshot.expiresAt;
  const canSubmitFinal = historyPermitted && operation !== null && liveBinding && !busy
    && (snapshot.stage === 'verified' || snapshot.stage === 'unknown');
  const canQueryHistory = historyPermitted && recoveryRecord !== null && !snapshot.recovering;

  useEffect(() => {
    if (selectedItems.length !== 0) return;
    setReason('');
    setFeedback('');
    setReasonCode('harmful');
    setCancelConfirm(false);
  }, [selectedItems.length]);

  useEffect(() => {
    const expiresAt = snapshot.expiresAt;
    setNow(Date.now());
    if (expiresAt === null) return;
    const delay = expiresAt - Date.now();
    if (delay <= 0) return;
    const timer = setTimeout(() => setNow(Date.now()), Math.min(delay + 1, 2_147_483_647));
    (timer as unknown as { unref?: () => void }).unref?.();
    return () => clearTimeout(timer);
  }, [snapshot.expiresAt, snapshot.stage]);

  useEffect(() => {
    if (visible && !wasVisible.current) {
      returnFocus.current = document.activeElement instanceof HTMLElement
        && isVisibleConnected(document.activeElement) ? document.activeElement : null;
    } else if (!visible && wasVisible.current) {
      const original = isVisibleConnected(returnFocus.current) ? returnFocus.current : null;
      const fallback = isVisibleConnected(fallbackFocus.current) ? fallbackFocus.current : null;
      (original ?? fallback)?.focus({ preventScroll: true });
      returnFocus.current = null;
    }
    wasVisible.current = visible;
  }, [fallbackFocus, visible]);

  useEffect(() => {
    const input = password.current;
    if (snapshot.stage !== 'password' && input) input.value = '';
    if (snapshot.stage === 'password') input?.focus();
    if (!panelFocusStages.has(snapshot.stage)) return;
    panel.current?.focus();
  }, [snapshot.stage]);

  useEffect(() => () => {
    if (password.current) password.current.value = '';
  }, []);

  useEffect(() => {
    if (!receipt || lastReceipt.current === receipt) return;
    lastReceipt.current = receipt;
    void invalidate({ resource: 'moderation', invalidates: ['list', 'detail'] });
    for (const performanceId of new Set(targets.map((target) => target.performanceId))) {
      void invalidate({ resource: 'performance-policies', id: performanceId, invalidates: ['detail'] });
    }
  }, [receipt, targets, invalidate]);

  if (!visible) return null;

  async function prepare(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (isComposing(event) || !canPrepare) return;
    await controller.begin({
      items: selectedItems,
      action,
      reason,
      ...(action === 'reject' ? { authorFeedback: feedback } : {}),
      ...(action === 'flag' ? { reasonCode } : {}),
    });
  }

  async function verify(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (isComposing(event)) return;
    const input = password.current;
    if (!input || busy || controller.getSnapshot().stage !== 'password') return;
    const value = input.value;
    input.value = '';
    try {
      await controller.verifyPassword(value);
    } finally {
      input.value = '';
    }
  }

  function submitFinal() {
    const current = controller.getSnapshot();
    if (!current.operation || current.expiresAt === null || Date.now() >= current.expiresAt
      || !['verified', 'unknown'].includes(current.stage) || busy) return;
    mutation.mutate({
      url: 'batch-moderation-command',
      method: 'post',
      values: { handle: current.operation.handle },
      errorNotification: false,
      successNotification: false,
    });
  }

  function abandon() {
    if (password.current) password.current.value = '';
    controller.clear();
    mutation.mutation.reset();
    onClearSelection();
    setCancelConfirm(false);
  }

  function targetFor(result: BatchModerationItemResult): BatchTarget | undefined {
    return targets.find((target) => target.postId === result.postId);
  }

  const firstItem = command?.items[0];
  const frozenReason = firstItem?.input.reason ?? '';
  const frozenFeedback = firstItem && 'authorFeedback' in firstItem.input ? firstItem.input.authorFeedback : null;
  const frozenReasonCode = firstItem && 'reasonCode' in firstItem.input ? firstItem.input.reasonCode : null;
  const operationKey = operation?.key ?? recoveryRecord?.key ?? null;
  const completedCount = receipt?.results.filter((result) => result.outcome === 'applied').length ?? 0;
  const failedCount = receipt?.results.filter((result) => result.outcome === 'failed').length ?? 0;
  const notAttemptedCount = receipt?.results.filter((result) => result.outcome === 'not_attempted').length ?? 0;

  return <section ref={panel} tabIndex={-1} className="review-command batch-command"
    aria-labelledby="batch-command-title" data-batch-stage={snapshot.stage}>
    <div className="card-meta">
      <span className="pill chili">有界批量审核</span>
      <span className="mono">{stageLabels[snapshot.stage]}</span>
    </div>
    <h2 id="batch-command-title">核对本次批次命令</h2>

    {selectedItems.length > 0 && draftEditable && <section className="batch-draft" aria-labelledby="batch-draft-title">
      <div className="batch-selection-count">
        <p className="eyebrow">CURRENT PAGE / SELECTION</p>
        <strong id="batch-draft-title">已选择 {selectedItems.length} 项</strong>
        <span>上限 {ADMIN_COMMAND_LIMITS.batchItems} 项；服务端返回顺序将作为冻结顺序。</span>
      </div>
      <form className="review-form batch-form" onSubmit={(event) => { void prepare(event); }}
        onKeyDown={(event) => { if (event.key === 'Enter' && event.nativeEvent.isComposing) event.preventDefault(); }}>
        <label htmlFor="batch-action">统一动作</label>
        <select id="batch-action" value={action} disabled={!draftEditable || busy}
          onChange={(event) => setAction(event.target.value as BatchReviewAction)}>
          <option value="approve">approve · 批准</option>
          <option value="reject">reject · 驳回</option>
          <option value="flag">flag · 标记</option>
        </select>
        {!actionAuthorized && <p className="review-error">所选记录并非全部具备该动作的角色、能力与公演范围。请调整选择或动作。</p>}
        <label htmlFor="batch-reason">统一审核理由</label>
        <textarea id="batch-reason" value={reason} maxLength={ADMIN_COMMAND_LIMITS.reasonCharacters} required
          readOnly={!draftEditable} rows={3} onChange={(event) => setReason(event.target.value)} />
        {action === 'reject' && <>
          <label htmlFor="batch-feedback">统一给作者的反馈</label>
          <textarea id="batch-feedback" value={feedback} maxLength={ADMIN_COMMAND_LIMITS.authorFeedbackCharacters}
            required readOnly={!draftEditable} rows={3} onChange={(event) => setFeedback(event.target.value)} />
        </>}
        {action === 'flag' && <>
          <label htmlFor="batch-reason-code">统一内容标记类别</label>
          <select id="batch-reason-code" value={reasonCode} disabled={!draftEditable || busy}
            onChange={(event) => setReasonCode(event.target.value as FlagReason)}>
            {flagReasons.map((code) => <option key={code} value={code}>
              {code === 'spam' ? '垃圾内容' : code === 'harmful' ? '有害内容' : '其他'}
            </option>)}
          </select>
        </>}
        <p className="fine-print">开始准备后，目标顺序、正文/状态 CAS、理由与反馈会冻结为新批次；不能替换为刷新后的列表版本。</p>
        <button className="button primary" disabled={!canPrepare}>
          {singlePending ? '单项操作处理中，暂不能准备批次' : '冻结批次并准备二次验证'}
        </button>
      </form>
    </section>}

    {command && historyPermitted && <section className="command-facts batch-manifest" aria-labelledby="batch-manifest-title">
      <p className="eyebrow">FROZEN BATCH / 本次确认</p>
      <h3 id="batch-manifest-title">冻结摘要 · {targets.length} 项</h3>
      <dl className="record-details">
        <div><dt>统一动作</dt><dd>{targets[0] ? actionLabels[actionForTarget(targets[0])] : '—'}</dd></div>
        <div><dt>批次 ID</dt><dd className="review-key">{command.batchId}</dd></div>
        {operationKey && <div><dt>原操作键</dt><dd className="review-key">{operationKey}</dd></div>}
        <div><dt>命令摘要</dt><dd className="review-key">{command.commandDigest}</dd></div>
        <div><dt>统一理由</dt><dd>{frozenReason}</dd></div>
        {frozenFeedback !== null && <div><dt>作者反馈</dt><dd>{frozenFeedback}</dd></div>}
        {frozenReasonCode !== null && <div><dt>标记类别</dt><dd>{frozenReasonCode}</dd></div>}
        {operation && snapshot.expiresAt !== null && <div><dt>固定到期时间</dt><dd>
          <time dateTime={new Date(snapshot.expiresAt).toISOString()}>{new Date(snapshot.expiresAt).toLocaleString()}</time>
        </dd></div>}
      </dl>
      <ol className="batch-manifest-list">
        {targets.map((target, index) => {
          const item = command.items[index];
          return <li key={target.itemId}>
            <span>{String(index + 1).padStart(2, '0')}</span>
            <div><strong>{target.postId}</strong><small>{actionLabels[actionForTarget(target)]} · {target.performanceId}</small></div>
            {item && <code>CONTENT {item.input.targetContentRevision} / STATE {item.input.expectedStateRevision}</code>}
          </li>;
        })}
      </ol>
    </section>}

    {snapshot.stage === 'password' && <form className="review-form password-form batch-password-form"
      onKeyDown={(event) => { if (event.key === 'Enter' && event.nativeEvent.isComposing) event.preventDefault(); }}
      onSubmit={(event) => { void verify(event); }}>
      <label htmlFor="batch-password">验证当前操作者密码</label>
      <input ref={password} id="batch-password" type="password"
        autoComplete="current-password" minLength={12} maxLength={128} required />
      <p className="fine-print">密码只用于本次瞬时验证；提交后立即清空，不进入批次表单数据、URL 或浏览器存储。</p>
      <button className="button primary" disabled={busy}>验证密码</button>
    </form>}

    <div className="review-status batch-status" role="status" aria-live="polite">
      <strong>{stageLabels[snapshot.stage]}</strong>
      {snapshot.stage === 'preparing' && <p>正在冻结目标、读取所需政策并准备二次验证。此时不会提交批次业务命令。</p>}
      {snapshot.stage === 'unavailable' && <p>{snapshot.readinessReason === 'password_credentials_unavailable'
        ? '当前账户未配置可用密码凭据，无法开始批次最终确认。'
        : '密码二次验证服务尚未就绪，批次尚未提交。'} 当前页面仍可只读核对已冻结目标。</p>}
      {snapshot.stage === 'verified' && <p>二次验证已通过。请核对冻结 manifest，再显式提交原批次命令。</p>}
      {snapshot.stage === 'sending' && <p>正在提交已冻结的原批次命令。不要重复点击或以新选择替换 manifest。</p>}
      {snapshot.stage === 'running' && <p>服务端已受理批次，仍处于 running。[注1] 此处不提供完成前缀、完成数量或百分比；这些值不能由当前响应可靠推出。请保持离开保护并显式查询。</p>}
      {snapshot.stage === 'unknown' && <p>{liveBinding
        ? '提交结果仍待确认，原验证绑定仍有效。可显式用原操作键确认，或先执行只读历史查询。'
        : '提交结果仍待确认，但原验证绑定已到期。写确认入口已关闭；请显式执行只读历史查询或放弃本地恢复入口。'}</p>}
      {snapshot.stage === 'completed' && <p>已收到完整逐项回执。HTTP 200 表示 manifest 上的结果完整，不表示所有项目都成功；请逐项核对。</p>}
      {snapshot.stage === 'conflict' && <p>批次准备或提交发现目标事实变化。旧 manifest 不会被刷新后的事实静默替换；仅对回执中 conflict 项提供授权范围内的事实读取。</p>}
      {snapshot.stage === 'expired' && <p>原验证绑定已到期，不再显示写确认。可显式查询已派发批次的历史结果，或放弃本地恢复入口。</p>}
      {snapshot.stage === 'recovery' && <p>已从本地内存恢复同一操作者的批次记录。该跨 epoch 通道只读，只提供显式历史查询与放弃，不提供密码验证或写按钮。</p>}
      {snapshot.stage === 'error' && <p>批次未完成。保留的服务端回执和历史记录不会被列表刷新结果替代。</p>}
      {snapshot.recovery.sealed && <p>本地恢复记录正在等待可信身份核验；封存期间不展示私有回执。</p>}
      {snapshot.error && <p className="review-error">{errorMessage(snapshot.error.code)}</p>}
      {snapshot.error?.requestId && <p className="request-id">请求编号：{snapshot.error.requestId}</p>}
      {snapshot.historyError && <p className="review-error batch-history-error">历史查询失败：{errorMessage(snapshot.historyError.code)}
        {snapshot.historyError.requestId ? ` · 请求编号 ${snapshot.historyError.requestId}` : ''}。原回执保持不变。</p>}
    </div>

    {receipt && <section className="batch-results" aria-labelledby="batch-results-title">
      <div className="batch-results-heading">
        <div><p className="eyebrow">PERSISTED PER-ITEM RECEIPT</p><h3 id="batch-results-title">完整逐项结果</h3></div>
        <p>applied {completedCount} · failed {failedCount} · not_attempted {notAttemptedCount}</p>
      </div>
      <ol className="batch-result-list">
        {receipt.results.map((result, index) => {
          const target = targetFor(result);
          const factsAllowed = target !== undefined
            && canReadModerationFacts(identity, { postId: target.postId, performanceId: target.performanceId });
          const facts = snapshot.factsByPostId[result.postId];
          return <li key={`${result.itemId}:${result.postId}`} data-batch-outcome={result.outcome}>
            <div className="batch-result-head">
              <span>{String(index + 1).padStart(2, '0')}</span>
              <strong>{result.postId}</strong>
              <span className={`batch-outcome ${result.outcome}`}>{outcomeLabels[result.outcome]}</span>
            </div>
            {result.outcome === 'applied' && <dl className="record-details">
              <div><dt>单项操作</dt><dd>{result.receipt.operationId}</dd></div>
              <div><dt>服务端动作</dt><dd>{result.receipt.action}</dd></div>
              <div><dt>正文 / 状态修订</dt><dd>{result.receipt.contentRevision} / {result.receipt.stateRevision}</dd></div>
            </dl>}
            {result.outcome !== 'applied' && <div className="batch-result-error">
              <p><strong>{result.error.code}</strong> · {result.error.message}</p>
              <p className="request-id">请求编号：{result.error.requestId}</p>
              {result.outcome === 'failed' && result.error.code === 'conflict' && target && <div className="batch-facts">
                {factsAllowed && <button type="button" className="button" disabled={facts?.status === 'loading'}
                  onClick={() => { void controller.readFacts(result.postId); }}>
                  {facts?.status === 'loading' ? '正在读取该项新事实' : '读取新事实'}
                </button>}
                {!factsAllowed && <p className="fine-print">读取该项新事实需要当前 content:review 能力及该公演 scope；本批次历史与回执仍保持可读。</p>}
                {facts?.status === 'loading' && <p role="status">正在读取该冲突项的最新审核事实。</p>}
                {facts?.status === 'error' && <p className="review-error batch-fact-error" role="alert">
                  该项新事实读取失败：{factErrorMessage(facts.error.code)}
                  {facts.error.requestId ? ` · 请求编号 ${facts.error.requestId}` : ''}。该项未更新，批次历史与回执保持不变。
                </p>}
                {facts?.status === 'ready' && <div className="batch-fact-ready">
                  <p className="eyebrow">CURRENT FACT / 已读取</p>
                  <p>{stateLabel(facts.item)} · CONTENT {facts.item.revision} / STATE {facts.item.stateRevision}</p>
                  <p className="content-body">{facts.item.body}</p>
                </div>}
              </div>}
            </div>}
          </li>;
        })}
      </ol>
      <div className="batch-original-receipt">
        <label htmlFor="batch-original-receipt">原始完整回执（只读）</label>
        <textarea id="batch-original-receipt" readOnly rows={9} value={JSON.stringify(receipt, null, 2)} />
      </div>
    </section>}

    <div className="actions batch-actions">
      {canSubmitFinal && <button type="button" className="button primary" disabled={busy} onClick={submitFinal}>
        {snapshot.stage === 'unknown' ? '使用原操作键确认结果' : '最终确认并提交批次'}
      </button>}
      {canQueryHistory && <button type="button" className="button"
        disabled={!canQueryHistory || busy} onClick={() => { void controller.queryHistory(); }}>
        {receipt ? '重新查询原批次结果（只读 GET）' : '查询原批次结果（只读 GET）'}
      </button>}
      <button type="button" className="button" disabled={busy} onClick={() => setCancelConfirm(true)}>
        {receipt ? '关闭结果并清除本地记录' : '离开 / 放弃此批次'}
      </button>
    </div>

    {cancelConfirm && <div className="review-cancel batch-cancel" role="group" aria-label="确认离开或放弃批次">
      <p>{snapshot.stage === 'running' || snapshot.stage === 'unknown'
        ? '服务端批次可能仍在运行。此处只会清除本地恢复入口，不会终止服务端批次；之后可能无法从本页面再次查询原键结果。确认离开？'
        : receipt
          ? '确认关闭本次结果并清除本地恢复入口？已持久化的服务端回执不会被撤回。'
          : '确认放弃本次批次草稿或本地确认并清理？尚未派发的命令不会提交。'}</p>
      <div className="actions">
        <button type="button" className="button" onClick={() => {
          setCancelConfirm(false);
          (password.current ?? panel.current)?.focus();
        }}>继续当前批次</button>
        <button type="button" className="button primary" onClick={abandon}>确认放弃并清理</button>
      </div>
    </div>}
  </section>;
}

function stateLabel(item: ModerationItem) {
  return item.reviewState === 'approved' ? '已公开 · 已批准'
    : item.status === 'published' ? '已公开 · 待核' : '私有 · 待审';
}
