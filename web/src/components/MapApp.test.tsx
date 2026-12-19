import { act } from 'react';
import type { Ref } from 'react';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { FeedScope } from '@lwcc/contracts';
import { flushMicrotasks, installDomShim, mount, TestEvent, uninstallDomShim } from '../features/community/dom-shim';
import type { TestDocument, TestElement } from '../features/community/dom-shim';
import type { TourStop } from '../types';
import MapApp from './MapApp';

interface TestMapCity {
  id: string;
  name: string;
  nameEn: string;
  province: string;
  lat: number;
  lng: number;
  timezone: string;
}

let palette = 'bad-aqua';
const scheduleMock = vi.hoisted(() => {
  const readySchedule: {
    schemaVersion: number;
    updatedAt: string;
    cities: TestMapCity[];
    stops: TourStop[];
  } = {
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
    }, {
      id: 'schedule-only-city',
      name: '日程新城',
      nameEn: 'Schedule Only',
      province: '测试省',
      lat: 30.25,
      lng: 120.75,
      timezone: 'Asia/Shanghai',
    }],
    stops: [{
      id: 'santiago-live-2026',
      cityId: 'santiago',
      title: '圣地亚哥现场',
      date: '2026-08-01',
      location: null,
      series: 'night',
      venue: '测试场馆',
      sourceUrl: 'https://example.test/source',
      sourceTitle: '测试来源',
      locationPrecision: 'city-center',
      status: 'documented',
    }, {
      id: 'schedule-only-live-2026',
      cityId: 'schedule-only-city',
      title: '日程新城现场',
      date: '2026-09-01',
      location: null,
      series: 'night',
      venue: '测试场馆',
      sourceUrl: 'https://example.test/source',
      sourceTitle: '测试来源',
      locationPrecision: 'city-center',
      status: 'documented',
    }],
  };
  const ready: {
    schedule: typeof readySchedule | null;
    loading: boolean;
    refreshing: boolean;
    error: string | null;
    refresh: () => Promise<void>;
  } = {
    schedule: readySchedule,
    loading: false,
    refreshing: false,
    error: null,
    refresh: async () => {},
  };
  let current = ready;
  const listeners = new Set<() => void>();
  const publish = (next: typeof ready) => {
    current = next;
    for (const listener of listeners) listener();
  };
  return {
    readySchedule,
    getSnapshot: () => current,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    setLoading: (loading: boolean) => publish({ ...current, schedule: loading ? null : current.schedule, loading }),
    setStops: (stops: TourStop[]) => publish({ ...ready, schedule: { ...readySchedule, stops } }),
    fail: (refresh: () => Promise<void>) => publish({ ...ready, error: 'HTTP 503', schedule: null, refresh }),
    restoreReady: () => publish(ready),
    reset: () => { current = ready; },
  };
});

vi.mock('./WorldMap', () => ({
  default: function WorldMapStub(props: {
    cities: TestMapCity[];
    selectedCityId: string | null;
    focusRequest?: { cityId: string | null; intent?: string };
    onSelectCity: (city: TestMapCity) => void;
    onToggleLayers?: (trigger: HTMLButtonElement) => void;
    onUserNavigate?: () => void;
  }) {
    const city = props.cities.find(candidate => candidate.id === 'santiago')!;
    return <div
      data-testid="world-map"
      data-selected-city-id={props.selectedCityId ?? ''}
      data-focus-city-id={props.focusRequest?.cityId ?? ''}
      data-focus-intent={props.focusRequest?.intent ?? ''}
    >
      <button id="map-surface" type="button" data-testid="world-map-surface" />
      <button type="button" data-testid="select-santiago" onClick={() => props.onSelectCity(city)} />
      <button type="button" data-testid="map-layers-trigger" onClick={event => props.onToggleLayers?.(event.currentTarget)} />
      <button type="button" data-testid="map-user-navigate" onClick={props.onUserNavigate} />
    </div>;
  },
}));
vi.mock('./CommunityDrawer', () => ({
  default: function CommunityDrawerStub(props: {
    state: string;
    onStateChange: (state: string) => void;
    onChoosePerformance?: () => void;
    onScopeChange: (scope: FeedScope) => void;
    headingRef?: Ref<HTMLHeadingElement>;
    titleButtonRef?: Ref<HTMLButtonElement>;
  }) {
    return <div className="community-drawer-dock" data-community-drawer-state={props.state}>
      <h2 ref={props.headingRef} data-testid="drawer-heading" tabIndex={-1}>现地笔记</h2>
      <button type="button" className="terminal-launcher"
        onClick={() => props.onStateChange(props.state === 'collapsed' ? 'peek' : 'collapsed')} />
      <button ref={props.titleButtonRef} type="button" data-community-drawer-handle
        onClick={() => props.onStateChange(props.state === 'collapsed' ? 'peek' : props.state === 'peek' ? 'expanded' : 'peek')} />
      <button type="button" data-testid="drawer-choose-performance" onClick={props.onChoosePerformance} />
      <button type="button" data-testid="drawer-city" onClick={() => props.onScopeChange({ kind: 'city', cityId: 'santiago' })} />
      <button type="button" data-testid="drawer-all" onClick={() => props.onScopeChange({ kind: 'all' })} />
    </div>;
  },
}));
vi.mock('./MapHeader', () => ({
  MapHeader: function MapHeaderStub(props: {
    scope: FeedScope;
    onHome?: () => void;
    navigationRef?: Ref<HTMLButtonElement>;
    discoverOpen?: boolean;
    onDiscoverOpenChange?: (open: boolean) => void;
  }) {
    return <header
      className="app-header"
      data-testid="map-header"
      data-scope={props.scope.kind}
      data-scope-id={props.scope.kind === 'all' ? '' : props.scope.kind === 'city' ? props.scope.cityId : props.scope.performanceId}
    >
      <button type="button" data-testid="map-home" onClick={props.onHome} />
      <button ref={props.navigationRef} type="button" data-testid="navigation-trigger"
        aria-expanded={props.discoverOpen} onClick={() => props.onDiscoverOpenChange?.(!props.discoverOpen)} />
    </header>;
  },
}));
vi.mock('../features/appearance/GlassStyleSwitch', () => ({
  GlassStyleSwitch: function GlassStyleSwitchStub() { return <div data-testid="glass-style-switch" />; },
}));
vi.mock('../features/appearance/glass-preference', () => ({
  useGlassPreference: () => ({ style: 'frosted', setStyle: () => {} }),
}));
vi.mock('../features/appearance/PaletteStyleSwitch', () => ({
  PaletteStyleSwitch: function PaletteStyleSwitchStub() { return <div data-testid="palette-style-switch" />; },
}));
vi.mock('../features/appearance/palette-preference', () => ({
  usePalettePreference: () => ({ palette }),
}));
vi.mock('../hooks/useTourSchedule', async () => {
  const React = await import('react');
  return {
    default: () => React.useSyncExternalStore(
      scheduleMock.subscribe,
      scheduleMock.getSnapshot,
      scheduleMock.getSnapshot,
    ),
  };
});

let doc: TestDocument;
const windowListeners = new Map<string, Set<(event: TestEvent) => void>>();

function dispatchWindowKey(key: string, options: { ctrlKey?: boolean; metaKey?: boolean; composing?: boolean; keyCode?: number; shiftKey?: boolean; target?: TestElement } = {}) {
  const event = new TestEvent('keydown', {
    bubbles: true,
    cancelable: true,
    key,
    ctrlKey: options.ctrlKey,
    metaKey: options.metaKey,
  });
  if (options.composing) Object.defineProperty(event, 'isComposing', { configurable: true, value: true });
  if (options.keyCode) Object.defineProperty(event, 'keyCode', { value: options.keyCode });
  if (options.shiftKey) Object.defineProperty(event, 'shiftKey', { value: true });
  event.target = options.target ?? doc.body;
  for (const listener of windowListeners.get('keydown') ?? []) listener(event);
  return event;
}

beforeAll(() => {
  doc = installDomShim();
  const shimWindow = (globalThis as unknown as { window: Record<string, unknown> }).window;
  shimWindow.addEventListener = (type: string, listener: (event: TestEvent) => void) => {
    let listeners = windowListeners.get(type);
    if (!listeners) { listeners = new Set(); windowListeners.set(type, listeners); }
    listeners.add(listener);
  };
  shimWindow.removeEventListener = (type: string, listener: (event: TestEvent) => void) => {
    windowListeners.get(type)?.delete(listener);
  };
  shimWindow.history = {
    state: null,
    replaceState: (state: unknown) => { (shimWindow.history as { state: unknown }).state = state; },
    pushState: (state: unknown) => { (shimWindow.history as { state: unknown }).state = state; },
    back: () => {},
    go: () => {},
  };
});

function compactViewport() {
  let wide = false;
  const onChange = new Set<() => void>();
  Object.assign(window, {
    matchMedia: (query: string) => ({
      get matches() { return query === '(min-width: 721px)' && wide; },
      addEventListener: (_event: string, listener: () => void) => onChange.add(listener),
      removeEventListener: (_event: string, listener: () => void) => onChange.delete(listener),
    }),
  });
  return (next: boolean) => {
    wide = next;
    for (const listener of onChange) listener();
  };
}

afterAll(() => { uninstallDomShim(); vi.restoreAllMocks(); });
afterEach(() => {
  palette = 'bad-aqua';
  scheduleMock.reset();
  const shimWindow = (globalThis as unknown as { window: Record<string, unknown> }).window;
  delete shimWindow.matchMedia;
  const location = shimWindow.location as { pathname?: string; search?: string };
  location.pathname = '/';
  location.search = '';
  doc.body.childNodes.length = 0;
  doc.activeElement = doc.body;
  windowListeners.clear();
});

describe('MapApp nautical map behavior', () => {
  it('counts distinct cities even when multiple venues have their own pins', async () => {
    const [first, other] = scheduleMock.readySchedule.stops;
    scheduleMock.setStops([first, other, {
      ...first, id: 'santiago-venue-2', venue: '第二场馆', locationPrecision: 'venue', location: { lat: -33.42, lng: -70.68 },
    }]);
    const { container, unmount } = await mount(<MapApp siteMode="map" />, doc);
    expect(container.querySelector('.tour-summary strong')?.textContent).toBe('3');
    expect(container.querySelector('.tour-summary b')?.textContent).toBe('2 座城市');
    await unmount();
  });

  it('keeps the actual search and retry action available when the rail has no schedule', async () => {
    const refresh = vi.fn(async () => {});
    scheduleMock.fail(refresh);
    const { container, unmount } = await mount(<MapApp siteMode="map" />, doc);
    expect(container.querySelector('.schedule-rail input')).not.toBeNull();
    expect(container.querySelector('.schedule-error')?.textContent).toContain('暂时无法读取日程');
    expect(container.querySelector('.schedule-scopes')).toBeNull();
    expect(container.querySelector('.empty-search')).toBeNull();
    await act(async () => { container.querySelector('[aria-label="刷新公演日程"]')!.click(); });
    expect(refresh).toHaveBeenCalledOnce();
    await act(async () => { scheduleMock.restoreReady(); });
    expect(container.querySelector('.schedule-sync')).toBeNull();
    expect(container.querySelectorAll('.schedule-record')).toHaveLength(2);
    await unmount();
  });

  it('isolates the mobile dialog, cycles focus and restores its opener on Escape, outside click and selection', async () => {
    compactViewport();
    const { container, unmount } = await mount(<MapApp siteMode="map" />, doc);
    await flushMicrotasks();
    const rail = container.querySelector('.schedule-rail')!;
    const sheet = container.querySelector('.schedule-rail-sheet')!;
    const search = sheet.querySelector('input')!;
    const bookmark = rail.querySelector('.schedule-bookmark')!;
    const home = container.querySelector('[data-testid="map-home"]')!;
    const background = container.querySelector('.map-scene')!;
    const drawer = container.querySelector('.community-drawer-dock')!;
    expect(rail.getAttribute('role')).toBeNull();
    expect(sheet.hasAttribute('inert')).toBe(true);
    expect(sheet.getAttribute('aria-hidden')).toBe('true');
    await act(async () => { bookmark.click(); });
    expect(rail.getAttribute('role')).toBe('dialog');
    expect(rail.getAttribute('aria-modal')).toBe('true');
    expect(sheet.hasAttribute('inert')).toBe(false);
    expect(sheet.hasAttribute('aria-hidden')).toBe(false);
    expect(background.hasAttribute('inert')).toBe(true);
    expect(drawer.closest('[inert]')).not.toBeNull();
    expect(container.querySelector('.skip-link')?.hasAttribute('inert')).toBe(true);
    expect(doc.activeElement).toBe(search);
    expect(dispatchWindowKey('Tab', { target: search, shiftKey: true }).defaultPrevented).toBe(true);
    expect(doc.activeElement).toBe(bookmark);
    expect(dispatchWindowKey('Tab', { target: bookmark }).defaultPrevented).toBe(true);
    expect(doc.activeElement).toBe(search);
    expect(dispatchWindowKey('Tab', { target: search }).defaultPrevented).toBe(false);
    expect(dispatchWindowKey('Escape', { target: search, keyCode: 229 }).defaultPrevented).toBe(false);
    expect(dispatchWindowKey('Escape', { target: search, composing: true }).defaultPrevented).toBe(false);
    expect(dispatchWindowKey('k', { target: search, ctrlKey: true }).defaultPrevented).toBe(false);
    expect(drawer.getAttribute('data-community-drawer-state')).toBe('collapsed');
    expect(rail.getAttribute('role')).toBe('dialog');
    await act(async () => { dispatchWindowKey('Escape', { target: search }); });
    expect(doc.activeElement).toBe(bookmark);
    expect(rail.hasAttribute('aria-modal')).toBe(false);
    expect(sheet.hasAttribute('inert')).toBe(true);
    expect(background.hasAttribute('inert')).toBe(false);
    expect(drawer.closest('[inert]')).toBeNull();
    await act(async () => { home.focus(); dispatchWindowKey('/', { target: home }); });
    expect(doc.activeElement).toBe(search);
    await act(async () => { container.querySelector('.schedule-scrim')!.click(); });
    expect(doc.activeElement).toBe(home);
    expect(container.querySelector('.schedule-scrim')).toBeNull();
    await act(async () => { bookmark.click(); });
    await act(async () => { sheet.querySelector('button[data-event-id="santiago-live-2026"]')!.click(); });
    expect(container.querySelector('.city-card')).not.toBeNull();
    expect(sheet.hasAttribute('inert')).toBe(true);
    expect(doc.activeElement).toBe(bookmark);
    await unmount();
  });

  it('keeps desktop non-modal and returns focus when the viewport collapses a focused rail', async () => {
    const resize = compactViewport();
    const { container, unmount } = await mount(<MapApp siteMode="map" />, doc);
    const rail = container.querySelector('.schedule-rail')!;
    const bookmark = rail.querySelector('.schedule-bookmark')!;
    await act(async () => { bookmark.click(); });
    expect(rail.getAttribute('aria-modal')).toBe('true');
    await act(async () => { resize(true); });
    expect(rail.getAttribute('data-state')).toBe('open');
    expect(rail.getAttribute('role')).toBeNull();
    expect(rail.getAttribute('aria-modal')).toBeNull();
    expect(container.querySelector('.schedule-scrim')).toBeNull();
    expect(doc.activeElement).toBe(rail.querySelector('input'));
    await act(async () => { resize(false); });
    expect(rail.getAttribute('data-state')).toBe('closed');
    expect(doc.activeElement).toBe(bookmark);
    await unmount();
  });

  it.each([{ composing: true }, { keyCode: 229 }])('ignores composing slash, Ctrl+K and Cmd+K (%o)', async ime => {
    compactViewport();
    const { container, unmount } = await mount(<MapApp siteMode="map" />, doc);
    await act(async () => {
      expect(dispatchWindowKey('/', ime).defaultPrevented).toBe(false);
      expect(dispatchWindowKey('k', { ctrlKey: true, ...ime }).defaultPrevented).toBe(false);
      expect(dispatchWindowKey('k', { metaKey: true, ...ime }).defaultPrevented).toBe(false);
    });
    expect(container.querySelector('.schedule-rail')?.getAttribute('data-state')).toBe('closed');
    expect(container.querySelector('.community-drawer-dock')?.getAttribute('data-community-drawer-state')).toBe('collapsed');
    expect(doc.activeElement).toBe(doc.body);
    await unmount();
  });

  it('uses city timezones, signed coordinates, and moves keyboard focus into the selected city card', async () => {
    const { container, unmount } = await mount(
      <MapApp siteMode="dev" />,
      doc,
    );
    await flushMicrotasks(() => container.querySelector('[data-testid="select-santiago"]') !== null);
    const select = container.querySelector('button[data-testid="select-santiago"]')!;
    await act(async () => { select.click(); });
    await flushMicrotasks(() => container.querySelector('.city-card') !== null);

    const data = container.querySelector('.city-card-data')!;
    expect(data.textContent).toContain('33.45°S');
    expect(data.textContent).toContain('70.67°W');
    expect(data.textContent).not.toContain('CST');
    expect(data.textContent).not.toContain('°N');
    expect(data.textContent).not.toContain('°E');
    expect(container.querySelector('.city-card-disclaimer')?.textContent).toBe('城市中心坐标，不作场馆导航。');
    expect(doc.activeElement).toBe(container.querySelector('.city-card-close'));
    // 城市搜索面板与「切换城市」按钮已移除，城市卡片上不再有第二个入口。
    expect(container.querySelector('.city-card-switch')).toBeNull();
    expect(container.querySelector('[data-panel-kind="explore"]')).toBeNull();

    await act(async () => { dispatchWindowKey('Escape'); });
    await flushMicrotasks(() => container.querySelector('.city-card') === null);
    expect(doc.activeElement?.getAttribute('data-testid')).toBe('world-map-surface');
    await unmount();
  });

  it('replaces the city card list with one performance detail and returns focus to its row', async () => {
    const { container, unmount } = await mount(
      <MapApp siteMode="dev" />,
      doc,
    );
    await flushMicrotasks(() => container.querySelector('[data-testid="select-santiago"]') !== null);
    await act(async () => { container.querySelector('[data-testid="select-santiago"]')!.click(); });
    await flushMicrotasks(() => container.querySelector('.selected-tour-list button') !== null);

    // 列表视图：条目可点，详情尚未出现。
    expect(container.querySelector('.city-card-detail')).toBeNull();
    const row = container.querySelector('.selected-tour-list button[data-event-id="santiago-live-2026"]')!;
    expect(row.getAttribute('aria-current')).toBeNull();

    await act(async () => { row.click(); });
    await flushMicrotasks(() => container.querySelector('.city-card-detail') !== null);

    // 详情视图：列表整体换掉，焦点落在返回按钮上。
    expect(container.querySelector('.selected-tour-list')).toBeNull();
    const detail = container.querySelector('.city-card-detail')!;
    expect(detail.getAttribute('data-event-id')).toBe('santiago-live-2026');
    expect(detail.textContent).toContain('测试场馆');
    expect(detail.textContent).toContain('测试来源');
    expect(detail.textContent).toContain('城市中心锚点，非场馆精确坐标');
    expect(doc.activeElement).toBe(container.querySelector('.city-card-back'));

    // 外链 CTA：真实范围参数 + 新窗口。
    const cta = container.querySelector('.city-card-cta')!;
    expect(cta.getAttribute('href')).toBe('https://we.livewith.cc/?performance=santiago-live-2026');
    expect(cta.getAttribute('target')).toBe('_blank');
    expect(cta.getAttribute('rel')).toBe('noopener noreferrer');
    expect(cta.textContent).toContain('打开这一场的现地笔记');

    await act(async () => { container.querySelector('.city-card-back')!.click(); });
    await flushMicrotasks(() => container.querySelector('.selected-tour-list') !== null);
    expect(container.querySelector('.city-card-detail')).toBeNull();
    expect(doc.activeElement).toBe(container.querySelector('.selected-tour-list button[data-event-id="santiago-live-2026"]'));
    await unmount();
  });

  it('drops the detail view when the city selection changes', async () => {
    const { container, unmount } = await mount(
      <MapApp siteMode="dev" />,
      doc,
    );
    await flushMicrotasks(() => container.querySelector('[data-testid="select-santiago"]') !== null);
    await act(async () => { container.querySelector('[data-testid="select-santiago"]')!.click(); });
    await flushMicrotasks(() => container.querySelector('.selected-tour-list button') !== null);
    await act(async () => { container.querySelector('.selected-tour-list button')!.click(); });
    await flushMicrotasks(() => container.querySelector('.city-card-detail') !== null);

    await act(async () => { container.querySelector('.city-card-close')!.click(); });
    await flushMicrotasks(() => container.querySelector('.city-card') === null);
    expect(container.querySelector('.city-card-detail')).toBeNull();
    await unmount();
  });

  it('keeps the map mounted lazily after a cold expanded community route', async () => {
    const shimWindow = (globalThis as unknown as { window: Record<string, unknown> }).window;
    const location = shimWindow.location as { pathname?: string; search?: string };
    location.pathname = '/community';
    location.search = '?city=chengdu';
    const { container, unmount } = await mount(
      <MapApp siteMode="map" />,
      doc,
    );
    await flushMicrotasks();
    expect(container.querySelectorAll('[data-testid="world-map"]').length).toBe(0);

    const launcher = container.querySelector('.terminal-launcher')!;
    await act(async () => launcher.click());
    await flushMicrotasks(() => container.querySelector('.community-drawer-dock')?.getAttribute('data-community-drawer-state') === 'collapsed');
    expect(container.querySelector('.community-drawer-dock')?.getAttribute('data-community-drawer-state')).toBe('collapsed');
    await flushMicrotasks(() => container.querySelector('[data-testid="select-santiago"]') !== null);
    expect(container.querySelectorAll('[data-testid="select-santiago"]').length).toBe(1);

    const handle = container.querySelector('[data-community-drawer-handle]')!;
    await act(async () => handle.click());
    await flushMicrotasks();
    await act(async () => handle.click());
    await flushMicrotasks();
    expect(container.querySelectorAll('[data-testid="select-santiago"]').length).toBe(1);
    await unmount();

    location.pathname = '/';
    location.search = '';
  });

  it('uses Ctrl/Cmd+K to toggle the drawer', async () => {
    const { container, unmount } = await mount(
      <MapApp siteMode="dev" />,
      doc,
    );
    await flushMicrotasks();
    await act(async () => { dispatchWindowKey('k', { ctrlKey: true }); });
    expect(container.querySelector('.community-drawer-dock')?.getAttribute('data-community-drawer-state')).toBe('peek');
    await flushMicrotasks(() => doc.activeElement?.hasAttribute('data-community-drawer-handle') === true);
    expect(doc.activeElement?.hasAttribute('data-community-drawer-handle')).toBe(true);
    await act(async () => { dispatchWindowKey('k', { metaKey: true }); });
    expect(container.querySelector('.community-drawer-dock')?.getAttribute('data-community-drawer-state')).toBe('collapsed');
    await unmount();
  });

  it('applies palette state and keeps the header brand action wired to resetting home', async () => {
    palette = 'ahead-flank';
    const { container, unmount } = await mount(
      <MapApp siteMode="dev" />,
      doc,
    );
    await flushMicrotasks(() => container.querySelector('[data-testid="select-santiago"]') !== null);
    const shell = container.querySelector('.app-shell')!;
    expect(shell.getAttribute('data-palette')).toBe('ahead-flank');
    expect(shell.getAttribute('data-theme')).toBe('night');
    expect(container.querySelector('[data-testid="map-header"]')?.getAttribute('data-scope')).toBe('all');

    await act(async () => { container.querySelector('[data-testid="select-santiago"]')!.click(); });
    await flushMicrotasks(() => container.querySelector('.city-card') !== null);
    await act(async () => { container.querySelector('[data-testid="map-home"]')!.click(); });
    await flushMicrotasks(() => container.querySelector('.city-card') === null);
    expect(container.querySelector('.city-card')).toBeNull();
    await unmount();
  });

  it('keeps the schedule rail mounted and focuses its search from the slash key', async () => {
    const { container, unmount } = await mount(
      <MapApp siteMode="dev" />,
      doc,
    );
    await flushMicrotasks();
    expect(container.querySelector('.hero-cta')).toBeNull();
    expect(container.querySelector('.schedule-rail')?.getAttribute('data-state')).toBe('open');
    expect(container.querySelector('[data-panel-kind="schedule"] .performance-schedule')).not.toBeNull();
    expect(container.querySelector('.schedule-scopes')).toBeNull();
    expect(container.querySelector('.schedule-sync')).toBeNull();
    expect(container.querySelector('.schedule-bookmark')?.getAttribute('aria-expanded')).toBe('true');
    // 城市搜索面板已移除，`/` 改指日程边栏的搜索框。
    expect(container.querySelector('[data-panel-kind="explore"]')).toBeNull();

    await act(async () => { dispatchWindowKey('/'); });
    await flushMicrotasks(() => container.querySelector('.schedule-rail-sheet') !== null);
    expect(doc.activeElement).toBe(container.querySelector('.schedule-rail-sheet input'));
    await unmount();
  });

  it('changes the community scope when a schedule record is selected', async () => {
    const { container, unmount } = await mount(
      <MapApp siteMode="dev" />,
      doc,
    );
    await flushMicrotasks();
    expect(container.querySelector('[data-testid="map-header"]')?.getAttribute('data-scope')).toBe('all');

    const record = container.querySelector('.schedule-record[data-event-id="santiago-live-2026"]')!;
    await act(async () => { record.click(); });
    expect(record.getAttribute('aria-pressed')).toBe('true');
    await flushMicrotasks(() => container.querySelector('[data-testid="map-header"]')?.getAttribute('data-scope') === 'performance');
    expect(container.querySelector('[data-testid="map-header"]')?.getAttribute('data-scope')).toBe('performance');

    await act(async () => { container.querySelector('.terminal-launcher')!.click(); });
    const worldMap = container.querySelector('[data-testid="world-map"]')!;
    expect(container.querySelector('.community-drawer-dock')?.getAttribute('data-community-drawer-state')).toBe('peek');
    expect(worldMap.getAttribute('data-selected-city-id')).toBe('tour-city:santiago');
    expect(container.querySelector('.app-shell')?.getAttribute('data-active-stop-id')).toBe('santiago-live-2026');

    const city = container.querySelector('[data-testid="drawer-city"]')!;
    await act(async () => { city.focus(); city.click(); });
    expect(worldMap.getAttribute('data-focus-city-id')).toBe('tour-city:santiago');
    expect(record.getAttribute('aria-pressed')).toBe('false');
    expect(container.querySelector('.app-shell')?.getAttribute('data-active-stop-id')).toBeNull();
    expect(doc.activeElement).toBe(city);

    const all = container.querySelector('[data-testid="drawer-all"]')!;
    await act(async () => { all.focus(); all.click(); });
    expect(worldMap.getAttribute('data-selected-city-id')).toBe('');
    expect(worldMap.getAttribute('data-focus-intent')).toBe('restore');
    expect(doc.activeElement).toBe(all);
    await unmount();
  });

  it('restores panel focus to a visible fallback navigation trigger', async () => {
    const { container, unmount } = await mount(
      <MapApp siteMode="dev" />,
      doc,
    );
    await flushMicrotasks(() => container.querySelector('[data-testid="map-layers-trigger"]') !== null);
    const trigger = container.querySelector('[data-testid="map-layers-trigger"]')!;
    await act(async () => { trigger.click(); });
    await flushMicrotasks(() => container.querySelector('[data-panel-kind="layers"]') !== null);
    expect(container.querySelector('[data-panel-kind="layers"]')).not.toBeNull();
    Object.assign(trigger, { hidden: true });
    trigger.setAttribute('hidden', '');

    await act(async () => { container.querySelector('.panel-close')!.click(); });
    await flushMicrotasks(() => container.querySelector('[data-panel-kind="layers"]') === null);
    expect(doc.activeElement).toBe(container.querySelector('[data-testid="navigation-trigger"]'));
    await unmount();
  });

  it('opens layers from the in-map control island and exposes the palette switch', async () => {
    const { container, unmount } = await mount(
      <MapApp siteMode="dev" />,
      doc,
    );
    await flushMicrotasks(() => container.querySelector('[data-testid="map-layers-trigger"]') !== null);
    await act(async () => { container.querySelector('[data-testid="map-layers-trigger"]')!.click(); });
    await flushMicrotasks(() => container.querySelector('[data-panel-kind="layers"]') !== null);
    expect(container.querySelector('[data-panel-kind="layers"] [data-testid="palette-style-switch"]')).not.toBeNull();
    expect(container.querySelector('[id="map-panel-title"]')?.textContent).toBe('地图样式');
    expect(container.querySelector('.panel-close')?.getAttribute('aria-label')).toBe('关闭地图样式');
    expect(container.querySelector('.fixed-badge')?.textContent).toBe('始终显示');
    expect(container.querySelector('[aria-label="显示城市点位"]')).not.toBeNull();
    expect(container.querySelector('.panel-layers .data-notice')?.textContent).toContain('本图仅作演出行程示意参考，不作为测绘依据；标准地图请以上方自然资源部服务为准。');
    expect(container.querySelector('.panel-layers .source-attribution')?.textContent).toContain('GeoNames');
    expect(container.querySelector('.panel-layers .source-attribution')?.textContent).toContain('CC BY 4.0');
    expect(container.querySelector('.panel-layers .source-attribution a[href*="china-official-reference"]')).toBeNull();
    expect(container.querySelector('.panel-layers .terminal-shortcut')).toBeNull();
    expect(container.querySelector('.panel-about')).toBeNull();
    await act(async () => { container.querySelector('.panel-layers .panel-close')!.click(); });
    await flushMicrotasks(() => doc.activeElement?.getAttribute('data-testid') === 'map-layers-trigger');
    expect(doc.activeElement).toBe(container.querySelector('[data-testid="map-layers-trigger"]'));
    await unmount();
  });

  it('ignores composing keyboard input and keeps Escape and slash behavior for settled keys', async () => {
    const { container, unmount } = await mount(
      <MapApp siteMode="dev" />,
      doc,
    );
    await flushMicrotasks(() => container.querySelector('[data-testid="map-layers-trigger"]') !== null);
    await act(async () => { container.querySelector('[data-testid="map-layers-trigger"]')!.click(); });
    await flushMicrotasks(() => container.querySelector('[data-panel-kind="layers"]') !== null);
    expect(container.querySelector('[data-panel-kind="layers"]')).not.toBeNull();

    await act(async () => { dispatchWindowKey('Escape', { composing: true }); });
    expect(container.querySelector('[data-panel-kind="layers"]')).not.toBeNull();

    await act(async () => { dispatchWindowKey('Escape'); });
    await flushMicrotasks(() => container.querySelector('[data-panel-kind="layers"]') === null);
    expect(container.querySelector('[data-panel-kind="layers"]')).toBeNull();
    await unmount();
  });

  it('keeps the city card through slash and Escape without any city search panel', async () => {
    const { container, unmount } = await mount(
      <MapApp siteMode="dev" />,
      doc,
    );
    await flushMicrotasks(() => container.querySelector('[data-testid="select-santiago"]') !== null);
    await act(async () => { container.querySelector('[data-testid="select-santiago"]')!.click(); });
    await flushMicrotasks(() => container.querySelector('.city-card') !== null);

    // 城市搜索面板已移除：`/` 只聚焦日程边栏搜索，不弹面板，也不隐藏当前城市。
    await act(async () => { dispatchWindowKey('/'); });
    expect(container.querySelector('.panel-explore')).toBeNull();
    expect(container.querySelector('.city-card')).not.toBeNull();

    await act(async () => { dispatchWindowKey('Escape'); });
    await flushMicrotasks(() => container.querySelector('.city-card') === null);
    expect(container.querySelector('.city-card')).toBeNull();
    await unmount();
  });

  it('opens the real schedule from the optional drawer chooser and focuses its panel', async () => {
    const { container, unmount } = await mount(
      <MapApp siteMode="dev" />,
      doc,
    );
    await flushMicrotasks();
    await act(async () => { dispatchWindowKey('k', { ctrlKey: true }); });
    expect(container.querySelector('.community-drawer-dock')?.getAttribute('data-community-drawer-state')).toBe('peek');

    await act(async () => { container.querySelector('[data-testid="drawer-choose-performance"]')!.click(); });
    await flushMicrotasks(() => container.querySelector('[data-panel-kind="schedule"]') !== null);
    expect(container.querySelector('.community-drawer-dock')?.getAttribute('data-community-drawer-state')).toBe('collapsed');
    expect(container.querySelector('[data-panel-kind="schedule"] .performance-schedule')).not.toBeNull();
    expect(doc.activeElement).toBe(container.querySelector('.schedule-rail-sheet input'));
    await unmount();
  });

  it('closes a focused map panel during peek without consuming the drawer state', async () => {
    const { container, unmount } = await mount(
      <MapApp siteMode="dev" />,
      doc,
    );
    await flushMicrotasks(() => container.querySelector('[data-testid="map-layers-trigger"]') !== null);
    expect(container.querySelector('[data-testid="about-trigger"]')).toBeNull();
    expect(container.querySelector('.panel-about')).toBeNull();
    await act(async () => { container.querySelector('.terminal-launcher')!.click(); });
    await flushMicrotasks(() => container.querySelector('.community-drawer-dock')?.getAttribute('data-community-drawer-state') === 'peek');
    const title = container.querySelector('[data-community-drawer-handle]')!;
    await act(async () => { dispatchWindowKey('/', { target: title }); });
    expect(container.querySelector('.panel-explore')).toBeNull();
    await act(async () => { container.querySelector('[data-testid="map-layers-trigger"]')!.click(); });
    expect(container.querySelector('.panel-layers')).not.toBeNull();

    await act(async () => { dispatchWindowKey('Escape'); });
    expect(container.querySelector('.panel-layers')).toBeNull();
    expect(container.querySelector('.community-drawer-dock')?.getAttribute('data-community-drawer-state')).toBe('peek');
    await unmount();
  });

  it('does not open map search while expanded and skips directly to the focusable notes heading', async () => {
    const { container, unmount } = await mount(
      <MapApp siteMode="dev" />,
      doc,
    );
    await flushMicrotasks();
    await act(async () => { dispatchWindowKey('k', { ctrlKey: true }); });
    await act(async () => { container.querySelector('[data-community-drawer-handle]')!.click(); });
    expect(container.querySelector('.community-drawer-dock')?.getAttribute('data-community-drawer-state')).toBe('expanded');
    expect(container.querySelector('.map-scene')?.hasAttribute('inert')).toBe(true);

    let slash: TestEvent | null = null;
    await act(async () => { slash = dispatchWindowKey('/'); });
    expect(slash!.defaultPrevented).toBe(false);
    expect(container.querySelector('#floating-panel')).toBeNull();

    const skip = container.querySelector('.skip-link')!;
    expect(skip.textContent).toBe('跳转到笔记');
    expect(skip.getAttribute('href')).toBe('#live-terminal-panel');
    await act(async () => { skip.click(); });
    expect(doc.activeElement?.getAttribute('data-testid')).toBe('drawer-heading');
    await unmount();
  });

  it('keeps the rail search focused when slash is pressed repeatedly', async () => {
    const { container, unmount } = await mount(
      <MapApp siteMode="dev" />,
      doc,
    );
    await flushMicrotasks(() => container.querySelector('[data-testid="navigation-trigger"]') !== null);
    await act(async () => { dispatchWindowKey('/'); });
    await flushMicrotasks(() => container.querySelector('.schedule-rail-sheet') !== null);
    expect(container.querySelector('.schedule-rail-sheet')?.contains(doc.activeElement as never)).toBe(true);

    // 面板已移除，`/` 不再有开合语义；重复按不关闭边栏，也不夺走焦点。
    await act(async () => { dispatchWindowKey('/'); });
    await flushMicrotasks(() => container.querySelector('.schedule-rail-sheet') !== null);
    expect(container.querySelector('.schedule-rail')?.getAttribute('data-state')).toBe('open');
    expect(container.querySelector('.schedule-rail-sheet')?.contains(doc.activeElement as never)).toBe(true);
    await unmount();
  });

  it('restores a cold city deep link into the performed map pin without opening UI or stealing focus', async () => {
    const shimWindow = (globalThis as unknown as { window: Record<string, unknown> }).window;
    const location = shimWindow.location as { pathname?: string; search?: string };
    location.pathname = '/';
    location.search = '?city=santiago';
    const { container, unmount } = await mount(
      <MapApp siteMode="map" />,
      doc,
    );
    await flushMicrotasks(() => container.querySelector('.city-card') !== null);

    const map = container.querySelector('[data-testid="world-map"]')!;
    expect(map.getAttribute('data-selected-city-id')).toBe('tour-city:santiago');
    expect(map.getAttribute('data-focus-city-id')).toBe('tour-city:santiago');
    expect(container.querySelector('[data-testid="map-header"]')?.getAttribute('data-scope')).toBe('city');
    expect(container.querySelector('[data-testid="map-header"]')?.getAttribute('data-scope-id')).toBe('santiago');
    expect(container.querySelector('.community-drawer-dock')?.getAttribute('data-community-drawer-state')).toBe('collapsed');
    expect(container.querySelector('#floating-panel')).toBeNull();
    expect(container.querySelector('.app-shell')?.hasAttribute('data-active-stop-id')).toBe(false);
    expect(doc.activeElement).toBe(doc.body);
    await unmount();
  });

  it('waits for the real schedule before restoring a cold deep link', async () => {
    scheduleMock.setLoading(true);
    const shimWindow = (globalThis as unknown as { window: Record<string, unknown> }).window;
    const location = shimWindow.location as { pathname?: string; search?: string };
    location.pathname = '/';
    location.search = '?city=santiago';
    const { container, unmount } = await mount(
      <MapApp siteMode="map" />,
      doc,
    );
    await flushMicrotasks(() => container.querySelector('[data-testid="world-map"]') !== null);
    expect(container.querySelector('.city-card')).toBeNull();
    expect(container.querySelector('[data-testid="world-map"]')?.getAttribute('data-selected-city-id')).toBe('');
    expect(doc.activeElement).toBe(doc.body);

    await act(async () => { scheduleMock.restoreReady(); });
    await flushMicrotasks(() => container.querySelector('.city-card') !== null);
    expect(container.querySelector('[data-testid="world-map"]')?.getAttribute('data-selected-city-id')).toBe('tour-city:santiago');
    await unmount();
  });

  it('keeps a schedule-only city scope and URL until the async catalog can validate it', async () => {
    scheduleMock.setLoading(true);
    const shimWindow = (globalThis as unknown as { window: Record<string, unknown> }).window;
    const location = shimWindow.location as { pathname?: string; search?: string };
    const history = shimWindow.history as { replaceState: (...args: unknown[]) => void };
    location.pathname = '/';
    location.search = '?city=schedule-only-city';
    const replaceState = vi.spyOn(history, 'replaceState');
    const { container, unmount } = await mount(
      <MapApp siteMode="map" />,
      doc,
    );
    await flushMicrotasks(() => container.querySelector('[data-testid="map-header"]') !== null);
    expect(container.querySelector('[data-testid="map-header"]')?.getAttribute('data-scope')).toBe('city');
    expect(container.querySelector('[data-testid="map-header"]')?.getAttribute('data-scope-id')).toBe('schedule-only-city');
    expect(container.querySelector('.city-card')).toBeNull();
    const loadingReplaceCalls = replaceState.mock.calls.length;

    await act(async () => { scheduleMock.restoreReady(); });
    await flushMicrotasks(() => container.querySelector('.city-card') !== null);
    expect(container.querySelector('[data-testid="map-header"]')?.getAttribute('data-scope')).toBe('city');
    expect(container.querySelector('[data-testid="map-header"]')?.getAttribute('data-scope-id')).toBe('schedule-only-city');
    expect(container.querySelector('[data-testid="world-map"]')?.getAttribute('data-selected-city-id')).toBe('tour-city:schedule-only-city');
    expect(replaceState).toHaveBeenCalledTimes(loadingReplaceCalls);
    replaceState.mockRestore();
    await unmount();
  });

  it('lets an early map interaction cancel the pending deep-link restore', async () => {
    scheduleMock.setLoading(true);
    const shimWindow = (globalThis as unknown as { window: Record<string, unknown> }).window;
    const location = shimWindow.location as { pathname?: string; search?: string };
    location.pathname = '/';
    location.search = '?city=santiago';
    const { container, unmount } = await mount(
      <MapApp siteMode="map" />,
      doc,
    );
    await flushMicrotasks(() => container.querySelector('[data-testid="map-user-navigate"]') !== null);
    await act(async () => { container.querySelector('[data-testid="map-user-navigate"]')!.click(); });
    await act(async () => { scheduleMock.restoreReady(); });
    await flushMicrotasks();

    expect(container.querySelector('.city-card')).toBeNull();
    expect(container.querySelector('[data-testid="world-map"]')?.getAttribute('data-selected-city-id')).toBe('');
    await unmount();
  });

  it('restores a cold performance deep link without opening the schedule or moving first focus', async () => {
    const shimWindow = (globalThis as unknown as { window: Record<string, unknown> }).window;
    const location = shimWindow.location as { pathname?: string; search?: string };
    location.pathname = '/';
    location.search = '?performance=santiago-live-2026';
    const { container, unmount } = await mount(
      <MapApp siteMode="map" />,
      doc,
    );
    await flushMicrotasks(() => container.querySelector('.city-card') !== null);

    const map = container.querySelector('[data-testid="world-map"]')!;
    expect(map.getAttribute('data-selected-city-id')).toBe('tour-city:santiago');
    expect(map.getAttribute('data-focus-city-id')).toBe('tour-city:santiago');
    expect(container.querySelector('[data-testid="map-header"]')?.getAttribute('data-scope')).toBe('performance');
    expect(container.querySelector('[data-testid="map-header"]')?.getAttribute('data-scope-id')).toBe('santiago-live-2026');
    expect(container.querySelector('.app-shell')?.getAttribute('data-active-stop-id')).toBe('santiago-live-2026');
    expect(container.querySelector('.selected-tour-list button[aria-current="true"]')?.getAttribute('data-event-id')).toBe('santiago-live-2026');
    expect(container.querySelector('.community-drawer-dock')?.getAttribute('data-community-drawer-state')).toBe('collapsed');
    expect(container.querySelector('#floating-panel')).toBeNull();
    expect(doc.activeElement).toBe(doc.body);
    await unmount();
  });

  it.each(['event', 'eventId'] as const)('restores the compatibility ?%s= performance deep link', async parameter => {
    const shimWindow = (globalThis as unknown as { window: Record<string, unknown> }).window;
    const location = shimWindow.location as { pathname?: string; search?: string };
    location.pathname = '/';
    location.search = `?${parameter}=santiago-live-2026`;
    const { container, unmount } = await mount(
      <MapApp siteMode="map" />,
      doc,
    );
    await flushMicrotasks(() => container.querySelector('.city-card') !== null);

    expect(container.querySelector('[data-testid="world-map"]')?.getAttribute('data-selected-city-id')).toBe('tour-city:santiago');
    expect(container.querySelector('[data-testid="map-header"]')?.getAttribute('data-scope')).toBe('performance');
    expect(container.querySelector('[data-testid="map-header"]')?.getAttribute('data-scope-id')).toBe('santiago-live-2026');
    expect(container.querySelector('.app-shell')?.getAttribute('data-active-stop-id')).toBe('santiago-live-2026');
    expect(container.querySelector('.selected-tour-list button[aria-current="true"]')?.getAttribute('data-event-id')).toBe('santiago-live-2026');
    expect(container.querySelector('#floating-panel')).toBeNull();
    expect(doc.activeElement).toBe(doc.body);
    await unmount();
  });

  it('keeps an unknown performance deep link honest instead of inventing a selection', async () => {
    const shimWindow = (globalThis as unknown as { window: Record<string, unknown> }).window;
    const location = shimWindow.location as { pathname?: string; search?: string };
    location.pathname = '/';
    location.search = '?performance=unknown-performance';
    const { container, unmount } = await mount(
      <MapApp siteMode="map" />,
      doc,
    );
    await flushMicrotasks(() => container.querySelector('[data-testid="map-header"]')?.getAttribute('data-scope') === 'all');

    expect(container.querySelector('.city-card')).toBeNull();
    expect(container.querySelector('.app-shell')?.hasAttribute('data-active-stop-id')).toBe(false);
    expect(container.querySelector('[data-testid="map-header"]')?.getAttribute('data-scope')).toBe('all');
    expect(container.querySelector('.community-drawer-dock')?.getAttribute('data-community-drawer-state')).toBe('collapsed');
    await unmount();
  });
});
