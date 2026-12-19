import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseOwnPost, parseOwnPostPage, parsePostWriteReceipt } from '@lwcc/contracts/v2';
import type { CreatePostCommand, OwnPost, PostWriteReceipt } from '@lwcc/contracts/v2';
import { createRuntimeSyncFixture } from './__fixtures__/runtime-sync';
import { createCoverSpecDraft } from './cover-spec';
import { createOwnPostsReader, createPostWriterV2 } from './own-posts-v2';
import { isValidElement } from 'react';
import type { ReactElement } from 'react';
import { CommunityWorkspace } from './CommunityWorkspace';
import { CoverComposerV2 } from './CoverComposerV2';

// Probe real component handlers without adding a DOM library; browser QA covers effect disposal.
const hookProbe = vi.hoisted(() => ({ current: null as { values: unknown[]; index: number } | null }));
vi.mock('react', async importOriginal => {
  const original = await importOriginal<typeof import('react')>();
  return { ...original,
    useContext: (...args: Parameters<typeof original.useContext>) => hookProbe.current ? null : original.useContext(...args),
    useEffectEvent: (callback: () => unknown) => hookProbe.current ? callback : original.useEffectEvent(callback),
    useState(initial: unknown) {
      const scope = hookProbe.current;
      if (!scope) return original.useState(initial);
      const index = scope.index++;
      if (!(index in scope.values)) scope.values[index] = typeof initial === 'function' ? initial() : initial;
      return [scope.values[index], (value: unknown) => { scope.values[index] = typeof value === 'function' ? value(scope.values[index]) : value; }];
    },
    useRef(initial: unknown) {
      const scope = hookProbe.current;
      if (!scope) return original.useRef(initial);
      const index = scope.index++;
      if (!(index in scope.values)) scope.values[index] = { current: initial };
      return scope.values[index];
    },
    useEffect: (...args: Parameters<typeof original.useEffect>) => { if (!hookProbe.current) original.useEffect(...args); },
    useSyncExternalStore: (...args: Parameters<typeof original.useSyncExternalStore>) => hookProbe.current ? args[1]() : original.useSyncExternalStore(...args),
  };
});

type ProbeElement = ReactElement<Record<string, unknown>>;
function findElement(node: unknown, match: (element: ProbeElement) => boolean): ProbeElement | undefined {
  if (Array.isArray(node)) return node.map(child => findElement(child, match)).find(Boolean);
  if (!isValidElement<Record<string, unknown>>(node)) return;
  return match(node) ? node : findElement(node.props.children, match);
}
function hookScope(render: () => unknown) {
  const state = { values: [] as unknown[], index: 0 };
  return () => {
    state.index = 0; hookProbe.current = state;
    try { return render(); } finally { hookProbe.current = null; }
  };
}
function accountProbe(port: ReturnType<typeof fixture>['port'], options: { initialView?: 'compose' | 'mine'; surface?: 'drawer' | 'standalone' } = {}) {
  const pendingEvents: boolean[] = [];
  let closed = false;
  const refresh = vi.fn(port.refresh);
  const initialView = options.initialView ?? 'mine';
  const surface = options.surface ?? 'standalone';
  const workspace = hookScope(() => CommunityWorkspace({ port: { ...port, refresh }, initialView, surface,
    performanceId: 'fixture-performance', onClose: () => { closed = true; }, onPendingChange: value => pendingEvents.push(value) }));
  const account = workspace() as ReactElement<Record<string, unknown>>;
  const render = hookScope(() => closed ? null : (account.type as (props: Record<string, unknown>) => unknown)(account.props));
  const composer = () => findElement(render(), element => element.type === CoverComposerV2);
  function click(name: string) {
      if (name === '返回我的笔记') {
      (composer()!.props.onClose as () => void)();
      return;
    }
    const button = findElement(render(), element => element.type === 'button' && element.props.children === name);
    expect(button, name).toBeDefined();
    (button!.props.onClick as () => void)();
  }
  return { render, composer, click, pendingEvents, refresh, isClosed: () => closed };
}

const fixtures: ReturnType<typeof createRuntimeSyncFixture>[] = [];
function fixture() { const value = createRuntimeSyncFixture(); fixtures.push(value); return value; }
afterEach(() => { for (const value of fixtures.splice(0)) { value.release(); value.port.dispose(); } vi.restoreAllMocks(); });
const command = (intent: CreatePostCommand['intent'] = 'submit_for_review'): CreatePostCommand => ({
  performanceId: 'fixture-performance', body: '隔离真实端口测试正文',
  cover: { ...createCoverSpecDraft('fixture-test'), title: '隔离测试封面' }, attachmentIds: [],
  expectedPolicyRevision: 3, expectedGlobalModerationRevision: 7, intent,
});
function options(model: ReturnType<typeof fixture>, idempotencyKey = 'fixture-key-0001') {
  const current = model.port.getSnapshot();
  return { expectedAuthorId: current.author!.id, expectedEpoch: current.epoch, idempotencyKey };
}
async function own(model: ReturnType<typeof fixture>): Promise<OwnPost> {
  const page = await model.port.ownPosts(options(model));
  expect(parseOwnPostPage(page)).toEqual(page);
  return page.items[0];
}
const feedQuery = { scope: { kind: 'performance' as const, performanceId: 'fixture-performance' }, q: null, cursor: null, limit: 20 };
async function publish(model: ReturnType<typeof fixture>) {
  await model.port.refresh();
  return await model.port.createPost(command(), options(model)) as PostWriteReceipt;
}

describe('D2 isolated runtime fixture boundaries', () => {
  it('keeps the dev guard, real panel, shared L2 transport, fonts and shell styles in the isolated entry', () => {
    const source = readFileSync(new URL('./__fixtures__/runtime-sync.tsx', import.meta.url), 'utf8');
    expect(source).toContain("if (!import.meta.env.DEV) throw new Error");
    expect(source).toContain('createCommunitySessionV2({ fetch: mockedFetch })');
    expect(source).toContain('<CommunityPanel');
    expect(source).toContain('sessionPort={model.port} feedClient={model.feedClient}');
    expect(source).toContain("import '../../../styles.css'");
    expect(source).toContain("import '../community.css'");
    expect(source).toContain('aria-hidden={!open} inert={!open}');
    expect(source).not.toContain('{open && <CommunityPanel');
    for (const path of ['../../App.tsx', '../../components/Terminal.tsx', './CommunityLoader.tsx']) {
      expect(readFileSync(new URL(path, import.meta.url), 'utf8')).not.toMatch(/__fixtures__|runtime-sync/);
    }
  });
  it('never falls back to network for an unknown route', async () => {
    const network = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('network forbidden'));
    const model = fixture();
    await expect(model.mockedFetch('/api/unexpected')).rejects.toThrow('Unexpected isolated fixture path');
    await publish(model);
    expect(network).not.toHaveBeenCalled();
  });
  it('exposes an independent HTML entry with responsive viewport and no app bootstrap', () => {
    const html = readFileSync(new URL('./__fixtures__/runtime-sync.html', import.meta.url), 'utf8');
    expect(html).toContain('width=device-width');
    expect(html).toContain('src="./runtime-sync.tsx"');
    expect(html).not.toContain('main.tsx');
  });
});

describe('D2 fixture trusted own/public state transitions', () => {
  it('pre-submit remains pending until explicit approval; approval preserves content revision', async () => {
    const model = fixture();
    const receipt = await publish(model);
    expect(parsePostWriteReceipt(receipt)).toEqual(receipt);
    expect((await own(model)).status).toBe('pending_review');
    expect((await model.feed(feedQuery)).items.map(post => post.id)).not.toContain(receipt.postId);
    model.moderate('approve');
    const approved = await own(model);
    expect(approved).toMatchObject({ status: 'published', reviewState: 'approved', revision: 1, stateRevision: 2, publicationBasis: 'human_approved' });
    expect((await model.feed(feedQuery)).items[0].id).toBe(receipt.postId);
  });
  it('post-submit becomes public pending, rejection removes it and feedback survives the own decoder', async () => {
    const model = fixture(); model.setMode('post_moderation');
    const receipt = await publish(model);
    expect(receipt).toMatchObject({ status: 'published', reviewState: 'pending_review', publicationBasis: 'post_moderation_policy' });
    expect((await model.feed(feedQuery)).items[0].id).toBe(receipt.postId);
    model.setFeedback('请补全现场来源'); model.moderate('reject');
    const rejected = await own(model);
    expect(rejected).toMatchObject({ status: 'rejected', authorFeedback: '请补全现场来源', revision: 1, stateRevision: 2, publicRevision: null });
    expect(parseOwnPost(rejected)).toEqual(rejected);
    expect((await model.feed(feedQuery)).items.map(post => post.id)).not.toContain(receipt.postId);
  });
  it('rejected content can be revised and submitted with the refreshed two-revision CAS', async () => {
    const model = fixture(); await publish(model); model.moderate('reject');
    const post = await own(model);
    const { performanceId: _p, ...input } = command();
    const receipt = await model.port.updatePost(post.id, { ...input, body: '修订后的正文', expectedRevision: post.revision,
      expectedStateRevision: post.stateRevision }, options(model, 'fixture-key-0002'));
    expect(receipt).toMatchObject({ status: 'pending_review', revision: 2, stateRevision: 3 });
    expect(await own(model)).toMatchObject({ body: '修订后的正文', authorFeedback: null, reviewedAt: null });
  });
  it('hide keeps original publication time and content revision while removing the public pointer', async () => {
    const model = fixture(); model.setMode('post_moderation');
    const receipt = await publish(model); model.moderate('approve');
    const approved = await own(model); model.moderate('hide');
    expect(await own(model)).toMatchObject({ status: 'hidden', revision: 1, stateRevision: 3, publishedAt: approved.publishedAt,
      reviewState: 'approved', publicRevision: null, publicationBasis: null });
    expect((await model.feed(feedQuery)).items.map(post => post.id)).not.toContain(receipt.postId);
  });
  it('saved drafts are valid own rows with editable text and no submission metadata', async () => {
    const model = fixture(); await model.port.refresh();
    const receipt = await model.port.createPost(command('save_draft'), options(model));
    expect(receipt).toMatchObject({ status: 'draft', reviewState: 'not_submitted' });
    expect(await own(model)).toMatchObject({ status: 'draft', submittedAt: null, reviewedAt: null, authorFeedback: null });
  });
});

describe('D2 fixture write and read fault controls', () => {
  it('commits before returning 503, then replays the exact original key and command without duplication', async () => {
    const model = fixture(); await model.port.refresh(); model.failNext('503');
    const input = command(); const writeOptions = options(model);
    await expect(model.port.createPost(input, writeOptions)).rejects.toMatchObject({ code: 'service_unavailable' });
    expect(model.inspect().posts).toHaveLength(1);
    const receipt = await model.port.createPost(input, writeOptions);
    expect(receipt).toMatchObject({ replayed: true, revision: 1 });
    const writes = model.inspect().writes;
    expect(writes).toHaveLength(2); expect(writes[0]).toEqual(writes[1]);
    expect(model.inspect().posts).toHaveLength(1);
  });
  it('rejects a final online check after business success and permits original-key confirmation', async () => {
    const model = fixture(); await model.port.refresh(); model.failNext('final-check-503');
    const input = command(); const writeOptions = options(model);
    await expect(model.port.createPost(input, writeOptions)).rejects.toMatchObject({ code: 'service_unavailable' });
    expect(model.inspect().trace.some(entry => entry.event === 'write-committed')).toBe(true);
    await expect(model.port.createPost(input, writeOptions)).resolves.toMatchObject({ replayed: true });
    expect(model.inspect().posts).toHaveLength(1);
  });
  it('an own-read failure after success leaves the delivered receipt and the same epoch intact', async () => {
    const model = fixture(); const receipt = await publish(model);
    const before = model.port.getSnapshot(); model.failOwn();
    await expect(model.port.ownPosts(options(model))).rejects.toMatchObject({ code: 'service_unavailable' });
    expect(receipt).toMatchObject({ revision: 1, status: 'pending_review' });
    expect(model.port.getSnapshot()).toMatchObject({ status: 'ready', epoch: before.epoch });
    expect((await own(model)).id).toBe(receipt.postId);
  });
  it('a feed-read failure is one-shot and independent of a successful write', async () => {
    const model = fixture(); model.setMode('post_moderation'); const receipt = await publish(model);
    model.failFeed(); await expect(model.feedClient.feed({ query: feedQuery })).rejects.toMatchObject({ code: 'service_unavailable' });
    expect((await model.feedClient.feed({ query: feedQuery })).items[0].id).toBe(receipt.postId);
  });
  it('409 advances remote draft revisions while retaining the submitted local command and cover', async () => {
    const model = fixture(); await model.port.refresh();
    await model.port.createPost(command('save_draft'), options(model));
    const post = await own(model); const { performanceId: _p, ...input } = command();
    const update = { ...input, body: '尚未保存的本地正文', expectedRevision: post.revision, expectedStateRevision: post.stateRevision };
    model.failNext('409');
    await expect(model.port.updatePost(post.id, update, options(model, 'fixture-key-0002'))).rejects.toMatchObject({ code: 'conflict' });
    expect(model.inspect().writes.at(-1)?.command).toEqual(update);
    expect(await own(model)).toMatchObject({ revision: 2, stateRevision: 2, body: post.body, cover: post.cover });
  });
  it('holds a business response for lifecycle QA and releases exactly one write', async () => {
    const model = fixture(); await model.port.refresh(); model.defer();
    const pending = model.port.createPost(command(), options(model));
    await vi.waitFor(() => expect(model.inspect().held).toBe(true));
    expect(model.inspect().posts).toHaveLength(0);
    await model.feed({ ...feedQuery, scope: { kind: 'city', cityId: 'fixture-city' } });
    expect(model.inspect().held).toBe(true);
    model.release(); await expect(pending).resolves.toMatchObject({ status: 'pending_review' });
    expect(model.inspect().writes).toHaveLength(1);
  });
  it('trusted identity switch aborts the old operation and keeps the new own view isolated from late commit', async () => {
    const model = fixture(); await model.port.refresh(); model.defer();
    const pending = model.port.createPost(command(), options(model)).catch(error => error);
    await vi.waitFor(() => expect(model.inspect().held).toBe(true));
    const epoch = model.port.getSnapshot().epoch;
    await model.changeIdentity('switch');
    expect(await pending).toMatchObject({ code: 'identity_changed' });
    model.release(); await vi.waitFor(() => expect(model.inspect().held).toBe(false));
    expect(model.port.getSnapshot().author?.id).toBe('fixture-second-author');
    expect(model.port.getSnapshot().epoch).toBeGreaterThan(epoch);
    expect((await model.port.ownPosts(options(model))).items).toHaveLength(0);
  });
  it('a scenario reset releases an old held mock without contaminating the fresh scenario', async () => {
    const model = fixture(); await model.port.refresh(); model.defer();
    const pending = model.port.createPost(command(), options(model)).catch(error => error);
    await vi.waitFor(() => expect(model.inspect().held).toBe(true));
    await model.reset('post_moderation');
    expect(await pending).toMatchObject({ code: 'identity_changed' });
    await vi.waitFor(() => expect(model.inspect().held).toBe(false));
    expect(model.inspect().posts).toHaveLength(0);
    expect(model.inspect().writes).toHaveLength(0);
  });
});

describe('D2 fixture public query snapshots', () => {
  it('produces sorted decoder-valid pages, applies scope/search and paginates the original snapshot', async () => {
    const model = fixture();
    const first = await model.feed({ ...feedQuery, scope: { kind: 'all' } });
    expect(first.items).toHaveLength(20); expect(first.nextCursor).not.toBeNull();
    model.setMode('post_moderation'); const receipt = await publish(model);
    const tail = await model.feed({ ...feedQuery, scope: { kind: 'all' }, cursor: first.nextCursor });
    expect(tail.items).toHaveLength(7); expect(tail.snapshotAt).toBe(first.snapshotAt);
    expect(tail.items.map(post => post.id)).not.toContain(receipt.postId);
    expect((await model.feed(feedQuery)).items[0].id).toBe(receipt.postId);
    const city = await model.feed({ ...feedQuery, scope: { kind: 'city', cityId: 'fixture-other-city' } });
    expect(city.items).toHaveLength(7); expect(city.items.every(post => post.cityId === 'fixture-other-city')).toBe(true);
    const search = await model.feed({ ...feedQuery, q: '人工公开样本 2。' });
    expect(search.items).toHaveLength(1); expect(search.items[0].body).toContain('人工公开样本 2。');
  });
  it('respects cancellation on the injected client before any feed work starts', async () => {
    const model = fixture(); const controller = new AbortController(); controller.abort();
    await expect(model.feedClient.feed({ query: feedQuery, signal: controller.signal })).rejects.toThrow();
    expect(model.inspect().trace).toHaveLength(0);
  });
});

describe('D2 writer and reader through the frozen L2 port', () => {
  it('keeps final-check failure unknown and replays the frozen command with the same key', async () => {
    const model = fixture(); await model.port.refresh(); model.failNext('final-check-503');
    const keys = vi.fn(() => 'd2-final-check-key');
    const writer = createPostWriterV2(model.port, options(model), null, keys);
    try {
      const input = command();
      await expect(writer.write(input)).rejects.toMatchObject({ code: 'service_unavailable' });
      expect(writer.getSnapshot()).toMatchObject({ unconfirmed: true, busy: false, receipt: null });
      input.body = 'later local mutation'; input.expectedPolicyRevision = 99;
      await expect(writer.retry()).resolves.toMatchObject({ replayed: true });
      expect(writer.getSnapshot()).toMatchObject({ unconfirmed: false, receipt: { status: 'pending_review' } });
      const writes = model.inspect().writes;
      expect(writes).toHaveLength(2); expect(writes[0]).toEqual(writes[1]);
      expect(writes[1].command).toMatchObject({ body: '隔离真实端口测试正文', expectedPolicyRevision: 3, expectedGlobalModerationRevision: 7 });
      expect(keys).toHaveBeenCalledTimes(1); expect(model.inspect().posts).toHaveLength(1);
    } finally { writer.dispose(); }
  });
  it('preserves a delivered receipt across own read failure, then reads reviewed state independently', async () => {
    const model = fixture(); await model.port.refresh();
    const writer = createPostWriterV2(model.port, options(model));
    const reader = createOwnPostsReader(model.port, options(model));
    try {
      const receipt = await writer.write(command()); model.failOwn(); await reader.load();
      expect(reader.getSnapshot().error).toMatchObject({ code: 'service_unavailable' });
      expect(writer.getSnapshot()).toMatchObject({ unconfirmed: false, receipt });
      model.moderate('approve'); await reader.load();
      expect(reader.getSnapshot().page?.items[0]).toMatchObject({ status: 'published', revision: 1, stateRevision: 2 });
      expect(writer.getSnapshot().receipt).toEqual(receipt);
    } finally { reader.dispose(); writer.dispose(); }
  });
  it('clears the pending writer on trusted epoch change and rejects late delivery', async () => {
    const model = fixture(); await model.port.refresh(); model.defer();
    const writer = createPostWriterV2(model.port, options(model));
    try {
      const pending = writer.write(command());
      await vi.waitFor(() => expect(model.inspect().held).toBe(true));
      await model.changeIdentity('same-user');
      expect(await pending).toBeNull();
      model.release(); await vi.waitFor(() => expect(model.inspect().held).toBe(false));
      expect(writer.getSnapshot()).toMatchObject({ postId: null, unconfirmed: false, readOnly: true, receipt: null });
    } finally { writer.dispose(); }
  });
});

describe('D2-R1 selected compose navigation handlers', () => {
  async function pendingProbe(mode: 'busy' | 'unknown', probeOptions?: { initialView?: 'compose' | 'mine'; surface?: 'drawer' | 'standalone' }) {
    const model = fixture(); await model.port.refresh();
    const probe = accountProbe(model.port, probeOptions ?? { initialView: 'mine', surface: 'standalone' });
    if ((probeOptions?.initialView ?? 'mine') === 'mine' && (probeOptions?.surface ?? 'standalone') === 'standalone') {
      probe.click('写这场公演');
    }
    const composer = probe.composer()!;
    const writer = createPostWriterV2(model.port, options(model), null, () => 'd2-r1-original-key');
    const unsubscribe = writer.subscribe(() => {
      const state = writer.getSnapshot();
      (composer.props.onPendingChange as (value: boolean) => void)(state.busy || state.unconfirmed);
    });
    if (mode === 'busy') model.defer(); else model.failNext('503');
    const saving = writer.write(command()).catch(error => error);
    if (mode === 'busy') await vi.waitFor(() => expect(model.inspect().held).toBe(true));
    else await expect(saving).resolves.toMatchObject({ code: 'service_unavailable' });
    return { model, probe, composer, writer, saving, dispose: () => { unsubscribe(); writer.dispose(); model.release(); } };
  }
  it.each(['busy', 'unknown'] as const)('selected new compose is a disabled no-op while %s', async mode => {
    const { model, probe, composer, writer, saving, dispose } = await pendingProbe(mode);
    try {
      const before = [...probe.pendingEvents]; const state = writer.getSnapshot();
      const button = findElement(probe.render(), element => element.type === 'button' && element.props.children === '写这场公演')!;
      expect(button.props.disabled).toBe(true);
      probe.click('写这场公演'); // Exercise the guard even when bypassing the native disabled button.
      expect(findElement(probe.render(), element => element.props.role === 'alertdialog')).toBeUndefined();
      expect(probe.pendingEvents).toEqual(before); expect(probe.pendingEvents.at(-1)).toBe(true);
      expect(probe.composer()).toMatchObject({ type: composer.type, key: composer.key, props: { initialDraft: undefined } });
      expect(writer.getSnapshot()).toBe(state); expect(probe.refresh).not.toHaveBeenCalled();
      if (mode === 'unknown') await writer.retry(); else { model.release(); await saving; }
      expect(model.inspect().writes.every(write => write.key === 'd2-r1-original-key')).toBe(true);
      expect(model.inspect().writes.every(write => JSON.stringify(write.command) === JSON.stringify(command()))).toBe(true);
    } finally { dispose(); }
  });
  it.each(['busy', 'unknown'] as const)('real leave cancels intact and confirms a different projection while %s', async mode => {
    for (const target of ['我的笔记', '返回我的笔记', '返回公开笔记']) {
      const { probe, composer, writer, dispose } = await pendingProbe(mode);
      try {
        const before = [...probe.pendingEvents]; const state = writer.getSnapshot();
        probe.click(target);
        expect(findElement(probe.render(), element => element.props.role === 'alertdialog')).toBeDefined();
        probe.click('继续确认原操作');
        expect(findElement(probe.render(), element => element.props.role === 'alertdialog')).toBeUndefined();
        expect(probe.pendingEvents).toEqual(before); expect(writer.getSnapshot()).toBe(state);
        expect(probe.composer()?.key).toBe(composer.key);
        probe.click(target); probe.click('丢弃本地编辑并离开');
        expect(probe.pendingEvents.at(-1)).toBe(false);
        expect(probe.composer()).toBeUndefined();
      } finally { dispose(); }
    }
  });
  it.each(['drawer', 'standalone'] as const)('direct compose (%s) renders without 我的笔记 workspace nav and closes directly to feed', async surface => {
    const { probe, composer, dispose } = await pendingProbe('busy', { initialView: 'compose', surface });
    try {
      expect(findElement(probe.render(), element => element.type === 'nav' && element.props['aria-label'] === '本人笔记视图')).toBeUndefined();
      expect(findElement(probe.render(), element => element.type === 'button' && element.props.children === '我的笔记')).toBeUndefined();
      expect(findElement(probe.render(), element => element.type === 'button' && element.props.children === '写这场公演')).toBeUndefined();
      expect(composer?.props.closeLabel).toBe('返回公开笔记');
      probe.click('返回我的笔记');
      expect(findElement(probe.render(), element => element.props.role === 'alertdialog')).toBeDefined();
      probe.click('丢弃本地编辑并离开');
      expect(probe.isClosed()).toBe(true);
    } finally { dispose(); }
  });
});
