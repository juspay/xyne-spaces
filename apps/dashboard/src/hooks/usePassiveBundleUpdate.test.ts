import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  pendingMutations: 0,
  callStates: [] as string[],
  roomStates: [] as string[],
  recordingStatus: 'idle',
  uploading: false,
  info: vi.fn(),
  warn: vi.fn(),
}));

vi.mock('axios', () => ({ default: { get: mocks.get } }));
vi.mock('@xyne/shared/hooks', () => ({
  getPendingMutationCount: (): number => mocks.pendingMutations,
}));
vi.mock('../machines/callMachine', () => ({
  callActor: {
    getSnapshot: (): { matches: (s: string) => boolean } => ({
      matches: (s: string): boolean => mocks.callStates.includes(s),
    }),
  },
}));
vi.mock('../machines/roomMachine', () => ({
  roomActor: {
    getSnapshot: (): { matches: (s: string) => boolean } => ({
      matches: (s: string): boolean => mocks.roomStates.includes(s),
    }),
  },
}));
vi.mock('../stores/recordingStore', () => ({
  isRecordingSessionActive: (status: string): boolean => status !== 'idle' && status !== 'error',
  recordingStore: {
    getSnapshot: (): { context: { status: string } } => ({
      context: { status: mocks.recordingStatus },
    }),
  },
}));
vi.mock('../store/useUploadProgressStore', () => ({
  useUploadProgress: {
    getState: (): { currentUpload: { isUploading: boolean } | null } => ({
      currentUpload: mocks.uploading ? { isUploading: true } : null,
    }),
  },
}));
vi.mock('../utils/logger', () => ({
  logger: { info: mocks.info, warn: mocks.warn },
  Event: new Proxy({}, { get: (_t, name): string => String(name) }),
}));

import {
  ATTEMPT_KEY,
  HIDDEN_FOR_MS,
  POLL_INTERVAL_MS,
  SKIP_KEY,
  startPassiveBundleUpdate,
} from './usePassiveBundleUpdate';

const CURRENT = '1.520.0';
const DEPLOYED = '1.521.0';

let visibility: 'visible' | 'hidden';
let listeners: Array<() => void>;
let storage: Map<string, string>;
let reload: ReturnType<typeof vi.fn>;
let stop: (() => void) | null;

const setVisibility = (next: 'visible' | 'hidden'): void => {
  visibility = next;
  listeners.forEach(listener => listener());
};

const deploy = (version: string): void => {
  mocks.get.mockResolvedValue({ data: { version } });
};

/** Hides the page and runs past the hidden window and the full apply jitter. */
const hideAndWait = async (ms = HIDDEN_FOR_MS + 6 * 60_000): Promise<void> => {
  setVisibility('hidden');
  await vi.advanceTimersByTimeAsync(ms);
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(Math, 'random').mockReturnValue(0);
  visibility = 'visible';
  listeners = [];
  storage = new Map();
  reload = vi.fn();
  stop = null;
  Object.assign(mocks, {
    pendingMutations: 0,
    callStates: [],
    roomStates: [],
    recordingStatus: 'idle',
    uploading: false,
  });
  mocks.get.mockReset();
  mocks.info.mockReset();
  mocks.warn.mockReset();
  vi.stubGlobal('__APP_VERSION__', CURRENT);
  vi.stubGlobal('document', {
    get visibilityState() {
      return visibility;
    },
    addEventListener: (_event: string, listener: () => void) => listeners.push(listener),
    removeEventListener: (_event: string, listener: () => void) => {
      listeners = listeners.filter(l => l !== listener);
    },
  });
  vi.stubGlobal('sessionStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  });
  vi.stubGlobal('window', { location: { reload } });
});

afterEach(() => {
  stop?.();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('startPassiveBundleUpdate', () => {
  it('fetches nothing while the page is visible', async () => {
    deploy(DEPLOYED);
    stop = startPassiveBundleUpdate();
    await vi.advanceTimersByTimeAsync(10 * POLL_INTERVAL_MS);
    expect(mocks.get).not.toHaveBeenCalled();
    expect(reload).not.toHaveBeenCalled();
  });

  it('does nothing when the page comes back within 10 seconds', async () => {
    deploy(DEPLOYED);
    stop = startPassiveBundleUpdate();
    setVisibility('hidden');
    await vi.advanceTimersByTimeAsync(HIDDEN_FOR_MS - 1);
    setVisibility('visible');
    await vi.advanceTimersByTimeAsync(10 * POLL_INTERVAL_MS);
    expect(mocks.get).not.toHaveBeenCalled();
    expect(reload).not.toHaveBeenCalled();
  });

  it('reloads once hidden for 10 seconds when a new version is deployed', async () => {
    deploy(DEPLOYED);
    stop = startPassiveBundleUpdate();
    await hideAndWait(HIDDEN_FOR_MS);
    expect(mocks.get).toHaveBeenCalledTimes(1);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(JSON.parse(storage.get(ATTEMPT_KEY) ?? '{}')).toEqual({ from: CURRENT, to: DEPLOYED });
  });

  it('does not reload when the deployed version is the loaded one', async () => {
    deploy(CURRENT);
    stop = startPassiveBundleUpdate();
    await hideAndWait();
    expect(mocks.get).toHaveBeenCalled();
    expect(reload).not.toHaveBeenCalled();
  });

  it('waits out the apply jitter before reloading', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    deploy(DEPLOYED);
    stop = startPassiveBundleUpdate();
    await hideAndWait(HIDDEN_FOR_MS);
    expect(reload).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS + 30_000);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('ignores a bad or missing version.json', async () => {
    mocks.get.mockRejectedValue(new Error('404'));
    stop = startPassiveBundleUpdate();
    await hideAndWait();
    mocks.get.mockResolvedValue({ data: '<html>' });
    await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS + 30_000);
    expect(reload).not.toHaveBeenCalled();
  });

  it.each([
    ['pending mutations', (): void => void (mocks.pendingMutations = 1), 'pending_mutations'],
    ['a call', (): void => void (mocks.roomStates = ['connected']), 'call'],
    ['a recording', (): void => void (mocks.recordingStatus = 'recording'), 'recording'],
    ['an upload', (): void => void (mocks.uploading = true), 'upload'],
  ])('defers while there are %s, then reloads once clear', async (_name, block, reason) => {
    block();
    deploy(DEPLOYED);
    stop = startPassiveBundleUpdate();
    await hideAndWait();
    expect(reload).not.toHaveBeenCalled();
    expect(mocks.info).toHaveBeenCalledWith('BUNDLE_UPDATE_DEFERRED', {
      deployed: DEPLOYED,
      reason,
    });
    Object.assign(mocks, {
      pendingMutations: 0,
      roomStates: [],
      recordingStatus: 'idle',
      uploading: false,
    });
    await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS + 30_000);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('does not reload if the page becomes visible during the fetch', async () => {
    let resolve: (value: unknown) => void = () => undefined;
    mocks.get.mockReturnValue(new Promise(r => (resolve = r)));
    stop = startPassiveBundleUpdate();
    await hideAndWait(HIDDEN_FOR_MS);
    setVisibility('visible');
    resolve({ data: { version: DEPLOYED } });
    await vi.advanceTimersByTimeAsync(0);
    expect(reload).not.toHaveBeenCalled();
  });

  it('parks a version that did not load after reloading for it', async () => {
    storage.set(ATTEMPT_KEY, JSON.stringify({ from: CURRENT, to: DEPLOYED }));
    deploy(DEPLOYED);
    stop = startPassiveBundleUpdate();
    expect(mocks.warn).toHaveBeenCalledWith('BUNDLE_UPDATE_RELOAD_FAILED', {
      from: CURRENT,
      to: DEPLOYED,
    });
    expect(storage.has(SKIP_KEY)).toBe(true);
    await hideAndWait();
    expect(reload).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(30 * 60_000);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('logs a reload that landed on the new version', () => {
    storage.set(ATTEMPT_KEY, JSON.stringify({ from: '1.519.0', to: CURRENT }));
    stop = startPassiveBundleUpdate();
    expect(mocks.info).toHaveBeenCalledWith('BUNDLE_UPDATE_APPLIED', {
      from: '1.519.0',
      to: CURRENT,
      loaded: CURRENT,
    });
    expect(storage.has(ATTEMPT_KEY)).toBe(false);
  });
});
