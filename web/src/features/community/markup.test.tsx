import { createRef } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { COMMUNITY_CONTRACT_VERSION } from '@lwcc/contracts';
import type { PublicPost } from '@lwcc/contracts';
import { Terminal } from '../../components/Terminal';
import { CommunityPanel } from './CommunityPanel';
import { CommunityPlaceholder } from './CommunityPlaceholder';
import { CoverComposer } from './CoverComposer';
import { CommunityFeed, PostCard, TextCover } from './Feed';
import { FeedSearchForm } from './FeedSearchForm';
import { PostDetail } from './PostDetail';
import { CommunityError } from './client';
import { OwnPostsListView } from './CommunityWorkspace';

const noop = () => undefined;
const allScope = { kind: 'all' } as const;
const post: PublicPost = {
  id: 'test-post', performanceId: 'test-performance', cityId: 'test-city', author: { id: 'test-author', displayName: '测试作者' },
  body: '测试正文\n<script>test</script>', cover: {
    schemaVersion: 1, template: 'moon-note', templateVersion: 1, fontVersion: 1, palette: 'chili-rust',
    title: '测试封面', subtitle: '现场回声', align: 'center', aspect: '4:5', seed: 'fixture-seed-05',
  },
  attachments: [{ id: 'test-motion', kind: 'motion', posterUrl: '/test/poster.webp', playbackUrl: '/test/never-load.mp4', width: 800, height: 1000, durationMs: 3000 },
    { id: 'test-video', kind: 'external_video', provider: 'youtube', videoId: 'abcdefghijk', title: '测试视频' }],
  publishedAt: '2026-10-12T00:00:00Z', revision: 1, commentCount: 0,
};

describe('community semantic markup', () => {
  it('waits for a real policy before enabling cover composer writes', () => {
    const markup = renderToStaticMarkup(<CoverComposer performanceId="test-performance" performanceLabel="测试公演"
      authenticated userId="test-user" identityLoading={false} identityError={null} displayName="测试账号" accountUrl="/account" onClose={noop} />);
    expect(markup).toContain('测试公演'); expect(markup).toContain('当前账号：测试账号');
    expect(markup).toContain('实时预览 · 弯月便签'); expect(markup).toContain('这一晚，值得记住。');
    expect(markup).not.toMatch(/<canvas|<svg|<img/);
    expect(markup).toContain('class="community-cover-title">这一晚，值得记住。</p>');
    expect(markup).toContain('<button type="button" disabled="">保存草稿</button>');
    expect(markup).toContain('<button type="submit" disabled="">送交审核</button>');
    expect(markup).toContain('正在读取这场公演的投稿政策。');
    expect(markup).not.toContain('发布成功');
  });
  it('shows a real login route instead of presenting the composer as authenticated', () => {
    const markup = renderToStaticMarkup(<CoverComposer performanceId="test-performance" performanceLabel="测试公演"
      authenticated={false} userId={null} identityLoading={false} identityError={null} displayName={null} accountUrl="/account/test-performance" onClose={noop} />);
    expect(markup).toContain('先连接你的账号'); expect(markup).toContain('href="/account/test-performance"');
    expect(markup).not.toContain('当前账号：');
  });
  it('provides an explicit retry when the reader chunk fails to load', () => {
    const markup = renderToStaticMarkup(<CommunityPlaceholder active failed onRetry={noop} headingRef={createRef()} />);
    expect(markup).toContain('笔记加载失败'); expect(markup).toContain('重试加载');
    expect(markup).toContain('role="status"');
  });
  it('describes drawer Escape separately from the standalone page', () => {
    const panelDrawer = renderToStaticMarkup(<CommunityPanel active surface="drawer" scope={allScope}
      onScopeChange={noop} headingRef={createRef()} />);
    const panelStandalone = renderToStaticMarkup(<CommunityPanel active surface="standalone" scope={allScope}
      onScopeChange={noop} headingRef={createRef()} />);
    const placeholderDrawer = renderToStaticMarkup(<CommunityPlaceholder active surface="drawer"
      headingRef={createRef()} />);
    const placeholderStandalone = renderToStaticMarkup(<CommunityPlaceholder active surface="standalone"
      headingRef={createRef()} />);

    expect(panelDrawer).toContain('Esc 清空搜索或收起窗体。');
    expect(panelStandalone).toContain('Esc 清空搜索。');
    expect(panelStandalone).not.toContain('收起窗体');
    expect(placeholderDrawer).toContain('正在打开笔记…');
    expect(placeholderStandalone).toContain('正在打开笔记…');
    expect(placeholderStandalone).not.toContain('收起窗体');
  });
  it('renders shared FeedPage as a section, ordered list and article, not a live log', () => {
    const markup = renderToStaticMarkup(<CommunityFeed page={{ contractVersion: COMMUNITY_CONTRACT_VERSION, items: [post], nextCursor: null, snapshotAt: post.publishedAt }} />);
    expect(markup).toContain('<section'); expect(markup).toContain('<ol'); expect(markup).toContain('<article');
    expect(markup).not.toContain('role="log"'); expect(markup).not.toContain('aria-live');
    expect(markup).toContain('测试正文\n&lt;script&gt;test&lt;/script&gt;'); expect(markup).not.toContain('<script>');
    expect(markup).toContain('2026-10-12 08:00 UTC+8');
  });
  it('enters detail and comments through a real card button without replacing copyable body text', () => {
    const markup = renderToStaticMarkup(<CommunityFeed page={{ contractVersion: COMMUNITY_CONTRACT_VERSION, items: [post], nextCursor: null, snapshotAt: post.publishedAt }}
      onOpenPost={noop} />);
    expect(markup).toContain('class="community-post-body"');
    expect(markup).toContain('<button class="community-post-open" type="button">打开笔记');
    expect(markup).not.toContain('评论阅读后续开放');
    expect(markup).not.toContain('role="button"');
  });
  it('renders covers as real text and suppresses duplicate screen-reader text only when identical to body', () => {
    const markup = renderToStaticMarkup(<TextCover cover={post.cover!} />);
    expect(markup).toContain('<p class="community-cover-title">测试封面</p>'); expect(markup).toContain('<p class="community-cover-subtitle">现场回声</p>');
    expect(markup).not.toContain('community-cover-foot');
    expect(markup).toContain('is-chili-rust'); expect(markup).not.toMatch(/<canvas|<svg|<img/);
    const duplicate = renderToStaticMarkup(<PostCard post={{ ...post, body: post.cover!.title, cover: { ...post.cover!, subtitle: null } }} />);
    expect(duplicate).toContain('data-aspect="4:5" aria-hidden="true"');
    expect(duplicate).toContain('class="community-post-body">测试封面');
  });
  it('renders only a motion poster and canonical link, with no active player or playback source', () => {
    const markup = renderToStaticMarkup(<PostCard post={post} />);
    expect(markup).toContain('src="/test/poster.webp"'); expect(markup).toContain('width="800" height="1000"');
    expect(markup).not.toContain('never-load.mp4'); expect(markup).not.toMatch(/<iframe|<video|<embed/);
    expect(markup).toContain('href="https://www.youtube.com/watch?v=abcdefghijk"'); expect(markup).toContain('rel="noopener noreferrer"');
  });
  it('distinguishes a validated empty page from a service failure', () => {
    const markup = renderToStaticMarkup(<CommunityFeed page={{ contractVersion: COMMUNITY_CONTRACT_VERSION, items: [], nextCursor: null, snapshotAt: post.publishedAt }} />);
    expect(markup).toContain('还没有公开的笔记'); expect(markup).not.toContain('公开发布的笔记会显示在这里。');
    expect(markup).not.toContain('通过审核的内容会出现在这里。'); expect(markup).not.toContain('笔记暂未就绪');
  });
  it('offers a normal keyboard-operable load-more button and a live status without an observer-triggered request', () => {
    const markup = renderToStaticMarkup(<CommunityFeed page={{ contractVersion: COMMUNITY_CONTRACT_VERSION, items: [post], nextCursor: 'cursor_a', snapshotAt: post.publishedAt }}
      pagination={{ status: 'idle', onLoadMore: noop }} />);
    expect(markup).toContain('<button type="button">加载更多</button>'); expect(markup).toContain('role="status" aria-live="polite"');
    expect(markup).not.toMatch(/还有更早的笔记|已加载\s*\d+\s*篇|后续阶段接入/);
  });
  it('disables load-more while pending and keeps cards available beside a retryable pagination error', () => {
    const page = { contractVersion: COMMUNITY_CONTRACT_VERSION, items: [post], nextCursor: 'cursor_a', snapshotAt: post.publishedAt };
    const loading = renderToStaticMarkup(<CommunityFeed page={page} pagination={{ status: 'loading', onLoadMore: noop }} />);
    expect(loading).toContain('<button type="button" disabled="">加载中…</button>'); expect(loading).toContain('<article');
    const failed = renderToStaticMarkup(<CommunityFeed page={page} pagination={{ status: 'error', error: new CommunityError('测试故障', 'service_unavailable', 'test-request'), onLoadMore: noop }} />);
    expect(failed).toContain('测试故障'); expect(failed).toContain('重试加载更多'); expect(failed).toContain('test-request'); expect(failed).toContain('<article');
  });
  it('ends on the last card without presenting another page control or a redundant status', () => {
    const markup = renderToStaticMarkup(<CommunityFeed page={{ contractVersion: COMMUNITY_CONTRACT_VERSION, items: [post], nextCursor: null, snapshotAt: post.publishedAt }} pagination={{ status: 'idle', onLoadMore: noop }} />);
    expect(markup).toContain('<article'); expect(markup).not.toMatch(/community-pagination|没有更多笔记/);
  });
  it('preserves an expired snapshot for reading and offers explicit refresh rather than an expired load-more cursor', () => {
    const markup = renderToStaticMarkup(<CommunityFeed page={{ contractVersion: COMMUNITY_CONTRACT_VERSION, items: [post], nextCursor: 'cursor_a', snapshotAt: post.publishedAt }}
      pagination={{ status: 'idle', expired: true, onLoadMore: noop, onRefresh: noop }} />);
    expect(markup).toContain('<article'); expect(markup).toContain('列表已过期');
    expect(markup).toContain('<button type="button">刷新最新内容</button>'); expect(markup).not.toContain('>加载更多</button>');
  });
  it('offers a fresh snapshot for rejected cursors and invalid cross-page data instead of retrying the same cursor', () => {
    const markup = renderToStaticMarkup(<CommunityFeed page={{ contractVersion: COMMUNITY_CONTRACT_VERSION, items: [post], nextCursor: 'cursor_a', snapshotAt: post.publishedAt }}
      pagination={{ status: 'error', error: new CommunityError('排序有误，请刷新。', 'invalid_response'), onLoadMore: noop, onRefresh: noop }} />);
    expect(markup).toContain('排序有误'); expect(markup).toContain('刷新最新内容'); expect(markup).not.toContain('重试加载更多');
  });
  it('provides authenticated writing and private-list entry points for a selected performance', () => {
    const markup = renderToStaticMarkup(<CommunityPanel active scope={{ kind: 'performance', performanceId: 'test-performance' }} scopeLabel="测试公演"
      scopeCityId="test-city" scopeCityLabel="测试城市" onScopeChange={noop} headingRef={createRef()} />);
    expect(markup).toContain('测试公演');
    expect(markup).toContain('data-community-action="write-post"');
    expect(markup).toContain('写笔记');
    expect(markup).not.toContain('data-community-action="my-notes"');
    expect(markup.indexOf('class="community-refresh"')).toBeGreaterThan(markup.indexOf('</form>'));
    expect(markup.indexOf('data-community-action="write-post"')).toBeGreaterThan(markup.indexOf('class="community-refresh"'));
    expect(markup).not.toContain('发布成功');
    expect(markup).not.toContain('最新优先'); expect(markup).toContain('返回全站'); expect(markup).toContain('返回测试城市笔记');
    expect(markup).toContain('role="search"'); expect(markup.indexOf('class="community-search-host cd-dock"')).toBeGreaterThan(markup.indexOf('class="community-viewport"'));
    expect(markup).toContain('aria-describedby="community-feed-scope"');
    expect(markup.indexOf('id="community-feed-scope"')).toBeLessThan(markup.indexOf('role="search"'));
    expect(markup).not.toContain('autofocus');
  });
  it('keeps the write action directly available as 写笔记 for all/city/performance scopes without disabling', () => {
    for (const scope of [allScope, { kind: 'city', cityId: 'test-city' } as const, { kind: 'performance', performanceId: 'test-performance' } as const]) {
      const markup = renderToStaticMarkup(<CommunityPanel active surface="drawer" scope={scope} onChoosePerformance={noop}
        onScopeChange={noop} headingRef={createRef()} />);
      expect(markup).toContain('data-community-write-availability="available"');
      expect(markup).toContain('data-community-action="write-post"');
      expect(markup).toContain('>写笔记</span></button>');
      expect(markup).not.toContain('disabled=""');
      expect(markup).not.toContain('data-community-action="my-notes"');
    }
  });
  it('keeps 我的笔记 on standalone surface only', () => {
    const drawer = renderToStaticMarkup(<CommunityPanel active surface="drawer" scope={allScope} onScopeChange={noop} headingRef={createRef()} />);
    const standalone = renderToStaticMarkup(<CommunityPanel active surface="standalone" scope={allScope} onScopeChange={noop} headingRef={createRef()} />);
    expect(drawer).not.toContain('data-community-action="my-notes"');
    expect(standalone).toContain('data-community-action="my-notes"');
  });
  it('renders PostDetail XHS Option A bridge bar on standalone and mobile refresh without dead controls', () => {
    const detail = { contractVersion: 'lwcc.comments.v2', post, counts: { visibleCommentCount: 1 }, comments: [] } as unknown as Parameters<typeof PostDetail>[0]['detail'];
    const standalone = renderToStaticMarkup(<PostDetail detail={detail} status="ready" surface="standalone" scopeCrumb="上海" headingRef={createRef()} onBack={noop} onRefresh={noop} />);
    const drawer = renderToStaticMarkup(<PostDetail detail={detail} status="ready" surface="drawer" headingRef={createRef()} onBack={noop} onRefresh={noop} />);
    expect(standalone).toContain('xhs-bridge-bar');
    expect(standalone).toContain('xhs-detail--standalone');
    expect(drawer).not.toContain('xhs-bridge-bar');
    expect(drawer).toContain('xhs-detail--drawer');
    expect(drawer).toContain('id="community-detail-title"');
    expect(drawer).toContain('class="xhs-mobile-bar"');
    expect(drawer).toContain('class="xhs-right-header"');
    expect(drawer.match(/class="community-detail-back"/g)?.length).toBeGreaterThanOrEqual(2);
    expect(drawer.match(/aria-label="刷新详情"/g)?.length).toBeGreaterThanOrEqual(2);
    expect(standalone).not.toContain('aria-label="更多操作"');
    expect(drawer).not.toContain('aria-label="更多操作"');
    expect(standalone).not.toContain('xhs-more-popover');
    expect(drawer).not.toContain('xhs-more-popover');
    expect(standalone).not.toContain('>关闭</button>');
    expect(drawer).not.toContain('>关闭</button>');

    const loadingDrawer = renderToStaticMarkup(<PostDetail detail={null} status="loading" surface="drawer" headingRef={createRef()} onBack={noop} onRefresh={noop} />);
    expect(loadingDrawer).toContain('class="xhs-card xhs-card--state"');
    expect(loadingDrawer).toContain('正在读取这篇笔记');
  });
  it('shows own drafts with an edit action while pending posts stay read-only', () => {
    const own = { id: 'draft-1', performanceId: post.performanceId, status: 'draft' as const, revision: 1,
      body: '<script>own text</script>', cover: post.cover, createdAt: post.publishedAt, updatedAt: post.publishedAt, submittedAt: null };
    const markup = renderToStaticMarkup(<OwnPostsListView page={{ contractVersion: COMMUNITY_CONTRACT_VERSION, items: [own,
      { ...own, id: 'pending-1', status: 'pending_review', submittedAt: post.publishedAt }], nextCursor: null, snapshotAt: post.publishedAt }}
      loading={false} error={null} onRetry={noop} onLoadMore={noop} onEdit={noop} />);
    expect(markup).toContain('我的草稿与待审'); expect(markup).toContain('仅本人可见');
    expect(markup.match(/>继续编辑</g)).toHaveLength(1); expect(markup).toContain('待审核 · 只读');
    expect(markup).toContain('&lt;script&gt;own text&lt;/script&gt;'); expect(markup).not.toContain('<script>');
  });
  it('does not derive a performance city fallback from an unloaded or arbitrary feed post', () => {
    const markup = renderToStaticMarkup(<CommunityPanel active scope={{ kind: 'performance', performanceId: 'test-performance' }}
      onScopeChange={noop} headingRef={createRef()} />);
    expect(markup).toContain('返回全站'); expect(markup).not.toContain('该城市');
  });
  it('shows an explicit server search form with submit, clear and Chinese validation errors', () => {
    const markup = renderToStaticMarkup(<FeedSearchForm draft="测试搜索" scopeLabel="上海" error="搜索词最多 100 个字符。" onDraftChange={noop} onSubmit={noop} onClear={noop} />);
    expect(markup).toContain('value="测试搜索"'); expect(markup).toContain('type="submit" aria-label="搜索"');
    expect(markup).toContain('placeholder="搜索笔记"');
    expect(markup).toContain('type="button" aria-label="清空搜索"'); expect(markup).not.toContain('服务端搜索'); expect(markup).toContain('role="alert"');
    expect(markup).toContain('class="community-search-row"'); expect(markup).toContain('class="community-search-icon"');
    expect(markup).toContain('aria-describedby="community-search-scope community-search-error"');
    expect(markup).toContain('id="community-search-scope" class="sr-only">范围：上海');
    expect(markup.indexOf('id="community-search-error"')).toBeGreaterThan(markup.indexOf('</form>'));
    expect(markup).not.toContain('autofocus');
  });
  it('places trailing actions beside search without changing the search submission contract', () => {
    const markup = renderToStaticMarkup(<FeedSearchForm draft="" error={null} onDraftChange={noop} onSubmit={noop} onClear={noop}
      actions={<button type="button" aria-label="写笔记">写笔记</button>} />);
    expect(markup).toContain('class="community-search-bar"');
    expect(markup).toContain('class="community-search-actions"');
    expect(markup.indexOf('class="community-search-actions"')).toBeGreaterThan(markup.indexOf('</form>'));
    expect(markup).toContain('data-community-action="search"');
  });
  it('keeps clear available even after the input draft was erased while a submitted search remains active', () => {
    const markup = renderToStaticMarkup(<FeedSearchForm draft="" error={null} clearAvailable
      onDraftChange={noop} onSubmit={noop} onClear={noop} />);
    expect(markup).toContain('class="community-search-clear" type="button" aria-label="清空搜索"');
    expect(markup).not.toContain('disabled='); expect(markup).not.toContain('role="alert"');
  });
  it('gives the empty search input the space of the unavailable clear action', () => {
    const markup = renderToStaticMarkup(<FeedSearchForm draft="" error={null} onDraftChange={noop} onSubmit={noop} onClear={noop} />);
    expect(markup).not.toContain('community-search-clear-placeholder');
    expect(markup).not.toContain('class="community-search-clear"');
  });
});

describe('community dock markup', () => {
  it('accepts an explicit community request without changing the retained panel markup', () => {
    const props = { open: true, onOpenChange: noop, scope: allScope, onScopeChange: noop };
    expect(renderToStaticMarkup(<Terminal {...props} communityOpenRequest={1} />)).toBe(renderToStaticMarkup(<Terminal {...props} />));
  });
  it('opens only the community reader with macOS styling and no command controls', () => {
    const markup = renderToStaticMarkup(<Terminal open onOpenChange={noop} scope={allScope} onScopeChange={noop} />);
    expect(markup).toContain('正在打开笔记…'); expect(markup).toContain('chilichill / 现地笔记');
    expect(markup).toContain('traffic-lights');
    expect(markup.match(/class="terminal-launcher"/g)).toHaveLength(1);
    expect(markup).not.toMatch(/terminal-toolbar|terminal-window-actions|terminal-window-action|community-window-label|最小化社区窗体|关闭社区窗体/);
    expect(markup).not.toMatch(/map-command-panel|地图命令|local session|<input|role="log"|窗体视图/);
    expect(markup).toContain('id="live-terminal-panel" class="terminal-panel" aria-hidden="false"');
    expect(markup).not.toContain('autofocus');
    expect(markup).not.toContain('class="community-footer"');
  });
  it('preserves the closed window footprint while making the whole panel inert', () => {
    const markup = renderToStaticMarkup(<Terminal open={false} onOpenChange={noop} scope={allScope} onScopeChange={noop} />);
    expect(markup).toContain('id="live-terminal-panel" class="terminal-panel" aria-hidden="true" inert=""');
    expect(markup).toContain('id="community-reading-panel" class="community-content" inert="" aria-hidden="true"');
    expect(markup).toContain('aria-label="打开现地笔记"');
  });
  it('preserves feed DOM time order and provides a normal-flow server-rendered fallback', () => {
    const items = [post, { ...post, id: 'test-next-post' }, { ...post, id: 'test-final-post' }];
    const markup = renderToStaticMarkup(<CommunityFeed page={{ contractVersion: COMMUNITY_CONTRACT_VERSION, items, nextCursor: null, snapshotAt: post.publishedAt }} />);
    const ids = [...markup.matchAll(/data-masonry-id="([^"]+)"/g)].map((match) => match[1]);
    expect(ids).toEqual(items.map((item) => item.id));
    expect(markup).not.toContain('is-masonry'); expect(markup).not.toContain('translate(');
  });
});
