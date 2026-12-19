import { useState, useSyncExternalStore } from 'react';
import { useOne } from '@refinedev/core';
import { ADMIN_COMMAND_LIMITS, parseSetGlobalModerationCommand } from '@lwcc/contracts/v2';
import type { AdminIdentity, ModerationMode } from '@lwcc/contracts/v2';
import type { AdminGlobalModerationPolicy } from '@lwcc/contracts/admin-control-v2';
import type { AdminApiError } from './host-ports.ts';
import { canControlSite } from './site-control-domain.ts';
import type { ControlController } from '@lwcc/console-sdk';
import { ControlCommandPanel } from './ControlCommandPanel.tsx';

type Props = { identity: AdminIdentity; controller: ControlController; commandUrl: string };
export function GlobalPolicyWorkspace(props: Props) {
  return canControlSite(props.identity, 'moderation:configure', null) ? <GlobalPolicyContent {...props} /> : null;
}
function GlobalPolicyContent({ controller, commandUrl }: Props) {
  const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot);
  const [mode, setMode] = useState<ModerationMode>('pre_moderation');
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const locked = controller.hasPending() || Boolean(state.operation) || state.recovery !== 'none';
  const { query, result } = useOne<AdminGlobalModerationPolicy & { id: string }, AdminApiError>({ resource: 'moderation-policies', id: 'global', queryOptions: { retry: false }, errorNotification: false });
  async function prepare() {
    if (locked || !result) return;
    const command = parseSetGlobalModerationCommand({ expectedRevision: result.revision, moderationMode: mode, reason });
    if (!command) { setError('请填写有效理由和审核模式。'); return; }
    setError(''); await controller.begin({ action: 'moderation:configure', targetId: null, command });
  }
  return <div className="control-workspace"><p className="fine-print">全局审核政策只影响后续新提交；单场覆盖政策按各场次配置生效。</p>
    {query.isFetching ? <p role="status">正在读取全局审核政策...</p> : query.error ? <section className="empty-panel" role="status"><h2>全局政策读取失败</h2><button type="button" className="button" onClick={() => { void query.refetch(); }}>重新读取</button></section> : result && <article className="policy-card control-form"><h2>全局审核政策</h2><dl className="record-details"><div><dt>当前实际模式</dt><dd>{result.moderationMode}</dd></div><div><dt>全局修订</dt><dd>{result.revision}</dd></div></dl>
      <label htmlFor="control-global-mode">新审核模式</label><select id="control-global-mode" value={mode} disabled={locked} onChange={(event) => setMode(event.target.value as ModerationMode)}><option value="pre_moderation">发布前审核</option><option value="post_moderation">发布后审核</option></select>
      <label htmlFor="control-global-reason">变更理由</label><textarea id="control-global-reason" value={reason} readOnly={locked} rows={3} maxLength={ADMIN_COMMAND_LIMITS.reasonCharacters} onChange={(event) => setReason(event.target.value)} />
      {error && <p role="status">{error}</p>}<div className="actions"><button type="button" className="button primary" disabled={locked || !reason.trim()} onClick={() => { void prepare(); }}>确认全局政策并准备验证</button><button type="button" className="button" onClick={() => { void query.refetch(); }}>读取当前事实（保留输入）</button></div></article>}
    <ControlCommandPanel controller={controller} commandUrl={commandUrl} /></div>;
}
