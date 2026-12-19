import type {
  CommentPageQuery,
  CommentReplyPage,
  CommentRootPage,
  PostDetail,
} from '@lwcc/contracts/comments-v2';
import type { PublicReadReadiness } from './db/repository.ts';

export interface CommentsReadRepository {
  readiness(): Promise<PublicReadReadiness>;
  detail(postId: string): Promise<PostDetail | null>;
  roots(postId: string, query: CommentPageQuery): Promise<CommentRootPage | null>;
  replies(rootId: string, query: CommentPageQuery): Promise<CommentReplyPage | null>;
}
