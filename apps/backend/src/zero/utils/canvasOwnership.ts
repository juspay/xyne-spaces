import { zql } from '../queries';
import type { UnreadableTransaction } from '../unreadableTransaction';

/** Refuses a canvas the user did not create, with the same error as one that does not exist. */
export async function assertOwnCanvas(
  tx: UnreadableTransaction,
  canvasId: string,
  user: { sub: string; workspaceId: string },
): Promise<void> {
  const canvas = await tx.run(zql.canvases.where('id', canvasId).one());
  if (canvas?.workspaceId !== user.workspaceId || canvas.createdBy !== user.sub) {
    throw new Error('Canvas not found');
  }
}
