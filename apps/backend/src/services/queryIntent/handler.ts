import type { IncomingHttpHeaders } from 'node:http';
// import { Request, Response } from 'express';
import { classifyQueryIntent } from './index';
import { cacContextOf } from '@/services/cacConfigService';
import type { AuthenticatedUser } from '@/types/express';

/** The intent answer: its status and JSON body (the handler sends it; the typed controller returns it). */
export type QueryIntentAnswer = { status: number; body: { success: boolean; error?: string; data?: unknown } };

/** The classification behind GET /api/vespaSearch/intent, for a checked `q`, the caller and the request headers (`x-route-env`). */
export const queryIntentFor = async (
  q: string,
  user: AuthenticatedUser | undefined,
  headers: Readonly<IncomingHttpHeaders>,
): Promise<QueryIntentAnswer> => {
  const userId = user?.id;
  const workspaceId = user?.workspaceId;
  if (!userId) {
    return { status: 401, body: { success: false, error: 'Unauthorized' } };
  }
  if (!workspaceId) {
    return { status: 403, body: { success: false, error: 'Forbidden: workspace context required' } };
  }

  const intent = await classifyQueryIntent(q, {
    userId,
    workspaceId,
    cac: cacContextOf(user, headers),
  });
  return { status: 200, body: { success: true, data: intent } };
};

// DISABLED: route removed (GET /api/vespaSearch/intent); kept for reference. Re-enable by uncommenting.
// /** GET /api/vespaSearch/intent?q= → `{ success, data: QueryIntent | null }` */
// export const queryIntentHandler = async (req: Request, res: Response): Promise<void> => {
//   const { status, body } = await queryIntentFor(req.query.q as string, (req as any).user, req.headers);
//   res.status(status).json(body);
// };
