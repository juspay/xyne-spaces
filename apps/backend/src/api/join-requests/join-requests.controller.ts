// Disabled: invitation is the only way to join an organisation and a workspace.
// The whole join request flow is commented out below; restore it with its routes and contracts.

// import { WorkspaceJoinRequestAction, type WorkspaceJoinRequestAction as WorkspaceJoinRequestActionType, WorkspaceJoinRequestStatus } from '@xyne/shared';
// import { api, type RouteBody } from '@xyne/spec';
// import { ContractError, controller } from '@/framework/api';
// import type { AuthenticatedUser } from '@/types/express';
// import { workspaceJoinRequestService } from '@/services/workspaceJoinRequestService';
// import { logger } from '@/utils/logger';
// import { verifyPendingAuthToken } from '@/auth/core/tokens/pendingAuthToken';
// import { PENDING_AUTH_COOKIE, readWorkspaceJwt } from '@/auth/core/sessions/accessTokenService';
// import type { CookieRequest } from '@/utils/publicUrls';
// import { requestWorkspaceJoinInNamedWorkspace } from '@/bypassAcl/apiRouteServices';
//
// /**
 // * Workspace join requests (controllers/workspaceJoinRequestController.ts and routes/joinRequests.ts
 // * before): /join-requests, and the legacy /community paths the mobile app and older desktop
 // * bundles still call, with the same handlers.
 // */
//
// /** A service error's own status (`statusCode`), else 500. */
// function statusOf(error: unknown): number {
  // return (error as Error & { statusCode?: number }).statusCode ?? 500;
// }
//
// /**
 // * The requester: the pending-login cookie's email, else (already signed in) the workspace JWT
 // * cookie's (xs is only sent to /auth/refresh-session). An expired JWT reads as not signed in; the
 // * client refreshes on 401.
 // */
// function resolveRequesterEmail(req: CookieRequest): string | null {
  // const pendingAuthCookie = req.cookies?.[PENDING_AUTH_COOKIE];
  // const pendingEmail = pendingAuthCookie ? verifyPendingAuthToken(pendingAuthCookie)?.email : undefined;
  // if (pendingEmail) return pendingEmail;
//
  // const jwtRead = readWorkspaceJwt(req);
  // return jwtRead.status === 'valid' ? jwtRead.payload.email : null;
// }
//
// /** POST /join-requests/:workspaceId and /community/:workspaceId/join: no login, 202. */
// async function requestJoin(workspaceId: string, req: CookieRequest) {
  // try {
    // if (!workspaceId) {
      // throw new ContractError(400, { error: 'Missing required fields', message: 'workspaceId is required' });
    // }
//
    // const email = resolveRequesterEmail(req);
    // if (!email) {
      // throw new ContractError(401, {
        // error: 'Unauthorized',
        // message: 'Login is required before requesting to join a workspace',
      // });
    // }
//
    // // The requester has no login in this workspace yet; the request is about the workspace it names.
    // const joinRequest = await requestWorkspaceJoinInNamedWorkspace(workspaceId, email);
//
    // return {
      // success: true as const,
      // status: joinRequest.status,
      // workspaceId,
      // joinRequest,
    // };
  // } catch (error) {
    // if (error instanceof ContractError) throw error;
    // const statusCode = statusOf(error);
    // logger.error('[WorkspaceJoinRequestController] Failed to request workspace join:', error);
    // throw new ContractError(statusCode, {
      // error: statusCode >= 500 ? 'Failed to request workspace join' : 'Workspace join request failed',
      // message: error instanceof Error ? error.message : 'Unknown error',
    // });
  // }
// }
//
// /** GET /join-requests and /community/join-requests: the org's join requests, for a reviewer. */
// async function listOrgJoinRequests(query: { orgId?: unknown; status?: unknown }, user: AuthenticatedUser | undefined) {
  // try {
    // const orgId = typeof query.orgId === 'string' ? query.orgId : undefined;
    // const status = typeof query.status === 'string' ? query.status : undefined;
    // const reviewerUserId = user?.id;
//
    // if (!orgId) {
      // throw new ContractError(400, {
        // error: 'Missing required fields',
        // message: 'orgId is required',
      // });
    // }
//
    // if (!reviewerUserId) {
      // throw new ContractError(401, { error: 'Unauthorized' });
    // }
//
    // const requests = await workspaceJoinRequestService.listOrgJoinRequests({
      // orgId,
      // reviewerUserId,
      // status,
    // });
//
    // return { success: true as const, requests: requests.map(request => ({ ...request })) };
  // } catch (error) {
    // if (error instanceof ContractError) throw error;
    // const statusCode = statusOf(error);
    // logger.error('[WorkspaceJoinRequestController] Failed to list organization join requests:', error);
    // throw new ContractError(statusCode, {
      // error:
        // statusCode >= 500 ? 'Failed to list organization join requests' : 'Join request lookup failed',
      // message: error instanceof Error ? error.message : 'Unknown error',
    // });
  // }
// }
//
// /** POST /join-requests/:workspaceId/:requestId/review and its /community path: approve or reject. */
// async function reviewJoinRequest(
  // params: { workspaceId: string; requestId: string },
  // body: RouteBody<typeof api.joinRequests.review>,
  // /** Facts of the sealed note: none (or textIsEmpty) means no note. */
  // reviewNoteFacts: { textIsEmpty: boolean } | undefined,
  // user: AuthenticatedUser | undefined,
// ) {
  // try {
    // const { workspaceId, requestId } = params;
    // const action = body.action as WorkspaceJoinRequestActionType | undefined;
    // const reviewNote = reviewNoteFacts && !reviewNoteFacts.textIsEmpty ? body.reviewNote : undefined;
    // const reviewerUserId = user?.id;
//
    // if (!workspaceId || !requestId) {
      // throw new ContractError(400, {
        // error: 'Missing required fields',
        // message: 'workspaceId and requestId are required',
      // });
    // }
//
    // if (!reviewerUserId) {
      // throw new ContractError(401, { error: 'Unauthorized' });
    // }
//
    // if (!action || !Object.values(WorkspaceJoinRequestAction).includes(action)) {
      // throw new ContractError(400, {
        // error: 'Invalid action',
        // message: 'action must be APPROVE or REJECT',
      // });
    // }
//
    // const request = await workspaceJoinRequestService.reviewJoinRequest({
      // workspaceId,
      // requestId,
      // reviewerUserId,
      // action,
      // reviewNote,
    // });
//
    // return {
      // success: true as const,
      // status: request.status,
      // request: { ...request },
      // approved: request.status === WorkspaceJoinRequestStatus.APPROVED,
    // };
  // } catch (error) {
    // if (error instanceof ContractError) throw error;
    // const statusCode = statusOf(error);
    // logger.error('[WorkspaceJoinRequestController] Failed to review join request:', error);
    // throw new ContractError(statusCode, {
      // error: statusCode >= 500 ? 'Failed to review join request' : 'Join request review failed',
      // message: error instanceof Error ? error.message : 'Unknown error',
    // });
  // }
// }
//
// /** GET /join-requests?orgId=&status=, session login. */
// export const listJoinRequests = controller(api.joinRequests.list, async ({ query, user }) =>
  // listOrgJoinRequests(query, user),
// );
//
// /** POST /join-requests/:workspaceId, no login (the requester comes from the cookies): 202. */
// export const requestJoinWorkspace = controller(api.joinRequests.request, async (input, reply) => {
  // const answer = await requestJoin(input.params.workspaceId, input);
  // reply.status(202);
  // return answer;
// });
//
// /** POST /join-requests/:workspaceId/:requestId/review, session login. */
// export const reviewJoinRequestRoute = controller(api.joinRequests.review, async ({ params, body, derived, user }) =>
  // reviewJoinRequest(params, body, derived?.fields.reviewNote, user),
// );
//
// /** GET /community/join-requests (legacy GET /join-requests), session login. */
// export const communityJoinRequests = controller(api.community.joinRequests, async ({ query, user }) =>
  // listOrgJoinRequests(query, user),
// );
//
// /** POST /community/:workspaceId/join (legacy POST /join-requests/:workspaceId), no login: 202. */
// export const communityJoin = controller(api.community.join, async (input, reply) => {
  // const answer = await requestJoin(input.params.workspaceId, input);
  // reply.status(202);
  // return answer;
// });
//
// /** POST /community/:workspaceId/join-requests/:requestId/review (legacy review path), session login. */
// export const communityReviewJoinRequest = controller(api.community.review, async ({ params, body, derived, user }) =>
  // reviewJoinRequest(params, body, derived?.fields.reviewNote, user),
// );

export {};
