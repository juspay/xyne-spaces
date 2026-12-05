import { useEffect } from 'react';
import axios from 'axios';
import { getPendingMutationCount } from '@xyne/shared/hooks';
import { callActor } from '../machines/callMachine';
import { roomActor } from '../machines/roomMachine';
import { hasUnsyncedCanvasChanges } from '../services/Canvas/unsyncedCanvasChanges';
import { isRecordingSessionActive, recordingStore } from '../stores/recordingStore';
import { useUploadProgress } from '../store/useUploadProgressStore';
import { logger, Event as LogEvent } from '../utils/logger';

/** How long the page must stay hidden before a reload is allowed. */
export const HIDDEN_FOR_MS = 10_000;
/** Poll interval while hidden, plus a per-poll random offset. */
export const POLL_INTERVAL_MS = 2 * 60_000;
const POLL_JITTER_MS = 30_000;
/** Random wait after a new version is first seen, so clients don't all reload at once. */
export const APPLY_JITTER_MS = 5 * 60_000;
/** A version that still isn't loaded after reloading for it is left alone this long. */
export const FAILED_RETRY_AFTER_MS = 30 * 60_000;
const FETCH_TIMEOUT_MS = 10_000;

export const ATTEMPT_KEY = 'xyne:bundle-update-attempt';
export const SKIP_KEY = 'xyne:bundle-update-skip';

type BlockReason = 'pending_mutations' | 'canvas' | 'call' | 'recording' | 'upload';

interface Attempt {
  from: string;
  to: string;
}

interface Skip {
  version: string;
  until: number;
}

function readSession<T>(key: string): T | null {
  try {
    const raw = sessionStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

function writeSession(key: string, value: unknown): void {
  try {
    sessionStorage.setItem(key, JSON.stringify(value));
  } catch {
    // storage unavailable: the reload still happens, only the loop guard is lost
  }
}

function removeSession(key: string): void {
  try {
    sessionStorage.removeItem(key);
  } catch {
    // ignore
  }
}

async function fetchDeployedVersion(): Promise<string | null> {
  try {
    // The edge serves version.json with no-store, so this always reaches the edge.
    const { data } = await axios.get<{ version?: unknown }>('/version.json', {
      timeout: FETCH_TIMEOUT_MS,
    });
    return typeof data?.version === 'string' && data.version !== '' ? data.version : null;
  } catch {
    return null;
  }
}

function reloadBlocker(): BlockReason | null {
  if (getPendingMutationCount() > 0) return 'pending_mutations';
  if (hasUnsyncedCanvasChanges()) return 'canvas';
  const call = callActor.getSnapshot();
  const room = roomActor.getSnapshot();
  if (
    call.matches('ringing') ||
    call.matches('accepting') ||
    call.matches('switching') ||
    room.matches('initiating') ||
    room.matches('joining') ||
    room.matches('connecting') ||
    room.matches('connected') ||
    room.matches('disconnecting')
  ) {
    return 'call';
  }
  if (isRecordingSessionActive(recordingStore.getSnapshot().context.status)) return 'recording';
  if (useUploadProgress.getState().currentUpload?.isUploading) return 'upload';
  return null;
}

/** Settles the previous reload: logs success, or parks a version that didn't load. */
function settlePreviousAttempt(): void {
  const attempt = readSession<Attempt>(ATTEMPT_KEY);
  if (!attempt) return;
  removeSession(ATTEMPT_KEY);
  if (__APP_VERSION__ === attempt.from) {
    writeSession(SKIP_KEY, { version: attempt.to, until: Date.now() + FAILED_RETRY_AFTER_MS });
    logger.warn(LogEvent.BUNDLE_UPDATE_RELOAD_FAILED, { from: attempt.from, to: attempt.to });
    return;
  }
  logger.info(LogEvent.BUNDLE_UPDATE_APPLIED, {
    from: attempt.from,
    to: attempt.to,
    loaded: __APP_VERSION__,
  });
}

function isSkipped(version: string): boolean {
  const skip = readSession<Skip>(SKIP_KEY);
  if (!skip || skip.version !== version) return false;
  if (Date.now() < skip.until) return true;
  removeSession(SKIP_KEY);
  return false;
}

const randomUpTo = (ms: number): number => Math.floor(Math.random() * ms);

/**
 * Moves the page onto a newly deployed bundle without any UI. While the page is
 * hidden it polls /version.json; once the page has been hidden for
 * HIDDEN_FOR_MS, a random APPLY_JITTER_MS wait has passed and nothing is in
 * flight, it reloads. Nothing is fetched while the page is visible.
 * Returns the teardown.
 */
export function startPassiveBundleUpdate(): () => void {
  settlePreviousAttempt();

  let hiddenSince: number | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let target: string | null = null;
  let applyAfter = 0;
  let loggedBlock: string | null = null;
  let disposed = false;

  const isHidden = (): boolean => document.visibilityState === 'hidden';

  const clearTimer = (): void => {
    if (timer) clearTimeout(timer);
    timer = null;
  };

  const schedule = (delayMs: number): void => {
    clearTimer();
    timer = setTimeout(() => void tick(), delayMs);
  };

  const nextPoll = (): number => POLL_INTERVAL_MS + randomUpTo(POLL_JITTER_MS);

  const tick = async (): Promise<void> => {
    timer = null;
    if (disposed || !isHidden() || hiddenSince === null) return;

    const deployed = await fetchDeployedVersion();
    if (disposed || !isHidden() || hiddenSince === null) return;

    if (!deployed || deployed === __APP_VERSION__ || isSkipped(deployed)) {
      target = null;
      schedule(nextPoll());
      return;
    }

    const now = Date.now();
    if (deployed !== target) {
      target = deployed;
      applyAfter = now + randomUpTo(APPLY_JITTER_MS);
      loggedBlock = null;
      logger.info(LogEvent.BUNDLE_UPDATE_DETECTED, {
        current: __APP_VERSION__,
        deployed,
        applyInMs: applyAfter - now,
      });
    }

    const waitMs = Math.max(applyAfter - now, hiddenSince + HIDDEN_FOR_MS - now);
    if (waitMs > 0) {
      schedule(Math.min(waitMs, nextPoll()));
      return;
    }

    const blocker = reloadBlocker();
    if (blocker) {
      const key = `${deployed}:${blocker}`;
      if (loggedBlock !== key) {
        loggedBlock = key;
        logger.info(LogEvent.BUNDLE_UPDATE_DEFERRED, { deployed, reason: blocker });
      }
      schedule(nextPoll());
      return;
    }

    writeSession(ATTEMPT_KEY, { from: __APP_VERSION__, to: deployed });
    logger.info(LogEvent.BUNDLE_UPDATE_RELOADING, { from: __APP_VERSION__, to: deployed });
    window.location.reload();
  };

  const onVisibilityChange = (): void => {
    if (isHidden()) {
      hiddenSince = Date.now();
      schedule(HIDDEN_FOR_MS);
      return;
    }
    hiddenSince = null;
    clearTimer();
  };

  document.addEventListener('visibilitychange', onVisibilityChange);
  if (isHidden()) onVisibilityChange();

  return (): void => {
    disposed = true;
    document.removeEventListener('visibilitychange', onVisibilityChange);
    clearTimer();
  };
}

/** Mounts {@link startPassiveBundleUpdate} for the lifetime of the component. */
export function usePassiveBundleUpdate(): void {
  useEffect(() => startPassiveBundleUpdate(), []);
}
