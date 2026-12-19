import { act } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PublicPost } from '@lwcc/contracts';
import type { MediaAssetView } from '@lwcc/contracts/media-v2';
import { flushMicrotasks, installDomShim, mount, uninstallDomShim } from './dom-shim';
import type { TestDocument } from './dom-shim';
import { PostCard } from './Feed';
import { LivePhotoCard } from './LivePhotoCard';
import { MediaGallery, galleryItemsFromAssetViews } from './MediaGallery';
import MediaLightbox from './MediaLightbox';
import MediaUploadDrawer from './MediaUploadDrawer';

const apiOriginState = vi.hoisted(() => ({ value: 'https://api.staging.livewith.cc:8443' }));

vi.mock('../../lib/api-base', async () => {
  const actual = await vi.importActual<typeof import('../../lib/api-base')>('../../lib/api-base');
  return {
    ...actual,
    apiBase: {
      ...actual.apiBase,
      get origin() { return apiOriginState.value; },
      get credentials() { return apiOriginState.value ? 'include' as const : 'same-origin' as const; },
    },
    resolveMediaSource: (url: string, origin = apiOriginState.value) => actual.resolveMediaSource(url, origin),
  };
});

const NOW = '2026-11-27T10:00:00.000Z';
const PRIVATE_ORIGIN = 'https://api.staging.livewith.cc:8443';
const PUBLIC_ORIGIN = 'https://media.livewith.cc';

let doc: TestDocument;

beforeAll(() => {
  doc = installDomShim();
});

beforeEach(() => {
  apiOriginState.value = PRIVATE_ORIGIN;
});

afterEach(() => {
  doc.body.childNodes.length = 0;
  doc.activeElement = doc.body;
});

afterAll(() => {
  uninstallDomShim();
});

function privateTrack(assetId: string): NonNullable<MediaAssetView['livePhoto']> {
  return {
    motionState: 'verified_private',
    mimeType: 'video/mp4',
    byteLength: 1024,
    width: 1280,
    height: 720,
    durationMs: 2400,
    codec: 'avc1',
    metadataStripped: true,
    previewUrl: `/api/community/media/assets/${assetId}/motion-preview`,
    playbackUrl: `/api/community/media/assets/${assetId}/motion-preview`,
  };
}

function makeAsset(id: string, overrides: Partial<MediaAssetView> = {}): MediaAssetView {
  return {
    assetId: id,
    ownerId: 'author-1',
    kind: 'image',
    state: 'verified_private',
    mimeType: 'image/webp',
    bytes: 2048,
    width: 1600,
    height: 900,
    sha256Hex: 'a'.repeat(64),
    exifStripped: true,
    dominantColor: '#334455',
    alt: `媒体 ${id}`,
    deliveryEpoch: 1,
    previewUrl: `/api/community/media/assets/${id}/preview`,
    variants: [
      { name: 'thumb', url: `/api/community/media/assets/${id}/preview?variant=thumb`, width: 320, height: 180, bytes: 512 },
      { name: 'card', url: `/api/community/media/assets/${id}/preview?variant=card`, width: 800, height: 450, bytes: 1024 },
      { name: 'lightbox', url: `/api/community/media/assets/${id}/preview?variant=lightbox`, width: 1600, height: 900, bytes: 2048 },
    ],
    createdAt: NOW,
    updatedAt: NOW,
    frozenAt: null,
    ...overrides,
  };
}

function publicAsset(id: string): MediaAssetView {
  return makeAsset(id, {
    state: 'frozen_public',
    previewUrl: `${PUBLIC_ORIGIN}/api/community/media/assets/${id}/card?v=1`,
    variants: [
      { name: 'thumb', url: `${PUBLIC_ORIGIN}/api/community/media/assets/${id}/thumb?v=1`, width: 320, height: 180, bytes: 512 },
      { name: 'card', url: `${PUBLIC_ORIGIN}/api/community/media/assets/${id}/card?v=1`, width: 800, height: 450, bytes: 1024 },
      { name: 'lightbox', url: `${PUBLIC_ORIGIN}/api/community/media/assets/${id}/lightbox?v=1`, width: 1600, height: 900, bytes: 2048 },
    ],
  });
}

function imageTagForSrc(html: string, src: string): string {
  return html.match(/<img\b[^>]*>/g)?.find(tag => tag.includes(`src="${src}"`)) ?? '';
}

describe('cross-origin private media delivery', () => {
  it('renders private MediaAssetView gallery paths against the explicit-port API origin', () => {
    const direct = makeAsset('ma_private');
    const variant = makeAsset('ma_variant', { previewUrl: null });
    const publicImage = publicAsset('ma_public');
    const arbitrary = makeAsset('ma_external', { previewUrl: 'https://images.example.test/private.webp' });
    const html = renderToStaticMarkup(
      <MediaGallery items={galleryItemsFromAssetViews([direct, variant, publicImage, arbitrary])} />,
    );

    const directTag = imageTagForSrc(html, `${PRIVATE_ORIGIN}/api/community/media/assets/ma_private/preview`);
    const variantTag = imageTagForSrc(html, `${PRIVATE_ORIGIN}/api/community/media/assets/ma_variant/preview?variant=card`);
    const publicTag = imageTagForSrc(html, `${PUBLIC_ORIGIN}/api/community/media/assets/ma_public/card?v=1`);
    const arbitraryTag = imageTagForSrc(html, 'https://images.example.test/private.webp');

    expect(directTag).toContain('crossorigin="use-credentials"');
    expect(variantTag).toContain('crossorigin="use-credentials"');
    expect(publicTag).not.toBe('');
    expect(publicTag).not.toContain('crossorigin=');
    expect(arbitraryTag).not.toBe('');
    expect(arbitraryTag).not.toContain('crossorigin=');
  });

  it('resolves the frozen private lightbox URL from the same DTO producer shape', () => {
    const [item] = galleryItemsFromAssetViews([makeAsset('ma_lightbox', { previewUrl: null })]);
    const html = renderToStaticMarkup(
      <MediaLightbox
        items={[{
          id: item.id,
          url: item.lightboxUrl,
          fallbackUrl: item.previewUrl,
          alt: item.alt,
          width: item.width,
          height: item.height,
        }]}
        initialIndex={0}
        onClose={() => {}}
      />,
    );
    const tag = imageTagForSrc(
      html,
      `${PRIVATE_ORIGIN}/api/community/media/assets/ma_lightbox/preview?variant=card`,
    );

    expect(tag).toContain('crossorigin="use-credentials"');
  });

  it('hydrates the upload drawer from a non-public Live Photo MediaAssetView', async () => {
    const asset = makeAsset('ma_upload', {
      alt: '上传私览',
      previewUrl: '/api/community/media/assets/ma_upload/preview?variant=card',
      livePhoto: privateTrack('ma_upload'),
    });
    const { container, unmount } = await mount(
      <MediaUploadDrawer
        mediaPort={null}
        motionPort={null}
        operationContext={{ expectedAuthorId: 'author-1', expectedEpoch: 1 }}
        initialAssets={[asset]}
        disabled={false}
        onAttachmentsChange={() => {}}
      />,
      doc,
    );
    await flushMicrotasks(() => container.querySelector('img[alt="上传私览"]') !== null);

    const image = container.querySelector('img[alt="上传私览"]');
    expect(image?.getAttribute('src')).toBe(
      `${PRIVATE_ORIGIN}/api/community/media/assets/ma_upload/preview?variant=card`,
    );
    expect(image?.getAttribute('crossorigin')).toBe('use-credentials');
    expect(container.querySelector('.community-media-upload-item')?.getAttribute('data-attachment-kind')).toBe('motion');
    await unmount();
  });

  it('resolves private Live Photo poster and motion-preview paths before rendering', async () => {
    const attachment = {
      id: 'ma_live',
      kind: 'motion' as const,
      posterUrl: '/api/community/media/assets/ma_live/preview?variant=card',
      playbackUrl: '/api/community/media/assets/ma_live/motion-preview',
      width: 1280,
      height: 720,
      durationMs: 2400,
    };
    const { container, unmount } = await mount(<LivePhotoCard attachment={attachment} />, doc);
    const poster = container.querySelector('img');
    expect(poster?.getAttribute('src')).toBe(
      `${PRIVATE_ORIGIN}/api/community/media/assets/ma_live/preview?variant=card`,
    );
    expect(poster?.getAttribute('crossorigin')).toBe('use-credentials');

    const badge = container.querySelector('[data-testid="live-photo-badge"]')!;
    await act(async () => { badge.click(); });
    const video = container.querySelector('[data-testid="live-photo-video"]');
    expect(video?.getAttribute('src')).toBe(
      `${PRIVATE_ORIGIN}/api/community/media/assets/ma_live/motion-preview`,
    );
    expect(video?.getAttribute('poster')).toBe(
      `${PRIVATE_ORIGIN}/api/community/media/assets/ma_live/preview?variant=card`,
    );
    expect(video?.getAttribute('crossorigin')).toBe('use-credentials');
    await unmount();
  });

  it('keeps the historical unset same-origin private path relative', () => {
    apiOriginState.value = '';
    const [item] = galleryItemsFromAssetViews([makeAsset('ma_local')]);
    const html = renderToStaticMarkup(<MediaGallery items={[item]} />);
    const tag = imageTagForSrc(html, '/api/community/media/assets/ma_local/preview');

    expect(tag).not.toBe('');
    expect(tag).not.toContain('crossorigin=');
  });

  it('leaves public feed media-host DTO URLs unchanged and cookie-less', () => {
    const post: PublicPost = {
      id: 'post-public',
      performanceId: 'perf-1',
      cityId: 'shanghai',
      author: { id: 'author-1', displayName: '乐迷甲' },
      body: '公开媒体',
      cover: null,
      attachments: [
        {
          id: 'ma_image',
          kind: 'image',
          previewUrl: `${PUBLIC_ORIGIN}/api/community/media/assets/ma_image/card?v=1`,
          width: 800,
          height: 600,
          alt: '公开图片',
        },
        {
          id: 'ma_motion',
          kind: 'motion',
          posterUrl: `${PUBLIC_ORIGIN}/api/community/media/assets/ma_motion/card?v=1`,
          playbackUrl: `${PUBLIC_ORIGIN}/api/community/media/assets/ma_motion/motion?v=1`,
          width: 1280,
          height: 720,
          durationMs: 2400,
        },
      ],
      publishedAt: NOW,
      revision: 1,
      commentCount: 0,
    };
    const html = renderToStaticMarkup(<PostCard post={post} />);
    const imageTag = imageTagForSrc(html, `${PUBLIC_ORIGIN}/api/community/media/assets/ma_image/card?v=1`);
    const posterTag = imageTagForSrc(html, `${PUBLIC_ORIGIN}/api/community/media/assets/ma_motion/card?v=1`);

    expect(imageTag).not.toBe('');
    expect(imageTag).not.toContain('crossorigin=');
    expect(posterTag).not.toBe('');
    expect(posterTag).not.toContain('crossorigin=');
  });
});
