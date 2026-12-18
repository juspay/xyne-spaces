import { api } from '@xyne/spec';
import { ContractError, controller, type CheckInput } from '@/framework/api';
import { clawService } from './clawService';
import { clawTransitLane } from '@/claw/agentApps';
import { AppError } from '@/middleware/errorHandler';
import { readInternalCanvasAs, readInternalCanvasContent, updateInternalCanvasAs, writeInternalCanvasContent } from '@/bypassAcl/apiRouteServices';


// ─── Internal canvas read/update (/internal/canvas/view/:canvasId): claw-auth's service ────────
// ─── assertion, for Claw's MCP tools. They act for the user named by `x-user-id`. ──────────────

/**
 * The acting user from `x-user-id` (the Express route's attachInternalUser). Without it the
 * app's errorHandler answered a 500 with this message, as it still does.
 */
async function internalUser(input: CheckInput<unknown>): Promise<{ id: string }> {
  const userId = input.headers['x-user-id'] as string | undefined;
  if (!userId) throw new AppError('x-user-id header is required', 500);
  return { id: userId };
}

const options = { checks: { clawService, internalUser } };
const clawOptions = { checks: { clawService } };

/** GET /internal/canvas/view/:canvasId: the canvas as Markdown, when the acting user can view it. */
export const internalCanvasRead = controller(api.internal.canvas.read, options, async ({ params, access }) => {
  const answer = await readInternalCanvasAs(access.internalUser, params.canvasId);
  if (answer.status !== 200) throw new ContractError(answer.status, answer.body);
  return answer.body;
});

/** PATCH /internal/canvas/view/:canvasId: replaces the canvas's Markdown, when the acting user can edit it. */
export const internalCanvasUpdate = controller(api.internal.canvas.update, options, async ({ params, body, access }) => {
  const answer = await updateInternalCanvasAs(access.internalUser, params.canvasId, body);
  if (answer.status !== 200) throw new ContractError(answer.status, answer.body);
  return answer.body;
});

// ─── Keyed canvases (/internal/canvas/:canvasId/...): claw-auth reads and writes them, ────────
// ─── the backend never decrypts. Actor = `x-user-id`, or the canvas creator for `?as=creator`. ──

/**
 * GET /internal/canvas/:canvasId/content: the DB JSON as ciphertext (keyed) or markdown (legacy); a version from GCS
 * is its object, sealed to claw-auth's lane by the answer step. `forEdit` adds the Y-Sweet state.
 */
export const internalCanvasContent = controller(api.internal.canvas.content, clawOptions, async ({ params, query, headers }) =>
  readInternalCanvasContent(params.canvasId, query, headers['x-user-id'], clawTransitLane({ headers })),
);

/**
 * POST /internal/canvas/:canvasId/write: claw-auth's edit, already encrypted when the canvas is
 * keyed. Y-Sweet first, then the DB JSON with the SDLC side effects. Never plaintext over a blob.
 */
export const internalCanvasWrite = controller(api.internal.canvas.write, clawOptions, async ({ params, query, headers, body }) =>
  writeInternalCanvasContent(params.canvasId, query.as, headers['x-user-id'], body),
);
