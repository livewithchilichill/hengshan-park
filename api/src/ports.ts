export * from '@lwcc/edge-core/core-ports';
export * from './media-ports.ts';
import type {
  AuthorizationSnapshot, CoreDependencies, OwnPostQuery, StepUpRepository,
} from '@lwcc/edge-core/core-ports';
import type {
  AdminList, CreatePostCommand, FeedPage, FeedQuery, ModerationItem,
  ModerationQuery, OwnPostPage, PerformancePolicy, PostWriteReceipt, UpdatePostCommand,
} from '@lwcc/contracts';
import type { BatchModerationCommand } from '@lwcc/contracts/v2';
import type { ModerationOperationLookup, ModerationOperationStatus } from '@lwcc/contracts/moderation-operation-v2';
import type { ServiceNotReadyReason } from '@lwcc/edge-core/errors';
import type { PublicReadReadiness } from '@lwcc/edge-core/readiness';
import type {
  AttachmentRecord, ImageSanitizerPort, LivePhotoSanitizerPort, MediaStoragePort, ReviewTarget,
} from './media-ports.ts';
import type { CommunityV2Repository } from './db/community-v2.ts';
import type { ModerationRepository } from './db/moderation.ts';
import type { PostEditsRepository } from './db/post-edits.ts';
import type { BatchParent } from './db/moderation-batch-foundation.ts';
import type { CommentsReadRepository } from './comments-read.ts';
import type { CommentsWriteRepository } from './comments-write.ts';
import type { ReportsWriteRepository } from './db/reports-write.ts';
import type { ReportsAdminRepository } from './db/reports-admin.ts';
import type { CommentModerationRepository } from './db/comments-moderation.ts';
import type { AppealsAdminRepository, AppealsWriteRepository } from './db/appeals.ts';

export type { FeedQuery };

export interface SiteStepUpTargetRepository {
  postTarget?(id: string): Promise<{ id: string; authorId: string; performanceId: string } | null>;
  performanceExists?(id: string): Promise<boolean>;
  reportTarget?(id: string): Promise<{ reportId: string; performanceId: string } | null>;
  appealTarget?(id: string): Promise<{
    appealId: string;
    performanceId: string;
    authorId: string;
    appellantId: string;
    decisionKind: 'rejected' | 'hidden';
  } | null>;
  mediaTaskTarget?(id: string): Promise<{ taskId: string; assetId: string } | null>;
  mediaTaskExists?(id: string): Promise<boolean>;
}

export type SiteStepUpRepository = StepUpRepository & SiteStepUpTargetRepository;

export interface Repository {
  v2?: CommunityV2Repository;
  moderation?: ModerationRepository;
  postEdits?: PostEditsRepository;
  comments?: CommentsReadRepository;
  commentWrites?: CommentsWriteRepository;
  reports?: ReportsWriteRepository;
  reportsAdmin?: ReportsAdminRepository;
  commentsModeration?: CommentModerationRepository;
  appeals?: AppealsWriteRepository;
  appealsAdmin?: AppealsAdminRepository;
  getPolicy(performanceId: string): Promise<PerformancePolicy | null>;
  getAuthorization(userId: string, sessionPublicId: string): Promise<AuthorizationSnapshot | null>;
  getAttachments(ids: readonly string[]): Promise<readonly AttachmentRecord[]>;
  createPost(author: { id: string; displayName: string }, command: CreatePostCommand, idempotencyKey: string): Promise<PostWriteReceipt>;
  updateDraft(author: { id: string; displayName: string }, postId: string, command: UpdatePostCommand, idempotencyKey: string): Promise<PostWriteReceipt>;
  getOwnPosts(authorId: string, query: OwnPostQuery): Promise<OwnPostPage>;
  getReviewTarget(postId: string): Promise<ReviewTarget | null>;
  getFeed(query: FeedQuery): Promise<FeedPage>;
  getModeration(scope: readonly string[] | null, query: ModerationQuery): Promise<AdminList<ModerationItem>>;
}

export interface HengshanParkDependencies extends CoreDependencies {
  /** True only for the legacy single-Worker combined database. */
  combinedDatabase?: boolean;
  moderationBatchConfigurationReason?: ServiceNotReadyReason;
  moderationBatch?: {
    execute(request: Request, command: BatchModerationCommand, key: string): Promise<BatchParent>;
    read(request: Request, lookup: ModerationOperationLookup, locator: { key: string } | { operationId: string }): Promise<ModerationOperationStatus>;
  };
  apiOrigin?: string;
  repository?: Repository;
  stepUpRepository?: SiteStepUpRepository;
  publicReadReadiness?: () => Promise<PublicReadReadiness>;
  postWriteReadiness?: () => Promise<PublicReadReadiness>;
  authorizationReadiness?: () => Promise<PublicReadReadiness>;
  publicReadUnavailableReason?: ServiceNotReadyReason;
  db?: D1Database;
  fetch?: typeof fetch;
  mediaStorage?: MediaStoragePort;
  imageSanitizer?: ImageSanitizerPort;
  motionSanitizer?: LivePhotoSanitizerPort;
  mediaQueue?: { send(message: unknown): Promise<unknown> };
  mediaUploadsEnabled?: boolean;
  mediaExecutionCtx?: { waitUntil(promise: Promise<unknown>): void };
  mediaBaseUrl?: string;
  mediaFailInjector?: (task: {
    taskId: string;
    assetId: string;
    taskType: 'media.derive_variants' | 'media.stage_cleanup' | 'media.gc_reconcile';
    attempt: number;
  }) => Promise<void> | void;
}

export type AppDependencies = HengshanParkDependencies;
