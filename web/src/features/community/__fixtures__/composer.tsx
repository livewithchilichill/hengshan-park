import { useState } from 'react';
import '../../../assets/fonts/orbit-fonts.css';
import { createRoot } from 'react-dom/client';
import { COMMUNITY_CONTRACT_VERSION } from '@lwcc/contracts';
import type { CreatePostCommand, OwnPost, PostWriteReceipt, UpdatePostCommand } from '@lwcc/contracts';
import '../../../styles.css';
import './terminal.css';
import '../community.css';
import './composer.css';
import { CoverComposer } from '../CoverComposer';
import type { CoverComposerServices } from '../CoverComposer';
import { CommunityError } from '../client';
import { OwnPostsListView } from '../CommunityWorkspace';
import { createCoverSpecDraft } from '../cover-spec';

if (!import.meta.env.DEV) throw new Error('The isolated community composer fixture is development-only.');

type Mode = 'editor' | 'unknown' | 'pending' | 'unavailable' | 'mine';
const modes: { id: Mode; label: string }[] = [
  { id: 'editor', label: '编辑与保存' }, { id: 'unknown', label: '未知结果确认' }, { id: 'pending', label: '待审只读' },
  { id: 'unavailable', label: '服务 503' }, { id: 'mine', label: '本人草稿与待审' },
];
const fixtureDraft: OwnPost = { id: 'fixture-post-1', performanceId: 'fixture-performance', status: 'draft', revision: 1,
  body: '副歌唱到最后一遍的时候，隔壁的人也轻轻跟着唱了起来。\n这一晚的回声，想留给下次见面的我们。',
  cover: { ...createCoverSpecDraft('fixture-composer'), title: '最后一首歌之后', subtitle: '弯月之下，我们还在一起。' },
  createdAt: '2026-10-12T12:00:00Z', updatedAt: '2026-10-12T12:00:00Z', submittedAt: null };

function fixtureServices(mode: Mode): CoverComposerServices {
  const ledger = new Map<string, PostWriteReceipt>();
  let interrupted = false;
  async function persist(postId: string, command: CreatePostCommand | UpdatePostCommand, key: string) {
    await new Promise((resolve) => window.setTimeout(resolve, 650));
  if (mode === 'unavailable') throw new CommunityError('隔离视觉样本：笔记写入服务尚未接通。', 'service_unavailable', 'fixture-request-503');
    const existing = ledger.get(key);
    if (existing) return { ...existing, replayed: true };
    const receipt: PostWriteReceipt = { operationId: 'fixture-operation', postId,
      revision: 'expectedRevision' in command ? command.expectedRevision + 1 : 1,
      status: command.intent === 'save_draft' ? 'draft' : 'pending_review', updatedAt: new Date().toISOString(), replayed: false };
    ledger.set(key, receipt);
    if (mode === 'unknown' && !interrupted) {
      interrupted = true;
      throw new CommunityError('隔离视觉样本：首次响应被中断，原命令等待幂等确认。');
    }
    return receipt;
  }
  return {
    policy: async (performanceId) => ({ performanceId, eligibility: 'held_confirmed', newPostsMode: 'open', commentsMode: 'open',
      allowedAttachmentKinds: [], textPostsEnabled: true, revision: 9, publicNote: '隔离视觉样本政策' }),
    createCommunityPost: (command, options) => persist('fixture-created-post', command, options.idempotencyKey),
    updateCommunityPost: (postId, command, options) => persist(postId, command, options.idempotencyKey),
  };
}

function FixtureScene({ mode }: { mode: Mode }) {
  const [services] = useState(() => fixtureServices(mode));
  const [selectedDraft, setSelectedDraft] = useState<OwnPost | null>(null);
  if (mode === 'mine' && !selectedDraft) return <OwnPostsListView page={{ contractVersion: COMMUNITY_CONTRACT_VERSION, snapshotAt: fixtureDraft.updatedAt,
    nextCursor: null, items: [fixtureDraft, { ...fixtureDraft, id: 'fixture-pending-post', status: 'pending_review', submittedAt: fixtureDraft.updatedAt }] }}
    loading={false} error={null} onRetry={() => undefined} onLoadMore={() => undefined} onEdit={setSelectedDraft} />;
  return <CoverComposer performanceId={fixtureDraft.performanceId} performanceLabel="隔离视觉样本 · ChiliChill 公演"
    authenticated userId="fixture-user" identityLoading={false} identityError={null} displayName="隔离测试账号"
    initialDraft={selectedDraft ?? (mode === 'pending' ? { ...fixtureDraft, status: 'pending_review', submittedAt: fixtureDraft.updatedAt } : fixtureDraft)}
    accountUrl="#isolated-fixture" onClose={() => setSelectedDraft(null)} services={services} />;
}

function ComposerFixture() {
  const [mode, setMode] = useState<Mode>('editor');
  return <main className="community-composer-fixture"><header><h1>S1b 文字投稿与本人记录</h1>
    <p>隔离视觉样本：此页使用测试身份与内存回执，只用于检查布局和交互。保存、送审和确认均不请求开发库或生产服务。</p>
    <nav className="community-composer-fixture-nav" aria-label="隔离视觉样本场景">{modes.map((item) => <button type="button" key={item.id}
      aria-pressed={mode === item.id} onClick={() => setMode(item.id)}>{item.label}</button>)}</nav></header>
    <div className="community-dock"><div className="terminal-frame"><div className="community-fixture-window-title">
      <span className="traffic-lights" aria-hidden="true"><span className="traffic-light is-red" /><span className="traffic-light is-yellow" /><span className="traffic-light is-green" /></span>
      <span>chilichill / ISOLATED S1b FIXTURE</span></div><div className="community-content"><div className="community-viewport">
      <div className="community-workspace"><FixtureScene key={mode} mode={mode} /></div></div></div></div></div></main>;
}

createRoot(document.getElementById('root')!).render(<ComposerFixture />);
