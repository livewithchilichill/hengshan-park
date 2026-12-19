// S5 §9.1 global single-active-player mutex. One muted Live Photo video or one
// external video iframe may play at a time across Feed, PostDetail and the
// Terminal dock: acquiring playback steals from the previous owner by invoking
// its stop callback (the owner then pauses/unmounts and releases), and the dock
// collapse path calls releaseAllMediaPlaybacks() so the active iframe unmounts
// and the active Live Photo pauses even though the panel itself stays mounted.
export type MediaPlaybackOwner = string;

interface ActiveMediaPlayback {
  readonly owner: MediaPlaybackOwner;
  readonly stop: () => void;
}

let active: ActiveMediaPlayback | null = null;

export function activeMediaPlaybackOwner(): MediaPlaybackOwner | null {
  return active?.owner ?? null;
}

// Registers the calling player as the single active one. Returns that player's
// release function; calling it twice or after a steal is a no-op. `stop` must
// synchronously pause/unmount the caller's own playback and call the returned
// release function; it must not re-acquire.
export function acquireMediaPlayback(owner: MediaPlaybackOwner, stop: () => void): () => void {
  if (active?.owner === owner) {
    // Re-acquire by the same owner refreshes the stop callback (state may have
    // been re-created) without interrupting the current playback.
    active = { owner, stop };
    return () => releaseMediaPlayback(owner);
  }
  if (active) {
    const previous = active;
    active = null;
    previous.stop();
  }
  active = { owner, stop };
  return () => releaseMediaPlayback(owner);
}

export function releaseMediaPlayback(owner: MediaPlaybackOwner): void {
  if (active?.owner === owner) active = null;
}

// Dock collapse / panel leave: stop whatever is playing right now.
export function releaseAllMediaPlaybacks(): void {
  if (!active) return;
  const previous = active;
  active = null;
  previous.stop();
}
