import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useCustomMutation, useInvalidate } from '@refinedev/core';
import type { ControlController } from '@lwcc/console-sdk';
import { safeCommandError } from '@lwcc/console-sdk';
import '@lwcc/console-sdk/control.css';

const stages = { idle: '等待选择', preparing: '正在准备二次验证', unavailable: '二次验证尚未就绪', password: '验证操作者密码',
  verified: '等待最终确认', sending: '正在提交原命令', unknown: '结果待确认', conflict: '目标修订已变化', expired: '二次验证已到期', success: '服务端已确认', error: '操作未完成' };
const errors: Record<string, string> = { conflict: '当前事实已变化。请保留草稿，读取最新事实，再显式准备新命令。',
  forbidden: '当前权限已变化，请重新检查工作区。', unauthenticated: '管理会话已结束，请重新登录。',
  identity_changed: '正在核对当前身份与原操作。', not_found: '当前查询尚未找到受理记录，原操作仍待确认。',
  session_changed: '当前命令会话已变化，请核对最新状态或放弃本次确认。',
  validation_failed: '请检查输入格式和修订。', invalid_response: '回执核验失败，请继续查询原操作。',
  timeout: '请求超时，请查询原操作结果。', service_unavailable: '服务暂时不可用，请稍后查询。',
  expired: '本次二次验证已到期，请按当前操作状态继续。', binding_expired: '本次二次验证已到期。' };

export function ControlCommandPanel({ controller, commandUrl }: { controller: ControlController; commandUrl: string }) {
  const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot);
  const mutation = useCustomMutation();
  const invalidate = useInvalidate();
  const [cancel, setCancel] = useState(false);
  const password = useRef<HTMLInputElement>(null);
  const panel = useRef<HTMLElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  const lastReceipt = useRef<unknown>(null);
  const visible = state.stage !== 'idle' || state.recovery !== 'none';
  useEffect(() => {
    if (!visible) { returnFocus.current?.focus(); returnFocus.current = null; setCancel(false); return; }
    returnFocus.current ??= document.activeElement instanceof HTMLElement ? document.activeElement : null;
    panel.current?.focus();
  }, [visible]);
  useEffect(() => {
    if (password.current) password.current.value = '';
    if (state.stage === 'password') password.current?.focus();
    return () => { if (password.current) password.current.value = ''; };
  }, [state.stage]);
  useEffect(() => {
    if (!state.receipt || lastReceipt.current === state.receipt) return;
    lastReceipt.current = state.receipt;
    for (const resource of ['users', 'performance-policies', 'moderation-policies', 'audit']) {
      void invalidate({ resource, invalidates: ['list', 'detail'] });
    }
  }, [state.receipt, invalidate]);
  if (!visible) return null;
  const busy = state.stage === 'preparing' || state.stage === 'sending' || state.recovery === 'checking' || mutation.mutation.isPending;
  const operation = state.operation;
  const mutationError = !state.error && mutation.mutation.error ? safeCommandError(mutation.mutation.error) : null;
  const displayedError = state.error ?? mutationError;
  async function verify() {
    if (controller.getSnapshot().stage !== 'password' || !password.current) return;
    if (mutation.mutation.error) mutation.mutation.reset();
    const input = password.current;
    const value = input.value;
    input.value = '';
    try { await controller.verifyPassword(value); } finally { input.value = ''; }
  }
  function submit() {
    const current = controller.getSnapshot();
    if (!current.operation || !['verified', 'unknown'].includes(current.stage) || busy || current.recovery !== 'none') return;
    mutation.mutation.reset();
    mutation.mutate({ url: commandUrl, method: 'post', values: { handle: current.operation.handle },
      errorNotification: false, successNotification: false });
  }
  return <section className="review-command control-command" ref={panel} tabIndex={-1} aria-labelledby="control-command-title" data-control-stage={state.stage}>
    <div className="card-meta"><span className="pill chili">单项控制</span><span className="mono">{stages[state.stage]}</span></div>
    <h2 id="control-command-title">核对本次控制命令</h2>
    {operation && <><dl className="record-details"><div><dt>动作</dt><dd>{operation.action}</dd></div><div><dt>目标</dt><dd>{operation.targetId ?? '全局审核政策'}</dd></div>
      <div><dt>原操作键</dt><dd>{operation.key}</dd></div>{state.expiresAt !== null && <div><dt>验证到期</dt><dd>{new Date(state.expiresAt).toLocaleString()}</dd></div>}</dl>
      <label htmlFor="control-command-summary">冻结命令（可复制）</label><textarea id="control-command-summary" className="control-json" readOnly rows={7} value={JSON.stringify(operation.command, null, 2)} /></>}
    {state.stage === 'password' && <form className="review-form" onKeyDown={(event) => { if (event.key === 'Enter' && event.nativeEvent.isComposing) event.preventDefault(); }}
      onSubmit={(event) => { event.preventDefault(); void verify(); }}>
      <label htmlFor="control-password">验证当前操作者密码</label><input ref={password} id="control-password" type="password" autoComplete="current-password" minLength={12} maxLength={128} required />
      <p className="fine-print">提交后立即清空密码输入框。</p><button className="button primary" disabled={busy}>验证密码</button></form>}
    <div role="status" aria-live="polite" className="review-status"><strong>{stages[state.stage]}</strong>
      {state.stage === 'verified' && <p>请核对目标、理由和冻结修订，再最终确认提交。</p>}
      {state.stage === 'unknown' && <p>提交结果待确认。优先查询原操作；查询无记录时仍保留原键和原命令。</p>}
      {state.recovery !== 'none' && <p>原操作恢复记录已保留。使用当前身份查询；恢复通道只读。</p>}
      {state.stage === 'unavailable' && <p>{state.readinessReason === 'password_credentials_unavailable' ? '当前账户尚未配置可用密码凭据。' : '密码二次验证服务尚未就绪。'}</p>}
      {state.stage === 'conflict' && <p>草稿已保留。结束原确认后，读取当前事实并重新确认，修订不会自动替换。</p>}
      {state.stage === 'expired' && <p>{state.finalDispatched ? '原命令已派发，请查询受理结果。' : '请结束原确认、读取当前事实，再明确准备新命令。'}</p>}
      {displayedError && <p className="review-error">{errors[displayedError.code] ?? '当前操作尚未完成，请检查当前状态后继续。'}</p>}
      {displayedError?.requestId && <p className="request-id">请求编号：{displayedError.requestId}</p>}
      {state.progress?.state === 'sync_pending' && <p>已受理，身份同步中；访问继续受限。请查询同步进展。</p>}
      {state.progress?.state === 'sync_failed' && <p>身份同步失败，访问仍受限。读取真实用户详情后，显式确认纠正命令。</p>}
      {state.progress?.state === 'completed' && <p>身份同步已完成。实际访问状态以最新用户详情为准；封禁操作完成后仍保持封禁。</p>}
      {state.progress?.state === 'applied' && <p>D1 变更已完成；此操作无需 IAM 身份同步。</p>}
      {state.receipt && 'iamSync' in state.receipt && !state.progress && <p>{state.receipt.iamSync === 'pending' ? '已受理，身份同步中；访问继续受限。' : '服务端已确认身份同步，请读取最新用户详情。'}</p>}
      {state.receipt && !('iamSync' in state.receipt) && !state.progress && <p>D1 变更已完成。</p>}
    </div>
    {state.receipt && <div className="review-receipt"><p className="eyebrow">首次受理回执（保留原值）</p><textarea className="control-json" aria-label="首次受理回执" readOnly rows={7} value={JSON.stringify(state.receipt, null, 2)} /></div>}
    {state.progress && <dl className="record-details"><div><dt>当前同步状态</dt><dd>{state.progress.state}</dd></div><div><dt>操作编号</dt><dd>{state.progress.operationId}</dd></div><div><dt>更新时间</dt><dd>{state.progress.updatedAt}</dd></div></dl>}
    <div className="actions">
      {state.stage === 'verified' && operation && state.recovery === 'none' && <button type="button" className="button primary" disabled={busy} onClick={submit}>最终确认并提交</button>}
      {(state.finalDispatched || state.receipt || state.recovery !== 'none') && <button type="button" className="button primary" disabled={busy} onClick={() => { void controller.lookup(); }}>查询原操作结果（只读）</button>}
      {state.stage === 'unknown' && operation && state.recovery === 'none' && <button type="button" className="button" disabled={busy} onClick={submit}>显式重放原键原命令</button>}
      <button type="button" className="button" disabled={busy} onClick={() => setCancel(true)}>结束 / 放弃本地确认</button>
    </div>
    {cancel && <div className="review-cancel" role="group" aria-label="确认放弃本地控制"><p>{state.finalDispatched || state.receipt ? '确认清除本地恢复入口？服务端已派发的操作会继续执行。表单草稿保留。' : '确认结束本次验证？表单草稿保留；本次原键在确认放弃后清理。'}</p><div className="actions">
      <button type="button" className="button" onClick={() => { setCancel(false); (password.current ?? panel.current)?.focus(); }}>继续原操作</button><button type="button" className="button primary" onClick={() => { if (password.current) password.current.value = ''; controller.clear(); mutation.mutation.reset(); setCancel(false); }}>确认放弃并清理</button></div></div>}
  </section>;
}
