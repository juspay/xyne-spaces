/**
 * The mobile encryption bootstrap: ready only once the `xk` cookie is set, set up again on a
 * new sign-in, a failed setup retried on a timer with backoff (not without the native key), and a
 * setup made from the last saved one checked with the server at once and again until it answers.
 */
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { act, render } from '@testing-library/react-native';
import type { ReactElement } from 'react';

type State = {
  keyring: object | null;
  isReady: boolean;
  error: Error | null;
  config: { apiClientEncryptionEnabled: boolean } | null;
  fromSavedSetup?: boolean;
};

class MockModuleMissingError extends Error {}

const mockReset = jest.fn();
const mockRevalidate = jest.fn();
let mockContinue: (() => void) | null = null;
let mockTurnedOff = false;
type InitOptions = { cache?: unknown };
let mockInitOptions: InitOptions | null = null;
const mockNetInfoListeners: Array<(net: object) => void> = [];
let mockState: State;
let mockGeneration = 1;
let mockToken = 'jwt-1';
let mockSetCookie: jest.Mock<(publicKey: string) => Promise<void>>;

jest.mock('@xyne/shared/hooks', () => {
  const { createContext } = require('react') as typeof import('react');
  const Context = createContext<unknown>(null);
  return {
    TestContext: Context,
    EncryptionBootstrapProvider: Context.Provider,
    useEncryptionBootstrapInit: (_scope: unknown, options: InitOptions) => {
      mockInitOptions = options;
      return { fromSavedSetup: false, ...mockState, reset: mockReset, revalidate: mockRevalidate };
    },
  };
});

jest.mock('@/src/contexts/AuthContext', () => ({
  useAuth: () => ({ user: { user_id: 'u1', workspaceId: 'ws1' }, token: mockToken }),
}));
jest.mock('@/src/components/startup/EncryptionOffScreen', () => ({
  EncryptionOffScreen: ({ onContinue }: { onContinue: () => void }) => {
    mockContinue = onContinue;
    return null;
  },
}));
jest.mock('@/src/services/authSessionLifecycle', () => ({
  getAuthSessionGeneration: () => mockGeneration,
}));
jest.mock('@/src/services/encryption/syncProxyKeyCookie', () => ({
  setSyncProxyTransitKey: (publicKey: string) => mockSetCookie(publicKey),
}));
jest.mock('@/src/services/encryption/transitKeyStores', () => ({
  transitKeyStore: {},
  TransitKeyModuleMissingError: MockModuleMissingError,
}));
jest.mock('@/src/services/encryption/bootstrapCache', () => ({
  transitBootstrapCache: { name: 'mmkv snapshot cache' },
  rememberEncryptionOn: jest.fn(),
  isEncryptionTurnedOff: () => mockTurnedOff,
  acceptEncryptionOff: () => {
    mockTurnedOff = false;
  },
}));
jest.mock('@/src/services/encryption/transitPlatform', () => ({
  installMobileTransitPlatform: jest.fn(),
}));
jest.mock('@/src/utils/logger', () => ({
  Event: {
    ENCRYPTION_KEY_GENERATED: 'ENCRYPTION_KEY_GENERATED',
    ENCRYPTION_KEY_REGISTRATION_FAILED: 'ENCRYPTION_KEY_REGISTRATION_FAILED',
  },
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));
jest.mock('@react-native-community/netinfo', () => ({
  addEventListener: (listener: (net: object) => void) => {
    mockNetInfoListeners.push(listener);
    return () => {
      const index = mockNetInfoListeners.indexOf(listener);
      if (index >= 0) mockNetInfoListeners.splice(index, 1);
    };
  },
}));

type Value = { isReady: boolean; error: Error | null };
let latest: Value | null = null;

function renderProvider(): { rerender: () => void } {
  const { EncryptionBootstrapProvider } =
    require('@/src/providers/EncryptionBootstrapProvider') as typeof import('@/src/providers/EncryptionBootstrapProvider');
  const { TestContext } = require('@xyne/shared/hooks') as {
    TestContext: import('react').Context<unknown>;
  };
  const { useContext } = require('react') as typeof import('react');

  function Probe(): null {
    latest = useContext(TestContext) as Value;
    return null;
  }
  const tree = (): ReactElement => (
    <EncryptionBootstrapProvider>
      <Probe />
    </EncryptionBootstrapProvider>
  );
  const view = render(tree());
  return { rerender: () => view.rerender(tree()) };
}

const KEYRING = { clientPublicKey: 'BPUB' };

beforeEach(() => {
  mockReset.mockReset();
  mockRevalidate.mockReset();
  mockTurnedOff = false;
  mockContinue = null;
  mockInitOptions = null;
  mockNetInfoListeners.length = 0;
  mockGeneration = 1;
  mockToken = 'jwt-1';
  mockSetCookie = jest.fn(async () => undefined);
  mockState = { keyring: null, isReady: false, error: null, config: null };
  latest = null;
});

afterEach(() => {
  jest.useRealTimers();
});

describe('EncryptionBootstrapProvider', () => {
  it('is ready only after the xk cookie is set', async () => {
    let setCookie!: () => void;
    mockSetCookie = jest.fn(() => new Promise<void>(resolve => (setCookie = resolve)));
    mockState = { keyring: KEYRING, isReady: true, error: null, config: null };

    renderProvider();
    expect(latest?.isReady).toBe(false);

    await act(async () => setCookie());
    expect(mockSetCookie).toHaveBeenCalledWith('BPUB');
    expect(latest?.isReady).toBe(true);
  });

  it('gives the API client the keyring only under API client encryption', async () => {
    const { getActiveKeyring } =
      require('@/src/services/encryption/activeKeyring') as typeof import('@/src/services/encryption/activeKeyring');

    mockState = {
      keyring: KEYRING,
      isReady: true,
      error: null,
      config: { apiClientEncryptionEnabled: false },
    };
    const { rerender } = renderProvider();
    await act(async () => undefined);
    expect(mockSetCookie).toHaveBeenCalledWith('BPUB');
    expect(getActiveKeyring()).toBeNull();

    mockState = { ...mockState, config: { apiClientEncryptionEnabled: true } };
    rerender();
    await act(async () => undefined);
    expect(getActiveKeyring()).toBe(KEYRING);
  });

  it('holds everything back when encryption was turned off, until the member agrees', async () => {
    const { getApiEncryptionState } =
      require('@/src/services/encryption/activeKeyring') as typeof import('@/src/services/encryption/activeKeyring');
    mockTurnedOff = true;
    mockState = {
      keyring: null,
      isReady: true,
      error: null,
      config: { apiClientEncryptionEnabled: false },
    };

    const view = renderProvider();
    expect(mockContinue).not.toBeNull();
    expect(latest).toBeNull(); // The app is not shown.
    expect(getApiEncryptionState()).toBe('pending');

    // The server's own answer, after the saved one: still held back.
    mockState = { ...mockState, config: { apiClientEncryptionEnabled: false } };
    view.rerender();
    expect(latest).toBeNull();

    await act(async () => mockContinue!());
    expect(latest?.isReady).toBe(true);
    expect(getApiEncryptionState()).toBe('off');
  });

  it('reports a failed cookie write as a setup error', async () => {
    mockSetCookie = jest.fn(async () => {
      throw new Error('cookie store unavailable');
    });
    mockState = { keyring: KEYRING, isReady: true, error: null, config: null };

    renderProvider();
    await act(async () => undefined);

    expect(latest?.isReady).toBe(false);
    expect(latest?.error?.message).toBe('cookie store unavailable');
  });

  it('sets up again on a new sign-in', () => {
    const view = renderProvider();
    expect(mockReset).not.toHaveBeenCalled();

    mockGeneration = 2;
    mockToken = 'jwt-2';
    view.rerender();

    expect(mockReset).toHaveBeenCalledTimes(1);
    // A new session has registered no key yet, so it must not start from the saved setup.
    expect(mockReset).toHaveBeenCalledWith({ newSession: true });

    // The registered generation is process-wide: put it back for the next tests.
    mockGeneration = 1;
    mockToken = 'jwt-1';
    view.rerender();
  });

  it('retries a failed setup on a timer, backing off', () => {
    jest.useFakeTimers();
    mockState = { keyring: null, isReady: false, error: new Error('502'), config: null };
    const view = renderProvider();

    act(() => jest.advanceTimersByTime(999));
    expect(mockReset).not.toHaveBeenCalled();
    act(() => jest.advanceTimersByTime(1));
    expect(mockReset).toHaveBeenCalledTimes(1);

    // The retry runs and fails again: the next wait is twice as long.
    mockState = { keyring: null, isReady: false, error: null, config: null };
    view.rerender();
    mockState = { keyring: null, isReady: false, error: new Error('502'), config: null };
    view.rerender();

    act(() => jest.advanceTimersByTime(1999));
    expect(mockReset).toHaveBeenCalledTimes(1);
    act(() => jest.advanceTimersByTime(1));
    expect(mockReset).toHaveBeenCalledTimes(2);
  });

  it('gives the shared setup the saved-setup cache', () => {
    renderProvider();
    expect(mockInitOptions?.cache).toEqual({ name: 'mmkv snapshot cache' });
  });

  it('checks a saved setup with the server at once, when the network comes back, and on a timer', () => {
    jest.useFakeTimers();
    mockState = { keyring: null, isReady: true, error: null, config: null, fromSavedSetup: true };
    renderProvider();
    expect(mockRevalidate).toHaveBeenCalledTimes(1);

    act(() => mockNetInfoListeners.forEach(listener => listener({ isConnected: false })));
    expect(mockRevalidate).toHaveBeenCalledTimes(1);
    act(() =>
      mockNetInfoListeners.forEach(listener =>
        listener({ isConnected: true, isInternetReachable: true }),
      ),
    );
    expect(mockRevalidate).toHaveBeenCalledTimes(2);

    act(() => jest.advanceTimersByTime(1000));
    expect(mockRevalidate).toHaveBeenCalledTimes(3);
    act(() => jest.advanceTimersByTime(2000));
    expect(mockRevalidate).toHaveBeenCalledTimes(4);
  });

  it('does not check a setup made against the server', () => {
    jest.useFakeTimers();
    mockState = { keyring: null, isReady: true, error: null, config: null, fromSavedSetup: false };
    renderProvider();

    act(() =>
      mockNetInfoListeners.forEach(listener =>
        listener({ isConnected: true, isInternetReachable: true }),
      ),
    );
    act(() => jest.advanceTimersByTime(60_000));
    expect(mockRevalidate).not.toHaveBeenCalled();
  });

  it('stays ready when a refreshed keyring keeps the same key', async () => {
    mockState = {
      keyring: KEYRING,
      isReady: true,
      error: null,
      config: null,
      fromSavedSetup: true,
    };
    const view = renderProvider();
    await act(async () => undefined);
    expect(latest?.isReady).toBe(true);

    // Server keys refreshed: a new keyring object for the same device key.
    mockSetCookie = jest.fn(() => new Promise<void>(() => undefined));
    mockState = {
      keyring: { clientPublicKey: 'BPUB' },
      isReady: true,
      error: null,
      config: null,
      fromSavedSetup: false,
    };
    view.rerender();
    expect(latest?.isReady).toBe(true);
  });

  it('does not retry on a timer when the native key module is missing', () => {
    jest.useFakeTimers();
    mockState = {
      keyring: null,
      isReady: false,
      error: new MockModuleMissingError(),
      config: null,
    };

    renderProvider();
    act(() => jest.advanceTimersByTime(60_000));

    expect(mockReset).not.toHaveBeenCalled();
  });
});
