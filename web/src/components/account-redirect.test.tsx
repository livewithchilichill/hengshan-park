import { act, useSyncExternalStore } from 'react';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import AccountRedirect from './AccountRedirect';
import type { AuthSession } from '../lib/auth';
import { flushMicrotasks, installDomShim, mount, shimDocument, uninstallDomShim } from '../features/community/dom-shim';

interface MockAuthState {
  session: AuthSession | null;
  loading: boolean;
}

const listeners = new Set<() => void>();
let authState: MockAuthState = { session: null, loading: true };

function setAuthState(next: MockAuthState) {
  authState = next;
  for (const listener of listeners) listener();
}

vi.mock('./AuthContext', () => ({
  useOptionalAuth: () => {
    const state = useSyncExternalStore(
      (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      () => authState,
      () => authState,
    );
    return {
      session: state.session,
      loading: state.loading,
      error: null,
      refresh: vi.fn(),
      accept: vi.fn(),
    };
  },
}));

function withMockedLocationNavigation<T>(
  run: (spies: { replaceSpy: ReturnType<typeof vi.fn>; assignSpy: ReturnType<typeof vi.fn> }) => Promise<T>,
): Promise<T> {
  const loc = window.location as unknown as Record<string, unknown>;
  const origReplace = Object.getOwnPropertyDescriptor(loc, 'replace');
  const origAssign = Object.getOwnPropertyDescriptor(loc, 'assign');
  const replaceSpy = vi.fn();
  const assignSpy = vi.fn();
  loc.replace = replaceSpy;
  loc.assign = assignSpy;
  return run({ replaceSpy, assignSpy }).finally(() => {
    if (origReplace) Object.defineProperty(loc, 'replace', origReplace);
    else delete loc.replace;
    if (origAssign) Object.defineProperty(loc, 'assign', origAssign);
    else delete loc.assign;
  });
}

beforeAll(() => installDomShim());
afterAll(() => uninstallDomShim());

beforeEach(() => {
  authState = { session: null, loading: true };
  listeners.clear();
});

describe('AccountRedirect', () => {
  it('waits until session loading settles before redirecting', async () => {
    await withMockedLocationNavigation(async ({ replaceSpy, assignSpy }) => {
      await mount(<AccountRedirect />, shimDocument());
      await flushMicrotasks();
      expect(replaceSpy).not.toHaveBeenCalled();
      expect(assignSpy).not.toHaveBeenCalled();

      await act(async () => {
        setAuthState({
          loading: false,
          session: {
            user: {
              id: 'user-1',
              username: 'captain',
              displayName: '小辣船长',
              role: 'user',
              status: 'active',
              createdAt: 1700000000,
              updatedAt: 1700000000,
            },
            csrfToken: 'csrf',
            expiresAt: 1800000000,
            permissions: [],
            registrationEnabled: true,
            loginMode: 'engine',
          },
        });
      });
      await flushMicrotasks();
      expect(replaceSpy).toHaveBeenCalledWith('https://i.livewith.cc/captain');
    });
  });

  it('falls back to Passport when session settles unauthenticated', async () => {
    await withMockedLocationNavigation(async ({ replaceSpy }) => {
      authState = { loading: false, session: null };
      await mount(<AccountRedirect />, shimDocument());
      await flushMicrotasks();
      expect(replaceSpy).toHaveBeenCalledTimes(1);
      expect(replaceSpy.mock.calls[0]?.[0]).toMatch(/passport\.livewith\.cc|\/$/);
    });
  });
});
