import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { RefObject } from 'react';
import { useCustomMutation, useInvalidate, useOne } from '@refinedev/core';
import { ADMIN_COMMAND_LIMITS } from '@lwcc/contracts/v2';
import type { AdminIdentity, CoverSpec } from '@lwcc/contracts/v2';
import type {
  CurrentPostRevision,
  PostEditModerationItem,
  PublishedPostRevision,
} from '@lwcc/contracts/posts-edit-v2';
import { AdminApiError } from './host-ports.ts';
import { canAccess } from './host-ports.ts';
import {
  POST_EDIT_META,
  isUnsubmittedCurrent,
  postEditAuthorizationTarget,
  postEditDetailItem,
  samePostEditSnapshot,
} from './post-edit-domain.ts';
import type { PostEditReviewAction } from './post-edit-transport.ts';
import type {
  PostEditReviewReceipt,
} from './post-edit-transport.ts';
import type { PostEditController } from './post-edit-controller.ts';
import { PostMediaComparisonPanel } from './PostMediaComparisonPanel.tsx';
import './post-edit-review.css';

export type PostEditSelection = {
  readonly item: PostEditModerationItem;
  readonly action: PostEditReviewAction;
};

const actionLabels: Record<PostEditReviewAction, string> = {
  approve: '批准当前修订',
  reject: '驳回当前修订',
  flag: '标记有害内容',
  hide: '隐藏帖子',
  restore: '恢复公开',
};
const actionOrder = ['approve', 'reject', 'flag', 'hide', 'restore'] as const;
const stageLabels = {
  idle: '等待确认当前详情',
  preparing: '正在复读详情并准备命令',
  unavailable: '密码二次验证尚未就绪',
  password: '验证操作者密码',
  verified: '等待最终确认',
  sending: '正在提交原命令',
  unknown: '提交结果待确认',
  conflict: '当前详情已变化',
  expired: '二次验证已到期',
  success: '服务端已确认',
  error: '操作未完成',
} as const;
const errorLabels: Record<string, string> = {
  validation_failed: '请检查审核理由、作者反馈和输入格式。',
  forbidden: '当前权限已发生变化，请重新检查工作区。',
  unauthenticated: '管理会话已结束，请重新登录。',
  identity_changed: '操作者身份已变化，请重新读取工作区。',
  step_up_required: '本次命令需要有效的密码二次验证。',
  conflict: '服务端内容或状态已变化，请读取当前详情后重新确认。',
  expired: '本次二次验证已到期。',
  binding_expired: '本次二次验证已到期。',
  timeout: '请求超时，请根据当前操作状态继续确认。',
  invalid_response: '服务端回执未通过核验，原操作仍需确认。',
  service_unavailable: '服务暂时不可用，稍后可继续确认原操作。',
  quota_exceeded: '请求频率较高，请稍后重试。',
  session_changed: '管理会话已变化，请重新读取工作区。',
  cancelled: '本地请求已取消。',
  aborted: '本地请求已取消。',
  contract_mismatch: '帖子修订契约版本不匹配。',
  not_found: '当前操作或目标尚未找到，原操作仍保留。',
};

function isVisibleConnected(element: HTMLElement | null): element is HTMLElement {
  if (!element?.isConnected) return false;
  const style = element.ownerDocument.defaultView?.getComputedStyle(element);
  return style?.display !== 'none' && style?.visibility !== 'hidden' && element.getClientRects().length > 0;
}

export function CoverDetails({ cover }: { cover: CoverSpec | null }) {
  if (cover === null) {
    return <section className="post-edit-cover post-edit-cover-empty" data-cover-present="false">
      <p className="eyebrow">COVER / 封面</p>
      <p>无封面</p>
    </section>;
  }
  const fields = [
    ['schemaVersion', cover.schemaVersion],
    ['template', cover.template],
    ['templateVersion', cover.templateVersion],
    ['fontVersion', cover.fontVersion],
    ['palette', cover.palette],
    ['title', cover.title],
    ['subtitle', cover.subtitle === null || cover.subtitle === '' ? '未填写' : cover.subtitle],
    ['align', cover.align],
    ['aspect', cover.aspect],
    ['seed', cover.seed],
  ] as const;
  return <section className="post-edit-cover" data-cover-present="true" aria-label="完整封面参数">
    <p className="eyebrow">COVER / 封面</p>
    <dl className="post-edit-cover-fields">
      {fields.map(([field, value]) => <div key={field}>
        <dt>{field}</dt>
        <dd data-cover-field={field}>{value}</dd>
      </div>)}
    </dl>
  </section>;
}

function timeLabel(value: string | null) {
  return value === null ? '—' : <time dateTime={value}>{value}</time>;
}

export function CurrentRevision({ value }: { value: PostEditModerationItem['current'] }) {
  if (isUnsubmittedCurrent(value)) {
    return <section className="post-edit-version post-edit-skeleton" data-unsubmitted-skeleton="true">
      <p className="eyebrow">CURRENT / UNSUBMITTED</p>
      <h3>未提交私稿</h3>
      <dl className="record-details">
        <div><dt>修订</dt><dd>{value.revision}</dd></div>
        <div><dt>状态</dt><dd>not_submitted</dd></div>
      </dl>
      <p>正文、封面、政策和作者反馈由服务端隐藏，管理员不能读取未提交内容。</p>
    </section>;
  }
  const current = value as CurrentPostRevision;
  return <section className="post-edit-version" data-current-review-state={current.reviewState}>
    <p className="eyebrow">CURRENT / 当前修订</p>
    <h3>第 {current.revision} 修订 · {current.reviewState}</h3>
    <div className="post-edit-body" data-post-edit-body>{current.body}</div>
    <CoverDetails cover={current.cover} />
    <dl className="record-details">
      <div><dt>提交时间</dt><dd>{timeLabel(current.submittedAt)}</dd></div>
      <div><dt>复核时间</dt><dd>{timeLabel(current.reviewedAt)}</dd></div>
      <div><dt>提交政策</dt><dd>{current.submittedPolicy
        ? `${current.submittedPolicy.mode} · P${current.submittedPolicy.performancePolicyRevision} / G${current.submittedPolicy.globalModerationRevision}`
        : '—'}</dd></div>
      {current.authorFeedback !== null && <div><dt>作者反馈</dt><dd>{current.authorFeedback}</dd></div>}
    </dl>
  </section>;
}

export function PublicRevision({ value }: { value: PublishedPostRevision | null }) {
  if (value === null) {
    return <section className="post-edit-version post-edit-hidden-public" data-public-hidden="true">
      <p className="eyebrow">PUBLIC / 当前公开</p>
      <h3>当前无公开内容</h3>
      <p>帖子已隐藏，历史修订仍只用于服务端审核事实。</p>
    </section>;
  }
  return <section className="post-edit-version" data-public-revision={value.revision}>
    <p className="eyebrow">PUBLIC / 当前公开</p>
    <h3>第 {value.revision} 修订</h3>
    <div className="post-edit-body">{value.body}</div>
    <CoverDetails cover={value.cover} />
    <dl className="record-details">
      <div><dt>发布规则</dt><dd>{value.publicationRule ?? 'initial'}</dd></div>
      <div><dt>发布依据</dt><dd>{value.publicationBasis}</dd></div>
      <div><dt>公开政策</dt><dd>{`${value.submittedPolicy.mode} · P${value.submittedPolicy.performancePolicyRevision} / G${value.submittedPolicy.globalModerationRevision}`}</dd></div>
    </dl>
  </section>;
}

export function PostEditActions({ identity, item, onAction, busy = false }: {
  identity: AdminIdentity;
  item: PostEditModerationItem;
  onAction?: (action: PostEditReviewAction) => void;
  busy?: boolean;
}) {
  const target = postEditAuthorizationTarget(item);
  return <div className="actions post-edit-actions">
    {actionOrder.map(action => canAccess(identity, 'moderation', action, target)
      ? <button key={action} type="button" className="button" disabled={!onAction || busy}
        data-post-edit-action={action} onClick={() => {
          if (!busy && onAction && canAccess(identity, 'moderation', action, target)) onAction(action);
        }}>{actionLabels[action]}</button>
      : null)}
  </div>;
}

export function PostEditReviewPanel({ identity, controller, selection, externallyBusy, onSelectionChange, onClose,
  returnFocus, fallbackFocus }: {
  identity: AdminIdentity;
  controller: PostEditController;
  selection: PostEditSelection;
  externallyBusy: boolean;
  onSelectionChange: (next: PostEditSelection) => void;
  onClose: () => void;
  returnFocus: RefObject<HTMLElement | null>;
  fallbackFocus: RefObject<HTMLElement | null>;
}) {
  const snapshot = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot);
  const [displayed, setDisplayed] = useState<PostEditModerationItem>(selection.item);
  const [reason, setReason] = useState('');
  const [feedback, setFeedback] = useState('');
  const [reasonCode, setReasonCode] = useState<'spam' | 'harmful' | 'other'>('harmful');
  const [dispositionRef, setDispositionRef] = useState('');
  const [adoptRequired, setAdoptRequired] = useState(false);
  const [recovering, setRecovering] = useState(false);
  const [localNotice, setLocalNotice] = useState('');
  const [cancelConfirm, setCancelConfirm] = useState(false);
  const password = useRef<HTMLInputElement>(null);
  const panel = useRef<HTMLElement>(null);
  const closing = useRef(false);
  const lastReceipt = useRef<PostEditReviewReceipt | null>(null);
  const invalidate = useInvalidate();
  const finalMutation = useCustomMutation();
  const { query, result } = useOne<PostEditModerationItem & { id: string }, AdminApiError>({
    resource: 'moderation',
    id: selection.item.postId,
    meta: POST_EDIT_META,
    queryOptions: { retry: false },
    errorNotification: false,
  });
  const latest = result ? postEditDetailItem(result) : undefined;
  const operation = snapshot.operation;
  const action = operation?.action ?? selection.action;
  const authorized = canAccess(identity, 'moderation', action, postEditAuthorizationTarget(displayed));
  const originalOperationAuthorized = Boolean(operation && canAccess(
    identity,
    'moderation',
    operation.action,
    postEditAuthorizationTarget(operation.item),
  ));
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
    if (!latest || closing.current) return;
    if (snapshot.stage === 'success') {
      setDisplayed(latest);
      setAdoptRequired(false);
      onSelectionChange({ item: latest, action: selection.action });
      return;
    }
    if (snapshot.stage !== 'conflict') setAdoptRequired(!samePostEditSnapshot(displayed, latest));
  }, [latest, snapshot.stage]);
  useEffect(() => {
    if (snapshot.stage !== 'success' || !historicalReceipt || lastReceipt.current === historicalReceipt) return;
    lastReceipt.current = historicalReceipt;
    void invalidate({ resource: 'moderation', invalidates: ['list'] });
    void invalidate({ resource: 'performance-policies', id: historicalReceipt.post.performanceId, invalidates: ['detail'] });
    void query.refetch();
  }, [snapshot.stage, historicalReceipt, invalidate, query]);
  useEffect(() => {
    if (['verified', 'success', 'conflict', 'expired', 'error'].includes(snapshot.stage)) {
      panel.current?.focus();
    }
  }, [snapshot.stage]);

  async function prepare() {
    if (locked || adoptRequired || !authorized || !canAccess(
      identity,
      'moderation',
      selection.action,
      postEditAuthorizationTarget(displayed),
    )) return;
    setLocalNotice('');
    const trimmedRef = dispositionRef.trim();
    await controller.begin({
      item: displayed,
      action: selection.action,
      reason,
      ...(selection.action === 'reject' ? { authorFeedback: feedback } : {}),
      ...(selection.action === 'flag' ? { reasonCode } : {}),
      ...(selection.action === 'restore' && trimmedRef ? { dispositionRef: trimmedRef } : {}),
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
    if (!originalOperationAuthorized || !operation || finalMutation.mutation.isPending
      || !['verified', 'unknown', 'success'].includes(snapshot.stage)) return;
    finalMutation.mutate({
      url: 'post-edit-moderation-command',
      method: 'post',
      values: { handle: operation.handle },
      errorNotification: false,
      successNotification: false,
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
      const next = refreshed.data?.data as PostEditModerationItem | undefined;
      if (!next || !canAccess(identity, 'moderation', action, postEditAuthorizationTarget(next))) {
        setLocalNotice('当前详情不可见或当前身份已无对应权限。原命令仍保留，请关闭后重新检查工作区。');
        return;
      }
      const nextConflict = !samePostEditSnapshot(displayed, next);
      setAdoptRequired(snapshot.stage === 'conflict' || nextConflict);
      setLocalNotice(nextConflict
        ? '已读取当前详情。请核对后明确采用该详情，再重新准备新命令。'
        : snapshot.stage === 'conflict'
          ? '当前详情与已展示快照一致，但原命令已冲突。请明确采用当前事实后重新准备。'
          : '当前详情与已展示快照一致。');
    } catch {
      setLocalNotice('读取当前详情失败。原命令仍保留。');
    } finally { setRecovering(false); }
  }
  function adoptLatest() {
    if (!latest || locked || !canAccess(identity, 'moderation', action, postEditAuthorizationTarget(latest))) return;
    controller.clear();
    finalMutation.mutation.reset();
    setDisplayed(latest);
    setAdoptRequired(false);
    setLocalNotice('已显式采用当前详情。理由与反馈保留，请重新确认并准备新命令。');
    onSelectionChange({ item: latest, action });
  }
  function close() {
    closing.current = true;
    if (password.current) password.current.value = '';
    controller.clear();
    finalMutation.mutation.reset();
    onClose();
    requestAnimationFrame(() => {
      const original = isVisibleConnected(returnFocus.current) ? returnFocus.current : null;
      const fallback = isVisibleConnected(fallbackFocus.current) ? fallbackFocus.current : null;
      (original ?? fallback)?.focus({ preventScroll: true });
    });
  }

  return <section className="review-command post-edit-command" ref={panel} tabIndex={-1}
    aria-labelledby="post-edit-command-title" data-post-edit-stage={snapshot.stage}
    data-post-edit-action={action}>
    <div className="card-meta"><span className="pill chili">帖子修订审核</span>
      <span className="mono">{stageLabels[snapshot.stage]}</span></div>
    <div className="post-edit-title-row">
      <div><p className="eyebrow">REPLACEMENT / {displayed.postId}</p><h2 id="post-edit-command-title">{actionLabels[action]}</h2></div>
      <dl className="record-details compact">
        <div><dt>状态</dt><dd>{displayed.status}</dd></div>
        <div><dt>内容 / 状态 CAS</dt><dd>{displayed.current.revision} / {displayed.stateRevision}</dd></div>
      </dl>
    </div>

    {query.isFetching ? <section className="post-edit-detail-state" role="status">正在读取完整当前详情...</section>
      : query.error ? <section className="post-edit-detail-state post-edit-detail-error" role="alert">
        <strong>详情读取失败</strong><p>{query.error.message}</p>
        <button type="button" className="button" onClick={() => { void query.refetch(); }}>重新读取详情</button>
      </section>
        : latest ? <>
          {adoptRequired && <section className="post-edit-conflict" role="alert" data-snapshot-conflict="true">
            <p className="eyebrow">SNAPSHOT CONFLICT</p>
            <h3>列表快照与当前详情不同</h3>
            <p>系统没有自动替换 CAS。请核对服务端当前详情，再明确采用它并重新准备命令。</p>
            <button type="button" className="button primary" disabled={recovering || locked} onClick={adoptLatest}>
              查看并采用当前详情
            </button>
          </section>}
          <div className="post-edit-compare">
            <CurrentRevision value={latest.current} />
            <PublicRevision value={latest.public} />
          </div>
          <PostMediaComparisonPanel postId={latest.postId} />
          <dl className="record-details post-edit-facts">
            <div><dt>公演</dt><dd>{latest.performanceId}</dd></div>
            <div><dt>作者</dt><dd>{latest.authorId}</dd></div>
            <div><dt>首次公开</dt><dd>{timeLabel(latest.firstPublishedAt)}</dd></div>
            <div><dt>更新时间</dt><dd>{timeLabel(latest.updatedAt)}</dd></div>
          </dl>
        </> : null}

    {!adoptRequired && <form className="review-form post-edit-form" onSubmit={event => {
      event.preventDefault();
      void prepare();
    }}>
      <label htmlFor="post-edit-reason">审核理由</label>
      <textarea id="post-edit-reason" rows={3} required maxLength={ADMIN_COMMAND_LIMITS.reasonCharacters}
        value={reason} onChange={event => setReason(event.target.value)} readOnly={formLocked} />
      {selection.action === 'reject' && <>
        <label htmlFor="post-edit-feedback">给作者的反馈</label>
        <textarea id="post-edit-feedback" rows={3} required maxLength={ADMIN_COMMAND_LIMITS.authorFeedbackCharacters}
          value={feedback} onChange={event => setFeedback(event.target.value)} readOnly={formLocked} />
      </>}
      {selection.action === 'flag' && <>
        <label htmlFor="post-edit-reason-code">内容标记类别</label>
        <select id="post-edit-reason-code" value={reasonCode} disabled={formLocked}
          onChange={event => setReasonCode(event.target.value as typeof reasonCode)}>
          <option value="spam">垃圾内容</option><option value="harmful">有害内容</option><option value="other">其他</option>
        </select>
      </>}
      {selection.action === 'restore' && <>
        <label htmlFor="post-edit-disposition-ref">关联举报 / 申诉 ID（可选）</label>
        <input id="post-edit-disposition-ref" type="text" value={dispositionRef}
          onChange={event => setDispositionRef(event.target.value)} readOnly={formLocked}
          placeholder="如 open appealId 或 triaging reportId" />
      </>}
      {(!operation || ['unavailable', 'error', 'success'].includes(snapshot.stage)) &&
        <button className="button primary" disabled={locked || !authorized || !latest || !reason.trim()
          || selection.action === 'reject' && !feedback.trim()}>复读当前详情并准备二次验证</button>}
    </form>}

    {operation && <div className="command-facts">
      <p className="eyebrow">FROZEN COMMAND / 已确认修订</p>
      <dl className="record-details">
        <div><dt>原操作键</dt><dd className="review-key">{operation.key}</dd></div>
        <div><dt>动作</dt><dd>{`posts:${operation.action}`}</dd></div>
        <div><dt>内容 / 状态 CAS</dt><dd>{operation.command.targetContentRevision} / {operation.command.expectedStateRevision}</dd></div>
        {'expectedPolicyRevision' in operation.command && <>
          <div><dt>公演政策修订</dt><dd>{operation.command.expectedPolicyRevision}</dd></div>
          <div><dt>全局审核修订</dt><dd>{operation.command.expectedGlobalModerationRevision}</dd></div>
        </>}
        {snapshot.expiresAt !== null && <div><dt>固定到期时间</dt><dd>{timeLabel(new Date(snapshot.expiresAt).toISOString())}</dd></div>}
      </dl>
    </div>}

    {snapshot.stage === 'password' && <form className="review-form password-form" onSubmit={event => {
      event.preventDefault();
      void verify();
    }}>
      <label htmlFor="post-edit-password">验证当前操作者密码</label>
      <input ref={password} id="post-edit-password" type="password"
        autoComplete="current-password" minLength={12} maxLength={128} required />
      <p className="fine-print">密码仅用于当前固定二次验证，不写入命令或本地快照。</p>
      <button className="button primary">验证密码</button>
    </form>}

    <div className="review-status post-edit-status" role="status" aria-live="polite">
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

    {historicalReceipt && <div className="review-receipt post-edit-receipt" data-post-edit-history="confirmed">
      <p className="eyebrow">PERSISTED OPERATION / 历史回执</p>
      <dl className="record-details">
        <div><dt>操作编号</dt><dd>{historicalReceipt.operationId}</dd></div>
        <div><dt>动作</dt><dd>{historicalReceipt.action}</dd></div>
        <div><dt>应用时间</dt><dd>{timeLabel(historicalReceipt.appliedAt)}</dd></div>
        <div><dt>结果</dt><dd>{historicalReceipt.replayed ? '原键/原操作重放确认' : '首次持久化'}</dd></div>
        {historicalReceipt.policyCas && <div><dt>批准政策 CAS</dt><dd>P{historicalReceipt.policyCas.performancePolicyRevision} / G{historicalReceipt.policyCas.globalModerationRevision}</dd></div>}
      </dl>
      <p>以上仅描述原操作事实；当前内容以独立详情读取为准。</p>
    </div>}
    {snapshot.lookup.phase === 'failed' && snapshot.lookup.error && <section
      className="post-edit-detail-state post-edit-detail-error post-edit-lookup-error"
      role="alert" data-post-edit-lookup-state="failed">
      <strong>原操作回执复核未完成</strong>
      <p>{errorLabels[snapshot.lookup.error.code] ?? '原操作结果暂时无法重新确认。'}</p>
      {snapshot.lookup.error.requestId && <p className="request-id">请求编号：{snapshot.lookup.error.requestId}</p>}
      <p>上方历史回执仍为已确认事实；当前详情读取与结果复核彼此独立。</p>
    </section>}

    <div className="actions post-edit-panel-actions">
      {(snapshot.stage === 'verified' || snapshot.stage === 'unknown') &&
        <button type="button" className="button primary"
          disabled={finalMutation.mutation.isPending || !originalOperationAuthorized} onClick={sendFinal}>
          {snapshot.stage === 'unknown' ? '使用原操作键确认结果' : '最终确认并提交'}
        </button>}
      {snapshot.stage === 'success' &&
        <button type="button" className="button"
          disabled={finalMutation.mutation.isPending || !originalOperationAuthorized} onClick={sendFinal}>
          重新读取原操作回执
        </button>}
      {(['conflict', 'expired'].includes(snapshot.stage) || adoptRequired) &&
        <button type="button" className="button" disabled={recovering} onClick={() => { void reread(); }}>
          {recovering ? '正在读取当前详情' : '读取当前详情'}
        </button>}
      <button type="button" className="button"
        onClick={() => { if (closeNeedsConfirmation) setCancelConfirm(true); else close(); }}>
        {closeNeedsConfirmation ? '取消 / 放弃本地操作' : '关闭审核面板'}
      </button>
    </div>
    {cancelConfirm && <div className="review-cancel" role="group" aria-label="确认放弃帖子修订操作">
      <p>{snapshot.finalDispatched
        ? '命令已派发，关闭会清除本地原操作入口；服务端结果仍需后续查询。'
        : '确认放弃本次本地验证和操作键？'}</p>
      <div className="actions"><button type="button" className="button" onClick={() => setCancelConfirm(false)}>继续操作</button>
        <button type="button" className="button primary" onClick={close}>确认放弃并关闭</button></div>
    </div>}
  </section>;
}
