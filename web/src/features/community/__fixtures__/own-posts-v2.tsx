import { StrictMode, useState } from 'react';
import '../../../assets/fonts/orbit-fonts.css';
import { createRoot } from 'react-dom/client';
import { COMMUNITY_CONTRACT_VERSION } from '@lwcc/contracts/v2';
import type { CreatePostCommand, OwnPost, PostWriteReceipt, UpdatePostCommand } from '@lwcc/contracts/v2';
import { createCommunitySessionV2 } from '../../../lib/community-session-v2';
import { CommunityWorkspace } from '../CommunityWorkspace';
import { createCoverSpecDraft } from '../cover-spec';
import '../../../styles.css';
import './terminal.css';
import '../community.css';
import './own-posts-v2.css';

// Isolated browser fixture; no production transport, account or data access.
const time = '2026-10-13T00:00:00.000Z';
let account = 'fixture-author';
let iamRevision = 1;
let mode: 'pre_moderation' | 'post_moderation' = 'pre_moderation';
let nextStatus = 200;
let legacyNext = false;
let canEdit = true;
let items: OwnPost[] = [];
const writes: { method: string; key: string | null; command: CreatePostCommand | UpdatePostCommand }[] = [];
const receipts = new Map<string, PostWriteReceipt>();
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });
const port = createCommunitySessionV2({ fetch: async (input, init) => {
  const path = String(input);
  if (path === '/api/community/me') return json({ contractVersion: COMMUNITY_CONTRACT_VERSION,
    identity: { user: { id: account, displayName: account }, sessionPublicId: 'fixture-session', role: 'user', iamRevision },
    authzRevision: 1, expiresAt: Date.now() + 600_000, capabilities: { readOwnPosts: true, createPosts: true, updateOwnPosts: canEdit } });
  if (path === '/api/auth/session') return json({ user: { id: account, role: 'user', status: 'active' }, csrfToken: 'fixture-csrf', expiresAt: Date.now() + 600_000 });
  if (path.endsWith('/policy')) return json({ performanceId: 'fixture-performance', eligibility: 'held_confirmed', newPostsMode: 'open', commentsMode: 'open',
    allowedAttachmentKinds: [], textPostsEnabled: true, moderationMode: mode, moderationModeSource: 'global', revision: 3, globalModerationRevision: 7, publicNote: '' });
  if (path.startsWith('/api/community/posts/mine')) return json({ contractVersion: COMMUNITY_CONTRACT_VERSION, items, nextCursor: null, snapshotAt: time });
  if (init?.method === 'POST' || init?.method === 'PATCH') {
    const command = JSON.parse(String(init.body)) as CreatePostCommand | UpdatePostCommand;
    const key = new Headers(init.headers).get('Idempotency-Key');
    writes.push({ method: init.method, key, command });
    const revision = 'expectedRevision' in command ? command.expectedRevision + 1 : 1;
    const stateRevision = 'expectedStateRevision' in command ? command.expectedStateRevision + 1 : 1;
    const submitted = command.intent === 'submit_for_review';
    const receipt = receipts.get(key!) ?? {
      contractVersion: COMMUNITY_CONTRACT_VERSION, operationId: 'fixture-operation', postId: 'fixture-post', revision, stateRevision,
      status: submitted ? mode === 'post_moderation' ? 'published' : 'pending_review' : 'draft',
      reviewState: submitted ? 'pending_review' : 'not_submitted', publicRevision: submitted && mode === 'post_moderation' ? revision : null,
      publicationBasis: submitted && mode === 'post_moderation' ? 'post_moderation_policy' : null,
      publishedAt: submitted && mode === 'post_moderation' ? time : null,
      submittedPolicy: submitted ? { mode, source: 'global', performancePolicyRevision: 3, globalModerationRevision: 7 } : null,
      updatedAt: time, replayed: receipts.has(key!),
    } satisfies PostWriteReceipt;
    if (nextStatus === 409) { nextStatus = 200; return json({ error: { code: 'conflict' } }, 409); }
    receipts.set(key!, receipt);
    items = [{ ...receipt, id: receipt.postId, performanceId: 'fixture-performance', body: command.body, cover: command.cover,
      createdAt: time, submittedAt: submitted ? time : null, reviewedAt: null, authorFeedback: null }].map(({ contractVersion: _v, operationId: _o, postId: _p, replayed: _r, ...post }) => post);
    if (nextStatus === 503) { nextStatus = 200; return json({ error: { code: 'service_unavailable' } }, 503); }
    if (legacyNext) { legacyNext = false; return json({ operationId: receipt.operationId, postId: receipt.postId, revision: receipt.revision,
      status: 'draft', updatedAt: time, replayed: true }); }
    return json({ ...receipt, replayed: writes.length > 1 && writes.at(-2)?.key === key });
  }
  throw new Error(`Unexpected fixture path: ${path}`);
} });

function Fixture() {
  const [version, setVersion] = useState(0);
  const [, inspect] = useState(0);
  const [open, setOpen] = useState(true);
  function reset(edit: boolean) {
    canEdit = edit; iamRevision++; items = []; writes.length = 0; receipts.clear(); nextStatus = 200; legacyNext = false;
    setVersion(value => value + 1);
  }
  return <StrictMode><main className="app-shell d1-fixture-shell">
    <details className="d1-fixture-controls">
      <summary>D1 isolated UI fixture / equivalent Terminal shell</summary>
      <p>隔离测试：真实 L2 Port + 内存 fetch fixture。此面板不属于产品入口。</p>
      <nav aria-label="Fixture controls">
      <button onClick={() => { mode = mode === 'pre_moderation' ? 'post_moderation' : 'pre_moderation'; void port.refresh(); }}>Toggle pre/post</button>
      <button onClick={() => { nextStatus = 503; }}>Next write 503</button>
      <button onClick={() => { nextStatus = 409; }}>Next write 409</button>
      <button onClick={() => { legacyNext = true; }}>Next legacy replay</button>
      <button onClick={() => reset(false)}>Reset create-only</button>
      <button onClick={() => reset(true)}>Reset full capability</button>
      <button onClick={() => { account = 'second-author'; iamRevision++; items = []; void port.refresh(); }}>Switch account</button>
      <button onClick={() => { iamRevision++; void port.refresh(); }}>Same user revision change</button>
      <button onClick={() => { items = [{ id: 'fixture-post', performanceId: 'fixture-performance', body: '驳回正文', cover: { ...createCoverSpecDraft(), title: '驳回封面' },
        revision: 4, stateRevision: 9, status: 'rejected', reviewState: 'rejected', publicRevision: null, publicationBasis: null, publishedAt: null,
        submittedPolicy: { mode: 'pre_moderation', source: 'global', performancePolicyRevision: 3, globalModerationRevision: 7 }, createdAt: time,
        updatedAt: time, submittedAt: time, reviewedAt: time, authorFeedback: '请补充文字来源' }]; setVersion(value => value + 1); }}>Load rejected fixture</button>
      <button onClick={() => setVersion(value => value + 1)}>Reset view</button>
      </nav>
      <button onClick={() => inspect(value => value + 1)}>Inspect writes in console-free output</button>
      <pre aria-label="Fixture writes">{JSON.stringify(writes)}</pre>
    </details>
    <section className={`terminal-dock community-dock${open ? ' is-open' : ''}`} aria-label="隔离测试现地笔记">
      <div className="terminal-frame">
        <button className="terminal-launcher" type="button" onClick={() => setOpen(value => !value)} aria-expanded={open}
          aria-controls="fixture-terminal-panel" aria-label={open ? '收起隔离笔记' : '打开隔离笔记'}>
          <span className="traffic-lights" aria-hidden="true"><span className="traffic-light is-red" /><span className="traffic-light is-yellow" /><span className="traffic-light is-green" /></span>
          <span className="terminal-window-title">现地笔记</span>
          <span className="terminal-launcher-hint">FIXTURE</span>
        </button>
        <div id="fixture-terminal-panel" className="terminal-panel" aria-hidden={!open} inert={!open}>
          <div className="community-content"><div className="community-viewport" tabIndex={0} aria-label="隔离本人笔记内容">
            <CommunityWorkspace key={version} port={port} performanceId="fixture-performance" performanceLabel="隔离测试公演" initialView="compose" onClose={() => setOpen(false)} />
          </div></div>
        </div>
      </div>
    </section>
  </main></StrictMode>;
}
const root = createRoot(document.getElementById('root')!);
root.render(<Fixture />);
import.meta.hot?.dispose(() => { port.dispose(); root.unmount(); });
