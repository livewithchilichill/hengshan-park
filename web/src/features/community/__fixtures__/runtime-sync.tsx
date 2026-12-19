import { StrictMode, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import '../../../assets/fonts/orbit-fonts.css';
import { createRoot } from 'react-dom/client';
import { COMMUNITY_CONTRACT_VERSION as V1 } from '@lwcc/contracts';
import type { FeedPage, FeedQuery, FeedScope, PublicPost } from '@lwcc/contracts';
import { COMMUNITY_CONTRACT_VERSION as V2 } from '@lwcc/contracts/v2';
import type { CreatePostCommand, OwnPost, PostWriteReceipt, UpdatePostCommand } from '@lwcc/contracts/v2';
import { createCommunitySessionV2 } from '../../../lib/community-session-v2';
import { notifyAuthIdentityChanged } from '../../../lib/auth-lifecycle';
import { CommunityPanel } from '../CommunityPanel';
import { CommunityError, parseFeedPage } from '../client';
import type { communityClient } from '../client';
import { createCoverSpecDraft } from '../cover-spec';
import { consumeDockEscape } from '../focus';
import '../../../styles.css';
import './terminal.css';
import '../community.css';
import './runtime-sync.css';

if (!import.meta.env.DEV) throw new Error('The isolated runtime sync fixture is development-only.');

type WriteCommand = CreatePostCommand | UpdatePostCommand;
type Failure = 'none' | '503' | '409' | 'final-check-503';
const PERFORMANCE = 'fixture-performance';
const CITY = 'fixture-city';
const json = (value: unknown, status = 200) => Response.json(value, { status });
const unavailable = () => json({ error: { code: 'service_unavailable' } }, 503);

// All data and fault injection stay in this development-only entry point.
export function createRuntimeSyncFixture() {
  let author = 'fixture-author';
  let iamRevision = 1;
  let anonymous = false;
  let mode: 'pre_moderation' | 'post_moderation' = 'pre_moderation';
  let nextFailure: Failure = 'none';
  let nextOwn503 = false;
  let nextFeed503 = false;
  let nextIdentity503 = false;
  let deferNext = false;
  let releaseWrite: (() => void) | null = null;
  let sequence = 0;
  let resetGeneration = 0;
  let version = 0;
  let feedback = '请补充现场文字来源后重新提交。';
  let lastId: string | null = null;
  const posts = new Map<string, Map<string, OwnPost>>();
  const ledger = new Map<string, { command: string; receipt: PostWriteReceipt }>();
  const snapshots = new Map<string, { items: PublicPost[]; snapshotAt: string }>();
  const listeners = new Set<() => void>();
  const trace: { event: string; method?: string; path?: string; key?: string | null; command?: WriteCommand }[] = [];
  const writes: { author: string; key: string | null; command: WriteCommand }[] = [];
  function changed() { version++; for (const listener of listeners) listener(); }
  function log(entry: typeof trace[number]) { trace.push(entry); if (trace.length > 120) trace.shift(); changed(); }
  function own(id = author) {
    let values = posts.get(id);
    if (!values) { values = new Map(); posts.set(id, values); }
    return values;
  }
  function publicPost(post: OwnPost, owner: string): PublicPost {
    return { id: post.id, performanceId: post.performanceId,
      cityId: post.performanceId === 'fixture-other-performance' ? 'fixture-other-city' : CITY,
      author: { id: owner, displayName: owner }, body: post.body, cover: post.cover,
      attachments: [], publishedAt: post.publishedAt!, revision: post.publicRevision!, commentCount: 0 };
  }
  function baseline(): PublicPost[] {
    return Array.from({ length: 27 }, (_, index) => ({
      id: `fixture-public-${String(27 - index).padStart(2, '0')}`,
      performanceId: index % 4 === 0 ? 'fixture-other-performance' : PERFORMANCE,
      cityId: index % 4 === 0 ? 'fixture-other-city' : CITY,
      author: { id: 'fixture-layout-author', displayName: `布局样本 ${index + 1}` },
      body: `人工公开样本 ${index + 1}。\n${'现场回声留在这一页，正文可选择复制。'.repeat(index % 5 + 1)}`,
    cover: { ...createCoverSpecDraft(`fixture-cover-${index}`), title: `笔记 ${index + 1}`,
        aspect: index % 2 ? '1:1' : '4:5', palette: index % 3 ? 'cream-moss' : 'chili-rust' },
      attachments: [], publishedAt: new Date(Date.UTC(2020, 0, 1, 0, 30 - index)).toISOString(),
      revision: 1, commentCount: 0,
    }));
  }
  async function feed(query: FeedQuery): Promise<FeedPage> {
    log({ event: 'feed', path: JSON.stringify(query) });
    if (nextFeed503) { nextFeed503 = false; throw new CommunityError('隔离测试：公开读取 503。', 'service_unavailable'); }
    let start = 0;
    let snapshot: { items: PublicPost[]; snapshotAt: string };
    let id: string;
    if (query.cursor) {
      const [cursorId, offset] = query.cursor.split('_');
      const stored = snapshots.get(cursorId);
      if (!stored || !/^\d+$/.test(offset)) throw new CommunityError('隔离测试：快照游标已失效。');
      id = cursorId; snapshot = stored; start = Number(offset);
    } else {
      id = `snapshot${++sequence}`;
      const items = [...baseline(), ...[...posts].flatMap(([owner, values]) => [...values.values()]
        .filter(post => post.status === 'published' && post.publicRevision !== null).map(post => publicPost(post, owner)))]
        .filter(post => query.scope.kind === 'all'
          || (query.scope.kind === 'city' ? post.cityId === query.scope.cityId : post.performanceId === query.scope.performanceId))
        .filter(post => !query.q || `${post.body} ${post.cover?.title ?? ''}`.includes(query.q))
        .sort((a, b) => b.publishedAt.localeCompare(a.publishedAt) || b.id.localeCompare(a.id));
      snapshot = { items, snapshotAt: new Date().toISOString() }; snapshots.set(id, snapshot);
      if (snapshots.size > 40) snapshots.delete(snapshots.keys().next().value!);
    }
    const end = start + query.limit;
    return parseFeedPage({ contractVersion: V1, items: snapshot.items.slice(start, end),
      nextCursor: end < snapshot.items.length ? `${id}_${end}` : null, snapshotAt: snapshot.snapshotAt });
  }
  const feedClient: Pick<typeof communityClient, 'feed'> = { feed: async ({ query, signal } = {}) => {
    signal?.throwIfAborted();
    const page = await feed(query ?? { scope: { kind: 'all' }, q: null, cursor: null, limit: 20 });
    signal?.throwIfAborted();
    return page;
  } };
  const mockedFetch: typeof fetch = async (input, init) => {
    const path = String(input);
    const method = init?.method ?? 'GET';
    log({ event: 'request', method, path });
    if (path === '/api/community/me') {
      if (anonymous) return json({ error: { code: 'unauthenticated' } }, 401);
      if (nextIdentity503) { nextIdentity503 = false; return unavailable(); }
      return json({ contractVersion: V2,
        identity: { user: { id: author, displayName: author }, sessionPublicId: `fixture-session-${author}`, role: 'user', iamRevision },
        authzRevision: 1, expiresAt: Date.now() + 600_000,
        capabilities: { readOwnPosts: true, createPosts: true, updateOwnPosts: true } });
    }
    if (path === '/api/auth/session') return json({ user: { id: author, role: 'user', status: 'active' },
      csrfToken: 'fixture-only-csrf', expiresAt: Date.now() + 600_000 });
    if (/^\/api\/community\/performances\/[^/]+\/policy$/.test(path)) return json({
      performanceId: decodeURIComponent(path.split('/')[4]), eligibility: 'held_confirmed', newPostsMode: 'open', commentsMode: 'open',
      allowedAttachmentKinds: [], textPostsEnabled: true, moderationMode: mode, moderationModeSource: 'global',
      revision: 3, globalModerationRevision: 7, publicNote: '隔离测试政策',
    });
    if (path.startsWith('/api/community/posts/mine?')) {
      if (nextOwn503) { nextOwn503 = false; return unavailable(); }
      return json({ contractVersion: V2, items: [...own().values()]
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || b.id.localeCompare(a.id)), nextCursor: null, snapshotAt: new Date().toISOString() });
    }
    if ((method === 'POST' && path === '/api/community/posts') || (method === 'PATCH' && /^\/api\/community\/posts\/[^/]+$/.test(path))) {
      const command = JSON.parse(String(init?.body)) as WriteCommand;
      const key = new Headers(init?.headers).get('Idempotency-Key');
      const owner = author;
      const generation = resetGeneration;
      const receiptKey = `${owner}:${key}`;
      const old = ledger.get(receiptKey);
      writes.push({ author: owner, key, command });
      log({ event: 'write', method, path, key, command });
      if (old) return old.command === JSON.stringify(command) ? json({ ...old.receipt, replayed: true }) : json({ error: { code: 'conflict' } }, 409);
      const failure = nextFailure; nextFailure = 'none';
      const selectedMode = mode;
      if (deferNext) {
        deferNext = false;
        await new Promise<void>(resolve => { releaseWrite = resolve; log({ event: 'write-held' }); });
        releaseWrite = null;
      }
      if (generation !== resetGeneration) return unavailable();
      const id = method === 'PATCH' ? decodeURIComponent(path.split('/').at(-1)!) : `fixture-own-${++sequence}`;
      const previous = own(owner).get(id);
      if (failure === '409') {
        if (previous) own(owner).set(id, { ...previous, revision: previous.revision + 1,
          stateRevision: previous.stateRevision + 1, updatedAt: new Date().toISOString() });
        log({ event: 'write-conflict' });
        return json({ error: { code: 'conflict' } }, 409);
      }
      if ('expectedRevision' in command && (!previous || previous.revision !== command.expectedRevision || previous.stateRevision !== command.expectedStateRevision)) {
        return json({ error: { code: 'conflict' } }, 409);
      }
      const time = new Date().toISOString();
      const revision = 'expectedRevision' in command ? command.expectedRevision + 1 : 1;
      const submitted = command.intent === 'submit_for_review';
      const published = submitted && selectedMode === 'post_moderation';
      const receipt: PostWriteReceipt = {
        contractVersion: V2, operationId: `fixture-operation-${++sequence}`, postId: id,
        revision, stateRevision: 'expectedStateRevision' in command ? command.expectedStateRevision + 1 : 1,
        status: submitted ? published ? 'published' : 'pending_review' : 'draft',
        reviewState: submitted ? 'pending_review' : 'not_submitted', publicRevision: published ? revision : null,
        publicationBasis: published ? 'post_moderation_policy' : null, publishedAt: published ? time : null,
        submittedPolicy: submitted ? { mode: selectedMode, source: 'global', performancePolicyRevision: 3, globalModerationRevision: 7 } : null,
        updatedAt: time, replayed: false,
      };
      const { contractVersion: _v, operationId: _o, postId: _p, replayed: _r, ...state } = receipt;
      own(owner).set(id, { ...state, id, performanceId: 'performanceId' in command ? command.performanceId : previous!.performanceId,
        body: command.body, cover: command.cover, createdAt: previous?.createdAt ?? time,
        submittedAt: submitted ? time : null, reviewedAt: null, authorFeedback: null });
      lastId = id; ledger.set(receiptKey, { command: JSON.stringify(command), receipt });
      log({ event: 'write-committed' });
      if (failure === '503') return unavailable();
      if (failure === 'final-check-503') nextIdentity503 = true;
      return json(receipt);
    }
    throw new Error(`Unexpected isolated fixture path: ${method} ${path}`);
  };
  const port = createCommunitySessionV2({ fetch: mockedFetch });
  return {
    port, mockedFetch, feedClient, feed,
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    getVersion: () => version,
    inspect: () => ({ author, mode, nextFailure, nextOwn503, nextFeed503, deferNext, held: !!releaseWrite,
      posts: [...own().values()], writes: [...writes], trace: [...trace], snapshot: port.getSnapshot() }),
    setMode(value: typeof mode) { mode = value; changed(); },
    failNext(value: Failure) { nextFailure = value; changed(); },
    failOwn() { nextOwn503 = true; changed(); },
    failFeed() { nextFeed503 = true; changed(); },
    defer() { deferNext = true; changed(); },
    release() { releaseWrite?.(); },
    setFeedback(value: string) { feedback = value; },
    moderate(action: 'approve' | 'reject' | 'hide') {
      const previous = lastId ? own().get(lastId) : undefined;
      if (!previous || previous.status === 'draft' || (action === 'hide' && previous.status !== 'published')) return;
      const time = new Date().toISOString();
      const approve = action === 'approve';
      own().set(previous.id, { ...previous, stateRevision: previous.stateRevision + 1,
        status: approve ? 'published' : action === 'reject' ? 'rejected' : 'hidden',
        reviewState: action === 'hide' ? previous.reviewState : approve ? 'approved' : 'rejected',
        publicRevision: approve ? previous.revision : null,
        publicationBasis: approve ? previous.submittedPolicy!.mode === 'pre_moderation' ? 'human_approved' : 'post_moderation_policy' : null,
        publishedAt: approve ? previous.publishedAt ?? time : previous.publishedAt,
        updatedAt: time, reviewedAt: action === 'hide' ? previous.reviewedAt : time,
        authorFeedback: action === 'reject' ? feedback.trim() || '请补充现场文字来源。' : action === 'hide' ? previous.authorFeedback : null });
      log({ event: `moderated-${action}` });
    },
    async changeIdentity(value: 'same-user' | 'switch' | 'logout') {
      if (value === 'switch') author = author === 'fixture-author' ? 'fixture-second-author' : 'fixture-author';
      anonymous = value === 'logout'; iamRevision++;
      notifyAuthIdentityChanged();
      try { await port.refresh(); } catch { /* The fixture exposes the resulting real L2 snapshot. */ }
      changed();
    },
    async reset(value: typeof mode) {
      resetGeneration++; releaseWrite?.(); mode = value; author = 'fixture-author'; anonymous = false; iamRevision++;
      posts.clear(); ledger.clear(); snapshots.clear(); writes.length = 0; trace.length = 0;
      lastId = null; nextFailure = 'none'; nextOwn503 = false; nextFeed503 = false; nextIdentity503 = false; deferNext = false;
      notifyAuthIdentityChanged();
      await port.refresh(); changed();
    },
  };
}

function RuntimeSyncFixture({ model }: { model: ReturnType<typeof createRuntimeSyncFixture> }) {
  const [open, setOpen] = useState(true);
  const [scope, setScope] = useState<FeedScope>({ kind: 'performance', performanceId: PERFORMANCE });
  const [feedback, setFeedback] = useState('请补充现场文字来源后重新提交。');
  const [reset, setReset] = useState(0);
  const headingRef = useRef<HTMLHeadingElement>(null);
  useSyncExternalStore(model.subscribe, model.getVersion, model.getVersion);
  const state = model.inspect();
  useEffect(() => {
    function escape(event: KeyboardEvent) { if (open) consumeDockEscape(event, () => setOpen(false)); }
    document.addEventListener('keydown', escape);
    return () => document.removeEventListener('keydown', escape);
  }, [open]);
  return <StrictMode><main className="app-shell d2-fixture-shell">
    <details className="d2-fixture-controls">
      <summary>D2 isolated fixture / real CommunityPanel + L2 port</summary>
      <p>隔离内存数据；公开流为 v1 DTO，本人状态与写入经过真实 v2 SessionPort。</p>
      <nav aria-label="范围与生命周期测试控制">
        <button onClick={() => setScope({ kind: 'all' })}>Scope all</button>
        <button onClick={() => setScope({ kind: 'city', cityId: CITY })}>Scope city</button>
        <button onClick={() => setScope({ kind: 'performance', performanceId: PERFORMANCE })}>Scope performance</button>
        <button onClick={() => setScope({ kind: 'performance', performanceId: 'fixture-other-performance' })}>Scope other performance</button>
        <button onClick={() => setOpen(value => !value)}>Toggle dock</button>
        <button onClick={() => window.dispatchEvent(new Event('focus'))}>Dispatch focus</button>
        <button onClick={() => document.dispatchEvent(new Event('visibilitychange'))}>Dispatch visibility</button>
      </nav>
      <nav aria-label="审核测试控制">
        <button onClick={() => { void model.reset('pre_moderation').then(() => setReset(value => value + 1)); }}>Reset pre</button>
        <button onClick={() => { void model.reset('post_moderation').then(() => setReset(value => value + 1)); }}>Reset post</button>
        <button onClick={() => model.setMode(state.mode === 'pre_moderation' ? 'post_moderation' : 'pre_moderation')}>Toggle policy</button>
        <button onClick={() => model.moderate('approve')}>Approve latest</button>
        <button onClick={() => model.moderate('reject')}>Reject latest</button>
        <button onClick={() => model.moderate('hide')}>Hide latest</button>
      </nav>
      <label>作者反馈<input value={feedback} onChange={event => { setFeedback(event.target.value); model.setFeedback(event.target.value); }} /></label>
      <nav aria-label="故障与身份测试控制">
        <button onClick={() => model.failNext('503')}>Next write committed 503</button>
        <button onClick={() => model.failNext('409')}>Next write 409</button>
        <button onClick={() => model.failNext('final-check-503')}>Next final check 503</button>
        <button onClick={model.failOwn}>Next own read 503</button>
        <button onClick={model.failFeed}>Next feed read 503</button>
        <button onClick={model.defer}>Defer next write</button>
        <button disabled={!state.held} onClick={model.release}>Release held write</button>
        <button onClick={() => { void model.changeIdentity('same-user'); }}>Change epoch</button>
        <button onClick={() => { void model.changeIdentity('switch'); }}>Switch account</button>
        <button onClick={() => { void model.changeIdentity('logout'); }}>Expire identity</button>
      </nav>
      <p role="status">{state.mode} · scope {JSON.stringify(scope)} · {open ? 'open' : 'collapsed'} · epoch {state.snapshot.epoch}
        {' '}· writes {state.writes.length} · held {String(state.held)} · next {state.nextFailure} · own503 {String(state.nextOwn503)}</p>
      <details><summary>复现步骤</summary><ol>
      <li>Reset pre，写笔记并提交：本人显示待审；Approve latest 后在本人列表刷新，再返回公开流检查新帖。</li>
        <li>Reset post，提交后公开待核；Reject latest，刷新本人核对作者反馈，再返回公开流核对排除。修订并重新提交后可继续审核。</li>
        <li>已公开后 Hide latest，刷新本人检查隐藏只读；公开流刷新后排除。审核不改变原 publishedAt 排序。</li>
        <li>写入前 Next write committed 503，检查未知结果保留正文及封面；点击原操作确认，检查两次 key/command 完全相同且只新增一个服务端帖子。</li>
        <li>Defer next write 后提交，连续 Dispatch focus/visibility，收起并切 Scope city，再重开；原编辑目标与命令保留。Release held write 后检查合并刷新。</li>
        <li>Next write 409 保留编辑内容；刷新真实版本后人工核对。Next final check 503 检查最终校验失败；Next own/feed read 503 检查成功回执与读取错误分离。</li>
        <li>延迟写入时 Change epoch 或 Switch account，再 Release held write，检查旧私有界面和晚到结果清理。</li>
        <li>桌面 1280px 与 390px：收起控制面，检查交通灯、开合、瀑布流、OneBox、正文复制、Esc、隐藏 inert 与横向溢出。</li>
      </ol></details>
      <details><summary>Inspect requests / commands / keys</summary><pre aria-label="Fixture inspection">{JSON.stringify(state, null, 2)}</pre></details>
    </details>
    <section className={`terminal-dock community-dock${open ? ' is-open' : ''}`} aria-label="隔离测试现地笔记">
      <div className="terminal-frame">
        <button className="terminal-launcher" type="button" onClick={() => setOpen(value => !value)} aria-expanded={open}
          aria-controls="fixture-runtime-panel" aria-label={open ? '收起隔离笔记' : '打开隔离笔记'}>
          <span className="traffic-lights" aria-hidden="true"><span className="traffic-light is-red" /><span className="traffic-light is-yellow" /><span className="traffic-light is-green" /></span>
          <span className="terminal-window-title">现地笔记</span><span className="terminal-launcher-hint">{open ? 'ESC' : 'FIXTURE'}</span>
        </button>
        <div id="fixture-runtime-panel" className="terminal-panel" aria-hidden={!open} inert={!open}>
          <CommunityPanel key={reset} active={open} scope={scope} scopeLabel={scope.kind === 'performance' ? '隔离测试公演' : '隔离测试城市'}
            scopeCityId={scope.kind === 'performance' && scope.performanceId === 'fixture-other-performance' ? 'fixture-other-city' : CITY}
            scopeCityLabel="隔离测试城市" onScopeChange={setScope} headingRef={headingRef} sessionPort={model.port} feedClient={model.feedClient} />
        </div>
      </div>
    </section>
  </main></StrictMode>;
}

if (typeof document !== 'undefined' && document.getElementById('root')) {
  const model = createRuntimeSyncFixture();
  const root = createRoot(document.getElementById('root')!);
  root.render(<RuntimeSyncFixture model={model} />);
  import.meta.hot?.dispose(() => { model.release(); model.port.dispose(); root.unmount(); });
}
