import { api, UnreadableString } from '@xyne/shared';
import type { z } from 'zod';
import {
  addCanvasLabelsFor,
  createCanvasFromMarkdown,
  labelsOfCanvases,
  notifyCanvasMention,
  removeCanvasLabelsFor,
  suggestCanvasLabels,
  uploadCanvasFile,
} from '@/api/canvas/canvas.controller';
import { ContractError, controller } from '@/framework/api';
import { uploadSingle } from '@/middleware/upload';
import { unwrapForWrite } from '@/zero/unreadableTransaction';

// ─── Canvases for Claw (/canvas/claw/...) ───────────────────────────────────────
// The logic is the dashboard's /canvas routes' (api/canvas/canvas.controller): createCanvasFromMarkdown
// (POST /canvas/create), uploadCanvasFile, suggestCanvasLabels, labelsOfCanvases, addCanvasLabelsFor,
// removeCanvasLabelsFor and notifyCanvasMention. Their refusals are thrown ContractErrors, answered as they are.

/** A bad body: the first issue's message. */
const invalidRequest = (issues: z.core.$ZodIssue[]) =>
  new ContractError(400, { error: issues[0]?.message ?? 'Invalid request body' });

/**
 * The title as it is stored, opened at the write boundary (unwrapForWrite, canvases.title):
 * workspace-DEK ciphertext when claw's call came through the transit proxy, else plaintext.
 */
function storedTitle(title: UnreadableString): string {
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
    return { ...created, title: title as UnreadableString };
  },
);

/** POST /canvas/claw/upload: one multipart file `file` (the dashboard's upload step), for a canvas the caller may edit. */
export const clawCanvasUpload = controller(
  api.canvas.claw.upload,
  {
    upload: uploadSingle(),
    // Only a body that is not an object (a JSON array) fails: it has no canvasId, as answered before.
    invalidRequest: () => new ContractError(400, { error: 'Canvas ID is required' }),
  },
  async ({ body, user, files }) => uploadCanvasFile(user, body, files?.[0]),
);

/** GET /canvas/claw/labels/suggestions?query=&offset=&limit= */
export const clawCanvasLabelSuggestions = controller(api.canvas.claw.labelSuggestions, async ({ query, user }) =>
  suggestCanvasLabels(user, query),
);

/** GET /canvas/claw/labels?canvasIds= */
export const clawCanvasLabels = controller(api.canvas.claw.labels, async ({ query, user }) => labelsOfCanvases(user, query));

/** POST /canvas/claw/:canvasId/labels */
export const clawAddCanvasLabels = controller(api.canvas.claw.addLabels, async ({ params, body, user }) =>
  addCanvasLabelsFor(user, params, body),
);

/** DELETE /canvas/claw/:canvasId/labels */
export const clawRemoveCanvasLabels = controller(api.canvas.claw.removeLabels, async ({ params, body, user }) =>
  removeCanvasLabelsFor(user, params, body),
);

/** POST /canvas/claw/:canvasId/mentions */
export const clawCanvasMentions = controller(api.canvas.claw.mentions, async ({ params, body, user }) =>
  notifyCanvasMention(user, params, body),
);
