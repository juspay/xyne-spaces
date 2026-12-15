import { route } from '../../../core/api-route.js';
import { derive } from '../../../core/extractors.js';
import { unreadableString } from '../../../core/unreadable-string.js';
import { z } from 'zod';

// ─── Workspace join requests (/join-requests/...). ──────────────────────────────────────────
// `request` has no login: the handler finds the requester itself (the pending-login cookie, else
// the workspace JWT cookie) and answers 401 without one. The others are dashboard routes.
// The bodies and query are checked by the handlers (their own 400s), so the contracts take any.
// Refusals: `{ error, message }` (a 401 without a reviewer is `{ error: 'Unauthorized' }`).
// The legacy /community paths (community/index.ts) answer the same with these schemas.

/** A join request as the service answers it (the database row, with the workspace's name and type). */
/** A join request row; its `reviewNote` is sealed (WorkspaceJoinRequest.reviewNote). */
const joinRequestRow = z.looseObject({ reviewNote: unreadableString().nullable().optional() });

/** The query of the org's join request list (`orgId`, `status`), checked by the handler. */
export const joinRequestListQuery = z.object({ orgId: z.unknown().optional(), status: z.unknown().optional() });

/** The org's join requests, for a reviewer. */
export const joinRequestListResponse = z.object({ success: z.literal(true), requests: z.array(joinRequestRow) });

/** A join request made (202): the new or the existing open request. */
export const joinRequestCreatedResponse = z.object({
  success: z.literal(true),
  status: z.string(),
  workspaceId: z.string(),
  joinRequest: z.object({ id: z.string(), status: z.string(), isExisting: z.boolean() }),
});

/** A review's body (`action`: APPROVE or REJECT, checked by the handler; `reviewNote`, sealed). */
export const joinRequestReviewBody = z.object({ action: z.unknown().optional(), reviewNote: unreadableString().optional() });
/** An empty note is stored as none: decided on `textIsEmpty`. */
export const joinRequestReviewFacts = { reviewNote: { textIsEmpty: derive.textIsEmpty } } as const;

/** A join request reviewed (`action`: APPROVE or REJECT, optional `reviewNote`). */
export const joinRequestReviewedResponse = z.object({
  success: z.literal(true),
  status: z.string(),
  request: joinRequestRow,
  approved: z.boolean(),
});

/** `/join-requests`. Key order is the mount order. */
export const joinRequests = route('/join-requests', {
  /** GET /join-requests?orgId=&status= : the org's join requests (an org reviewer only). */
  list: {
    method: 'GET',
    path: '',
    query: joinRequestListQuery,
    response: joinRequestListResponse,
  },
  /** POST /join-requests/:workspaceId : ask to join a workspace (202). */
  request: {
    method: 'POST',
    path: '/:workspaceId',
    params: z.object({ workspaceId: z.string() }),
    body: z.unknown(),
    response: joinRequestCreatedResponse,
  },
  /** POST /join-requests/:workspaceId/:requestId/review : approve or reject a pending request. */
  review: {
    method: 'POST',
    path: '/:workspaceId/:requestId/review',
    params: z.object({ workspaceId: z.string(), requestId: z.string() }),
    body: joinRequestReviewBody,
    sourceToDerived: joinRequestReviewFacts,
    response: joinRequestReviewedResponse,
  },
});
