/**
 * The person's Brain collection (services/brain/brainCollection.ts), created in their workspace's
 * scope: the one Brain write that runs outside a request (sign-in, a call's summary, a build).
 */
import { BRAIN_FOLDERS } from '@xyne/brain-core';
import { inWorkspace } from '@/bypassAcl/base';
import { db } from '@/database/client';
import { forEachWorkspace } from '@/bypassAcl/tenantUtils';
import {
  createMissingFolders,
  createRoot,
  findBrainRoot,
  foldersOf,
  type BrainFolders,
} from '@/services/brain/brainCollection';
import { retryGivenUp } from '@/services/brain/brainInbox';
import { endBuildRun, sweepStoppedBuilds } from '@/services/brain/brainWrites';
import { redisService } from '@/services/redisService';

/**
 * The person's Brain, created on first use: the private root, the owner's permission row and the fixed
 * folders. Safe to call often and from parallel jobs (a short Redis lock per person).
 */
export async function ensureBrainCollection(userId: string, workspaceId: string): Promise<BrainFolders> {
  return inWorkspace(
    ['Collection', 'CollectionPermission'],
    'brain: create the person\'s private Brain collection and its fixed folders',
    { userId, workspaceId },
    async () => {
      const lockKey = `brain:ensure:${workspaceId}:${userId}`;

      for (let attempt = 0; attempt < ENSURE_ATTEMPTS; attempt++) {
        // 1. The common case: the Brain and all its folders exist already.
        const existing = await findBrainRoot(userId, workspaceId);
        if (existing) {
          const byPath = await foldersOf(existing);
          const complete = BRAIN_FOLDERS.every((folder) => byPath[folder.path]);
          if (complete) return { root: existing, byPath };
        }

        // 2. Something is missing: create it, unless another call is already doing so.
        const locked = await redisService.set(lockKey, '1', ENSURE_LOCK_SECONDS, true);
        if (locked) {
          try {
            const root = existing ?? (await createRoot(userId, workspaceId));
            const byPath = await createMissingFolders(root, userId, workspaceId);
            return { root, byPath };
          } finally {
            await redisService.del(lockKey).catch(() => undefined);
          }
        }

        // 3. Another call holds the lock: wait, then look again.
        await new Promise((resolve) => setTimeout(resolve, ENSURE_RETRY_MS));
      }
      throw new Error(`brain: could not create the Brain collection for ${userId} (lock held)`);
    },
  );
}

/** How often ensureBrainCollection looks again while another call creates the Brain. */
const ENSURE_ATTEMPTS = 20;
const ENSURE_RETRY_MS = 250;
const ENSURE_LOCK_SECONDS = 30;

/** Whether the person claw-auth names is in the workspace it names: the two s2s calls below act for no one else. */
async function isInWorkspace(userId: string, workspaceId: string): Promise<boolean> {
  const user = await db.user.findFirst({ where: { id: userId, workspaceId }, select: { id: true } });
  return user !== null;
}

/**
 * internal/brain-build-ended: claw-auth says the person's build run ended (an s2s call, no
 * request user). The batch it left unfinished is stopped, in the person's workspace. Null when the
 * person isn't in that workspace.
 */
export function endBuildRunInWorkspace(
  userId: string,
  workspaceId: string,
  runStartedAt?: number,
  stoppedByPerson?: boolean,
): Promise<{ stopped: boolean; waiting: number; lastBatchFailed: boolean } | null> {
  return inWorkspace(
    ['User', 'BrainInboxItem', 'BrainPage', 'Collection', 'CollectionItem'],
    'brain: stop the batch a build run left unfinished and count what still waits',
    { userId, workspaceId },
    async () => ((await isInWorkspace(userId, workspaceId)) ? endBuildRun(userId, workspaceId, runStartedAt, stoppedByPerson) : null),
  );
}

/** internal/brain-retry-given-up: the person asked, on their brain card, to try the sources given up on again. Null as above. */
export function retryGivenUpInWorkspace(userId: string, workspaceId: string): Promise<number | null> {
  return inWorkspace(
    ['User', 'BrainInboxItem'],
    'brain: put the sources given up on back in the queue',
    { userId, workspaceId },
    async () => ((await isInWorkspace(userId, workspaceId)) ? retryGivenUp(userId, workspaceId) : null),
  );
}

/** The file worker's stopped-build sweep (services/brain/brainStoppedSweep.ts), one workspace at a time. */
export async function sweepStoppedBuildsInEachWorkspace(): Promise<void> {
  await forEachWorkspace(
    ['BrainInboxItem'],
    'brain: mark builds that stopped without finishing, one workspace at a time',
    'brain-stopped-sweep',
    () => sweepStoppedBuilds(),
  );
}
