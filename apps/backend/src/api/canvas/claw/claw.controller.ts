import { api, Unreadable } from '@xyne/shared';
import type { z } from 'zod';
import { createCanvasFromMarkdown } from '@/api/canvas/canvas.controller';
import { ContractError, controller } from '@/framework/api';
import { unwrapForWrite } from '@/zero/unreadableTransaction';

// ─── Canvases for Claw (/canvas/claw/...) ───────────────────────────────────────
// The logic is createCanvasFromMarkdown, shared with the dashboard's POST /canvas/create.

/** A bad body: the first issue's message. */
const invalidRequest = (issues: z.core.$ZodIssue[]) =>
  new ContractError(400, { error: issues[0]?.message ?? 'Invalid request body' });

/**
 * The title as it is stored, opened at the write boundary (unwrapForWrite, canvases.title):
 * workspace-DEK ciphertext when claw's call came through the transit proxy, else plaintext.
 */
function storedTitle(title: Unreadable<'string'>): string {
  return (unwrapForWrite('canvases', { title }) as { title: string }).title;
}

/** POST /canvas/claw/create: a canvas from markdown, `title` encrypted (and echoed back encrypted). */
export const clawCreateCanvas = controller(
  api.canvas.claw.create,
  {
    invalidRequest,
    // The title is stored under the caller's workspace DEK.
    encryption: { resolveWorkspaceId: async (req) => req.user!.workspaceId },
  },
  async ({ body, user }, reply) => {
    const { title, ...rest } = body;
    const stored = title === undefined ? undefined : storedTitle(title);
    const created = await createCanvasFromMarkdown(user, { ...rest, ...(stored !== undefined ? { title: stored } : {}) });
    reply.status(201);
    // The title as the caller sent it, opened only as the answer goes out.
    return { ...created, title: title as Unreadable<'string'> };
  },
);
