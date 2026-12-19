import { useState, useSyncExternalStore } from 'react';
import { useOne } from '@refinedev/core';
import { COMMUNITY_IDENTIFIER_PATTERN, ADMIN_COMMAND_LIMITS, parseSetPerformanceModerationCommand } from '@lwcc/contracts/v2';
import type { AdminIdentity, ModerationMode } from '@lwcc/contracts/v2';
import type { AdminPerformanceModerationPolicy } from '@lwcc/contracts/admin-control-v2';
import { canAccess } from './host-ports.ts';
import type { AdminApiError } from './host-ports.ts';
import { canControlSite } from './site-control-domain.ts';
import type { ControlController } from '@lwcc/console-sdk';
import { ControlCommandPanel } from './ControlCommandPanel.tsx';

type Props = { identity: AdminIdentity; controller: ControlController; commandUrl: string };
export function PolicyWorkspace(props: Props) {
  return canAccess(props.identity, 'performance-policies', 'list') ? <PolicyContent {...props} /> : null;
}
function PolicyContent({ identity, controller, commandUrl }: Props) {
  const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot);
  const [input, setInput] = useState('');
  const [id, setId] = useState('');
  const [reason, setReason] = useState('');
  const [mode, setMode] = useState<ModerationMode | 'inherit'>('inherit');
  const [error, setError] = useState('');
  const locked = controller.hasPending() || Boolean(state.operation) || state.recovery !== 'none';
  const authorized = COMMUNITY_IDENTIFIER_PATTERN.test(id) && canControlSite(identity, 'performance:manage', id);
  const { query, result } = useOne<AdminPerformanceModerationPolicy & { id: string }, AdminApiError>({ resource: 'performance-policies', id, meta: { adminControl: true },
    queryOptions: { enabled: authorized, retry: false }, errorNotification: false });
  async function prepare() {
    if (locked || !authorized || !result) return;
    const command = parseSetPerformanceModerationCommand({ expectedPolicyRevision: result.policy.revision, expectedGlobalModerationRevision: result.policy.globalModerationRevision, moderationMode: mode === 'inherit' ? null : mode, reason });
    if (!command) { setError('请填写有效理由和审核模式。'); return; }
    setError(''); await controller.begin({ action: 'performance:manage', targetId: id, command });
  }
  return <div className="control-workspace"><form className="lookup-form" onKeyDown={(event) => { if (event.key === 'Enter' && event.nativeEvent.isComposing) event.preventDefault(); }} onSubmit={(event) => {
    event.preventDefault(); if (locked) return;
    if (!COMMUNITY_IDENTIFIER_PATTERN.test(input) || !canControlSite(identity, 'performance:manage', input)) { setError('请输入当前授权范围内的合法公演 ID。'); return; }
    setError(''); if (input === id) void query.refetch(); else setId(input);
  }}><label htmlFor="control-performance-id">按授权公演 ID 查询政策</label><div><input id="control-performance-id" value={input} readOnly={locked} onChange={(event) => setInput(event.target.value)} required maxLength={128} pattern={COMMUNITY_IDENTIFIER_PATTERN.source.replace('-]', '\\-]')} /><button className="button primary" disabled={locked || query.isFetching}>查询政策</button></div></form>
    <p className="fine-print">仅查询明确授权的场次。审核政策只影响后续新提交。</p>
    {error && <p role="status">{error}</p>}
    {authorized && (query.isFetching ? <p role="status">正在读取公演政策...</p> : query.error ? <section className="empty-panel" role="status"><h2>政策读取失败</h2><button type="button" className="button" onClick={() => { void query.refetch(); }}>重新读取政策</button></section> : result && <article className="policy-card control-form"><h2>{result.policy.performanceId}</h2><dl className="record-details"><div><dt>实际审核模式 / 来源</dt><dd>{result.policy.moderationMode} / {result.policy.moderationModeSource}</dd></div><div><dt>场次覆盖值</dt><dd>{result.moderationModeOverride ?? 'null · 继承全局政策'}</dd></div><div><dt>场次 / 全局修订</dt><dd>{result.policy.revision} / {result.policy.globalModerationRevision}</dd></div><div><dt>公演资格</dt><dd>{result.policy.eligibility}</dd></div><div><dt>新帖 / 评论</dt><dd>{result.policy.newPostsMode} / {result.policy.commentsMode}</dd></div></dl><p className="content-body">{result.policy.publicNote}</p>
      <label htmlFor="control-performance-mode">新审核模式</label><select id="control-performance-mode" value={mode} disabled={locked} onChange={(event) => setMode(event.target.value as typeof mode)}><option value="inherit">null · 恢复继承全局政策</option><option value="pre_moderation">发布前审核</option><option value="post_moderation">发布后审核</option></select>
      <label htmlFor="control-performance-reason">变更理由</label><textarea id="control-performance-reason" value={reason} readOnly={locked} rows={3} maxLength={ADMIN_COMMAND_LIMITS.reasonCharacters} onChange={(event) => setReason(event.target.value)} />
      <div className="actions"><button type="button" className="button primary" disabled={locked || !reason.trim()} onClick={() => { void prepare(); }}>确认政策并准备验证</button><button type="button" className="button" onClick={() => { void query.refetch(); }}>读取当前事实（保留输入）</button></div></article>)}
    <ControlCommandPanel controller={controller} commandUrl={commandUrl} /></div>;
}
