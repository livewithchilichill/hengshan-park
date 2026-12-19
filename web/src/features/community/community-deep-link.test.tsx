import { act, createRef, useState } from 'react'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import {
  COMMENTS_SCHEMA_VERSION,
  COMMUNITY_CONTRACT_VERSION as COMMENTS_CONTRACT_VERSION,
} from '@lwcc/contracts/comments-v2'
import type { CommentRootPage, PostDetail } from '@lwcc/contracts/comments-v2'
import { COMMUNITY_CONTRACT_VERSION as FEED_CONTRACT_VERSION } from '@lwcc/contracts'
import type { FeedPage } from '@lwcc/contracts'
import type { PublicPost } from '@lwcc/contracts/v2'
import { CommunityPanel } from './CommunityPanel'
import type { CommentsClient } from './comments-client'
import { CommunityError } from './client'
import type { CommunitySessionPort, CommunitySessionSnapshot } from '../../lib/community-session-v2'
import { flushMicrotasks, installDomShim, mount, shimDocument, uninstallDomShim } from './dom-shim'

const snapshotAt = '2026-11-28T10:00:00.000Z'
const sharedPost: PublicPost = {
  id: 'shared-post',
  performanceId: 'performance-shared',
  cityId: 'chengdu',
  author: { id: 'author-shared', displayName: '远端作者' },
  body: '不在首个信息流页，也必须能直接读取。',
  cover: null,
  attachments: [],
  publishedAt: '2026-11-27T10:00:00.000Z',
  revision: 1,
  commentCount: 0,
}
const detail: PostDetail = {
  contractVersion: COMMENTS_CONTRACT_VERSION,
  schemaVersion: COMMENTS_SCHEMA_VERSION,
  snapshotAt,
  post: sharedPost,
  counts: { visibleCommentCount: 0, threadCount: 0 },
}
const roots: CommentRootPage = {
  contractVersion: COMMENTS_CONTRACT_VERSION,
  schemaVersion: COMMENTS_SCHEMA_VERSION,
  snapshotAt,
  postId: sharedPost.id,
  counts: { visibleCommentCount: 0, threadCount: 0 },
  items: [],
  nextCursor: null,
}
const emptyFeed: FeedPage = {
  contractVersion: FEED_CONTRACT_VERSION,
  snapshotAt,
  items: [],
  nextCursor: null,
}
const anonymous: CommunitySessionSnapshot = {
  status: 'anonymous',
  isAuthenticated: false,
  role: null,
  author: null,
  canSubmit: false,
  canReadOwn: false,
  canEditOwn: false,
  epoch: 0,
  error: null,
}

beforeAll(() => installDomShim())
afterAll(() => uninstallDomShim())
afterEach(() => {
  shimDocument().body.childNodes.length = 0
  shimDocument().activeElement = shimDocument().body
  vi.restoreAllMocks()
})

function panelPort(): CommunitySessionPort {
  return {
    getSnapshot: () => anonymous,
    subscribe: () => () => {},
    refresh: async () => anonymous,
    policy: async () => { throw new Error('anonymous detail must not request a write policy') },
    ownPosts: async () => { throw new Error('not used') },
    createPost: async () => { throw new Error('not used') },
    updatePost: async () => { throw new Error('not used') },
    dispose: () => {},
  }
}

describe('shared post deep links', () => {
  it('reads detail and comments by ID without requiring the post in the first feed page', async () => {
    const detailRead = vi.fn(async () => detail)
    const rootsRead = vi.fn(async () => roots)
    const feedRead = vi.fn(async () => emptyFeed)
    const commentsClient: CommentsClient = {
      detail: detailRead,
      roots: rootsRead,
      replies: async () => { throw new Error('not used') },
    }
    const onDetailClose = vi.fn()
    const mounted = await mount(<CommunityPanel active surface="standalone" scope={{ kind: 'all' }}
      onScopeChange={() => {}}
      headingRef={createRef<HTMLHeadingElement>()} sessionPort={panelPort()}
      feedClient={{ feed: feedRead }} commentsClient={commentsClient}
      requestedPostId={sharedPost.id} onDetailClose={onDetailClose} />, shimDocument())
    await flushMicrotasks(() => mounted.container.textContent.includes(sharedPost.body))

    expect(detailRead).toHaveBeenCalledWith(sharedPost.id, expect.objectContaining({ signal: expect.any(AbortSignal) }))
    expect(rootsRead).toHaveBeenCalledWith(sharedPost.id, { cursor: null, limit: 20 }, expect.objectContaining({ signal: expect.any(AbortSignal) }))
    expect(feedRead).not.toHaveBeenCalled()
    expect(mounted.container.textContent).toContain(sharedPost.body)

    const back = mounted.container.querySelectorAll('button').find(button => button.textContent.includes('返回公开笔记'))!
    await act(async () => back.click())
    await flushMicrotasks(() => feedRead.mock.calls.length === 1)
    expect(onDetailClose).toHaveBeenCalledTimes(1)
    expect(feedRead).toHaveBeenCalledTimes(1)
    await mounted.unmount()
  })

  it('returns to the feed state when the linked post is not publicly readable', async () => {
    const onDetailClose = vi.fn()
    const commentsClient: CommentsClient = {
      detail: async () => { throw new CommunityError('这篇笔记已不可公开读取。', 'not_found') },
      roots: async () => { throw new CommunityError('这篇笔记已不可公开读取。', 'not_found') },
      replies: async () => { throw new Error('not used') },
    }
    const mounted = await mount(<CommunityPanel active scope={{ kind: 'all' }} onScopeChange={() => {}}
      headingRef={createRef<HTMLHeadingElement>()} sessionPort={panelPort()}
      feedClient={{ feed: async () => emptyFeed }} commentsClient={commentsClient}
      requestedPostId="missing-post" onDetailClose={onDetailClose} />, shimDocument())
    await flushMicrotasks(() => onDetailClose.mock.calls.length === 1)
    expect(mounted.container.textContent).toContain('已不可公开读取')
    expect(onDetailClose).toHaveBeenCalledTimes(1)
    await mounted.unmount()
  })

  it('restores the feed reading position after closing a detail', async () => {
    const pageWithPost: FeedPage = { ...emptyFeed, items: [sharedPost as FeedPage['items'][number]] }
    const commentsClient: CommentsClient = {
      detail: async () => detail,
      roots: async () => roots,
      replies: async () => { throw new Error('not used') },
    }
    function Harness() {
      const [postId, setPostId] = useState<string | null>(null)
      return <CommunityPanel active surface="drawer" scope={{ kind: 'all' }} onScopeChange={() => {}}
        headingRef={createRef<HTMLHeadingElement>()} sessionPort={panelPort()}
        feedClient={{ feed: async () => pageWithPost }} commentsClient={commentsClient}
        requestedPostId={postId} onDetailOpen={setPostId} onDetailClose={() => setPostId(null)} />
    }
    const mounted = await mount(<Harness />, shimDocument())
    await flushMicrotasks(() => mounted.container.querySelector('.community-post-open') !== null)
    const viewport = mounted.container.querySelector('.community-viewport')!
    viewport.scrollTop = 340
    const open = mounted.container.querySelector('.community-post-open')!
    await act(async () => open.click())
    await flushMicrotasks(() => mounted.container.textContent.includes(sharedPost.body))
    const back = mounted.container.querySelectorAll('button').find(button => button.textContent.includes('返回公开笔记'))!
    await act(async () => back.click())
    await flushMicrotasks(() => mounted.container.querySelector('.community-post-open') !== null)
    expect(viewport.scrollTop).toBe(340)
    await mounted.unmount()
  })
})
