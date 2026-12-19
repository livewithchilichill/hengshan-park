export interface CommunitySessionLostEvent {
  readonly authorId: string
  readonly accountGeneration: number
}

const listeners = new Set<() => void>()
const communityLossListeners = new Set<(event: CommunitySessionLostEvent) => void>()
let accountGeneration = 0

export function getAccountGeneration() {
  return accountGeneration
}

export function bumpAccountGeneration() {
  accountGeneration += 1
  return accountGeneration
}

// Account mutations invalidate private work; the event contains no account or credential data.
export function notifyAuthIdentityChanged() {
  for (const listener of [...listeners]) {
    try { listener() } catch { /* One consumer must not interrupt account state publication. */ }
  }
}

export function subscribeAuthIdentityChanged(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function notifyCommunitySessionLost(event: CommunitySessionLostEvent) {
  for (const listener of [...communityLossListeners]) {
    try { listener(event) } catch { /* One consumer must not interrupt session-loss notification. */ }
  }
}

export function subscribeCommunitySessionLost(listener: (event: CommunitySessionLostEvent) => void) {
  communityLossListeners.add(listener)
  return () => { communityLossListeners.delete(listener) }
}
