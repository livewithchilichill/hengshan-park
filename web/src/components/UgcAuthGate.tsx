import { useState } from 'react'
import { ArrowUpRight } from 'lucide-react'
import { useAuth } from './AuthContext'
import { communitySessionV2 } from '../lib/community-session-v2'
import { passportLoginHref, passportLoginHrefForScope } from '../lib/passport-link'

export default function UgcAuthGate({
  eventId,
  inlineCommunityAction = false,
  communityHref,
}: {
  eventId: string
  inlineCommunityAction?: boolean
  communityHref?: string
}) {
  const { session, refresh } = useAuth()
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const scopedPassportLoginHref = passportLoginHrefForScope({ kind: 'performance', performanceId: eventId })
  async function verify() {
    setBusy(true)
    try {
      const snapshot = await communitySessionV2.refresh()
      if (snapshot.status === 'anonymous' || snapshot.status === 'identity_changed') {
        setMessage('登录状态已过期，请重新登录后核验。')
        void refresh()
        return
      }
      if (snapshot.status === 'forbidden') {
        setMessage(snapshot.error?.message ?? '当前账号已暂停笔记操作。')
        return
      }
      if (!snapshot.isAuthenticated || snapshot.status !== 'ready') {
        setMessage(snapshot.error?.message ?? '笔记服务暂未就绪，请稍后重试。')
        return
      }
      if (!snapshot.canSubmit) {
        setMessage('当前账号无法提交新笔记。')
        return
      }
      const policy = await communitySessionV2.policy(eventId)
      const eligible = policy.eligibility === 'held_confirmed' || policy.eligibility === 'announced_confirmed'
      setMessage(eligible && policy.newPostsMode === 'open' && policy.textPostsEnabled
        ? '这场公演当前开放文字投稿。'
        : '这场公演暂未开放文字投稿。')
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '身份核验失败。')
      void refresh()
    } finally {
      setBusy(false)
    }
  }
  return <section className="event-memories" aria-label="这场公演的投稿状态">
    {session?.user ? <button type="button" className="ugc-auth-action" disabled={busy} onClick={() => { void verify() }}>{busy ? '正在检查' : '查看投稿状态'}</button>
      : <a className="ugc-auth-action" href={scopedPassportLoginHref ?? passportLoginHref ?? 'https://passport.livewith.cc/'}>登录后查看投稿状态<ArrowUpRight size={15} aria-hidden="true" /></a>}
    {!inlineCommunityAction && communityHref && <a className="ugc-auth-action" href={communityHref}>查看这场笔记<ArrowUpRight size={15} aria-hidden="true" /></a>}
    {message && <p className="ugc-auth-message" role="status">{message}</p>}
  </section>
}
