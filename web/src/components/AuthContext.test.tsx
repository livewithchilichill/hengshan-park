import { act } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { COMMUNITY_CONTRACT_VERSION } from '@lwcc/contracts/v2'
import { COMMUNITY_SESSION_ENDPOINT, type CommunitySessionResponse } from '@lwcc/contracts/community-session-v2'
import { CommunityWorkspace } from '../features/community/CommunityWorkspace'
import { installDomShim, mount, TestEvent, TestNode, uninstallDomShim } from '../features/community/dom-shim'
import { authClient, createAuthClient, type AuthSession } from '../lib/auth'
import { createCommunitySessionV2 } from '../lib/community-session-v2'
import AccountEntry from './AccountEntry'
import { AuthProvider, useAuth } from './AuthContext'

const signedIn = (id = 'author-1'): AuthSession => ({
  user: { id, displayName: id, username: id, role: 'user', status: 'active', createdAt: 1, updatedAt: 1 },
  csrfToken: 'fixture', expiresAt: Date.now() + 600_000, permissions: [], registrationEnabled: true, loginMode: 'engine',
})
const guest = (): AuthSession => ({ ...signedIn(), user: null, csrfToken: '', expiresAt: 0 })
const ready = (capabilities = { readOwnPosts: false, createPosts: false, updateOwnPosts: false }): CommunitySessionResponse => ({
  contractVersion: COMMUNITY_CONTRACT_VERSION,
  identity: { user: { id: 'author-1', displayName: 'author-1' }, role: 'user', sessionPublicId: 'public-session-1', iamRevision: 2 },
  authzRevision: 3, expiresAt: Date.now() + 600_000,
  capabilities,
})
const denied = () => Response.json({ error: { code: 'unauthenticated' } }, { status: 401 })
const unavailable = () => Response.json({ error: { code: 'service_unavailable' } }, { status: 503 })
function deferredResponse() {
  let resolve!: (response: Response) => void
  const promise = new Promise<Response>(done => { resolve = done })
  return { promise, resolve }
}

let unmount: (() => Promise<void>) | undefined
let dispose: (() => void) | undefined
afterEach(async () => {
  await unmount?.()
  dispose?.()
  vi.restoreAllMocks()
  uninstallDomShim()
})

async function setup(initialCommunity = Response.json(ready()), initialAccount = signedIn()) {
  const doc = Object.assign(installDomShim(), { visibilityState: 'visible' })
  const events = new TestNode(0, 'window', doc)
  Object.assign(window, { addEventListener: events.addEventListener.bind(events), removeEventListener: events.removeEventListener.bind(events) })
  const account = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json(initialAccount))
  vi.spyOn(authClient, 'session').mockImplementation(createAuthClient(account).session)
  const community = vi.fn<typeof fetch>().mockResolvedValueOnce(initialCommunity).mockImplementation(async () => denied())
  const port = createCommunitySessionV2({ fetch: community })
  dispose = port.dispose
  let auth!: ReturnType<typeof useAuth>
  function WorkspaceAfterLogin() {
    auth = useAuth()
    return auth.loading ? null : <CommunityWorkspace port={port} initialView="compose" onClose={() => {}} />
  }
  const root = await mount(<AuthProvider><AccountEntry siteMode="map" /><WorkspaceAfterLogin /></AuthProvider>, doc)
  unmount = root.unmount
  const focus = async () => { await act(async () => { events.dispatchEvent(new TestEvent('focus')) }) }
  const resume = async () => {
    await act(async () => {
      doc.visibilityState = 'hidden'
      doc.dispatchEvent(new TestEvent('visibilitychange'))
      doc.visibilityState = 'visible'
      doc.dispatchEvent(new TestEvent('visibilitychange'))
    })
  }
  const header = () => doc.querySelector('button.account-entry.is-signed-in')?.getAttribute('title')
  expect(account.mock.calls.map(([url]) => String(url))).toEqual(['/api/auth/session'])
  expect(community.mock.calls.map(([url]) => String(url))).toEqual([COMMUNITY_SESSION_ENDPOINT])
  expect(header()).toBe(initialAccount.user?.displayName)
  return { doc, account, community, port, focus, resume, header, auth: () => auth }
}

describe('account header and community workspace', () => {
  it('rechecks once on a new same-author 401 while visible and waits for a confirmed guest', async () => {
    const { doc, account, community, focus, header } = await setup()
    expect(doc.querySelector('.community-workspace')).not.toBeNull()
    const pending = deferredResponse()
    account.mockReturnValueOnce(pending.promise)
    await focus()
    expect(doc.querySelector('.community-composer-gate')).not.toBeNull()
    expect(header()).toBe('author-1')
    expect(account).toHaveBeenCalledTimes(2)
    await act(async () => { pending.resolve(Response.json(guest())) })
    expect(doc.querySelector('a.account-entry')).not.toBeNull()
    expect(header()).toBeUndefined()
    await focus()
    expect(community).toHaveBeenCalledTimes(3)
    expect(account).toHaveBeenCalledTimes(2)
  })

  it('switches to guest when the authoritative account session endpoint returns 401', async () => {
    const { account, community, focus, header, doc, auth } = await setup()
    account.mockResolvedValueOnce(Response.json({ error: { code: 'unauthenticated' } }, { status: 401 }))
    await focus()
    expect(account).toHaveBeenCalledTimes(2)
    expect(community).toHaveBeenCalledTimes(2)
    expect(doc.querySelector('a.account-entry')).not.toBeNull()
    expect(header()).toBeUndefined()
    expect(auth().error).toBeNull()
  })

  it.each(['signed in', 'service error', 'network error'])('keeps the header after a %s recheck without retrying on repeated 401s', async result => {
    const { account, focus, header, auth } = await setup()
    if (result === 'network error') account.mockRejectedValueOnce(new Error('offline'))
    else account.mockResolvedValueOnce(result === 'service error' ? unavailable() : Response.json(signedIn()))
    await focus()
    await focus()
    expect(account).toHaveBeenCalledTimes(2)
    expect(header()).toBe('author-1')
    expect(Boolean(auth().error)).toBe(result !== 'signed in')
  })

  it('ignores initial and repeated anonymous responses', async () => {
    const { account, focus, header } = await setup(denied())
    await focus()
    expect(account).toHaveBeenCalledTimes(1)
    expect(header()).toBe('author-1')
  })

  it('ignores loss of community access for a different author', async () => {
    const { account, focus, header } = await setup(Response.json(ready()), signedIn('author-2'))
    await focus()
    expect(account).toHaveBeenCalledTimes(1)
    expect(header()).toBe('author-2')
  })

  it.each(['service_unavailable', 'unauthenticated'])('ignores a community 503 even when the error code is %s', async code => {
    const { account, community, focus, header } = await setup()
    community.mockResolvedValueOnce(Response.json({ error: { code } }, { status: 503 }))
    await focus()
    expect(community).toHaveBeenCalledTimes(2)
    expect(account).toHaveBeenCalledTimes(1)
    expect(header()).toBe('author-1')
  })

  it('keeps visible focus quiet and throttles normal resume checks for 60 seconds after each read', async () => {
    const start = Date.now()
    const clock = vi.spyOn(Date, 'now').mockReturnValue(start)
    const { account, community, focus, resume, header } = await setup()
    community.mockImplementation(async () => Response.json(ready()))
    account.mockResolvedValueOnce(unavailable())
    clock.mockReturnValue(start + 59_999)
    await resume()
    clock.mockReturnValue(start + 60_000)
    await focus()
    expect(account).toHaveBeenCalledTimes(1)
    await resume()
    expect(account).toHaveBeenCalledTimes(2)
    await resume()
    expect(account).toHaveBeenCalledTimes(2)
    expect(header()).toBe('author-1')
  })

  it('ignores an old community response after a new session for the same user', async () => {
    const { account, community, focus, header, auth } = await setup()
    const pending = deferredResponse()
    community.mockReturnValueOnce(pending.promise)
    await focus()
    await act(async () => { auth().accept({ ...signedIn(), expiresAt: Date.now() + 900_000 }) })
    await act(async () => { pending.resolve(denied()) })
    expect(account).toHaveBeenCalledTimes(1)
    expect(header()).toBe('author-1')
  })

  it('ignores a superseded community 401 after a newer ready snapshot', async () => {
    const { account, community, focus, port, header } = await setup()
    const pending = deferredResponse()
    community.mockReturnValueOnce(pending.promise).mockResolvedValueOnce(Response.json(ready()))
    await focus()
    await act(async () => { await port.refresh() })
    await act(async () => { pending.resolve(denied()) })
    expect(port.getSnapshot().status).toBe('ready')
    expect(account).toHaveBeenCalledTimes(1)
    expect(header()).toBe('author-1')
  })

  it('does not overwrite a newer accepted account with a late guest recheck', async () => {
    const { account, focus, header, auth } = await setup()
    const pending = deferredResponse()
    account.mockReturnValueOnce(pending.promise)
    await focus()
    expect(account).toHaveBeenCalledTimes(2)
    await act(async () => { auth().accept(signedIn('author-2')) })
    await act(async () => { pending.resolve(Response.json(guest())) })
    expect(header()).toBe('author-2')
  })

  it('rechecks the account header once when a write operation hits 401 without a workspace refresh', async () => {
    const { account, port, focus, doc, header } = await setup(Response.json(ready({ readOwnPosts: true, createPosts: true, updateOwnPosts: true })))
    const pending = deferredResponse()
    account.mockReturnValueOnce(pending.promise)

    await act(async () => {
      await expect(port.createPost({
        performanceId: 'show_1',
        body: 'hello',
        cover: null,
        attachmentIds: [],
        expectedPolicyRevision: 1,
        expectedGlobalModerationRevision: 1,
        intent: 'save_draft',
      }, {
        expectedAuthorId: 'author-1',
        expectedEpoch: port.getSnapshot().epoch,
        idempotencyKey: 'write-401-sync-1',
      })).rejects.toMatchObject({ status: 401, code: 'unauthenticated' })
    })

    expect(port.getSnapshot().status).toBe('anonymous')
    expect(account).toHaveBeenCalledTimes(2)
    expect(header()).toBe('author-1')

    await act(async () => { pending.resolve(Response.json(guest())) })
    expect(doc.querySelector('a.account-entry')).not.toBeNull()
    expect(header()).toBeUndefined()

    await focus()
    expect(account).toHaveBeenCalledTimes(2)
  })

  it('rechecks the account header when community session loses authority outside CommunityWorkspace', async () => {
    const doc = installDomShim()
    const account = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json(signedIn()))
      .mockResolvedValueOnce(Response.json(guest()))
    vi.spyOn(authClient, 'session').mockImplementation(createAuthClient(account).session)
    const community = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json(ready()))
      .mockResolvedValueOnce(denied())
    const port = createCommunitySessionV2({ fetch: community })
    dispose = port.dispose

    const root = await mount(<AuthProvider><AccountEntry siteMode="map" /></AuthProvider>, doc)
    unmount = root.unmount

    await act(async () => { await port.refresh() })
    expect(doc.querySelector('button.account-entry.is-signed-in')?.getAttribute('title')).toBe('author-1')
    expect(account).toHaveBeenCalledTimes(1)

    await act(async () => {
      await expect(port.refresh()).rejects.toMatchObject({ status: 401, code: 'unauthenticated' })
    })
    expect(account).toHaveBeenCalledTimes(2)
    expect(doc.querySelector('a.account-entry')).not.toBeNull()
  })
})
