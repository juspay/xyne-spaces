import { useEffect, useState } from 'react';

import type { ChannelService } from '@/src/services/ChannelService';

import { isUsableHandle } from '../model/channel-fields';

/** How long typing must pause before the server is asked. */
const CHECK_DELAY_MS = 500;

/**
 * - `idle`: nothing to check yet (too short, or no project).
 * - `checking`: asked, or about to be.
 * - `available` / `taken`: the server's answer for exactly this handle.
 * - `unknown`: the check failed; creating will ask again.
 */
export type HandleStatus = 'idle' | 'checking' | 'available' | 'taken' | 'unknown';

type CheckResult = { key: string; status: 'available' | 'taken' | 'unknown' };

function checkKey(handle: string, projectId: string | undefined): string | null {
  return projectId !== undefined && isUsableHandle(handle) ? `${projectId}\n${handle}` : null;
}

/**
 * Whether a handle is free in a project, asked once typing pauses.
 *
 * The answer is kept with the handle and project it was for, so an answer
 * that arrives after the name has changed again is never shown against the
 * new name.
 */
export function useHandleCheck(
  service: ChannelService,
  handle: string,
  projectId: string | undefined,
): HandleStatus {
  const [result, setResult] = useState<CheckResult | null>(null);
  const key = checkKey(handle, projectId);

  useEffect(() => {
    if (key === null || projectId === undefined) return;
    let live = true;
    const timer = setTimeout(() => {
      service.checkDuplicateChannel(handle, projectId).then(
        response => {
          if (live) setResult({ key, status: response.isDuplicate ? 'taken' : 'available' });
        },
        () => {
          if (live) setResult({ key, status: 'unknown' });
        },
      );
    }, CHECK_DELAY_MS);
    return (): void => {
      live = false;
      clearTimeout(timer);
    };
  }, [handle, key, projectId, service]);

  if (key === null) return 'idle';
  return result?.key === key ? result.status : 'checking';
}
