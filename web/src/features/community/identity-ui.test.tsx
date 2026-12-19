// S6 Passport SSO-only identity UI tests: verifies that the main-site
// community dock exposes only direct Passport SSO login entry and signed-in
// Passport account settings links, with zero local OAuth provider buttons,
// password forms, or account-binding management UI.
import { act } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { COMMUNITY_CONTRACT_VERSION } from '@lwcc/contracts/v2';
import { COMMUNITY_SESSION_ENDPOINT } from '@lwcc/contracts/community-session-v2';
import { createCommunitySessionV2 } from '../../lib/community-session-v2';
import { PassportAccountSection, PassportSsoEntry } from './identity-ui';
import { CommunityWorkspace } from './CommunityWorkspace';
import { flushMicrotasks, installDomShim, mount, shimDocument, uninstallDomShim } from './dom-shim';

const clock = Date.parse('2026-11-16T00:00:00Z');
const noop = () => undefined;

const sessionResponse = () => ({
  contractVersion: COMMUNITY_CONTRACT_VERSION,
  identity: { user: { id: 'author-1', displayName: '现场听众' }, role: 'user', sessionPublicId: 'public-session-1', iamRevision: 4 },
  authzRevision: 3,
  expiresAt: clock + 60_000,
  capabilities: { readOwnPosts: true, createPosts: true, updateOwnPosts: true },
});

const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });

function makeSessionPort(router: (path: string, init: RequestInit) => Response) {
  const port = createCommunitySessionV2({
    fetch: async (url, init) => router(String(url), init!),
    now: () => clock,
    timeoutMs: 15_000,
  });
  return { port };
}

describe('Passport SSO-only entry and account section', () => {
  it('PassportSsoEntry renders only the Passport SSO link when configured', () => {
    const href = 'https://passport.livewith.cc/?next=https%3A%2F%2Flivewith.cc%2F';
    const html = renderToStaticMarkup(<PassportSsoEntry passportHref={href} />);
    expect(html).toContain(`class="identity-passport-entry" href="${href}"`);
    expect(html).toContain('使用 Passport 统一登录');
    expect(html).not.toContain('data-identity-provider');
    expect(html).not.toContain('type="password"');
    expect(html).not.toContain('<form');
  });

  it('PassportSsoEntry fails closed with an honest status notice when unconfigured', () => {
    const html = renderToStaticMarkup(<PassportSsoEntry passportHref={null} />);
    expect(html).toContain('role="status"');
    expect(html).toContain('Passport 统一登录入口尚未配置，暂时无法登录。');
    expect(html).not.toContain('<a');
    expect(html).not.toContain('data-identity-provider');
    expect(html).not.toContain('type="password"');
  });

  it('PassportAccountSection links to Passport settings when configured and fails closed when null', () => {
    const configured = renderToStaticMarkup(<PassportAccountSection passportHref="https://passport.livewith.cc/" />);
    expect(configured).toContain('href="https://passport.livewith.cc/"');
    expect(configured).toContain('账户与登录设置 → Passport');
    expect(configured).not.toContain('data-identity-provider');
    expect(configured).not.toContain('data-identity-link');

    const unconfigured = renderToStaticMarkup(<PassportAccountSection passportHref={null} />);
    expect(unconfigured).toContain('Passport 入口尚未配置，账户与登录设置暂不可用。');
    expect(unconfigured).not.toContain('<a');
  });

  it('CommunityWorkspace signed-out gate renders Passport SSO entry without local login or view=account links', () => {
    const { port } = makeSessionPort(() => json(sessionResponse()));
    const html = renderToStaticMarkup(<CommunityWorkspace port={port} initialView="mine" onClose={noop} />);
    expect(html).toContain('community-composer-gate');
    expect(html).toContain('正在检查登录状态');
    // 登录过渡页只保留 Passport 入口与返回；「刷新账号状态」是无用控件，状态由 snapshot 自动管理。
    expect(html).not.toContain('刷新账号状态');
    expect(html).toContain('返回公开笔记');
    expect(html).not.toContain('查看我的内容');
    expect(html).not.toContain('data-identity-provider');
    expect(html).not.toContain('type="password"');
    expect(html).not.toContain('平台登录');
    port.dispose();
  });
});

describe('R1 community Passport default bindings', () => {
  const communityOrigin = 'https://we.lwcc.test';
  const passportOrigin = 'https://passport.lwcc.test';

  describe.each([
    ['trusted Passport origin', passportOrigin],
    ['missing Passport origin', undefined],
  ] as const)('%s', (_label, origin) => {
    let SsoEntry: typeof PassportSsoEntry;
    let Workspace: typeof CommunityWorkspace;
    beforeAll(async () => {
      vi.stubEnv('DEV', false);
      vi.stubEnv('VITE_PASSPORT_ORIGIN', origin);
      installDomShim(Object.assign(new URL('/notes?view=mine#draft', communityOrigin), { assign: noop }));
      Object.assign(window, { addEventListener: noop, removeEventListener: noop });
      vi.resetModules();
      ({ PassportSsoEntry: SsoEntry } = await import('./identity-ui'));
      ({ CommunityWorkspace: Workspace } = await import('./CommunityWorkspace'));
    });
    afterAll(() => { uninstallDomShim(); vi.unstubAllEnvs(); vi.resetModules(); });
    afterEach(() => {
      shimDocument().body.childNodes.length = 0;
      shimDocument().activeElement = shimDocument().body;
    });

    it('offers guest Passport SSO entry only with a return to the community root', async ({ onTestFinished }) => {
      const { container, unmount } = await mount(<SsoEntry />, shimDocument());
      onTestFinished(unmount);
      expect(container.querySelectorAll('[data-identity-provider]')).toHaveLength(0);
      expect(container.querySelectorAll('input[type="password"]')).toHaveLength(0);
      if (origin === undefined) {
        expect(container.textContent).toContain('Passport 统一登录入口尚未配置，暂时无法登录。');
        expect(container.querySelectorAll('a')).toHaveLength(0);
        return;
      }
      const login = `${passportOrigin}/?next=${encodeURIComponent(`${communityOrigin}/`)}`;
      expect(container.querySelector('a.identity-passport-entry')?.getAttribute('href')).toBe(login);
    });

    it('renders the scoped Passport SSO link inside CommunityWorkspace .community-composer-gate when signed out', async ({ onTestFinished }) => {
      const { port } = makeSessionPort(() => json({ error: { code: 'unauthenticated', message: 'unauthenticated' } }, 401));
      onTestFinished(() => port.dispose());
      await port.refresh().catch(() => {});
      const { container, unmount } = await mount(
        <Workspace port={port} initialView="compose" performanceId="perf-1" onClose={noop} />,
        shimDocument(),
      );
      onTestFinished(unmount);
      await flushMicrotasks(() => container.querySelector('.community-composer-gate') !== null);
      const gate = container.querySelector('.community-composer-gate')!;
      expect(gate.querySelectorAll('[data-identity-provider]')).toHaveLength(0);
      expect(gate.querySelectorAll('input[type="password"]')).toHaveLength(0);
      expect(gate.textContent).not.toContain('查看我的内容');
      if (origin === undefined) {
        expect(gate.textContent).toContain('Passport 统一登录入口尚未配置，暂时无法登录。');
        expect(gate.querySelectorAll('a')).toHaveLength(0);
      } else {
        const expectedHref = `${passportOrigin}/?next=${encodeURIComponent(`${communityOrigin}/?performance=perf-1`)}`;
        const link = gate.querySelector('a.identity-passport-entry');
        expect(link?.getAttribute('href')).toBe(expectedHref);
      }
    });

    it('opens signed-in account settings at the bare Passport root when configured', async ({ onTestFinished }) => {
      const { port } = makeSessionPort(path => {
        if (path !== COMMUNITY_SESSION_ENDPOINT) throw new Error(`Unexpected session read: ${path}`);
        return json(sessionResponse());
      });
      onTestFinished(() => port.dispose());
      expect(await port.refresh()).toMatchObject({ status: 'ready', isAuthenticated: true });
      const { container, unmount } = await mount(<Workspace port={port} surface="standalone" initialView="mine" onClose={noop} />, shimDocument());
      onTestFinished(unmount);
      const accountTab = container.querySelectorAll('button').find(button => button.textContent === '账户设置');
      expect(accountTab).toBeDefined();
      await act(async () => { accountTab!.click(); });
      const section = container.querySelector('.passport-account-section');
      expect(section?.textContent).toContain('账户与登录设置');
      expect(container.textContent).not.toContain('绑定新平台');
      expect(container.textContent).not.toContain('已绑定平台');
      expect(container.querySelector('[data-identity-provider]')).toBeNull();
      expect(container.querySelector('[data-identity-link]')).toBeNull();
      if (origin === undefined) {
        expect(section!.querySelector('[role="status"]')?.textContent).toContain('Passport 入口尚未配置');
        expect(section!.querySelectorAll('a')).toHaveLength(0);
        return;
      }
      const entry = section!.querySelector('a');
      expect(entry?.textContent).toBe('账户与登录设置 → Passport');
      expect(entry?.getAttribute('href')).toBe(`${passportOrigin}/`);
    });
  });
});
