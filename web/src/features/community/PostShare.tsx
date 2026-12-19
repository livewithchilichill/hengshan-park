import { useEffect, useRef, useState } from 'react'
import { Check, Copy, Share2 } from 'lucide-react'
import { communityShareUrl } from '../../lib/community-route'
import { useCommunityFeedback } from './NoteFeedback'
import './post-share.css'

type ShareState =
  | { kind: 'idle' }
  | { kind: 'working' }
  | { kind: 'copied' }
  | { kind: 'manual'; message: string }

export async function copyText(text: string): Promise<boolean> {
  const clipboard = globalThis.navigator?.clipboard
  if (clipboard?.writeText) {
    try {
      await clipboard.writeText(text)
      return true
    } catch {
      // A visible, selectable fallback is rendered by the caller.
    }
  }
  if (typeof document === 'undefined' || typeof document.createElement !== 'function') return false
  const field = document.createElement('textarea')
  field.value = text
  field.setAttribute('readonly', '')
  field.style.position = 'fixed'
  field.style.opacity = '0'
  field.style.pointerEvents = 'none'
  document.body.appendChild(field)
  if (typeof field.select === 'function') field.select()
  try {
    return typeof document.execCommand === 'function' && document.execCommand('copy')
  } finally {
    if (typeof field.remove === 'function') field.remove()
    else field.parentNode?.removeChild(field)
  }
}

function isAbortError(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'name' in error && error.name === 'AbortError'
}

export function PostShare({ postId }: { postId: string }) {
  const url = communityShareUrl(postId)
  const feedback = useCommunityFeedback()
  const [state, setState] = useState<ShareState>({ kind: 'idle' })
  const manualRef = useRef<HTMLInputElement>(null)
  const canSystemShare = typeof globalThis.navigator?.share === 'function'

  useEffect(() => {
    if (state.kind !== 'manual') return
    const frame = window.requestAnimationFrame(() => {
      manualRef.current?.focus({ preventScroll: true })
      if (typeof manualRef.current?.select === 'function') manualRef.current.select()
    })
    return () => window.cancelAnimationFrame(frame)
  }, [state.kind])

  async function copy() {
    setState({ kind: 'working' })
    let copied = false
    try {
      copied = await copyText(url)
    } catch {
      copied = false
    }
    if (copied) {
      setState({ kind: 'copied' })
      feedback.show({
        message: `已复制分享链接：${url}`,
        actionLabel: '再复制一次',
        action: copy,
      })
    } else {
      feedback.dismiss()
      setState({ kind: 'manual', message: '浏览器未允许自动复制，请手动选择下面的规范地址。' })
    }
  }

  async function systemShare() {
    if (!canSystemShare) {
      await copy()
      return
    }
    setState({ kind: 'working' })
    try {
      await globalThis.navigator.share({ title: 'Live with ChiliChill 现地笔记', url })
      setState({ kind: 'idle' })
    } catch (error) {
      if (isAbortError(error)) {
        setState({ kind: 'idle' })
        return
      }
      await copy()
    }
  }

  return <section className="community-share" aria-label="分享这篇笔记">
    <button type="button" disabled={state.kind === 'working'} onClick={() => { void copy() }}>
      {state.kind === 'copied' ? <Check size={18} aria-hidden="true" /> : <Copy size={18} aria-hidden="true" />}
      {state.kind === 'copied' ? '已复制分享链接' : '复制分享链接'}
    </button>
    {canSystemShare && <button type="button" disabled={state.kind === 'working'} onClick={() => { void systemShare() }}>
      <Share2 size={18} aria-hidden="true" />系统分享
    </button>}
    {state.kind === 'manual' && <div className="community-share-fallback">
      <p role="alert">{state.message}</p>
      <label>
        <span>规范分享地址</span>
        <input ref={manualRef} readOnly value={url} onFocus={event => event.currentTarget.select()} />
      </label>
      <a href={url}>打开独立站笔记</a>
    </div>}
  </section>
}
