import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const css = readFileSync(new URL('./community.css', import.meta.url), 'utf8');
const standalone = readFileSync(new URL('../../components/community-standalone.css', import.meta.url), 'utf8');
const feed = readFileSync(new URL('./Feed.tsx', import.meta.url), 'utf8');
const drawer = readFileSync(new URL('../../components/CommunityDrawer.tsx', import.meta.url), 'utf8');
const drawerCss = readFileSync(new URL('../../components/community-drawer.css', import.meta.url), 'utf8');
const panel = readFileSync(new URL('./CommunityPanel.tsx', import.meta.url), 'utf8');
const dockEscape = readFileSync(new URL('./dock-escape.tsx', import.meta.url), 'utf8');
const form = readFileSync(new URL('./FeedSearchForm.tsx', import.meta.url), 'utf8');
const loader = readFileSync(new URL('./CommunityLoader.tsx', import.meta.url), 'utf8');
const masonry = readFileSync(new URL('./MasonryList.tsx', import.meta.url), 'utf8');
const feedback = readFileSync(new URL('./NoteFeedback.tsx', import.meta.url), 'utf8');
const feedbackCss = readFileSync(new URL('./note-feedback.css', import.meta.url), 'utf8');
const productionStyles = import.meta.glob<string>(['./**/*.css', '!./__fixtures__/**', '../../components/community-*.css'], {
  eager: true, query: '?raw', import: 'default',
});

describe('community full-bleed layout and load boundaries', () => {
  it('keeps wide windows at two thirds and mobile edge spacing', () => {
    expect(drawerCss).toMatch(/@media \(min-width: 900px\)\s*\{\s*\.community-drawer-dock\s*\{\s*width: calc\(100% \* 2 \/ 3\)/);
    expect(drawerCss).toMatch(/@media \(max-width: 600px\)\s*\{\s*\.community-drawer-dock\s*\{\s*width: calc\(100% - 20px\)/);
    expect(css).not.toMatch(/\.community-dock\s*\{[^}]*width:|\.community-viewport\s*\{[^}]*height:\s*clamp\(/);
  });
  it('keeps drawer chrome out of standalone styles and lets the detail page grow with its comments', () => {
    expect(css + standalone).not.toMatch(/\.terminal-|\.traffic-lights|\.brand-about|:root:has\(|@property\s+--/);
    expect(standalone).toMatch(/\.community-standalone \.xhs-split\s*\{[^}]*grid-template-columns: 55% 45%/);
    expect(standalone).not.toMatch(/\.xhs-(?:split|right-col|scroll-body)\s*\{[^}]*(?:height:|overflow(?:-y)?:\s*(?:scroll|auto))/);
    expect(standalone).toMatch(/\.xhs-scroll-body\s*\{[^}]*overflow: visible/);
    expect(standalone).toMatch(/@container community \(max-width: 759px\)[\s\S]*?\.xhs-split\s*\{[^}]*flex-direction: column/);
  });
  it('fills the reader edge to edge with inherited Nautical semantic surfaces', () => {
    expect(css).toContain('--community-frame-surface: color-mix(in srgb, var(--lwc-md-sys-color-surface-container, #e3ecf7) 92%, var(--lwc-bg, var(--lwc-md-sys-color-surface, #fafdff)))');
    expect(css).toContain('--community-surface: var(--lwc-md-sys-color-surface, #fafdff);');
    expect(drawerCss).toMatch(/\.community-drawer-dock \.terminal-frame\s*\{[^}]*background: var\(--community-frame-surface,/);
    expect(drawerCss).toMatch(/\.community-drawer-dock \.terminal-frame\s*\{[^}]*color: var\(--community-on-surface,/);
    expect(drawerCss).toMatch(/\.community-drawer-dock \.terminal-panel\s*\{[^}]*padding: 0;[^}]*background: var\(--community-surface,/);
    expect(css).toMatch(/\.community-content\s*\{[^}]*position: relative;[^}]*background: var\(--community-surface,/);
    expect(css).toMatch(/\.community-viewport\s*\{[^}]*border-radius: 0;[^}]*padding: 22px;[^}]*scroll-padding-block: 16px/);
    expect(css).toMatch(/\.community-viewport\s*\{[^}]*background: var\(--community-surface\);[^}]*color: var\(--community-on-surface\)/);
    expect(drawerCss).not.toMatch(/terminal-panel\s*\{[^}]*(?:padding-left|padding-right|border-radius)/);
    expect(drawer).not.toMatch(/terminal-toolbar|terminal-window-actions|terminal-window-action|community-window-label/);
    expect(panel).not.toContain('className="community-footer"');
  });
  it('contains scrolling to a single reading viewport and keeps text selectable', () => {
    expect(css).toMatch(/\.community-viewport\s*\{[^}]*overflow-y: auto;[^}]*overscroll-behavior: contain;[^}]*user-select: text/);
    expect(css).not.toMatch(/user-select: none|overflow-y: hidden/);
  });
  it('hides native scrollbars only in the drawer and leaves standalone in document flow', () => {
    const surfaces = '.app-shell.app-shell .community-drawer-dock :is(.community-viewport, .community-detail, .xhs-scroll-body)';
    expect(drawerCss.replace(/\s+/g, ' ')).toContain(`${surfaces} { scrollbar-width: none;`);
    expect(drawerCss.replace(/\s+/g, ' ')).toContain(`${surfaces}::-webkit-scrollbar { display: none;`);
    expect(standalone).not.toMatch(/scrollbar-width:\s*none/);
    expect(standalone).toMatch(/\.community-standalone-workspace \.community-viewport\s*\{[^}]*overflow: visible/);
  });
  it('uses transform-only drawer detents on the small viewport and disables their spring under reduce', () => {
    expect(drawerCss).toMatch(/\.community-drawer-dock\s*\{[^}]*block-size: calc\(100svh - 12px\)/);
    expect(drawerCss).toMatch(/\.is-collapsed\s*\{[^}]*translate3d\(-50%, calc\(100% - 52px\), 0\)/);
    expect(drawerCss).toMatch(/\.is-peek\s*\{[^}]*translate3d\(-50%, calc\(100% - min\(72svh, 620px\)\), 0\)/);
    expect(drawerCss).toMatch(/\.is-expanded\s*\{[^}]*translate3d\(-50%, 0, 0\)/);
    expect(drawerCss).toMatch(/@media \(prefers-reduced-motion: reduce\)\s*\{\s*\.community-drawer-dock,[^}]*transition: none/);
  });
  it('provides feature-owned focus-visible styles without global theme or map overrides', () => {
    expect(css).toMatch(/\.community-dock :focus-visible, \.community-content :focus-visible\s*\{\s*outline: 3px solid var\(--community-accent\)/);
    for (const [file, styles] of Object.entries(productionStyles)) {
      expect(styles, file).not.toMatch(/outline:\s*2px solid/);
      expect(styles, file).not.toMatch(/font(?:-size)?:\s*(?:\d{3}\s+)?(?:[1-9]|10)(?:\.\d+)?px\b/);
    }
    expect(drawerCss).toMatch(/\.terminal-window-title\s*\{[^}]*font: var\(--t-label-l,[^}]*--community-font-sans/);
    expect(css).not.toMatch(/:root|\.world-map|--md-sys-/);
  });
  it('owns drawer slash focus and scope focus continuity without relying on the map', () => {
    expect(panel).toContain("document.addEventListener('keydown', onKeyDown, true)");
    expect(panel).toContain("target.closest('.community-drawer-dock') !== dock");
    expect(panel).toContain('editableKeyboardTarget(target)');
    expect(panel).toContain('scopeReturnFocusRef.current');
    expect(panel).toContain('onClear={() => clearSearch(true)}');
    expect(panel).toContain("data-community-view={showPrivate ? 'private' : showDetail ? 'detail' : 'feed'}");
  });
  it('exposes stable MorphBlob, Snackbar and view-transition contracts', () => {
    expect(feedback).toContain('data-testid="community-morph-blob"');
    expect(feedback).toContain('data-motion-state={motionState}');
    expect(feedback).toContain('data-testid="community-snackbar"');
    expect(feedback).toContain('data-state={open ? \'open\' : \'closed\'}');
    expect(feedback).toContain('className="community-load-status" role="status"');
    expect(feedback).toContain('state === \'error\' ? \' community-unavailable\'');
    expect(panel).toContain('count={current.page?.items.length ?? 0}');
    expect(feedbackCss).toContain('.community-snackbar');
    expect(feedbackCss).toContain('@media (prefers-reduced-motion: reduce)');
    expect(feedbackCss).not.toMatch(/:root|\.world-map|--md-sys-/);
    expect(css).toContain("@keyframes community-view-enter");
    expect(css).toContain(".community-content[data-community-view='detail'] .community-detail");
  });
  it('reserves scroll space only when a private editor receipt overlaps its action row', () => {
    expect(feedback).toContain("panel?.getAttribute('data-community-view') !== 'private'");
    expect(feedback).toContain('actions.scrollIntoView({ block: \'nearest\', inline: \'nearest\', behavior: \'instant\' })');
    expect(feedbackCss).toMatch(/\.community-content\[data-community-view='private'\] \.community-cover-form\s*\{[^}]*margin-block-end: var\(--community-receipt-space, 0px\)/);
    expect(feedbackCss).toMatch(/\.community-composer-actions,\s*\.community-composer-actions > button\s*\{[^}]*scroll-margin-block-end: var\(--community-receipt-space, 0px\)/);
    expect(feedbackCss).toMatch(/\.community-content\[data-community-surface='drawer'\] > \.community-snackbar\s*\{[^}]*position: absolute;[^}]*inset-block-end: var\(--community-snackbar-inset\)/);
    expect(feedbackCss).toMatch(/\.community-content\[data-community-surface='standalone'\] > \.community-snackbar\s*\{[^}]*position: fixed;[^}]*inset-block-end: var\(--community-snackbar-inset\)/);
  });
  it('maps cards, controls, status text and search to inherited palette roles', () => {
    expect(css).toContain('--community-control: var(--lwc-md-sys-color-secondary-container, #d9e4f3);');
    expect(css).toContain('--community-accent: var(--lwc-md-sys-color-primary, #0b59ad);');
    expect(css).toContain('--community-on-surface: var(--lwc-md-sys-color-on-surface, #0a2544);');
    expect(css).toContain('--community-on-surface-muted: var(--lwc-md-sys-color-on-surface-variant, #445f7d);');
    expect(css).toMatch(/\.community-post\s*\{[^}]*background: var\(--community-surface-raised\);[^}]*color: var\(--community-on-surface\)/);
    expect(css).toMatch(/\.community-search\s*\{[^}]*background-color: var\(--community-surface-field\);[^}]*color: var\(--community-on-surface\)/);
    expect(css).toMatch(/\.community-search input\s*\{[^}]*color: var\(--community-on-surface\)/);
    expect(css).not.toMatch(/--community-(?:frame-surface|surface|control|accent|on-surface):\s*#/);
  });
  it('uses semantic status copy and primary actions throughout the reader', () => {
    expect(css).toMatch(/\.community-scope-chip\s*\{[^}]*color: var\(--community-on-surface\)/);
    expect(css).toMatch(/\.community-unavailable p, \.community-empty p\s*\{[^}]*color: var\(--community-on-surface-muted\)/);
    expect(css).toMatch(/\.community-unavailable button, \.community-empty button\s*\{[^}]*background-color: var\(--community-accent\);[^}]*color: var\(--community-on-accent\)/);
    expect(css).toMatch(/\.community-pagination button\s*\{[^}]*background-color: var\(--community-accent\);[^}]*color: var\(--community-on-accent\)/);
    expect(css).toContain('.community-content .community-viewport :focus-visible { outline-color: var(--community-surface-focus); }');
  });
  it('loads the reader after opening through a retryable feature loader', () => {
    expect(drawer).toContain('open || hasOpened ? <CommunityLoader active={open} surface="drawer"');
    expect(loader).toContain("import('./CommunityPanel')");
    expect(loader).toContain('<Panel {...props} />');
    expect(drawer).not.toMatch(/import \{ CommunityPanel \} from/);
    expect(drawer).toContain("import '../features/community/community.css'");
  });
  it('retains the outer title, traffic lights, opening, inert, Escape and focus restoration', () => {
    expect(drawer).toContain('onClick={onTitleClick}');
    expect(drawer).not.toMatch(/<CommunityLoader[^>]*\bkey=/);
    expect(drawer).not.toMatch(/MapCommandPanel|runTerminalCommand|CityPoint|onSelectCity|onToggleCities|onResetMap|dock-mode/);
    expect(drawer).toContain('className="traffic-lights" role="group" aria-label="窗口高度"');
    expect(drawer.match(/data-community-drawer-action=/g)).toHaveLength(6);
    expect(drawerCss).toContain('@media (prefers-reduced-motion: reduce)');
    expect(drawer).toContain('inert={!open}');
    expect(drawer).toContain('<DockEscapeProvider open={open}');
    expect(drawer).toContain('restoreDockFocus(previousFocusRef.current, launcherRef.current)');
    expect(drawer).toContain('onChoosePerformance?: () => void');
    expect(drawer).toContain('onChoosePerformance={onChoosePerformance}');
  });
  it('uses compact traffic lights with a coarse-pointer two-stage target', () => {
    expect(drawerCss).toMatch(/\.community-drawer-window-control\s*\{[^}]*width:\s*20px;[^}]*min-width:\s*20px;[^}]*height:\s*20px;[^}]*min-height:\s*20px/s);
    expect(drawerCss).toMatch(/\.community-drawer-window-control \.traffic-light\s*\{[^}]*width:\s*12px;[^}]*height:\s*12px/s);
    expect(drawerCss).toMatch(/\.traffic-lights::after\s*\{[^}]*inset: 50% -12px auto;[^}]*block-size: 48px;[^}]*translate: 0 -50%/);
    expect(drawerCss).toMatch(/@media \(pointer: coarse\)\s*\{\s*\.traffic-lights::after\s*\{\s*inset-inline: -14px/);
    expect(drawerCss).toMatch(/\[data-touch-open(?:=['"]true['"])?\][^{]*\{[^}]*width:\s*32px;[^}]*min-width:\s*32px/s);
    expect(drawer).toContain('aria-disabled=');
    expect((drawer.match(/<svg\b/g) ?? []).length).toBeGreaterThanOrEqual(3);
    expect(drawerCss).not.toMatch(/\[aria-pressed=['"]true['"]\][^{]*\{[^}]*background:/s);
    expect(drawerCss).not.toMatch(/\.community-drawer-window-control\s*\{[^}]*width:\s*30px/s);
    expect(drawerCss).not.toMatch(/\.traffic-light\s*\{[^}]*width:\s*18px/s);
    expect(drawer).toMatch(/if\s*\(!touchOpen\)\s*return/);
    expect(drawer).toMatch(/document\.addEventListener\('keydown',\s*\w+,\s*true\)/);
    expect(drawer).toMatch(/document\.removeEventListener\('keydown',\s*\w+,\s*true\)/);
    expect((drawer.match(/document\.addEventListener\('keydown'/g) ?? [])).toHaveLength(1);
  });
  it('transparently injects one session port and keeps the comment writer slot outside the detail branch', () => {
    expect(drawer).toContain('sessionPort?: CommunitySessionPort');
    expect(drawer).toContain('sessionPort={sessionPort}');
    expect(panel.match(/<CommentWriter\b/g)).toHaveLength(1);
    expect(panel).toContain('commentSlotActive');
    expect(panel).toContain('hidden={!commentSlotActive}');
    expect(panel).toContain('inert={!commentSlotActive}');
    expect(panel).toContain('onPendingChange={handleCommentPending}');
    expect(panel).not.toMatch(/showDetail\s*&&\s*<CommentWriter/);
  });
  it('routes detail Escape through the drawer-owned priority coordinator', () => {
    expect(panel).toContain('useDockEscapeLayer(active && showDetail, DOCK_ESCAPE_PRIORITY.panelDetail');
    expect(panel).not.toContain('consumeDockEscape(event.nativeEvent');
    expect(panel).not.toContain("document.addEventListener('keydown', exitDetail");
    expect(dockEscape.match(/addEventListener\('keydown'/g)).toHaveLength(1);
  });
  it('makes the search host inert whenever the drawer is hidden', () => {
    expect(panel).toContain('inert={!active || showPrivate || showDetail}');
    expect(panel).toContain('aria-hidden={!active || showPrivate || showDetail}');
  });
  it('styles the retained comment workspace without horizontal overflow or hidden selection', () => {
    expect(css).toMatch(/\.community-comment-writer\s*\{[^}]*min-width: 0;/);
    expect(css).toMatch(/\.community-comment-editor-field textarea\s*\{[^}]*width: 100%;[^}]*user-select: text/);
    expect(css).toMatch(/\.community-comment-badge\.is-pending\s*\{[^}]*box-shadow: inset 0 0 0 1px/);
    expect(css).toMatch(/\.community-comment\.is-pending \.community-comment-body\s*\{[^}]*color: var\(--community-on-surface-muted\)/);
    expect(css).toContain('.community-comment-badge');
    expect(css).toMatch(/\.community-comment-retained\s*\{[^}]*overflow-wrap: anywhere/);
    expect(css).toMatch(/@media \(max-width: 600px\)[\s\S]*?\.community-comment-writer\s*\{[^}]*padding: 14px/);
    expect(css).not.toMatch(/\.community-comment-writer[^}]*overflow-x:\s*(?:auto|scroll)/);
  });
  it('provides measured masonry with a single-column fallback and no CSS reordering', () => {
    expect(css).toMatch(/\.community-feed\s*\{[^}]*grid-template-columns: minmax\(0, 1fr\)/);
    expect(css).toMatch(/\.community-feed\.is-masonry > li\s*\{[^}]*position: absolute/);
    expect(feed).toMatch(/<MasonryList>\{page\.items\.map\(/);
    expect(Object.keys(productionStyles)).toEqual(expect.arrayContaining(['./community.css', '../../components/community-standalone.css']));
    for (const [file, styles] of Object.entries(productionStyles)) {
      expect(styles, file).not.toMatch(/grid-auto-flow:\s*[^;{}]*\bdense|(?:^|[;{\s])(?:column-width|column-count|columns)\s*:/i);
    }
    expect(masonry).toContain('new ResizeObserver(schedule)'); expect(masonry).toContain('observer.disconnect()');
    expect(masonry).toContain('restoreReadingPosition');
  });
});

describe('bottom search and write dock', () => {
  it('keeps search and the real write action in a separate safe-area-aware layout row', () => {
    expect(css).toMatch(/\.cd-dock\s*\{[^}]*flex: 0 0 auto;[^}]*calc\(10px \+ env\(safe-area-inset-bottom, 0px\)\);[^}]*border-block-start:/);
    expect(drawerCss).toMatch(/\.community-drawer-dock \.community-content\s*\{[^}]*display: flex;[^}]*flex-direction: column/);
    expect(drawerCss).toMatch(/\.community-drawer-dock \.community-viewport\s*\{[^}]*flex: 1 1 0;[^}]*min-height: 0/);
    expect(css).toMatch(/\.community-search-bar\s*\{[^}]*display: flex/);
    expect(css).toMatch(/\.community-search\s*\{[^}]*border-radius: var\(--lwc-shape-full\);[^}]*background-color: var\(--community-surface-field\)/);
    expect(css).toMatch(/\.community-search input\s*\{[^}]*border: 0;[^}]*background: transparent/);
    expect(css).not.toMatch(/\.community-search-area\s*\{[^}]*position: absolute|--community-search-reserve/);
    expect(panel).toContain('id="community-feed-scope"');
    expect(panel).toContain('data-community-action={createAction}');
    expect(panel).toContain("const createAction = 'write-post'");
    expect(panel).toContain("onClick={() => openPrivateView('compose')}");
    expect(panel).toContain('surface={surface}');
    expect(panel).toContain("const createLabel = '写笔记'");
    // 「我的笔记」只在独立站渲染：抽屉面不传 requestedMine，也没有这个入口。
    expect(panel).toContain("{surface === 'standalone' && <div className=\"community-heading-actions community-publishing-actions\">");
    expect(panel).not.toContain('allowMyNotes');
    expect(panel).not.toContain('MapPin');
    expect(css).toMatch(/@container community \(max-width: 560px\)[\s\S]*?\.cd-dock \.community-search-actions \.community-write-action,\s*\.cd-dock \.community-search-actions \.community-refresh\s*\{[^}]*--lwc-control-target: 48px;[^}]*--lwc-control-rest: 50%;[^}]*inline-size: 48px/);
    expect(css).toMatch(/\.cd-dock \.community-write-label\s*\{[^}]*clip-path: inset\(50%\)/);
    expect(panel).not.toContain('className="community-publishing"');
    expect(css).not.toContain('.community-footer');
  });
  it('retains a 44px input/button hit target, a form-level focus treatment and an explicit clear control', () => {
    expect(css).toContain('--community-search-target: max(44px, var(--lwc-target, 40px))');
    expect(css).toMatch(/\.community-search input\s*\{[^}]*min-block-size: var\(--community-search-target\)/);
    expect(css).toMatch(/\.community-search button\s*\{[^}]*--lwc-control-rest: 50%;[^}]*inline-size: var\(--community-search-target\)/);
    expect(css).toMatch(/\.community-search button,\s*\.community-write-action,\s*\.community-search-actions \.community-refresh\s*\{[^}]*touch-action: manipulation/s);
    expect(css).toMatch(/\.community-search button svg,\s*\.community-write-action svg,\s*\.community-refresh svg\s*\{[^}]*pointer-events: none/s);
    expect(css).toContain('.community-search:focus-within { outline: 3px solid var(--lwc-focus-ring)');
    expect(css).toContain('.community-content .community-search input:focus-visible { outline: none; }');
    expect(css).toContain('.community-search input::-webkit-search-cancel-button');
    expect(form).toContain('const canClear = clearAvailable ?? draft.length > 0');
    expect(form).toContain("placeholder={scopeLabel ? '搜索笔记' : '搜索全站'}");
    expect(form).toContain('aria-label="清空搜索"'); expect(form).toContain('shouldBlockSearchEnter(event.nativeEvent, composingRef.current)');
  });
  it('lets a wrapped error expand the dock without changing the shape of the field', () => {
    expect(css).toMatch(/@media \(max-width: 600px\)\s*\{\s*\.community-viewport \{ padding: 14px; \}/);
    expect(css).toMatch(/\.community-search-error\s*\{[^}]*overflow-wrap: anywhere/);
    expect(form.indexOf('className="community-search-error"')).toBeGreaterThan(form.indexOf('</form>'));
    expect(css).toMatch(/@media \(max-height: 320px\)[\s\S]*?\.community-viewport \{ padding-top: 10px; \}/);
    expect(css).not.toMatch(/padding-block: 10px|\.community-search(?:-error)?\s*\{[^}]*display:\s*none/);
  });
});

describe('M3E press radii and XHS detail chrome', () => {
  it('keeps capsule hover/press concentric and avoids clipping focus rings on search actions', () => {
    for (const selector of ['community-write-action', 'community-notes-button', 'xhs-pill-btn', 'xhs-bridge-back-pill', 'm3e-icon-btn']) {
      expect(css).toMatch(new RegExp(`\\.${selector}\\s*\\{[^}]*--lwc-control-press: var\\(--lwc-shape-sm, 8px\\)`));
    }
    expect(css).toMatch(/\.community-post\s*\{[^}]*border-radius: var\(--lwc-shape-lg-inc, 20px\)/);
    expect(css).toMatch(/:has\(\.community-post-open:hover\)\s*\{[^}]*border-radius: var\(--lwc-shape-lg, 16px\)/);
    expect(css).toMatch(/:has\(\.community-post-open:active\)\s*\{[^}]*border-radius: var\(--lwc-shape-sm, 8px\)/);
    expect(css.match(/\.community-search-actions \.community-write-action:disabled\s*\{/g)).toHaveLength(1);
    expect(css).toMatch(/\.community-write-action:disabled\s*\{[^}]*cursor: not-allowed/);
    expect(css).not.toMatch(/\.m3e-icon-btn:hover\s+svg\s*\{[^}]*translateX/);
    expect(css).toMatch(/\.xhs-(?:mobile-bar|right-header)\s+\.community-share\s+button\s*\{[^}]*inline-size:\s*var\(--lwc-target,\s*40px\)/);
    expect(css).toContain('.community-search:focus-within { outline: 3px solid var(--lwc-focus-ring)');
    expect(css).not.toMatch(/\.community-search-bar\s*\{[^}]*overflow:\s*hidden/);
    expect(css).not.toMatch(/\.community-search-actions\s*\{[^}]*overflow:\s*hidden/);
  });
});
