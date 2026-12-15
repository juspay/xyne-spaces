import { route } from '../../../core/api-route.js';
import { z } from 'zod';
import {
  joinRequestCreatedResponse,
  joinRequestListQuery,
  joinRequestListResponse,
  joinRequestReviewBody,
  joinRequestReviewFacts,
  joinRequestReviewedResponse,
} from '../join-requests/index.js';

// ─── Legacy join request paths (/community/...). ────────────────────────────────────────────
// The paths the mobile app and older desktop bundles still call; remove once they have moved to
// /join-requests (join-requests/index.ts). Same handlers, logins and answers as there.

/** `/community`. Key order is the mount order: the literal `/join-requests` before `/:workspaceId`. */
export const community = route('/community', {
  /** GET /community/join-requests (as GET /join-requests). */
  joinRequests: {
    method: 'GET',
    path: '/join-requests',
    query: joinRequestListQuery,
    response: joinRequestListResponse,
  },
  /** POST /community/:workspaceId/join (as POST /join-requests/:workspaceId), no login. */
  join: {
    method: 'POST',
    path: '/:workspaceId/join',
    params: z.object({ workspaceId: z.string() }),
    body: z.unknown(),
    response: joinRequestCreatedResponse,
  },
  /** POST /community/:workspaceId/join-requests/:requestId/review (as POST /join-requests/:workspaceId/:requestId/review). */
  review: {
    method: 'POST',
    path: '/:workspaceId/join-requests/:requestId/review',
    params: z.object({ workspaceId: z.string(), requestId: z.string() }),
    body: joinRequestReviewBody,
    sourceToDerived: joinRequestReviewFacts,
    response: joinRequestReviewedResponse,
  },
});
