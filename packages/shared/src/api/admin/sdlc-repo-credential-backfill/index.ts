import { route } from '../../../enc-contracts/api-route.js';
import { z } from 'zod';

// ── SDLC repo credential backfill (/admin/sdlc-repo-credential-backfill). TICKET-MIGRATION admins. ──

/** `/admin/sdlc-repo-credential-backfill`: links GitHub repos to the workspace's legacy credential. Key order is the mount order. */
export const sdlcRepoCredentialBackfill = route('/sdlc-repo-credential-backfill', {
  /** `pending` is the work left. */
  status: {
    method: 'GET',
    path: '/status',
    response: z.object({ success: z.literal(true), pending: z.number(), legacyCredentials: z.number() }),
  },
  /** Body `{ dryRun?: true }` (default true); the controller checks it itself. */
  run: {
    method: 'POST',
    path: '/run',
    body: z.object({ dryRun: z.unknown().optional() }),
    response: z.object({
      success: z.literal(true),
      dryRun: z.boolean(),
      legacyCredentials: z.number(),
      pending: z.number(),
      updated: z.number(),
      workspaces: z.array(z.object({ workspaceId: z.string(), credentialId: z.string(), repoIds: z.array(z.string()) })),
    }),
  },
});
