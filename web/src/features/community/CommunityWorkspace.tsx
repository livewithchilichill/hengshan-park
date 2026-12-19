import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { FeedScope, OwnPost, OwnPostPage } from '@lwcc/contracts';
import type { OwnPost as OwnPostV2, OwnPostPage as OwnPostPageV2 } from '@lwcc/contracts/v2';
import { communitySessionV2 } from '../../lib/community-session-v2';
import type { CommunitySessionPort, CommunitySessionSnapshot } from '../../lib/community-session-v2';
import { CommunityError } from './client';
import { CoverComposerV2 } from './CoverComposerV2';
import { TextCover } from './Feed';
import { createOwnPostsReader, ownPostEditable, ownPostLabel } from './own-posts-v2';
import type { OwnPostsState } from './own-posts-v2';
import { PostRevisionEditor } from './PostRevisionEditor';
import { PostRevisionWorkspace } from './PostRevisionWorkspace';
import { OwnAppealsWorkspace } from './OwnAppealsWorkspace';
import type { AppealPendingStore } from './appeals-pending';
import { createRuntimeRefreshCoordinator, ownPostsStateChanged } from './runtime-sync';
import { DOCK_ESCAPE_PRIORITY, useDockEscapeLayer } from './dock-escape';
import { isComposingKey } from './focus';
import { PassportAccountSection, PassportSsoEntry } from './identity-ui';
import type { OwnPostRevisionView } from '@lwcc/contracts/posts-edit-v2';

interface WorkspaceProps {
  scope?: FeedScope;
  surface?: 'drawer' | 'standalone';
  performanceId?: string;
  performanceLabel?: string;
  performanceLabels?: ReadonlyMap<string, string>;
  initialView: 'compose' | 'mine';
  onClose: () => void;
  port?: CommunitySessionPort;
  active?: boolean;
  appealStore?: AppealPendingStore;
  onPendingChange?: (pending: boolean, target?: { performanceId: string; label: string }) => void;
  onDataChange?: () => void;
}

export function OwnPostsListView({ page, loading, error, onRetry, onLoadMore, onEdit }: {
  page: OwnPostPage | null; loading: boolean; error: Error | null;
  onRetry: () => void; onLoadMore: () => void; onEdit: (post: OwnPost) => void;
}) {
  return <section className="community-own-posts" aria-labelledby="community-own-title">
    <h4 id="community-own-title">我的草稿与待审</h4>
    <p>仅本人可见 · 按最后更新时间排列。待审版本保持只读。</p>
    <div role={error ? 'alert' : 'status'} aria-live="polite">
      {loading && <p>正在读取本人笔记…</p>}
      {error && <><p>{error.message}</p>{error instanceof CommunityError && error.requestId && <small>请求编号：{error.requestId}</small>}
        <button type="button" disabled={loading} onClick={onRetry}>重新加载本人笔记</button></>}
      {page && !page.items.length && !loading && <p>你还没有草稿或待审笔记。选择一场公演，留下第一篇笔记。</p>}
    </div>
    {page && <ol className="community-own-list">{page.items.map((post) => <li key={post.id}>
      <article className="community-own-post">
        <header><span>{post.status === 'draft' ? '草稿' : '待审核'}</span><span>第 {post.revision} 版</span></header>
        <p className="community-own-performance">公演：{post.performanceId}</p>
        {post.cover && <TextCover cover={post.cover} />}
        <p className="community-post-body">{post.body}</p>
        <footer><time dateTime={post.updatedAt}>{new Intl.DateTimeFormat('zh-CN', {
          timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
        }).format(new Date(post.updatedAt))} 更新</time>
          {post.status === 'draft' ? <button type="button" onClick={() => onEdit(post)}>继续编辑</button> : <span>待审核 · 只读</span>}
        </footer>
      </article>
    </li>)}</ol>}
    {page?.nextCursor && <button type="button" disabled={loading} onClick={onLoadMore}>加载更多本人笔记</button>}
  </section>;
}

export function OwnPostsListV2View({ page, loading, error, canEdit, performanceLabels, onRetry, onLoadMore, onEdit }: OwnPostsState & {
  canEdit: boolean; performanceLabels?: ReadonlyMap<string, string>;
  onRetry: () => void; onLoadMore: () => void; onEdit: (post: OwnPostV2) => void;
}) {
  return <section className="community-own-posts" aria-labelledby="community-own-title">
    <h4 className="sr-only" id="community-own-title">笔记记录</h4>
    <button type="button" disabled={loading} onClick={onRetry}>刷新本人当前状态</button>
    <div role={error ? 'alert' : 'status'} aria-live="polite">
      {loading && <p>正在读取本人笔记…</p>}
      {error && <><p>{error.message}</p>
        {'requestId' in error && typeof error.requestId === 'string' && <small>请求编号：{error.requestId}</small>}</>}
      {page && !page.items.length && !loading && <p>还没有笔记。</p>}
    </div>
    {page && <ol className="community-own-list">{page.items.map(post => <li key={post.id}><article className="community-own-post">
      <header><span>{ownPostLabel(post)}</span><span>正文第 {post.revision} 版 · 状态第 {post.stateRevision} 版</span></header>
      <p className="community-own-performance">{performanceLabels?.get(post.performanceId) ?? post.performanceId}</p>
      {post.cover && <TextCover cover={post.cover} />}
      <p className="community-post-body">{post.body}</p>
      {post.authorFeedback && <section aria-label="审核反馈"><h5>审核反馈</h5><p className="community-post-body">{post.authorFeedback}</p></section>}
      <footer><time dateTime={post.updatedAt}>{new Intl.DateTimeFormat('zh-CN', {
        timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
      }).format(new Date(post.updatedAt))} 更新</time>
        {ownPostEditable(post) ? canEdit ? <button type="button" onClick={() => onEdit(post)}>{post.status === 'rejected' ? '修订并重新提交' : '继续编辑'}</button>
          : <span>修订服务暂未就绪</span> : <span>当前版本只读</span>}
      </footer>
    </article></li>)}</ol>}
    {page?.nextCursor && <button type="button" disabled={loading || !!error} onClick={onLoadMore}>加载更多本人笔记</button>}
  </section>;
}

function OwnPostsListV2({ port, snapshot, onEdit, refreshToken, performanceLabels, onObserved }: {
  port: CommunitySessionPort; snapshot: CommunitySessionSnapshot; onEdit: (post: OwnPostV2) => void;
  refreshToken: number; performanceLabels?: ReadonlyMap<string, string>; onObserved?: () => void;
}) {
  const [state, setState] = useState<OwnPostsState>({ page: null, loading: true, error: null });
  const [reader, setReader] = useState<ReturnType<typeof createOwnPostsReader> | null>(null);
  const previousPage = useRef<OwnPostPageV2 | null>(null);
  const moreRef = useRef(false);
  const observed = useRef(onObserved); observed.current = onObserved;
  const authorId = snapshot.author!.id;
  useEffect(() => {
    const value = createOwnPostsReader(port, { expectedAuthorId: authorId, expectedEpoch: snapshot.epoch });
    setReader(value);
    moreRef.current = false;
    const unsubscribe = value.subscribe(() => {
      const next = value.getSnapshot(); setState(next);
      if (!moreRef.current && !next.loading && !next.error && next.page) {
        // A remounted list has no comparison baseline for moderation while it was closed.
        const changed = previousPage.current === null || ownPostsStateChanged(previousPage.current, next.page);
        previousPage.current = next.page;
        if (changed) observed.current?.();
      }
    });
    void value.load();
    return () => { unsubscribe(); value.dispose(); };
  }, [port, authorId, snapshot.epoch, refreshToken]);
  return <OwnPostsListV2View {...state} canEdit={snapshot.canEditOwn} performanceLabels={performanceLabels} onEdit={onEdit}
    onRetry={() => { moreRef.current = false; void reader?.load(); }} onLoadMore={() => { if (!state.loading) { moreRef.current = true; void reader?.load(true); } }} />;
}

function WorkspacePendingEscape({ active, onDismiss }: { active: boolean; onDismiss: () => void }) {
  useDockEscapeLayer(active, DOCK_ESCAPE_PRIORITY.confirmation, onDismiss);
  return null;
}

function AccountWorkspace({ snapshot, port, surface = 'standalone', performanceId, performanceLabel, performanceLabels, initialView, active = true, appealStore, onClose, onPendingChange, onDataChange, refreshToken, onConfirmed }: WorkspaceProps & {
  snapshot: CommunitySessionSnapshot; port: CommunitySessionPort; refreshToken: number; onConfirmed: () => void;
}) {
  const allowAccountWorkspace = surface === 'standalone';
  const composeOnly = !allowAccountWorkspace || initialView === 'compose';
  const [view, setView] = useState<'compose' | 'mine' | 'revision' | 'appeals' | 'account'>(composeOnly ? 'compose' : initialView);
  const [chosenPerformanceId, setChosenPerformanceId] = useState<string>(performanceId ?? '');
  const [draft, setDraft] = useState<OwnPostV2 | undefined>();
  const [revision, setRevision] = useState<OwnPostRevisionView | undefined>();
  const [notice, setNotice] = useState<string | null>(null);
  const pending = useRef(false);
  const [pendingAction, setPendingAction] = useState<(() => void) | null>(null);
  const workspaceRef = useRef<HTMLElement>(null);
  const mineNavRef = useRef<HTMLButtonElement>(null);
  const previousView = useRef(view);
  const pendingFocusRef = useRef<HTMLElement | null>(null);
  const keepEditingRef = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (pendingAction) keepEditingRef.current?.focus(); }, [pendingAction]);
  useEffect(() => {
    const previous = previousView.current;
    previousView.current = view;
    if (previous === 'revision' && view === 'mine') {
      mineNavRef.current?.focus({ preventScroll: true });
    }
  }, [view]);
  useEffect(() => {
    const trigger = pendingFocusRef.current;
    if (pendingAction !== null || trigger === null) return;
    pendingFocusRef.current = null;
    const target = trigger.isConnected
      && !trigger.closest('[hidden], [inert], [aria-hidden="true"]')
      ? trigger
      : workspaceRef.current?.querySelector<HTMLElement>('.community-composer textarea:not([disabled])');
    target?.focus({ preventScroll: true });
  }, [pendingAction]);
  function navigate(action: () => void) {
    if (pending.current) {
      const active = typeof document === 'undefined' ? null : document.activeElement;
      pendingFocusRef.current = typeof HTMLElement !== 'undefined' && active instanceof HTMLElement ? active : null;
      setPendingAction(() => action);
    }
    else action();
  }
  const performanceOptions = Array.from(performanceLabels?.entries() ?? [], ([id, label]) => ({ id, label }));
  const selectedId = draft?.performanceId ?? revision?.performanceId ?? (chosenPerformanceId || performanceId || '');
  const selectedLabel = selectedId ? performanceLabels?.get(selectedId)
    ?? (selectedId === performanceId ? performanceLabel : undefined) ?? selectedId : '';
  function changePending(value: boolean) {
    pending.current = value;
    onPendingChange?.(value, selectedId ? { performanceId: selectedId, label: selectedLabel || selectedId } : undefined);
  }
  const composingNew = view === 'compose' && !draft;
  const closeRevision = () => {
    setNotice(null);
    setRevision(undefined);
    setView('mine');
  };
  const pendingDialog = pendingAction ? <section role="alertdialog" aria-modal="true" aria-labelledby="community-discard-title"
    aria-describedby="community-discard-warning" className="community-composer-gate"
    onKeyDown={event => {
      if (isComposingKey(event.nativeEvent)) return;
      if (event.key === 'Tab') {
        const buttons = event.currentTarget.querySelectorAll('button');
        event.preventDefault(); (document.activeElement === buttons[0] ? buttons[1] : buttons[0])?.focus();
      }
    }}>
    <h4 id="community-discard-title">离开待确认的操作？</h4>
    <p id="community-discard-warning">提交结果尚未确认。离开会丢弃这里的文字，之后无法在此处确认这次操作。</p>
    <button ref={keepEditingRef} type="button" onClick={() => setPendingAction(null)}>继续确认原操作</button>
    <button type="button" onClick={() => {
      const action = pendingAction;
      pendingFocusRef.current = null;
      setPendingAction(null);
      changePending(false);
      action();
    }}>丢弃本地编辑并离开</button>
  </section> : null;

  if (composeOnly) {
    return <section ref={workspaceRef} className="community-workspace community-workspace--compose-only" data-workspace-mode="compose" aria-label="写笔记">
      <WorkspacePendingEscape active={active && pendingAction !== null} onDismiss={() => setPendingAction(null)} />
      <div inert={!!pendingAction}>
        <CoverComposerV2 key={`${snapshot.author!.id}:${snapshot.epoch}:${draft?.id ?? 'new'}`}
          performanceId={selectedId}
          performanceLabel={selectedLabel}
          performanceOptions={performanceOptions}
          onSelectPerformance={setChosenPerformanceId}
          closeLabel="返回公开笔记"
          port={port} snapshot={snapshot} initialDraft={draft}
          refreshToken={refreshToken} onPendingChange={changePending} onConfirmed={onConfirmed} onObserved={onDataChange}
          onClose={(legacyConfirmed) => {
            if (legacyConfirmed) onClose();
            else navigate(onClose);
          }} />
      </div>
      {pendingDialog}
    </section>;
  }

  return <section ref={workspaceRef} className="community-workspace" data-workspace-mode="account" aria-label="我的笔记">
    <WorkspacePendingEscape active={active && pendingAction !== null} onDismiss={() => setPendingAction(null)} />
    <div inert={!!pendingAction}><header className="community-workspace-header">
      <button type="button" onClick={() => navigate(onClose)}>返回公开笔记</button></header>
    <nav className="community-workspace-nav" aria-label="本人笔记视图">
      <button ref={mineNavRef} type="button" aria-pressed={view === 'mine'} onClick={() => navigate(() => {
        setDraft(undefined);
        setRevision(undefined);
        setView('mine');
      })}>我的笔记</button>
      {performanceId && <button type="button" disabled={composingNew} aria-pressed={composingNew} onClick={() => {
        if (composingNew) return;
        navigate(() => { setDraft(undefined); setRevision(undefined); setView('compose'); });
      }}>写这场公演</button>}
      <button type="button" aria-pressed={view === 'appeals'} onClick={() => navigate(() => {
        setDraft(undefined);
        setRevision(undefined);
        setView('appeals');
      })}>我的申诉</button>
      <button type="button" aria-pressed={view === 'account'} onClick={() => navigate(() => {
        setDraft(undefined);
        setRevision(undefined);
        setView('account');
      })}>账户设置</button>
    </nav>
    {notice && <p role="status">{notice}</p>}
    {view === 'appeals'
      ? <OwnAppealsWorkspace port={port} snapshot={snapshot} active={active} refreshToken={refreshToken} />
      : view === 'account'
      ? <PassportAccountSection />
      : view === 'mine'
      ? port.postRevisions
        ? <PostRevisionWorkspace port={port} snapshot={snapshot} active={active} refreshToken={refreshToken}
          canEditInitial={snapshot.canEditOwn} performanceLabels={performanceLabels}
          appealStore={appealStore}
          onObserved={onDataChange}
          onEditInitial={(post) => {
            setRevision(undefined);
            setDraft(post);
            setView('compose');
          }}
          onOpenRevision={(nextRevision) => {
            setDraft(undefined);
            setRevision(nextRevision);
            setView('revision');
          }} />
        : snapshot.canReadOwn
          ? <OwnPostsListV2 port={port} snapshot={snapshot} refreshToken={refreshToken} performanceLabels={performanceLabels} onObserved={onDataChange}
            onEdit={(post) => { setDraft(post); setView('compose'); }} />
          : <section role="status"><h4>暂时无法读取我的笔记</h4><p>请稍后刷新账号状态。</p></section>
      : view === 'revision' && revision
        ? <PostRevisionEditor key={`${snapshot.author!.id}:${snapshot.epoch}:${revision.postId}`}
          port={port} snapshot={snapshot} initialView={revision}
          performanceLabel={selectedLabel || revision.performanceId}
          active={active} refreshToken={refreshToken}
          onPendingChange={changePending}
          onConfirmed={() => onDataChange?.()}
          onObserved={onDataChange}
          onClose={() => navigate(closeRevision)} />
        : <CoverComposerV2 key={`${snapshot.author!.id}:${snapshot.epoch}:${draft?.id ?? 'new'}`}
            performanceId={selectedId}
            performanceLabel={selectedLabel}
            performanceOptions={performanceOptions}
            onSelectPerformance={setChosenPerformanceId}
            closeLabel="返回我的笔记"
            port={port} snapshot={snapshot} initialDraft={draft}
            refreshToken={refreshToken} onPendingChange={changePending} onConfirmed={onConfirmed} onObserved={onDataChange}
            onClose={(legacyConfirmed) => {
              const close = () => {
                setNotice(legacyConfirmed ? '已确认旧版只读回执，正在读取本人当前真实状态。' : null);
                setDraft(undefined);
                setRevision(undefined);
                setView('mine');
              };
              if (legacyConfirmed) close(); else navigate(close);
            }} />}
    </div>
    {pendingDialog}
  </section>;
}

export function CommunityWorkspace({ port = communitySessionV2, active = true, ...props }: WorkspaceProps) {
  const snapshot = useSyncExternalStore(port.subscribe, port.getSnapshot, port.getSnapshot);
  const [refreshToken, setRefreshToken] = useState(0);
  const pendingRef = useRef(false);
  const activeRef = useRef(active); activeRef.current = active;
  const previousActive = useRef(active);
  const controllerRef = useRef<AbortController | null>(null);
  const coordinatorRef = useRef<ReturnType<typeof createRuntimeRefreshCoordinator> | null>(null);
  const callbacks = useRef(props); callbacks.current = props;
  useEffect(() => {
    // Activation verifies identity; only an external refresh invalidates existing readers.
    let dataRefreshPending = false;
    const coordinator = createRuntimeRefreshCoordinator(async () => {
      const invalidateData = dataRefreshPending;
      dataRefreshPending = false;
      const previous = port.getSnapshot();
      const controller = new AbortController(); controllerRef.current = controller;
      let succeeded = false;
      try {
        await port.refresh({ signal: controller.signal });
        if (!controller.signal.aborted) {
          succeeded = true;
          const current = port.getSnapshot();
          // A new identity/epoch already mounts its own reader from the trusted snapshot.
          if (invalidateData && previous.isAuthenticated && current.isAuthenticated
            && previous.epoch === current.epoch && previous.author?.id === current.author?.id) {
            setRefreshToken(value => value + 1);
          }
        }
      }
      catch {
        // port state already reflects session loss and notifies AuthProvider
      }
      finally {
        if (!succeeded && invalidateData) dataRefreshPending = true;
        if (controllerRef.current === controller) controllerRef.current = null;
      }
    });
    coordinatorRef.current = coordinator;
    coordinator.setBlocked(pendingRef.current || !activeRef.current);
    const refresh = () => { dataRefreshPending = true; coordinator.request(); };
    coordinator.request();
    let seenHidden = false;
    const onFocus = () => {
      // Keep trusted CPE focus recovery while visible.
      if (document.visibilityState !== 'visible') return;
      if (seenHidden) seenHidden = false;
      refresh();
    };
    const visibility = () => {
      if (document.visibilityState === 'hidden') {
        seenHidden = true;
        return;
      }
      if (document.visibilityState !== 'visible') return;
      seenHidden = false;
      refresh();
    };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', visibility);
    return () => { coordinator.dispose(); controllerRef.current?.abort(); coordinatorRef.current = null; window.removeEventListener('focus', onFocus); document.removeEventListener('visibilitychange', visibility); };
  }, [port]);
  useEffect(() => {
    coordinatorRef.current?.setBlocked(!active || pendingRef.current);
    if (active && !previousActive.current) coordinatorRef.current?.request();
    previousActive.current = active;
  }, [active]);
  function changePending(pending: boolean, target?: { performanceId: string; label: string }) {
    pendingRef.current = pending;
    coordinatorRef.current?.setBlocked(pending || !activeRef.current);
    if (pending && controllerRef.current) { controllerRef.current.abort(); coordinatorRef.current?.request(); }
    callbacks.current.onPendingChange?.(pending, target);
  }
  useEffect(() => {
    if (!snapshot.isAuthenticated) changePending(false);
  }, [snapshot.epoch, snapshot.isAuthenticated]);
  const composeMode = props.surface === 'drawer' || props.initialView === 'compose';
  if (!snapshot.isAuthenticated || !snapshot.author) return <section className="community-composer community-composer-gate" aria-label={composeMode ? '写笔记登录状态' : '本人笔记账号状态'}>
    <h3>{snapshot.status === 'idle' || snapshot.status === 'loading' ? '正在检查登录状态' : snapshot.status === 'unavailable' ? '本人笔记服务暂未就绪' : composeMode ? '登录后写笔记' : '登录后继续'}</h3>
    {/* Anonymous already has the heading + Passport CTA; keep only actionable/service errors. */}
    {snapshot.error && snapshot.status !== 'anonymous' && <p>{snapshot.error.message}</p>}
    {snapshot.error?.requestId && snapshot.status !== 'anonymous' && <small>请求编号：{snapshot.error.requestId}</small>}
    <PassportSsoEntry passportScope={props.scope ?? (props.performanceId ? { kind: 'performance', performanceId: props.performanceId } : undefined)} />
    <button className="community-composer-close" type="button" onClick={props.onClose}>返回公开笔记</button>
  </section>;
  return <AccountWorkspace key={`${snapshot.author.id}:${snapshot.epoch}`} {...props} active={active}
    port={port} snapshot={snapshot} refreshToken={refreshToken}
    onPendingChange={changePending} onConfirmed={() => { setRefreshToken(value => value + 1); callbacks.current.onDataChange?.(); }} />;
}
