import { api } from '@xyne/shared';
import { readCanvasAs, updateCanvasAs } from '@/controllers/canvasController';
import { ContractError, controller, type CheckInput } from '@/framework/api';
import { AppError } from '@/middleware/errorHandler';

// ─── Internal canvas read/update (/internal/canvas/view/:canvasId): S2S key, for Claw's MCP ─────
// ─── tools. They act for the user named by `x-user-id`, with the SDK route's answers. ──────────

/**
 * The acting user from `x-user-id` (the Express route's attachInternalUser). Without it the
 * app's errorHandler answered a 500 with this message, as it still does.
 */
async function internalUser(input: CheckInput<unknown>): Promise<{ id: string }> {
  const userId = input.headers['x-user-id'] as string | undefined;
  if (!userId) throw new AppError('x-user-id header is required', 500);
  return { id: userId };
}

const options = { checks: { internalUser } };

/** GET /internal/canvas/view/:canvasId: the canvas as Markdown, when the acting user can view it. */
export const internalCanvasRead = controller(api.internal.canvas.read, options, async ({ params, access }) => {
  const answer = await readCanvasAs(access.internalUser, params.canvasId);
  if (answer.status !== 200) throw new ContractError(answer.status, answer.body);
  return answer.body;
});

/** PATCH /internal/canvas/view/:canvasId: replaces the canvas's Markdown, when the acting user can edit it. */
export const internalCanvasUpdate = controller(api.internal.canvas.update, options, async ({ params, body, access }) => {
  const answer = await updateCanvasAs(access.internalUser, params.canvasId, body);
  if (answer.status !== 200) throw new ContractError(answer.status, answer.body);
  return answer.body;
});
