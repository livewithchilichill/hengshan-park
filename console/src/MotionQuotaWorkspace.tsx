import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useCustomMutation, useInvalidate, useList } from '@refinedev/core';
import { canAccess } from './host-ports.ts';
import { MOTION_CREDIT_GRANT_ACTION, MOTION_POLICY_UPDATE_ACTION } from './motion-actions.ts';
import { isValidMotionWeekKey } from './motion-quota-transport.ts';
import type { MotionQuotaController } from './motion-quota-controller.ts';
import type {
  MotionAuditLogView,
  MotionCreditView,
  MotionPolicyView,
} from '@lwcc/contracts/motion-v2';
import type { AdminIdentity } from '@lwcc/contracts/v2';
import type { AdminApiError } from './host-ports.ts';
import './review.css';

// The policy DTO pins these against the frozen caps; the parser rejects any other value,
// so the annotations below render frozen contract facts (S5_L1_CONTRACT_FREEZE §2.2/§5).
function formatBytes(bytes: number): string {
  const mega = bytes / 1_000_000;
  return `${bytes} 字节（${Number.isInteger(mega) ? mega : mega.toFixed(1)} MB）`;
}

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
  validation_failed: '提交内容未通过校验：检查额度范围（周额度 1..100 / 并发尝试 1..10 / 积分 1..100）、理由与修订号。',
  forbidden: '当前账户缺少实况额度管理能力（admin 角色 + moderation:configure）。',
  unauthenticated: '管理会话已结束，请重新登录。',
  identity_changed: '操作者身份已变化，请重新读取工作区。',
  step_up_required: '本次命令需要有效的密码二次验证。',
  conflict: '策略修订已变化（CAS 冲突）：服务端以最新修订为准，请重新读取后以最新修订号重新提交。',
  contract_mismatch: '管理服务契约版本尚未就绪，请等待服务升级后重新检查。',
  expired: '本次二次验证已到期。',
  binding_expired: '本次二次验证已到期。',
  timeout: '请求超时，请使用原操作键确认结果。',
  invalid_response: '服务端回执未通过核验。',
  service_unavailable: '实况额度服务暂时不可用。',
  quota_exceeded: '请求频率较高，请稍后重试。',
  session_changed: '管理会话已变化，请重新读取工作区。',
  cancelled: '本地请求已取消。',
  aborted: '本地请求已取消。',
  not_found: '目标资源或端点不存在。',
};

const USER_DID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_:-]{0,127}$/;

export function MotionQuotaWorkspace({
  identity,
  controller,
}: {
  identity: AdminIdentity;
  controller: MotionQuotaController;
}) {
  if (!canAccess(identity, 'motion-quota', 'list')) return null;
  return <MotionQuotaContent identity={identity} controller={controller} />;
}

function MotionQuotaContent({
  identity,
  controller,
}: {
  identity: AdminIdentity;
  controller: MotionQuotaController;
}) {
  const snapshot = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot);
  // Policy form values default to the loaded policy; user edits are drafts that reset when
  // a new policy revision arrives (SSR renders the policy defaults directly).
  const [policyWeeklyDraft, setPolicyWeeklyDraft] = useState<string | null>(null);
  const [policyAttemptsDraft, setPolicyAttemptsDraft] = useState<string | null>(null);
  const [policyReason, setPolicyReason] = useState('');
  const [policyNativeVideo, setPolicyNativeVideo] = useState(false);
  const [policyFormError, setPolicyFormError] = useState<string | null>(null);
  const [creditUserDid, setCreditUserDid] = useState('');
  const [creditDelta, setCreditDelta] = useState('');
  const [creditReason, setCreditReason] = useState('');
  const [creditWeekKey, setCreditWeekKey] = useState('');
  const [creditFormError, setCreditFormError] = useState<string | null>(null);
  const [searchUserDid, setSearchUserDid] = useState('');
  const [searchWeekKey, setSearchWeekKey] = useState('');
  const [searchFormError, setSearchFormError] = useState<string | null>(null);
  const [creditsSearch, setCreditsSearch] = useState<{ userDid: string | null; weekKey: string | null } | null>(null);
  const password = useRef<HTMLInputElement>(null);
  const lastReceipt = useRef(snapshot.receipt);
  const invalidate = useInvalidate();
  const finalMutation = useCustomMutation();

  const policyQuery = useList<Record<string, never>, AdminApiError>({
    resource: 'motion-quota',
    meta: { view: 'policy' },
    queryOptions: { retry: false },
    errorNotification: false,
  });
  const policyPayload = (policyQuery.result ?? null) as unknown as
    { policy?: MotionPolicyView | null; auditLogs?: readonly MotionAuditLogView[] } | null;
  const policy = policyPayload?.policy ?? null;
  const policyAuditLogs = policyPayload?.auditLogs ?? [];
  const policyWeeklyValue = policyWeeklyDraft ?? (policy ? String(policy.weeklyAttachmentLimit) : '');
  const policyAttemptsValue = policyAttemptsDraft ?? (policy ? String(policy.maxActiveAttempts) : '');

  const creditsQuery = useList<Record<string, never>, AdminApiError>({
    resource: 'motion-quota',
    meta: { view: 'credits', userDid: creditsSearch?.userDid ?? null, weekKey: creditsSearch?.weekKey ?? null },
    queryOptions: { retry: false, enabled: creditsSearch !== null },
    errorNotification: false,
  });
  const creditsPayload = (creditsQuery.result ?? null) as unknown as
    { credits?: readonly MotionCreditView[]; auditLogs?: readonly MotionAuditLogView[] } | null;
  // While the credits query is disabled (no search yet) the result is empty and neither the
  // ledger table nor the credits-sourced audit table renders.
  const credits = creditsPayload?.credits ?? null;
  const creditsAuditLogs = creditsPayload?.auditLogs ?? [];

  const canUpdatePolicy = canAccess(identity, 'motion-quota', MOTION_POLICY_UPDATE_ACTION);
  const canGrantCredits = canAccess(identity, 'motion-quota', MOTION_CREDIT_GRANT_ACTION);
  const operation = snapshot.operation;
  const commandPending = controller.hasPending() || snapshot.stage === 'preparing' || snapshot.stage === 'sending';
  const formLocked = commandPending || Boolean(operation);
  const casConflict = snapshot.error !== null && (snapshot.error.statusCode === 409 || snapshot.stage === 'conflict');

  useEffect(() => () => {
    controller.clear();
  }, [controller]);

  useEffect(() => {
    // A fresh policy revision resets in-progress drafts so the form re-syncs after CAS
    // recovery or a successful update refetch.
    setPolicyWeeklyDraft(null);
    setPolicyAttemptsDraft(null);
    setPolicyReason('');
    setPolicyNativeVideo(false);
    setPolicyFormError(null);
  }, [policy]);

  useEffect(() => {
    if (snapshot.stage !== 'password' && password.current) password.current.value = '';
    if (snapshot.stage === 'password') password.current?.focus();
    return () => { if (password.current) password.current.value = ''; };
  }, [snapshot.stage]);

  useEffect(() => {
    if (snapshot.stage !== 'success' || !snapshot.receipt || lastReceipt.current === snapshot.receipt) return;
    lastReceipt.current = snapshot.receipt;
    void invalidate({ resource: 'motion-quota', invalidates: ['list'] });
    void policyQuery.query.refetch();
    if (creditsSearch !== null) void creditsQuery.query.refetch();
  }, [snapshot.stage, snapshot.receipt, snapshot.operation, controller, invalidate, policyQuery, creditsQuery, creditsSearch]);

  async function startPolicyUpdate() {
    if (!canUpdatePolicy || !policy || formLocked) return;
    const weekly = Number(policyWeeklyValue);
    const attempts = Number(policyAttemptsValue);
    const reason = policyReason.trim();
    // Permanently locked cap (contract §1.3): the control is disabled, and any state that
    // is not exactly the locked value refuses the submit before a command is prepared.
    if (policyNativeVideo !== false) {
      setPolicyFormError('nativeVideoEnabled 已永久锁定为 false，无法启用原生长视频上传。');
      return;
    }
    if (!Number.isSafeInteger(weekly) || weekly < 1 || weekly > 100) {
      setPolicyFormError('weeklyAttachmentLimit 须为 1..100 的整数。');
      return;
    }
    if (!Number.isSafeInteger(attempts) || attempts < 1 || attempts > 10) {
      setPolicyFormError('maxActiveAttempts 须为 1..10 的整数。');
      return;
    }
    if (reason === '' || [...reason].length > 200) {
      setPolicyFormError('变更理由必填，且不超过 200 个字符。');
      return;
    }
    setPolicyFormError(null);
    await controller.begin({
      channel: 'policy',
      expectedRevision: policy.revision,
      weeklyAttachmentLimit: weekly,
      maxActiveAttempts: attempts,
      reason,
      nativeVideoEnabled: false,
    });
  }

  async function startCreditGrant() {
    if (!canGrantCredits || formLocked) return;
    const userDid = creditUserDid.trim();
    if (!USER_DID_PATTERN.test(userDid)) {
      setCreditFormError('userDid 须以字母或数字开头，仅含字母、数字、下划线、冒号与连字符。');
      return;
    }
    const delta = Number(creditDelta);
    if (!Number.isSafeInteger(delta) || delta < 1 || delta > 100) {
      setCreditFormError('deltaCredits 须为 1..100 的整数。');
      return;
    }
    const reason = creditReason.trim();
    if (reason === '' || [...reason].length > 200) {
      setCreditFormError('发放理由必填，且不超过 200 个字符。');
      return;
    }
    const weekKey = creditWeekKey.trim();
    if (weekKey !== '' && !isValidMotionWeekKey(weekKey)) {
      setCreditFormError('weekKey 须为周一日期（YYYY-MM-DD）；留空表示当前 Asia/Shanghai 自然周。');
      return;
    }
    setCreditFormError(null);
    await controller.begin({
      channel: 'credit',
      userDid,
      deltaCredits: delta,
      reason,
      weekKey: weekKey === '' ? null : weekKey,
    });
  }

  function startCreditsSearch() {
    const userDid = searchUserDid.trim();
    const weekKey = searchWeekKey.trim();
    if (userDid !== '' && !USER_DID_PATTERN.test(userDid)) {
      setSearchFormError('userDid 筛选格式不符。');
      return;
    }
    if (weekKey !== '' && !isValidMotionWeekKey(weekKey)) {
      setSearchFormError('weekKey 筛选须为周一日期（YYYY-MM-DD）。');
      return;
    }
    setSearchFormError(null);
    setCreditsSearch({ userDid: userDid === '' ? null : userDid, weekKey: weekKey === '' ? null : weekKey });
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
    if (!operation || finalMutation.mutation.isPending || !['verified', 'unknown', 'success'].includes(snapshot.stage)) return;
    finalMutation.mutate({
      url: 'motion-quota-command',
      method: 'post',
      values: { handle: operation.handle },
      errorNotification: false,
      successNotification: false,
    });
  }

  function recoverFromConflict() {
    if (password.current) password.current.value = '';
    controller.clear();
    finalMutation.mutation.reset();
    void invalidate({ resource: 'motion-quota', invalidates: ['list'] });
    void policyQuery.query.refetch();
  }

  function clearCommand() {
    if (password.current) password.current.value = '';
    controller.clear();
    finalMutation.mutation.reset();
    setPolicyFormError(null);
    setCreditFormError(null);
  }

  const policyFacts: ReadonlyArray<readonly [string, string]> = policy
    ? [
      ['策略修订（revision）', String(policy.revision)],
      ['周度 Live Photo 上限（weeklyAttachmentLimit）', `${policy.weeklyAttachmentLimit} / 自然周（Asia/Shanghai，周一 00:00 起算）`],
      ['并发活跃上传尝试（maxActiveAttempts）', String(policy.maxActiveAttempts)],
      ['实况片段标称时长（maxDurationMs）', `${policy.maxDurationMs} ms（容器容差 +${policy.durationToleranceMs} ms，接受 ≤ ${policy.maxDurationMs + policy.durationToleranceMs} ms）`],
      ['静态帧输入上限（maxStillInputBytes）', formatBytes(policy.maxStillInputBytes)],
      ['实况轨输入上限（maxMotionInputBytes）', formatBytes(policy.maxMotionInputBytes)],
      ['最大边长（maxDimension）', `${policy.maxDimension} px`],
      ['单帖实况照片上限（maxLivePhotosPerPost）', String(policy.maxLivePhotosPerPost)],
    ]
    : [];
  const updatedAt = policy?.updatedAt ?? null;

  return <div className="motion-quota-workspace" data-motion-quota-workspace="ready">
    <section className="media-ops-section" data-motion-policy-section>
      <h3>Live Photo 周额度策略（只读视图）</h3>
      {policyQuery.query.isFetching ? <section className="empty-panel" role="status">正在读取额度策略...</section>
        : policyQuery.query.error ? <section className="empty-panel" role="alert">
          <h2>额度策略读取失败</h2><p>{policyQuery.query.error.message}</p>
          <button type="button" className="button" onClick={() => { void policyQuery.query.refetch(); }}>重新读取</button>
        </section>
          : policy ? <table className="media-ops-table" data-motion-policy-table>
            <thead>
              <tr><th>字段</th><th>当前值</th></tr>
            </thead>
            <tbody>
              {policyFacts.map(([field, value]) => <tr key={field} data-motion-policy-row>
                <td>{field}</td><td className="mono">{value}</td>
              </tr>)}
              <tr data-motion-policy-row>
                <td>原生长视频上传（nativeVideoEnabled）</td>
                <td>
                  <span className="pill" data-motion-policy-native-video="locked">锁定 / 关闭</span>
                  <span className="fine-print"> 永久禁用（契约 §1.3，服务端 422 NATIVE_VIDEO_DISABLED）</span>
                </td>
              </tr>
            </tbody>
          </table>
            : <section className="empty-panel" role="status">暂无策略数据。</section>}
      {policy && <p className="fine-print" data-motion-policy-revision>当前策略修订（revision）：{policy.revision}</p>}
      {updatedAt && <p className="fine-print">updatedAt：<time dateTime={updatedAt}>{updatedAt}</time></p>}
    </section>

    {canUpdatePolicy && policy && <section className="review-command" data-motion-policy-update-panel>
      <div className="card-meta"><span className="pill chili">受控变更 / CAS</span><span className="mono">expectedRevision={policy.revision}</span></div>
      <h3>变更周额度策略</h3>
      <p className="fine-print">提交携带 expectedRevision={policy.revision} 进行 CAS 校验；服务端修订已推进时返回 409 REVISION_CONFLICT，需重新读取后重试。</p>
      <form className="review-form" onSubmit={(event) => { event.preventDefault(); void startPolicyUpdate(); }}>
        <label htmlFor="motion-policy-weekly-limit">weeklyAttachmentLimit（1..100，每周可完成的 Live Photo 数）</label>
        <input id="motion-policy-weekly-limit" type="number" min={1} max={100} step={1} required
          data-motion-policy-weekly-limit value={policyWeeklyValue} readOnly={formLocked}
          onChange={(event) => setPolicyWeeklyDraft(event.target.value)} />
        <label htmlFor="motion-policy-active-attempts">maxActiveAttempts（1..10，并发活跃上传尝试上限）</label>
        <input id="motion-policy-active-attempts" type="number" min={1} max={10} step={1} required
          data-motion-policy-active-attempts value={policyAttemptsValue} readOnly={formLocked}
          onChange={(event) => setPolicyAttemptsDraft(event.target.value)} />
        <label className="checkbox-inline">
          <input type="checkbox" data-motion-policy-native-video checked={policyNativeVideo} disabled
            onChange={(event) => setPolicyNativeVideo(event.target.checked)} />
          <span>启用原生长视频上传（永久锁定为关闭，不可编辑）</span>
        </label>
        <label htmlFor="motion-policy-reason">变更理由（必填，≤200 字符）</label>
        <input id="motion-policy-reason" type="text" data-motion-policy-reason maxLength={200} required
          value={policyReason} readOnly={formLocked} onChange={(event) => setPolicyReason(event.target.value)} />
        {policyFormError && <p className="review-error" role="alert" data-motion-policy-form-error>{policyFormError}</p>}
        <div className="actions">
          {(!operation || ['unavailable', 'error', 'success'].includes(snapshot.stage)) &&
            <button type="submit" className="button primary" data-motion-policy-submit disabled={formLocked}>
              确认策略变更并准备二次验证
            </button>}
          <button type="button" className="button" disabled={commandPending} onClick={clearCommand}>取消变更</button>
        </div>
      </form>
    </section>}

    <section className="media-ops-section" data-motion-credits-section>
      <h3>例外积分账本查询（append-only）</h3>
      <p className="fine-print" data-motion-ledger-notice>
        额度账本为 append-only：grant / consume 条目只能追加，不能修改或删除（数据库触发器强制）。
        查询默认覆盖全部用户；可按 userDid 与周起始日（weekKey，Asia/Shanghai 周一）过滤。
      </p>
      <form className="review-form" onSubmit={(event) => { event.preventDefault(); startCreditsSearch(); }}>
        <label htmlFor="motion-credits-search-user-did">userDid（可选）</label>
        <input id="motion-credits-search-user-did" type="text" data-motion-credits-search-user-did
          autoComplete="off" value={searchUserDid} onChange={(event) => setSearchUserDid(event.target.value)} />
        <label htmlFor="motion-credits-search-week-key">weekKey（可选，周一 YYYY-MM-DD）</label>
        <input id="motion-credits-search-week-key" type="text" placeholder="留空查询全部周" data-motion-credits-search-week-key
          autoComplete="off" value={searchWeekKey} onChange={(event) => setSearchWeekKey(event.target.value)} />
        {searchFormError && <p className="review-error" role="alert" data-motion-credits-search-error>{searchFormError}</p>}
        <button type="submit" className="button" data-motion-credits-search-submit>查询积分账本</button>
      </form>
      {(creditsSearch !== null || credits !== null) && (creditsQuery.query.isFetching
        ? <section className="empty-panel" role="status">正在读取积分账本...</section>
        : creditsQuery.query.error ? <section className="empty-panel" role="alert">
          <h2>积分账本读取失败</h2><p>{creditsQuery.query.error.message}</p>
          <button type="button" className="button" onClick={() => { void creditsQuery.query.refetch(); }}>重新读取</button>
        </section>
          : credits === null || credits.length === 0 ? <p className="fine-print" data-motion-credits-empty>当前筛选范围内暂无积分条目。</p>
            : <div className="lw-table-wrap"><table className="media-ops-table" data-motion-credits-table>
              <thead>
                <tr><th>entryId</th><th>userDid</th><th>weekKey</th><th>delta</th><th>reason</th><th>expiresAt</th></tr>
              </thead>
              <tbody>
                {credits.map(credit => <tr key={credit.entryId} data-motion-credit-row={credit.entryId}>
                  <td className="mono">{credit.entryId}</td>
                  <td className="mono">{credit.userDid}</td>
                  <td className="mono">{credit.weekKey}</td>
                  <td className="mono">{credit.delta > 0 ? `+${credit.delta}` : credit.delta}</td>
                  <td>{credit.reason}</td>
                  <td className="mono"><time dateTime={new Date(credit.expiresAtMs).toISOString()}>{new Date(credit.expiresAtMs).toISOString()}</time></td>
                </tr>)}
              </tbody>
            </table></div>)}
    </section>

    {canGrantCredits && <section className="policy-card control-form" data-motion-credit-grant-panel>
      <div className="card-meta"><span className="pill chili">例外积分 / STEP-UP</span><span className="mono">motion:credit:grant</span></div>
      <h3>发放例外积分</h3>
      <p className="fine-print">deltaCredits 追加到目标用户的当周有效额度（effectiveLimit = weeklyAttachmentLimit + bonusCredits）；grants 条目过期于目标自然周结束。</p>
      <form className="review-form" onSubmit={(event) => { event.preventDefault(); void startCreditGrant(); }}>
        <label htmlFor="motion-credit-user-did">userDid（目标用户）</label>
        <input id="motion-credit-user-did" type="text" data-motion-credit-user-did autoComplete="off" required
          value={creditUserDid} readOnly={formLocked} onChange={(event) => setCreditUserDid(event.target.value)} />
        <label htmlFor="motion-credit-delta">deltaCredits（1..100）</label>
        <input id="motion-credit-delta" type="number" min={1} max={100} step={1} required
          data-motion-credit-delta value={creditDelta} readOnly={formLocked}
          onChange={(event) => setCreditDelta(event.target.value)} />
        <label htmlFor="motion-credit-reason">发放理由（必填，≤200 字符）</label>
        <input id="motion-credit-reason" type="text" data-motion-credit-reason maxLength={200} required
          value={creditReason} readOnly={formLocked} onChange={(event) => setCreditReason(event.target.value)} />
        <label htmlFor="motion-credit-week-key">weekKey（可选，周一 YYYY-MM-DD；留空 = 本周）</label>
        <input id="motion-credit-week-key" type="text" data-motion-credit-week-key autoComplete="off"
          value={creditWeekKey} readOnly={formLocked} onChange={(event) => setCreditWeekKey(event.target.value)} />
        {creditFormError && <p className="review-error" role="alert" data-motion-credit-form-error>{creditFormError}</p>}
        {(!operation || ['unavailable', 'error', 'success'].includes(snapshot.stage)) &&
          <button type="submit" className="button primary" data-motion-credit-submit disabled={formLocked}>
            确认发放并准备二次验证
          </button>}
      </form>
    </section>}

    {(operation || snapshot.stage !== 'idle') && <section className="review-command" data-motion-command-stage={snapshot.stage}>
      <div className="card-meta">
        <span className="pill chili">STEP-UP / 实况额度命令</span>
        <span className="mono">{stageLabels[snapshot.stage]}</span>
      </div>
      {operation && <div className="command-facts">
        <dl className="record-details">
          <div><dt>通道</dt><dd>{operation.channel === 'policy' ? '周额度策略变更（motion:policy:update）' : '例外积分发放（motion:credit:grant）'}</dd></div>
          {operation.channel === 'policy' ? <>
            <div><dt>expectedRevision（CAS）</dt><dd>{operation.expectedRevision}</dd></div>
            <div><dt>weeklyAttachmentLimit</dt><dd>{operation.command.weeklyAttachmentLimit}</dd></div>
            <div><dt>maxActiveAttempts</dt><dd>{operation.command.maxActiveAttempts}</dd></div>
            <div><dt>nativeVideoEnabled</dt><dd className="mono">{String(operation.command.nativeVideoEnabled)}（锁定）</dd></div>
          </> : <>
            <div><dt>userDid</dt><dd className="mono">{operation.userDid}</dd></div>
            <div><dt>deltaCredits</dt><dd>{operation.command.deltaCredits}</dd></div>
            <div><dt>weekKey</dt><dd className="mono">{operation.weekKey ?? '本周（服务端默认）'}</dd></div>
          </>}
          <div><dt>理由</dt><dd>{operation.command.reason}</dd></div>
          <div><dt>原操作键</dt><dd className="review-key">{operation.key}</dd></div>
        </dl>
      </div>}
      {snapshot.stage === 'password' && <form className="review-form password-form" onSubmit={(event) => { event.preventDefault(); void verify(); }}>
        <label htmlFor="motion-quota-password">验证当前操作者密码</label>
        <input ref={password} id="motion-quota-password" type="password" autoComplete="current-password" minLength={12} maxLength={128} required />
        <button type="submit" className="button primary">验证密码</button>
      </form>}
      <div className="review-status" role="status" aria-live="polite">
        <strong>{stageLabels[snapshot.stage]}</strong>
        {snapshot.stage === 'unavailable' && <p>{snapshot.readinessReason ?? '密码二次验证尚未就绪。'}</p>}
        {snapshot.error && <p className="review-error">{errorLabels[snapshot.error.code] ?? '操作暂未完成。'}</p>}
        {snapshot.error?.requestId && <p className="request-id">请求编号：{snapshot.error.requestId}</p>}
        {casConflict && <p className="fine-print" data-motion-cas-conflict>
          CAS 冲突恢复：重新读取策略后，确认当前值并以最新 revision 重新提交；原操作键仅用于确认前一次提交的真实结果。
        </p>}
      </div>
      {snapshot.receipt && snapshot.stage === 'success' && <div className="review-receipt" data-motion-receipt>
        <p className="eyebrow">RECEIPT / 服务端已确认</p>
        <dl className="record-details">
          {snapshot.receipt.action === 'motion:policy:update' ? <>
            <div><dt>动作</dt><dd className="mono">motion:policy:update</dd></div>
            <div><dt>新修订（revision）</dt><dd>{snapshot.receipt.policy.revision}</dd></div>
            <div><dt>weeklyAttachmentLimit</dt><dd>{snapshot.receipt.policy.weeklyAttachmentLimit}</dd></div>
            <div><dt>maxActiveAttempts</dt><dd>{snapshot.receipt.policy.maxActiveAttempts}</dd></div>
            <div><dt>nativeVideoEnabled</dt><dd className="mono">{String(snapshot.receipt.policy.nativeVideoEnabled)}（锁定）</dd></div>
            <div><dt>replayed</dt><dd>{snapshot.receipt.replayed ? '幂等重放（原结果）' : '首次应用'}</dd></div>
            <div><dt>appliedAt</dt><dd>{snapshot.receipt.appliedAt}</dd></div>
          </> : <>
            <div><dt>动作</dt><dd className="mono">motion:credit:grant</dd></div>
            <div><dt>entryId</dt><dd className="mono">{snapshot.receipt.credit.entryId}</dd></div>
            <div><dt>userDid</dt><dd className="mono">{snapshot.receipt.credit.userDid}</dd></div>
            <div><dt>weekKey</dt><dd className="mono">{snapshot.receipt.credit.weekKey}</dd></div>
            <div><dt>delta</dt><dd>+{snapshot.receipt.credit.delta}</dd></div>
            <div><dt>过期时间（expiresAtMs）</dt><dd className="mono">{new Date(snapshot.receipt.credit.expiresAtMs).toISOString()}</dd></div>
            <div><dt>目标周剩余（remainingCount）</dt><dd>{snapshot.receipt.quota.remainingCount} / {snapshot.receipt.quota.effectiveLimit}</dd></div>
            <div><dt>replayed</dt><dd>{snapshot.receipt.replayed ? '幂等重放（原结果）' : '首次应用'}</dd></div>
            <div><dt>appliedAt</dt><dd>{snapshot.receipt.appliedAt}</dd></div>
          </>}
        </dl>
      </div>}
      <div className="actions">
        {(snapshot.stage === 'verified' || snapshot.stage === 'unknown') &&
          <button type="button" className="button primary" disabled={finalMutation.mutation.isPending} onClick={sendFinal}>
            {snapshot.stage === 'unknown' ? '使用原操作键确认结果' : '最终确认并提交'}
          </button>}
        {casConflict && <button type="button" className="button" data-motion-conflict-refresh onClick={recoverFromConflict}>
          重新读取策略并清除命令
        </button>}
        <button type="button" className="button" disabled={commandPending} onClick={clearCommand}>清除命令面板</button>
      </div>
    </section>}

    <section className="media-ops-section" data-motion-audit-section>
      <h3>额度管理审计（motion_admin_audit_logs，append-only）</h3>
      {policyAuditLogs.length === 0
        ? <p className="fine-print" data-motion-audit-empty>暂无策略审计条目。</p>
        : <table className="media-ops-table" data-motion-audit-table="policy">
          <thead>
            <tr><th>action</th><th>targetKind</th><th>targetId</th><th>reason</th><th>createdAt</th></tr>
          </thead>
          <tbody>
            {policyAuditLogs.map(log => <tr key={log.auditId} data-motion-audit-row={log.auditId}>
              <td className="mono">{log.action}</td>
              <td className="mono">{log.targetKind}</td>
              <td className="mono">{log.targetId}</td>
              <td>{log.reason || '—'}</td>
              <td className="mono"><time dateTime={log.createdAt}>{log.createdAt}</time></td>
            </tr>)}
          </tbody>
        </table>}
      {credits !== null && (creditsAuditLogs.length === 0
        ? <p className="fine-print" data-motion-audit-empty-credits>暂无积分审计条目。</p>
        : <table className="media-ops-table" data-motion-audit-table="credits">
          <thead>
            <tr><th>action</th><th>targetKind</th><th>targetId</th><th>reason</th><th>createdAt</th></tr>
          </thead>
          <tbody>
            {creditsAuditLogs.map(log => <tr key={log.auditId} data-motion-audit-row={log.auditId}>
              <td className="mono">{log.action}</td>
              <td className="mono">{log.targetKind}</td>
              <td className="mono">{log.targetId}</td>
              <td>{log.reason || '—'}</td>
              <td className="mono"><time dateTime={log.createdAt}>{log.createdAt}</time></td>
            </tr>)}
          </tbody>
        </table>)}
    </section>
  </div>;
}
