import type { FeedPage, ModerationItem, PublicAttachment, PublicPost } from '@lwcc/contracts';
import { COMMUNITY_CONTRACT_VERSION } from '@lwcc/contracts';
import { fail } from '@lwcc/edge-core/errors';

function attachment(value: PublicAttachment): PublicAttachment {
  switch (value.kind) {
    case 'image': return { id: value.id, kind: value.kind, previewUrl: value.previewUrl, width: value.width, height: value.height, alt: value.alt };
    case 'motion': return { id: value.id, kind: value.kind, posterUrl: value.posterUrl, playbackUrl: value.playbackUrl, width: value.width, height: value.height, durationMs: value.durationMs };
    case 'external_video': return { id: value.id, kind: value.kind, provider: value.provider, videoId: value.videoId, title: value.title };
    default: return fail('service_unavailable');
  }
}

function post(value: PublicPost): PublicPost {
  return {
    id: value.id, performanceId: value.performanceId, cityId: value.cityId,
    author: { id: value.author.id, displayName: value.author.displayName }, body: value.body,
    cover: value.cover === null ? null : {
      schemaVersion: value.cover.schemaVersion, template: value.cover.template, templateVersion: value.cover.templateVersion,
      fontVersion: value.cover.fontVersion, palette: value.cover.palette, title: value.cover.title, subtitle: value.cover.subtitle,
      align: value.cover.align, aspect: value.cover.aspect, seed: value.cover.seed,
    },
    attachments: value.attachments.map(attachment), publishedAt: value.publishedAt,
    revision: value.revision, commentCount: value.commentCount,
  };
}

export function publicFeed(value: FeedPage): FeedPage {
  if (value.contractVersion !== COMMUNITY_CONTRACT_VERSION) fail('service_unavailable');
  return { contractVersion: COMMUNITY_CONTRACT_VERSION, items: value.items.map(post), nextCursor: value.nextCursor, snapshotAt: value.snapshotAt };
}

export function moderationItem(value: ModerationItem): ModerationItem {
  return {
    id: value.id, kind: value.kind, performanceId: value.performanceId, body: value.body,
    status: value.status, revision: value.revision, submittedAt: value.submittedAt,
  };
}
