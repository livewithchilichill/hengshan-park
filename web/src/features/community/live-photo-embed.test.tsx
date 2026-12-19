import { act } from 'react';
import { afterEach, beforeAll, afterAll, describe, expect, it, vi } from 'vitest';
import { installDomShim, TestEvent, flushMicrotasks, mount, uninstallDomShim } from './dom-shim';
import type { TestDocument } from './dom-shim';
import type { MotionAttachment } from './LivePhotoCard';
import { LivePhotoCard } from './LivePhotoCard';
import type { ExternalVideoAttachment } from './ExternalVideoEmbed';
import { ExternalVideoEmbed } from './ExternalVideoEmbed';
import { activeMediaPlaybackOwner, releaseAllMediaPlaybacks } from './media-playback-mutex';
import type { PublicPost } from '@lwcc/contracts';
import { PostCard } from './Feed';

vi.mock('../../lib/api-base', async () => {
  const actual = await vi.importActual<typeof import('../../lib/api-base')>('../../lib/api-base');
  const apiOrigin = 'https://api.livewith.cc';
  return {
    ...actual,
    apiBase: { ...actual.apiBase, origin: apiOrigin },
    mediaCrossOrigin: (url: string, origin = apiOrigin) => actual.mediaCrossOrigin(url, origin),
    resolveMediaSource: (url: string, origin = apiOrigin) => actual.resolveMediaSource(url, origin),
  };
});

const NOW = '2026-11-18T10:00:00.000Z';

const MOTION_ATTACHMENT: MotionAttachment = {
  id: 'm1',
  kind: 'motion',
  posterUrl: '/api/community/media/assets/m1/card?v=1',
  playbackUrl: '/api/community/media/assets/m1/motion?v=1',
  width: 1600,
  height: 900,
  durationMs: 2400,
};

const EXTERNAL_ATTACHMENT: ExternalVideoAttachment = {
  id: 'extv_yt1',
  kind: 'external_video',
  provider: 'youtube',
  videoId: 'dQw4w9WgXcQ',
  title: '安可现场',
};

const BILIBILI_ATTACHMENT: ExternalVideoAttachment = {
  id: 'extv_bv1',
  kind: 'external_video',
  provider: 'bilibili',
  videoId: 'BV1xx411c7mD',
  title: '巡演花絮',
};

let doc: TestDocument;
const savedGlobals: Record<string, unknown> = {};

function setMatchMedia(matches: boolean): void {
  const stub = (query: string) => ({
    matches,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  });
  (globalThis as Record<string, unknown>).matchMedia = stub;
  // The component reads window.matchMedia; the shim window is a plain object.
  const shimWindow = (globalThis as Record<string, unknown>).window as Record<string, unknown> | undefined;
  if (shimWindow) shimWindow.matchMedia = stub;
}

function installNetworkRecorder(): ReturnType<typeof vi.fn> {
  const recorder = vi.fn(() => {
    throw new Error('network request attempted during test');
  });
  (globalThis as Record<string, unknown>).fetch = recorder;
  return recorder;
}

beforeAll(() => {
  doc = installDomShim();
  for (const key of ['matchMedia', 'fetch', 'XMLHttpRequest'] as const) {
    savedGlobals[key] = (globalThis as Record<string, unknown>)[key];
  }
});

afterAll(() => {
  uninstallDomShim();
  for (const [key, value] of Object.entries(savedGlobals)) {
    if (value === undefined) delete (globalThis as Record<string, unknown>)[key];
    else (globalThis as Record<string, unknown>)[key] = value;
  }
});

afterEach(() => {
  releaseAllMediaPlaybacks();
  doc.body.childNodes.length = 0;
  doc.activeElement = doc.body;
});

describe('S5 LivePhotoCard play semantics (§9.1)', () => {
  it('keeps CLS=0: poster img carries intrinsic width/height inside the locked container', async () => {
    const { container, unmount } = await mount(<LivePhotoCard attachment={MOTION_ATTACHMENT} />, doc);
    const figure = container.querySelector('figure');
    expect(figure).not.toBeNull();
    expect(figure!.style.aspectRatio).toBe('1600 / 900');
    const badge = container.querySelector('[data-testid="live-photo-badge"]');
    expect(badge).not.toBeNull();
    expect(badge!.textContent).toBe('LIVE');
    expect(container.querySelector('[data-testid="live-photo-video"]')).toBeNull();
    const poster = container.querySelector('img');
    expect(poster!.getAttribute('src')).toBe('/api/community/media/assets/m1/card?v=1');
    expect(poster!.getAttribute('width')).toBe('1600');
    expect(poster!.getAttribute('height')).toBe('900');
    await unmount();
  });

  it('plays a muted inline video on explicit LIVE click and swaps the poster out', async () => {
    const { container, unmount } = await mount(<LivePhotoCard attachment={MOTION_ATTACHMENT} />, doc);
    const badge = container.querySelector('[data-testid="live-photo-badge"]')!;
    await act(async () => { badge.click(); });
    const video = container.querySelector('[data-testid="live-photo-video"]');
    expect(video).not.toBeNull();
    expect(video!.getAttribute('src')).toBe('/api/community/media/assets/m1/motion?v=1');
    expect(video!.getAttribute('poster')).toBe('/api/community/media/assets/m1/card?v=1');
    expect(video!.getAttribute('aria-label')).toBe('动态照片');
    // muted/playsInline/loop ride as React element properties on the shim node.
    expect((video as unknown as { muted?: boolean }).muted === true || video!.hasAttribute('muted')).toBe(true);
    expect((video as unknown as { playsInline?: boolean }).playsInline === true || video!.hasAttribute('playsinline')).toBe(true);
    expect((video as unknown as { loop?: boolean }).loop === true || video!.hasAttribute('loop')).toBe(true);
    // The poster leaves the DOM while the inline video occupies the same box.
    expect(container.querySelector('img')).toBeNull();
    expect(badge.getAttribute('aria-label')).toContain('停止播放');

    await act(async () => { badge.click(); });
    expect(container.querySelector('[data-testid="live-photo-video"]')).toBeNull();
    expect(container.querySelector('img')?.getAttribute('src')).toBe('/api/community/media/assets/m1/card?v=1');
    expect(badge.getAttribute('aria-pressed')).toBe('false');
    expect(activeMediaPlaybackOwner()).toBeNull();
    await unmount();
    // Unmount releases the mutex slot.
    expect(container.querySelector('[data-testid="live-photo-video"]')).toBeNull();
  });

  it('PD-S5-1 regression: LIVE click mounts a video with autoPlay/muted/loop/playsInline all true', async () => {
    const { container, unmount } = await mount(<LivePhotoCard attachment={MOTION_ATTACHMENT} />, doc);
    const badge = container.querySelector('[data-testid="live-photo-badge"]')!;
    await act(async () => { badge.click(); });
    const video = container.querySelector('[data-testid="live-photo-video"]');
    expect(video).not.toBeNull();
    // The play-intent mount must actually start playback: autoPlay rides as a
    // React element property/attribute on the shim node, same as muted/loop/playsInline.
    const media = video as unknown as { autoPlay?: boolean; muted?: boolean; loop?: boolean; playsInline?: boolean };
    expect(media.autoPlay === true || video!.hasAttribute('autoplay')).toBe(true);
    expect(media.muted === true || video!.hasAttribute('muted')).toBe(true);
    expect(media.loop === true || video!.hasAttribute('loop')).toBe(true);
    expect(media.playsInline === true || video!.hasAttribute('playsinline')).toBe(true);
    await unmount();
  });

  it('uses credentialed CORS for an absolute API-origin private Live Photo preview', async () => {
    const privateMotion: MotionAttachment = {
      ...MOTION_ATTACHMENT,
      posterUrl: 'https://api.livewith.cc/api/community/media/assets/m1/card?v=1',
      playbackUrl: 'https://api.livewith.cc/api/community/media/assets/m1/motion-preview',
    };
    const { container, unmount } = await mount(<LivePhotoCard attachment={privateMotion} />, doc);
    expect(container.querySelector('img')?.getAttribute('crossorigin')).toBe('use-credentials');
    const badge = container.querySelector('[data-testid="live-photo-badge"]')!;
    await act(async () => { badge.click(); });
    expect(container.querySelector('[data-testid="live-photo-video"]')?.getAttribute('crossorigin')).toBe('use-credentials');
    await unmount();
  });

  it('auto-plays on hover (mouseover) and stops on mouse leave without reduced motion', async () => {
    setMatchMedia(false);
    const { container, unmount } = await mount(<LivePhotoCard attachment={MOTION_ATTACHMENT} />, doc);
    const figure = container.querySelector('figure')!;
    await act(async () => {
      figure.dispatchEvent(new TestEvent('mouseover', { bubbles: true }));
    });
    expect(container.querySelector('[data-testid="live-photo-video"]')).not.toBeNull();
    await act(async () => {
      figure.dispatchEvent(new TestEvent('mouseout', { bubbles: true }));
    });
    expect(container.querySelector('[data-testid="live-photo-video"]')).toBeNull();
    expect(container.querySelector('img')).not.toBeNull();
    await unmount();
  });

  it('under prefers-reduced-motion: reduce hover never auto-plays; explicit click still plays', async () => {
    setMatchMedia(true);
    const { container, unmount } = await mount(<LivePhotoCard attachment={MOTION_ATTACHMENT} />, doc);
    const figure = container.querySelector('figure')!;
    await act(async () => {
      figure.dispatchEvent(new TestEvent('mouseover', { bubbles: true }));
    });
    expect(container.querySelector('[data-testid="live-photo-video"]')).toBeNull();
    const badge = container.querySelector('[data-testid="live-photo-badge"]')!;
    await act(async () => { badge.click(); });
    expect(container.querySelector('[data-testid="live-photo-video"]')).not.toBeNull();
    await unmount();
  });

  it('enforces the single-active-player mutex across two Live Photo cards', async () => {
    const second: MotionAttachment = {
      ...MOTION_ATTACHMENT,
      id: 'm2',
      posterUrl: '/api/community/media/assets/m2/card?v=1',
      playbackUrl: '/api/community/media/assets/m2/motion?v=1',
    };
    const { container, unmount } = await mount(
      <div>
        <LivePhotoCard attachment={MOTION_ATTACHMENT} />
        <LivePhotoCard attachment={second} />
      </div>,
      doc,
    );
    const badges = container.querySelectorAll('[data-testid="live-photo-badge"]');
    expect(badges).toHaveLength(2);
    await act(async () => { badges[0].click(); });
    const videos = () => container.querySelectorAll('[data-testid="live-photo-video"]');
    expect(videos()).toHaveLength(1);
    expect(videos()[0].getAttribute('src')).toBe('/api/community/media/assets/m1/motion?v=1');

    await act(async () => { badges[1].click(); });
    expect(videos()).toHaveLength(1);
    expect(videos()[0].getAttribute('src')).toBe('/api/community/media/assets/m2/motion?v=1');
    // The stolen card is back to its poster.
    const posters = container.querySelectorAll('img');
    expect(posters).toHaveLength(1);
    expect(posters[0].getAttribute('src')).toBe('/api/community/media/assets/m1/card?v=1');
    await unmount();
  });
});

describe('S5 ExternalVideoEmbed zero-network click-to-embed (§9.1)', () => {
  it('renders the facade with no third-party request and no iframe before the explicit click', async () => {
    const recorder = installNetworkRecorder();
    const { container, unmount } = await mount(
      <div>
        <ExternalVideoEmbed attachment={EXTERNAL_ATTACHMENT} />
        <ExternalVideoEmbed attachment={BILIBILI_ATTACHMENT} />
      </div>,
      doc,
    );
    await flushMicrotasks();
    expect(recorder).not.toHaveBeenCalled();
    expect(container.querySelectorAll('iframe')).toHaveLength(0);
    const playButtons = container.querySelectorAll('[data-testid="external-video-play-btn"]');
    expect(playButtons).toHaveLength(2);
    // No element carries a third-party src/srcset before the click; cover uses first-party API only.
    const posters = container.querySelectorAll('img.community-external-poster');
    expect(posters).toHaveLength(2);
    for (const poster of posters) {
      const src = poster.getAttribute('src') ?? '';
      expect(src).toMatch(/^(https:\/\/[^/]+)?\/api\/community\/external-video\/cover\/(youtube|bilibili)\//);
      expect(src).not.toMatch(/youtube\.com|ytimg\.com|bilibili\.com|hdslb\.com/);
    }
    for (const el of container.querySelectorAll('[src], [srcset]')) {
      const value = el.getAttribute('src') ?? el.getAttribute('srcset') ?? '';
      expect(value).not.toMatch(/youtube\.com|ytimg\.com|bilibili\.com|hdslb\.com/);
    }
    expect(container.querySelectorAll('.community-external-stage')).toHaveLength(2);
    expect(container.querySelectorAll('.community-external-notice')).toHaveLength(2);
    expect(container.textContent).toContain('安可现场');
    expect(container.textContent).toContain('播放时连接 YouTube。');
    expect(playButtons[0].getAttribute('aria-label')).toContain('站内播放');
    await unmount();
    expect(recorder).not.toHaveBeenCalled();
  });

  it('mounts the sandboxed privacy iframe only on click with the frozen embedUrl', async () => {
    const recorder = installNetworkRecorder();
    const { container, unmount } = await mount(<ExternalVideoEmbed attachment={EXTERNAL_ATTACHMENT} />, doc);
    const play = container.querySelector('[data-testid="external-video-play-btn"]')!;
    await act(async () => { play.click(); });
    const iframe = container.querySelector('[data-testid="external-video-iframe"]');
    expect(iframe).not.toBeNull();
    // §6.1 canonical embedUrl from the frozen parser.
    expect(iframe!.getAttribute('src')).toBe('https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?autoplay=1&rel=0');
    expect(iframe!.getAttribute('sandbox')).toBe('allow-scripts allow-same-origin allow-presentation');
    expect(iframe!.getAttribute('referrerpolicy')).toBe('strict-origin-when-cross-origin');
    expect(iframe!.getAttribute('title')).toBe('安可现场');
    expect(container.textContent).not.toContain('播放时连接');
    expect(container.querySelector('figcaption a')?.textContent).toContain('在 YouTube 打开');
    await unmount();
    expect(recorder).not.toHaveBeenCalled();
  });

  it('uses the player.bilibili.com embed with page=1 and danmaku=0 for Bilibili links', async () => {
    const { container, unmount } = await mount(<ExternalVideoEmbed attachment={BILIBILI_ATTACHMENT} />, doc);
    const play = container.querySelector('[data-testid="external-video-play-btn"]')!;
    await act(async () => { play.click(); });
    const iframe = container.querySelector('[data-testid="external-video-iframe"]');
    expect(iframe!.getAttribute('src'))
      .toBe('https://player.bilibili.com/player.html?bvid=BV1xx411c7mD&page=1&autoplay=1&danmaku=0');
    await unmount();
  });

  it('unmounts the active iframe when another player acquires the mutex', async () => {
    const { container, unmount } = await mount(
      <div>
        <ExternalVideoEmbed attachment={EXTERNAL_ATTACHMENT} />
        <ExternalVideoEmbed attachment={BILIBILI_ATTACHMENT} />
      </div>,
      doc,
    );
    const playButtons = container.querySelectorAll('[data-testid="external-video-play-btn"]');
    await act(async () => { playButtons[0].click(); });
    expect(container.querySelectorAll('[data-testid="external-video-iframe"]')).toHaveLength(1);
    await act(async () => { playButtons[1].click(); });
    const iframes = container.querySelectorAll('[data-testid="external-video-iframe"]');
    expect(iframes).toHaveLength(1);
    expect(iframes[0].getAttribute('src')).toContain('player.bilibili.com');
    // The stolen YouTube embed returned to its facade.
    expect(container.querySelectorAll('[data-testid="external-video-play-btn"]')).toHaveLength(1);
    await unmount();
  });

  it('releaseAllMediaPlaybacks (dock collapse) unmounts the active iframe back to the facade', async () => {
    const { container, unmount } = await mount(<ExternalVideoEmbed attachment={EXTERNAL_ATTACHMENT} />, doc);
    const play = container.querySelector('[data-testid="external-video-play-btn"]')!;
    await act(async () => { play.click(); });
    expect(container.querySelector('[data-testid="external-video-iframe"]')).not.toBeNull();
    await act(async () => {
      releaseAllMediaPlaybacks();
    });
    await flushMicrotasks();
    expect(container.querySelector('[data-testid="external-video-iframe"]')).toBeNull();
    expect(container.querySelector('[data-testid="external-video-play-btn"]')).not.toBeNull();
    await unmount();
  });
});

describe('S5 mixed attachments in Feed PostCard (§9.1 ordered attachment kinds)', () => {
  it('renders image gallery cells, the LivePhotoCard, and the ExternalVideoEmbed from one mixed attachment list', async () => {
    const post: PublicPost = {
      id: 'post-mixed',
      performanceId: 'perf-1',
      cityId: 'shanghai',
      author: { id: 'author-1', displayName: '乐迷甲' },
      body: '图片、实况与外链混排',
      cover: null,
      attachments: [
        { id: 'a1', kind: 'image', previewUrl: '/api/community/media/assets/a1/card?v=1', width: 1600, height: 900, alt: '图一' },
        {
          id: 'm1', kind: 'motion', posterUrl: '/api/community/media/assets/m1/card?v=1',
          playbackUrl: '/api/community/media/assets/m1/motion?v=1', width: 1280, height: 720, durationMs: 2400,
        },
        { id: 'extv_yt', kind: 'external_video', provider: 'youtube', videoId: 'dQw4w9WgXcQ', title: '巡演纪录' },
      ],
      publishedAt: NOW,
      revision: 1,
      commentCount: 0,
    };
    const { container, unmount } = await mount(<PostCard post={post} />, doc);
    // PostCard renders the compact gallery: one image cell, no lightbox trigger.
    expect(container.querySelectorAll('.community-media-cell')).toHaveLength(1);
    expect(container.querySelectorAll('.community-media-trigger')).toHaveLength(0);
    expect(container.querySelector('[data-testid="live-photo-badge"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="live-photo-badge"]')!.textContent).toBe('LIVE');
    expect(container.querySelector('[data-testid="external-video-play-btn"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="external-video-iframe"]')).toBeNull();
    await unmount();
  });
});
