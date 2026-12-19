// COMMUNITY-LAUNCH-FREEZE §1: host-aware single-build split. The real App dispatch
// is mounted under each production hostname; the heavy map/terminal children are
// stubbed so the test asserts which face renders (and its cross-face entry link),
// not the map or feed internals (covered by their own suites).
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { installDomShim, mount, shimDocument, uninstallDomShim, flushMicrotasks } from './features/community/dom-shim';
import type { TestElement } from './features/community/dom-shim';

vi.mock('./components/WorldMap', () => ({
  default: function WorldMapStub() { return <div data-testid="world-map" />; },
}));
vi.mock('./components/Terminal', () => ({
  default: function TerminalStub(props: {
    open: boolean;
    scope?: { kind: string; cityId?: string; performanceId?: string };
  }) {
    return <div
      data-testid="terminal"
      data-open={String(props.open)}
      data-scope-kind={props.scope?.kind}
      data-scope-id={props.scope?.cityId ?? props.scope?.performanceId}
    />;
  },
}));
vi.mock('./components/CommunityDrawer', () => ({
  default: function CommunityDrawerStub(props: {
    state: string;
    scope?: { kind: string; cityId?: string; performanceId?: string };
  }) {
    return <div
      data-testid="community-drawer"
      data-state={props.state}
      data-scope-kind={props.scope?.kind}
      data-scope-id={props.scope?.cityId ?? props.scope?.performanceId}
    />;
  },
}));
vi.mock('./components/AccountEntry', () => ({
  default: function AccountEntryStub() { return <a data-testid="account-entry" href="./?view=account">登录</a>; },
}));
const scheduleHook = vi.hoisted(() => vi.fn(() => ({
  schedule: null as null | Record<string, unknown>,
  loading: false,
  refreshing: false,
  error: null as Error | null,
  refresh: async () => {},
})));
vi.mock('./hooks/useTourSchedule', () => ({ default: scheduleHook }));
vi.mock('./components/AccountRedirect', () => ({
  default: function AccountRedirectStub() { return <main className="app-shell account-redirect" data-testid="account-redirect" />; },
}));
vi.mock('./components/LiveSchedulePage', () => ({
  default: function LiveSchedulePageStub() { return <main className="app-shell schedule-page" data-testid="schedule-page" />; },
}));

import App from './App';

const location = {
  hostname: 'localhost',
  pathname: '/',
  search: '',
  origin: 'http://localhost:5173',
  href: 'http://localhost:5173/',
  assign: vi.fn(),
};

const history = {
  state: null as unknown,
  replaceState: vi.fn((state: unknown) => { history.state = state; }),
  pushState: vi.fn((state: unknown) => { history.state = state; }),
  back: vi.fn(),
};

function anchorByHref(container: TestElement, href: string): TestElement | null {
  return container.querySelectorAll('a').find(a => a.getAttribute('href') === href) ?? null;
}

describe('App host-aware split', () => {
  beforeAll(() => {
    installDomShim(location);
    const shimWindow = (globalThis as unknown as { window?: Record<string, unknown> }).window!;
    shimWindow.addEventListener = () => {};
    shimWindow.removeEventListener = () => {};
    shimWindow.history = history;
  });
  afterAll(() => { uninstallDomShim(); vi.restoreAllMocks(); });
  beforeEach(() => {
    location.hostname = 'localhost';
    location.pathname = '/';
    location.search = '';
    history.state = null;
    history.replaceState.mockClear();
    history.pushState.mockClear();
    history.back.mockClear();
    scheduleHook.mockReturnValue({ schedule: null, loading: false, refreshing: false, error: null, refresh: async () => {} });
    location.assign.mockClear();
    shimDocument().body.childNodes.length = 0;
    shimDocument().activeElement = shimDocument().body;
  });

  async function mountApp() {
    // Resolve the route-level chunk before mounting so React's lazy boundary
    // cannot schedule work after the test DOM shim is torn down.
    await import('./components/MapApp');
    await import('./components/CommunityStandaloneApp');
    const mounted = await mount(<App />, shimDocument());
    await flushMicrotasks();
    return mounted;
  }

  it('renders the community face on we.livewith.cc with a header link back to the apex map', async () => {
    location.hostname = 'we.livewith.cc';
    location.origin = 'https://we.livewith.cc';
    const { container, unmount } = await mountApp();
    expect(container.querySelectorAll('.community-standalone').length).toBe(1);
    const mapLink = anchorByHref(container, 'https://livewith.cc/');
    const communityLink = anchorByHref(container, 'https://we.livewith.cc/');
    const cardsLink = anchorByHref(container, 'https://i.livewith.cc/');
    expect(mapLink).not.toBeNull();
    expect(mapLink?.textContent).toContain('地图');
    expect(container.querySelectorAll('a[href="https://livewith.cc/"]')).toHaveLength(1);
    expect(container.querySelector('.nav-discover')?.getAttribute('aria-label')).toBe('发现');
    expect(container.querySelector('.discover-links a[href="https://livewith.cc/"]')).toBeNull();
    expect(communityLink?.textContent).toContain('现地笔记');
    expect(cardsLink?.textContent).toContain('厚嘴唇星人名片');
    expect(container.textContent).not.toContain('还没有链接');
    expect(container.querySelectorAll('.terminal-frame').length).toBe(0);
    expect(container.querySelectorAll('[data-testid="world-map"]').length).toBe(0);
    expect(container.querySelectorAll('[data-testid="community-drawer"]').length).toBe(0);
    await unmount();
  });

  it('feeds the standalone city and performance filters from the complete merged schedule catalog', async () => {
    location.hostname = 'we.livewith.cc';
    location.origin = 'https://we.livewith.cc';
    scheduleHook.mockReturnValue({
      schedule: {
        schemaVersion: 1,
        updatedAt: '2026-11-27',
        cities: [{
          id: 'shanghai', name: '上海市', nameEn: 'Shanghai', province: '上海',
          lat: 31.23, lng: 121.47, timezone: 'Asia/Shanghai',
        }],
        stops: [{
          id: 'shanghai-live-2026', cityId: 'shanghai', title: '上海现场',
          date: '2026-08-01', location: null, series: 'night', venue: '测试场馆',
          sourceUrl: 'https://example.test/source', sourceTitle: '测试来源',
          locationPrecision: 'city-center', status: 'documented',
        }],
      },
      loading: false,
      refreshing: false,
      error: null,
      refresh: async () => {},
    });
    const { container, unmount } = await mountApp();
    const city = container.querySelectorAll('select').find(select => select.getAttribute('aria-label') === '筛选城市')!;
    const performance = container.querySelectorAll('select').find(select => select.getAttribute('aria-label') === '选择公演场次')!;
    expect(city.querySelectorAll('option').some(option => option.getAttribute('value') === 'shanghai')).toBe(true);
    expect(performance.querySelectorAll('option').some(option => option.getAttribute('value') === 'shanghai-live-2026')).toBe(true);
    await unmount();
  });

  it('keeps a performance deep link visible while the standalone schedule is loading', async () => {
    location.hostname = 'we.livewith.cc';
    location.origin = 'https://we.livewith.cc';
    location.search = '?performance=deep-linked-performance';
    scheduleHook.mockReturnValue({
      schedule: null,
      loading: true,
      refreshing: false,
      error: null,
      refresh: async () => {},
    });
    const { container, unmount } = await mountApp();
    const performance = container.querySelectorAll('select')
      .find(select => select.getAttribute('aria-label') === '选择公演场次')!;
    const placeholder = performance.querySelectorAll('option')
      .find(option => option.getAttribute('value') === 'deep-linked-performance')!;
    expect(placeholder).toBeTruthy();
    expect(performance.getAttribute('aria-busy')).toBe('true');
    expect(placeholder.hasAttribute('disabled')).toBe(true);
    expect(placeholder.textContent).toBe('当前公演');
    const statuses = container.querySelectorAll('.community-standalone-range-status');
    expect(statuses).toHaveLength(1);
    const [status] = statuses;
    expect(status?.getAttribute('id')).toBe('standalone-range-status');
    expect(status?.getAttribute('data-state')).toBe('loading');
    expect(status?.textContent).toBe('正在读取日程，笔记范围保留。');
    expect(performance.getAttribute('aria-describedby')).toBe(status?.getAttribute('id'));
    const returnToAll = container.querySelectorAll('button').find(button => button.textContent === '回到全站')!;
    expect(returnToAll.disabled).toBe(false);
    await unmount();
  });

  it('shows a non-technical unavailable state for a failed standalone performance deep link', async () => {
    location.hostname = 'we.livewith.cc';
    location.origin = 'https://we.livewith.cc';
    location.search = '?performance=deep-linked-performance';
    scheduleHook.mockReturnValue({
      schedule: null,
      loading: false,
      refreshing: false,
      error: new Error('technical detail must stay hidden'),
      refresh: async () => {},
    });
    const { container, unmount } = await mountApp();
    const performance = container.querySelectorAll('select')
      .find(select => select.getAttribute('aria-label') === '选择公演场次')!;
    const placeholder = performance.querySelectorAll('option')
      .find(option => option.getAttribute('value') === 'deep-linked-performance')!;
    expect(placeholder).toBeTruthy();
    expect(performance.getAttribute('aria-busy')).toBeNull();
    expect(placeholder.textContent).toBe('当前公演');
    expect(placeholder.hasAttribute('disabled')).toBe(true);
    const statuses = container.querySelectorAll('.community-standalone-range-status');
    expect(statuses).toHaveLength(1);
    const [status] = statuses;
    expect(status?.getAttribute('id')).toBe('standalone-range-status');
    expect(status?.getAttribute('data-state')).toBe('unavailable');
    expect(status?.textContent).toBe('日程暂不可用，笔记范围仍为这场公演。');
    expect(performance.getAttribute('aria-describedby')).toBe(status?.getAttribute('id'));
    expect(container.textContent).not.toContain('technical detail must stay hidden');
    const returnToAll = container.querySelectorAll('button').find(button => button.textContent === '回到全站')!;
    expect(returnToAll.disabled).toBe(false);
    await unmount();
  });

  it.each(['livewith.cc', 'www.livewith.cc'])('renders the map face on %s with the embedded community drawer', async host => {
    location.hostname = host;
    location.origin = `https://${host}`;
    const { container, unmount } = await mountApp();
    expect(container.querySelectorAll('[data-testid="world-map"]').length).toBe(1);
    const drawer = container.querySelectorAll('[data-testid="community-drawer"]');
    expect(drawer.length).toBe(1);
    expect(drawer[0].getAttribute('data-state')).toBe('collapsed');
    expect(container.querySelectorAll('[data-testid="terminal"]').length).toBe(0);
    expect(container.querySelectorAll('.community-standalone').length).toBe(0);
    await unmount();
  });

  it('uses the same interactive community drawer on localhost/dev', async () => {
    location.hostname = 'localhost';
    const { container, unmount } = await mountApp();
    expect(container.querySelectorAll('[data-testid="world-map"]').length).toBe(1);
    expect(container.querySelectorAll('[data-testid="terminal"]').length).toBe(0);
    expect(container.querySelectorAll('[data-testid="community-drawer"]').length).toBe(1);
    expect(container.querySelectorAll('.community-site-entry').length).toBe(0);
    expect(container.querySelectorAll('.community-site').length).toBe(0);
    await unmount();
  });

  it('keeps the production map counts and about outbound link while retiring the titlebar study galleries', async () => {
    location.hostname = 'livewith.cc';
    location.origin = 'https://livewith.cc';
    const { container, unmount } = await mountApp();
    expect(container.querySelector('.hero')).toBeNull();
    expect(container.querySelector('.hero-cta')).toBeNull();
    expect(container.textContent).not.toContain('世界很大');
    expect(container.textContent).not.toContain('慢慢走');
    expect(container.querySelector('.tour-summary')?.textContent).toContain('场已举办公演');
    expect(container.querySelector('.schedule-rail')).not.toBeNull();
    expect(container.querySelector('.projection-note')).toBeNull();
    expect(container.querySelector('.brand-about')).toBeNull();
    expect(container.querySelector('.panel-about')).toBeNull();

    const about = container.querySelector('a.site-about-link');
    expect(about?.getAttribute('href')).toBe('https://nic.livewith.cc/');
    expect(about?.getAttribute('target')).toBe('_blank');
    expect(about?.textContent).toContain('关于 Live with ChiliChill');
    expect(container.textContent).not.toContain('一张地图，一点松弛。');
    expect(container.textContent).not.toContain('对比 Logo 与标题栏的五种关系');
    expect(container.textContent).not.toContain('对比四档标题文字大小');
    await unmount();
  });

  it('keeps a city deep link selectable in an expanded map drawer without requiring a scheduled performance', async () => {
    location.hostname = 'livewith.cc';
    location.origin = 'https://livewith.cc';
    location.pathname = '/community';
    location.search = '?city=santiago';
    scheduleHook.mockReturnValue({
      schedule: {
        schemaVersion: 1,
        updatedAt: '2026-11-27',
        cities: [{
          id: 'santiago',
          name: '圣地亚哥',
          nameEn: 'Santiago',
          province: 'Región Metropolitana',
          lat: -33.45,
          lng: -70.67,
          timezone: 'America/Santiago',
        }],
        stops: [],
      },
      loading: false,
      refreshing: false,
      error: null,
      refresh: async () => {},
    });
    const { container, unmount } = await mountApp();
    const drawer = container.querySelector('[data-testid="community-drawer"]')!;
    expect(drawer.getAttribute('data-state')).toBe('expanded');
    expect(drawer.getAttribute('data-scope-kind')).toBe('city');
    expect(drawer.getAttribute('data-scope-id')).toBe('santiago');
    await unmount();
  });

  it('redirects legacy ?view=account away from the community feed face', async () => {
    location.hostname = 'we.livewith.cc';
    location.search = '?view=account';
    const { container, unmount } = await mountApp();
    expect(container.querySelectorAll('.account-redirect').length).toBe(1);
    expect(container.querySelectorAll('.community-standalone').length).toBe(0);
    expect(container.querySelectorAll('[data-testid="terminal"]').length).toBe(0);
    await unmount();
  });

  it('treats /schedule as schedule and /account as redirect faces', async () => {
    location.hostname = 'livewith.cc';
    location.pathname = '/schedule';
    location.search = '';
    const schedule = await mountApp();
    expect(schedule.container.querySelectorAll('.schedule-page').length).toBe(1);
    await schedule.unmount();

    location.hostname = 'we.livewith.cc';
    location.pathname = '/account';
    location.search = '?event=night-1';
    const account = await mountApp();
    expect(account.container.querySelectorAll('.account-redirect').length).toBe(1);
    expect(account.container.querySelectorAll('[data-testid="terminal"]').length).toBe(0);
    await account.unmount();
  });

  it('drives both header layouts from width CSS instead of stale merged DOM flags', async () => {
    const { readFileSync } = await import('node:fs');
    const { resolve } = await import('node:path');
    const mapCss = readFileSync(resolve(import.meta.dirname, './components/map-header.css'), 'utf8');
    const communityCss = readFileSync(resolve(import.meta.dirname, './components/community-standalone.css'), 'utf8');

    expect(mapCss).toContain('@media (max-width: 720px)');
    expect(mapCss).not.toContain("data-capsules-merged='true'");
    expect(communityCss).toContain('@media (max-width: 560px)');
    expect(communityCss).not.toContain("data-capsules-merged='true'");
    expect(communityCss).not.toContain('.community-standalone-header { display: grid;');

    location.hostname = 'we.livewith.cc';
    location.origin = 'https://we.livewith.cc';
    const community = await mountApp();
    expect(community.container.querySelector('.community-standalone-header')?.hasAttribute('data-capsules-merged')).toBe(false);
    await community.unmount();
  });
});
