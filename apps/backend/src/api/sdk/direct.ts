// DISABLED: route removed (/api/sdk); kept for reference. Re-enable by uncommenting.
export {};
// /**
//  * Direct API operations: everything that is not a Zero catalog query or mutator.
//  *
//  * These are the gaps in the catalog — server-side sequence allocation, multipart
//  * uploads, and Vespa search. Each one already exists as a product controller
//  * that the app itself calls, and each owns behaviour it would be reckless to
//  * fork: sequence allocation, file storage, permission filtering, mail dedupe,
//  * ranking. So none of it is reimplemented here. A route names a controller, and
//  * `callController` runs it.
//  *
//  * Controllers write their own Express response, so they are invoked through a
//  * capturing stub: the body is intercepted, then re-emitted in the SDK shape with
//  * failures translated into the SDK error envelope. The product routes those
//  * controllers also serve are untouched.
//  *
//  * Authentication: Cookie-based auth via authMiddleware (same as dashboard).
//  */
//
// import type { NextFunction, Request, RequestHandler, Response } from 'express';
// import { z, type ZodTypeAny } from 'zod';
// import { AccessType, BoardType, MAX_RULES, NotificationStatus } from '@xyne/shared';
// import { api, type AnyRouteContract } from '@xyne/spec';
// import { searchQuerySchema, searchSchemaQuerySchema } from './schemas/search';
// import { db } from '@/database/client';
// import type { AuthData } from '@/zero/mutators';
// import { ConversationController } from '@/controllers/conversationController';
// import { TicketController } from '@/controllers/ticketController';
// import { AttachmentController } from '@/controllers/attachmentController';
// import { DraftAttachmentController } from '@/controllers/draftAttachmentController';
// import { callTyped, ContractError, typedRateLimit, type TypedAnswer } from '@/framework/api';
// import { customEmojiController } from '@/controllers/customEmojiController';
// import { CanvasController } from '@/controllers/canvasController';
// import { serveDeskReportForSdk } from '@/api/desk-report/desk-report.controller';
// import { repositories } from '@/database/repositories/index';
// import { MessageAttachmentRepository } from '@/database/repositories/messageAttachmentRepository';
// import { authorize } from '@/middleware/authorize';
// import { notificationService } from '@/services/notificationService';
// import { RadarActionError, radarManualActions } from '@/services/radar/radarManualActions';
// import { radarFeedService } from '@/services/radar/radarFeedService';
// import { radarRuleStore } from '@/services/radar/radarRuleStore';
// import { canReadTicket } from '@/services/subTicketLinkService';
// import { channelsDeskTicketsForThreads } from '@/channelsDesk/desk';
// import { cleanConditions, parsePageQuery } from '@/services/radar/radarInput';
// import { schemaHandler } from '@/services/vespaSearch/schemaHandler';
// import {
//   getS2SClawRunStatus,
//   listScopedClawAgents,
//   ClawAgentNotAvailableError,
//   ClawAgentNotInstalledError,
//   type ScopedClawIdentity,
// } from '@/services/clawAgentService';
// import {
//   callConnectorTool,
//   listConnectorTools,
//   listConnectors,
//   startConnectorConnect,
//   type ConnectorViewer,
//   ConnectorNotConnectedError,
//   ConnectorNotFoundError,
//   ConnectorValidationError,
//   ConnectorRateLimitedError,
//   ConnectorWriteToolError,
// } from '@/services/clawConnectorsService';
// import { uploadDraftAttachmentFiles, uploadMultiple, uploadSingle } from '@/middleware/upload';
// import { config } from '@/config/env';
// import { SdkApiError } from './errors';
// import { sessionCookie } from './claw/session';
// import { handle } from './handler';
//
// const conversationController = new ConversationController();
// const ticketController = new TicketController();
// const attachmentController = new AttachmentController();
// const draftAttachmentController = new DraftAttachmentController();
// // Constructed the way routes/canvas.ts constructs it.
// const canvasController = new CanvasController(new MessageAttachmentRepository());
//
// /**
//  * Build SDK auth data from req.user (set by authMiddleware).
//  * Fetches orgId from the database since it's not available on req.user.
//  */
// /**
//  * Who a Claw call acts as.
//  *
//  * `orgId` is passed explicitly rather than left for claw-auth to derive: it
//  * derives one from a session cookie, and a bearer-authenticated SDK caller has
//  * no cookie to derive it from. Without it the roster is not narrowed to one
//  * org and the same agent comes back once per org the user belongs to.
//  *
//  * A session caller's cookie is sent too, built from the token the login verified
//  * (`sessionCookie`), never the request's own Cookie header: with a Bearer session
//  * that header can belong to another session, whose org claw-auth would then use.
//  */
// function clawIdentity(req: Request, authData: AuthData): ScopedClawIdentity {
//   const cookie = sessionCookie(req);
//   return {
//     userId: authData.sub,
//     ...(authData.orgId ? { orgId: authData.orgId } : {}),
//     ...(authData.workspaceId ? { workspaceId: authData.workspaceId } : {}),
//     ...(cookie ? { cookie } : {}),
//   };
// }
//
// export async function buildAuthData(req: Request): Promise<AuthData> {
//   const user = req.user;
//   if (!user) {
//     throw new SdkApiError('unauthenticated', 'Missing authenticated principal.');
//   }
//
//   // Fetch orgId from orgMember table (not available on req.user)
//   const orgMember = await db.orgMember.findUnique({
//     where: { memberId: user.memberId },
//     select: { orgId: true },
//   });
//
//   if (!orgMember) {
//     throw new SdkApiError('unauthenticated', 'Organization membership not found.');
//   }
//
//   return {
//     sub: user.id,
//     email: user.email,
//     name: user.name,
//     displayName: user.displayName ?? undefined,
//     workspaceId: user.workspaceId,
//     orgId: orgMember.orgId,
//     role: user.role,
//     orgRole: user.orgRole,
//     memberId: user.memberId,
//   };
// }
//
// /**
//  * A product controller: writes its response rather than returning it. Some
//  * return the `res` they wrote to; that value is ignored.
//  */
// type Controller = (req: Request, res: Response) => Promise<unknown> | void;
//
// /** A service function: returns its payload, so nothing needs capturing. */
// type Service = (req: Request, authData: AuthData) => Promise<unknown>;
//
// /**
//  * A check that runs before the handler and throws an `SdkApiError` to refuse.
//  *
//  * For the routes whose product counterpart is protected by something that does
//  * not apply under /api/sdk — a URL-keyed ACL, or nothing at all — so the
//  * protection is restated here rather than assumed.
//  */
// type Guard = (req: Request) => Promise<void>;
//
// interface BaseRoute {
//   readonly method: 'get' | 'post' | 'put' | 'patch' | 'delete';
//   /** Express path relative to the /api/sdk mount. */
//   readonly path: string;
//   /** Route-local parsing, such as multipart handling. */
//   readonly middleware?: readonly RequestHandler[];
//   /** Validates and coerces the query string before the handler sees it. */
//   readonly query?: ZodTypeAny;
//   /** Validates and coerces the body before the handler sees it. */
//   readonly body?: ZodTypeAny;
//   /** Adjust the query the controller receives. */
//   readonly mapQuery?: (query: Record<string, unknown>) => Record<string, unknown>;
//   /** Adjust the body the controller receives. */
//   readonly mapBody?: (body: unknown) => unknown;
//   /** Unwrap the controller's envelope into the SDK's response shape. */
//   readonly unwrap?: (body: unknown) => unknown;
//   /** Run in order before the handler; any of them may refuse the request. */
//   readonly guards?: readonly Guard[];
// }
//
// /**
//  * A route is backed by one of two things, never both: a product controller that
//  * writes an Express response, or a service function that returns a value.
//  */
// export type DirectRoute =
//   | (BaseRoute & { readonly controller: Controller; readonly service?: never; readonly typed?: never })
//   | (BaseRoute & { readonly service: Service; readonly controller?: never; readonly typed?: never })
//   | (BaseRoute & { readonly typed: TypedHandler; readonly controller?: never; readonly service?: never });
//
// /**
//  * A route served by the product's typed route itself (callTyped): its request check, its access
//  * checks (its routers' included), its controller and its answer check, so the SDK and the product
//  * cannot drift. A `ContractError` becomes the SDK error envelope exactly as a controller's 4xx/5xx
//  * does.
//  */
// interface TypedHandler {
//   readonly contract: AnyRouteContract;
// }
//
// /** A query-string parameter the desk metrics controller decodes as a JSON array of strings. */
// const jsonStringArrayParam = z
//   .string()
//   .refine((raw) => {
//     try {
//       const parsed: unknown = JSON.parse(raw);
//       return Array.isArray(parsed) && parsed.every((v) => typeof v === 'string');
//     } catch {
//       return false;
//     }
//   }, 'Must be a JSON-encoded array of strings.')
//   .optional();
//
// /**
//  * The desk metrics filters, as `parseMetricsQuery` reads them from the query
//  * string. The controller silently drops malformed JSON; this refuses it, so a
//  * filter the caller meant is never ignored.
//  */
// const deskMetricsQuery = z.object({
//   timeRange: z
//     .string()
//     .regex(/^\d+_\d+$/, 'Use startMs_endMs.')
//     .optional(),
//   dateBasis: z.enum(['created', 'active']).optional(),
//   assigneeIds: jsonStringArrayParam,
//   stageNames: jsonStringArrayParam,
//   priorities: jsonStringArrayParam,
//   userGroupIds: jsonStringArrayParam,
//   tagValues: jsonStringArrayParam,
//   aiCategories: jsonStringArrayParam,
//   customFieldKeys: jsonStringArrayParam,
//   customFieldPerKeyFilters: z
//     .string()
//     .refine((raw) => {
//       try {
//         const parsed: unknown = JSON.parse(raw);
//         return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed);
//       } catch {
//         return false;
//       }
//     }, 'Must be a JSON-encoded object.')
//     .optional(),
// });
//
// /** A connector's `McpServer.type`, as it appears in `/connectors/:type/...`. */
// const CONNECTOR_TYPE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
//
// function connectorType(req: Request): string {
//   const type = req.params['type'];
//   if (!type || !CONNECTOR_TYPE.test(type)) {
//     throw new SdkApiError('validation_failed', 'Invalid connector type.');
//   }
//   return type;
// }
//
// const connectorCallBody = z
//   .object({
//     tool: z.string().min(1).max(200),
//     args: z.record(z.string(), z.unknown()).optional(),
//   })
//   .strict();
//
// const connectorConnectBody = z
//   .object({
//     returnTo: z.string().url().max(2048).optional(),
//   })
//   .strict();
//
// /**
//  * Where the browser lands after an OAuth consent: the dashboard that made the
//  * request. claw-auth re-validates it against its own allowlist regardless.
//  */
// function defaultReturnTo(req: Request): string {
//   const origin = req.headers.origin;
//   if (origin && /^https?:\/\//.test(origin)) return origin;
//   return config.frontendUrl;
// }
//
// /** The dashboard's connector page, where credential-form connectors are set up. */
// /** The viewer, as Spaces knows them; claw-auth maps this to their Claw user. */
// function connectorViewer(authData: AuthData): ConnectorViewer {
//   return { spacesUserId: authData.sub, ...(authData.workspaceId ? { workspaceId: authData.workspaceId } : {}) };
// }
//
// function connectorSettingsUrl(authData: AuthData, type: string): string {
//   const base = config.frontendUrl.replace(/\/+$/, '');
//   return `${base}/${encodeURIComponent(authData.workspaceId)}/ai/library/mcp/${encodeURIComponent(type)}`;
// }
//
// /** `GET /notifications`: the product route's paging, with its 100-row cap as a bound. */
// const notificationListQuery = z.object({
//   page: z.coerce.number().int().min(1).optional(),
//   limit: z.coerce.number().int().min(1).max(100).optional(),
//   status: z.nativeEnum(NotificationStatus).optional(),
// });
//
// // Kept as a string: the typed route's contract reads `limit` as a query string.
// const dailyBriefLimitQuery = z.object({
//   limit: z
//     .string()
//     .regex(/^\d+$/)
//     .refine((v) => Number(v) >= 1, 'Must be at least 1.')
//     .optional(),
// });
//
// export const DIRECT_ROUTES: readonly DirectRoute[] = [
//   {
//     method: 'post',
//     path: '/channels',
//     typed: { contract: api.channels.create },
//   },
//   {
//     method: 'post',
//     path: '/channels/check-duplicate',
//     typed: { contract: api.channels.checkDuplicate },
//   },
//   /**
//    * Channels desk tickets for the caller's own threads: status fields only, and only for threads the caller
//    * can open. Refused if any thread isn't theirs.
//    */
//   {
//     method: 'post',
//     path: '/channels-desk/tickets',
//     body: z.object({ conversationIds: z.array(z.string().min(1)).min(1).max(100) }),
//     service: async (req, authData) => {
//       const { conversationIds } = req.body as { conversationIds: string[] };
//       const tickets = await channelsDeskTicketsForThreads(authData.workspaceId, conversationIds);
//       if (!tickets) throw new SdkApiError('forbidden', 'One or more of these conversations are not yours to read.');
//       return { tickets };
//     },
//   },
//   {
//     method: 'post',
//     path: '/tickets',
//     middleware: [uploadMultiple],
//     controller: ticketController.createTicket,
//     guards: [ticketStageGuard],
//     // Multipart turns every field into a string; these two arrive as JSON.
//     mapBody: (body) => reviveJsonFields(body, ['metadata', 'dynamicFields']),
//   },
//   {
//     method: 'post',
//     path: '/channels/:channelId/conversations',
//     middleware: [uploadMultiple],
//     controller: conversationController.createConversation,
//   },
//   {
//     method: 'post',
//     path: '/attachments',
//     middleware: [uploadMultiple],
//     controller: attachmentController.uploadAttachments.bind(attachmentController),
//   },
//   {
//     method: 'post',
//     path: '/draft-attachments',
//     middleware: [uploadDraftAttachmentFiles],
//     controller: draftAttachmentController.uploadDraftAttachment.bind(draftAttachmentController),
//   },
//
//   /*
//    * Calls. The room is provisioned and the media token minted by the calls
//    * controller, so starting, joining and leaving a call live here rather than in
//    * the catalog. Also reached by operation id: `calls.initiate`, `calls.join` and
//    * `calls.leave` resolve to these routes (see v1/mapper.ts). The product's typed
//    * routes serve them: join is workspace-scoped there (the call link is the
//    * invitation), and the media key is encrypted to this session's transit key.
//    */
//   { method: 'post', path: '/calls/initiate', typed: { contract: api.calls.initiate }, unwrap: unwrapEnvelope },
//   { method: 'post', path: '/calls/join', typed: { contract: api.calls.join }, unwrap: unwrapEnvelope },
//   { method: 'post', path: '/calls/:callId/leave', typed: { contract: api.calls.call.leave }, unwrap: unwrapEnvelope },
//   {
//     method: 'get',
//     path: '/search',
//     // The product's typed GET /vespaSearch: its checks, and its contract opens the hits' sealed text.
//     typed: { contract: api.vespaSearch.search },
//     query: searchQuerySchema,
//     // The handler rejects an absent `q` even though it supports filter-only
//     // searches behind an explicit flag. Set the flag so callers can omit `q`.
//     mapQuery: (query) => {
//       const q = typeof query['q'] === 'string' ? query['q'] : '';
//       return q ? { ...query, q } : { ...query, q, filterOnly: 'true' };
//     },
//     unwrap: unwrapEnvelope,
//   },
//   {
//     method: 'get',
//     path: '/search/schema',
//     controller: schemaHandler,
//     query: searchSchemaQuerySchema,
//     unwrap: unwrapEnvelope,
//   },
//
//   /**
//    * Who the authenticated user is, from the session `authMiddleware` verified.
//    */
//   {
//     method: 'get',
//     path: '/me',
//     service: async (_req, authData) => {
//       return {
//         id: authData.sub,
//         email: authData.email,
//         name: authData.name,
//         displayName: authData.displayName ?? null,
//         workspaceId: authData.workspaceId,
//         orgId: authData.orgId,
//         memberId: authData.memberId,
//         role: authData.role,
//         orgRole: authData.orgRole,
//       };
//     },
//   },
//
//   /*
//    * Claw through Spaces rather than reached directly: `clawAgentService` speaks
//    * to claw-auth with the deployment's own service credential, so a caller needs
//    * no second login. Read-only: the SDK can't start a run, which needs a
//    * passkey-approved browser (or a scheduled job's delegation).
//    */
//   {
//     method: 'get',
//     path: '/claw/agents',
//     // Scoped to the acting user; see clawIdentity.
//     service: async (req, authData) => listScopedClawAgents(clawIdentity(req, authData)),
//   },
//   {
//     method: 'get',
//     path: '/claw/runs/:sessionId',
//     service: async (req, authData) => {
//       const sessionId = req.params['sessionId'];
//       if (!sessionId) throw new SdkApiError('validation_failed', 'sessionId is required.');
//       const status = await getS2SClawRunStatus(sessionId, authData.sub);
//       if (!status) throw SdkApiError.notFound('Claw run');
//       return status;
//     },
//   },
//
//   /*
//    * Connectors: an app reads external data through the VIEWER's own claw-auth
//    * connection (personal, or the org's shared one). The call is relayed to
//    * claw-auth, which runs the MCP tool server-side, so the credential never
//    * reaches the app. Read-only in v1 — write tools are refused with 403.
//    */
//   {
//     method: 'get',
//     path: '/connectors',
//     service: async (_req, authData) => ({ connectors: await listConnectors(connectorViewer(authData)) }),
//   },
//   {
//     method: 'get',
//     path: '/connectors/:type/tools',
//     service: async (req, authData) => ({
//       tools: await listConnectorTools(connectorViewer(authData), connectorType(req)),
//     }),
//   },
//   {
//     method: 'post',
//     path: '/connectors/:type/call',
//     body: connectorCallBody,
//     service: async (req, authData) => {
//       const type = connectorType(req);
//       const input = connectorCallBody.parse(req.body);
//       return callConnectorTool(connectorViewer(authData), type, input.tool, input.args ?? {});
//     },
//   },
//   {
//     method: 'post',
//     path: '/connectors/:type/connect',
//     body: connectorConnectBody,
//     service: async (req, authData) => {
//       const type = connectorType(req);
//       const input = connectorConnectBody.parse(req.body);
//       return startConnectorConnect(connectorViewer(authData), type, {
//         returnTo: input.returnTo ?? defaultReturnTo(req),
//         settingsUrl: connectorSettingsUrl(authData, type),
//       });
//     },
//   },
//
//   /*
//    * The caller: personalization weights, people search, and DMs.
//    */
//   {
//     method: 'get',
//     path: '/me/affinity',
//     typed: { contract: api.users.myAffinity },
//   },
//   {
//     method: 'get',
//     path: '/users/search',
//     // Kept as strings: the typed route's contract reads limit and offset as query strings.
//     query: z.object({
//       q: z.string().min(1),
//       limit: z
//         .string()
//         .regex(/^\d+$/)
//         .refine((v) => Number(v) >= 1 && Number(v) <= 100, 'Must be between 1 and 100.')
//         .optional(),
//       offset: z.string().regex(/^\d+$/).optional(),
//     }),
//     typed: { contract: api.users.search },
//     unwrap: unwrapUserSearch,
//   },
//   {
//     method: 'get',
//     path: '/me/dms',
//     typed: { contract: api.users.dms },
//   },
//   {
//     method: 'post',
//     path: '/me/dms',
//     typed: { contract: api.users.createDm },
//     body: z.object({
//       participantIds: z.array(z.string().min(1)).min(1),
//       message: z.string().optional(),
//       forwardedMessage: z
//         .object({ originalMessageId: z.string().min(1), optionalMessage: z.string().optional() })
//         .optional(),
//       silent: z.boolean().optional(),
//     }),
//   },
//
//   /*
//    * Notifications: the caller's in-app notification inbox and preferences.
//    * Reads that are a single service call go to the service; the rest reuse the
//    * controller, which also clears channel/thread unread state on markAsRead.
//    */
//   {
//     method: 'get',
//     path: '/notifications',
//     query: notificationListQuery,
//     service: async (req, authData) => {
//       const { page, limit, status } = notificationListQuery.parse(req.query);
//       return notificationService.getUserNotifications(authData.sub, {
//         page: page ?? 1,
//         limit: limit ?? 20,
//         ...(status ? { status } : {}),
//       });
//     },
//   },
//   {
//     method: 'get',
//     path: '/notifications/unread-count',
//     service: async (_req, authData) => ({
//       count: await notificationService.getUnreadCount(authData.sub),
//     }),
//   },
//   {
//     method: 'get',
//     path: '/notifications/workspace-counts',
//     typed: { contract: api.notifications.workspaceCounts },
//   },
//   {
//     method: 'patch',
//     path: '/notifications/mark-all-read',
//     service: async (_req, authData) => {
//       await notificationService.markAllAsRead(authData.sub);
//       return {};
//     },
//   },
//   {
//     method: 'patch',
//     path: '/notifications/:id/read',
//     typed: { contract: api.notifications.read },
//     body: z.object({
//       channelId: z.string().min(1).optional(),
//       conversationId: z.string().min(1).optional(),
//     }),
//     unwrap: unwrapEnvelope,
//   },
//   {
//     method: 'patch',
//     path: '/notifications/:id/dismiss',
//     typed: { contract: api.notifications.dismiss },
//     unwrap: unwrapEnvelope,
//   },
//   {
//     method: 'get',
//     path: '/notifications/preferences',
//     typed: { contract: api.notifications.preferences },
//   },
//   {
//     method: 'put',
//     path: '/notifications/preferences',
//     // Validated by the controller against its own preferencesSchema, after it
//     // drops retired notification types — so a stale client still saves.
//     typed: { contract: api.notifications.preferencesSet },
//     unwrap: unwrapEnvelope,
//   },
//
//   /*
//    * Daily brief. Stored and generated by claw-auth; these relay the caller's
//    * request. The org-wide settings write is admin-only, enforced by claw-auth.
//    */
//   {
//     method: 'get',
//     path: '/daily-brief/latest',
//     typed: { contract: api.dailyBrief.latest },
//   },
//   {
//     method: 'get',
//     path: '/daily-brief/history',
//     query: dailyBriefLimitQuery,
//     typed: { contract: api.dailyBrief.history },
//   },
//   {
//     method: 'get',
//     path: '/daily-brief/dates',
//     query: dailyBriefLimitQuery,
//     typed: { contract: api.dailyBrief.dates },
//   },
//   {
//     method: 'get',
//     path: '/daily-brief/by-date/:date',
//     guards: [briefDateGuard],
//     typed: { contract: api.dailyBrief.byDate },
//   },
//   {
//     method: 'get',
//     path: '/daily-brief/config',
//     typed: { contract: api.dailyBrief.config },
//   },
//   {
//     method: 'put',
//     path: '/daily-brief/config',
//     typed: { contract: api.dailyBrief.configSet },
//     body: z.object({
//       enabled: z.boolean().optional(),
//       instructions: z.string().optional(),
//       instructionsEnabled: z.boolean().optional(),
//     }),
//   },
//   {
//     method: 'get',
//     path: '/daily-brief/settings',
//     typed: { contract: api.dailyBrief.settings },
//   },
//   {
//     method: 'put',
//     path: '/daily-brief/settings',
//     typed: { contract: api.dailyBrief.settingsSet },
//     body: z.object({ agentSlug: z.string().min(1).nullable() }),
//   },
//
//   /*
//    * Radar. These call the radar services with the caller's context; query and
//    * rule-condition parsing is in services/radar/radarInput.ts.
//    */
//   {
//     method: 'get',
//     path: '/radar/feed/pending-me',
//     service: async (_req, authData) => ({ threads: await radarFeedService.pendingMe(radarAuth(authData)) }),
//   },
//   {
//     method: 'get',
//     path: '/radar/feed/waiting-on',
//     service: async (_req, authData) => ({ threads: await radarFeedService.waitingOn(radarAuth(authData)) }),
//   },
//   {
//     method: 'get',
//     path: '/radar/feed/pending-others',
//     service: async (req, authData) => {
//       const auth = radarAuth(authData);
//       // Paged when the caller asks for a page; the whole feed otherwise, as on
//       // the product route.
//       if (typeof req.query['page'] === 'string') {
//         return radarFeedService.pendingOthersPage(auth, parsePageQuery(req.query));
//       }
//       return { threads: await radarFeedService.pendingOthers(auth) };
//     },
//   },
//   {
//     method: 'post',
//     path: '/radar/items/:itemId/resolve',
//     service: async (req, authData) =>
//       radarAction(() => radarManualActions.resolveItem(radarAuth(authData), pathParam(req, 'itemId'))),
//   },
//   {
//     method: 'post',
//     path: '/radar/items/:itemId/dismiss',
//     service: async (req, authData) =>
//       radarAction(() => radarManualActions.dismissItem(radarAuth(authData), pathParam(req, 'itemId'))),
//   },
//   {
//     method: 'get',
//     path: '/radar/rules',
//     service: async (_req, authData) => ({ rules: await radarRuleStore.list(radarAuth(authData)) }),
//   },
//   {
//     method: 'post',
//     path: '/radar/rules',
//     service: async (req, authData) => {
//       const conditions = radarConditions(req);
//       // Counted and written together, as on the product route.
//       const rule = await radarRuleStore.createWithinLimit(radarAuth(authData), conditions, MAX_RULES);
//       if (!rule) throw new SdkApiError('validation_failed', `At most ${MAX_RULES} rules`);
//       return { rule };
//     },
//   },
//   {
//     method: 'patch',
//     path: '/radar/rules/:ruleId',
//     service: async (req, authData) => {
//       const conditions = radarConditions(req);
//       const rule = await radarRuleStore.update(radarAuth(authData), pathParam(req, 'ruleId'), conditions);
//       if (!rule) throw SdkApiError.notFound('Rule');
//       return { rule };
//     },
//   },
//   {
//     method: 'delete',
//     path: '/radar/rules/:ruleId',
//     service: async (req, authData) => {
//       const ruleId = pathParam(req, 'ruleId');
//       if (!(await radarRuleStore.remove(radarAuth(authData), ruleId))) throw SdkApiError.notFound('Rule');
//       return { id: ruleId };
//     },
//   },
//
//   /*
//    * Channels: mention search, member counts and a channel's roster. The roster
//    * controller checks membership itself.
//    */
//   {
//     method: 'get',
//     path: '/channels/search',
//     typed: { contract: api.channels.search },
//     query: z.object({
//       q: z.string().min(1),
//       limit: z.string().regex(/^\d+$/).optional(),
//       types: z.string().optional(),
//     }),
//   },
//   {
//     method: 'post',
//     path: '/channels/member-counts',
//     typed: { contract: api.channels.memberCounts },
//     body: z.object({ channelIds: z.array(z.string()).max(10000) }),
//     unwrap: unwrapEnvelope,
//   },
//   {
//     method: 'get',
//     path: '/channels/:channelId/members',
//     typed: { contract: api.channels.members },
//     unwrap: unwrapEnvelope,
//   },
//
//   /*
//    * Conversations: the caller's thread list, recently visited conversations,
//    * and a conversation looked up by one of its messages.
//    */
//   {
//     method: 'get',
//     path: '/conversations/threads',
//     // Pagination is validated by the typed route, whose controller also decodes the cursor.
//     typed: { contract: api.conversations.threads },
//   },
//   {
//     method: 'get',
//     path: '/conversations/recent-visited',
//     typed: { contract: api.conversations.recentVisited },
//   },
//   {
//     method: 'get',
//     path: '/conversations/by-message/:messageId',
//     typed: { contract: api.conversations.byMessage },
//     guards: [messageAccessGuard],
//   },
//
//   /*
//    * Custom emojis. Creation is multipart with the product route's own upload
//    * middleware and size cap; only the emoji's creator may delete it, which the
//    * controller enforces.
//    */
//   {
//     method: 'get',
//     path: '/emojis',
//     typed: { contract: api.emojis.list },
//     unwrap: (body) => field(body, 'emojis'),
//   },
//   {
//     method: 'get',
//     path: '/emojis/:emojiId',
//     typed: { contract: api.emojis.get },
//     unwrap: (body) => field(body, 'emoji'),
//   },
//   {
//     method: 'post',
//     path: '/emojis',
//     middleware: [uploadSingle({ maxBytes: 256 * 1024, nameAfterNewRow: true })],
//     controller: customEmojiController.createCustomEmoji,
//     unwrap: (body) => field(body, 'emoji'),
//   },
//   {
//     method: 'delete',
//     path: '/emojis/:emojiId',
//     typed: { contract: api.emojis.delete },
//     unwrap: () => ({}),
//   },
//
//   /*
//    * Canvases created from markdown, file uploads into a canvas, and labels.
//    * Edit access for uploads and label writes is checked by the controller.
//    */
//   {
//     method: 'post',
//     path: '/canvases/create',
//     controller: canvasController.createCanvas,
//     // No sdlcFolderId: SDLC is not exposed, and the schema strips it.
//     body: z.object({
//       title: z.string().min(1),
//       // none from a transit client: it seals the content itself, with the PATCH below.
//       markdown: z.string().min(1).optional(),
//       visibility: z.enum(['PUBLIC', 'PRIVATE']).optional(),
//       channelId: z.string().min(1).optional(),
//     }),
//     guards: [canvasChannelGuard],
//   },
//   /*
//    * A canvas's content as Markdown. The content lives in the realtime document,
//    * not in the canvas row, so this is the only way to read or replace it over
//    * the API. The controller checks view access for a read and edit access for a
//    * write.
//    */
//   {
//     method: 'get',
//     path: '/canvases/:canvasId/markdown',
//     // The product's typed route: its contract opens the sealed title.
//     typed: { contract: api.canvas.markdown },
//   },
//   {
//     method: 'patch',
//     path: '/canvases/:canvasId/markdown',
//     typed: { contract: api.canvas.updateMarkdown },
//     // a keyed canvas takes only `content` sealed under the key its GET returned, on that GET's `rev`.
//     body: z.union([
//       z.object({ markdown: z.string().min(1) }),
//       z.object({ content: z.object({ _enc: z.literal('v1'), keyVersion: z.number().int(), data: z.string().min(1) }), baseRev: z.number().int().min(0) }),
//     ]),
//   },
//   {
//     method: 'post',
//     path: '/canvases/upload',
//     // Fields are checked by the controller, which also cleans up the stored
//     // file when it refuses; a schema here would refuse after the upload.
//     middleware: [uploadSingle({ nameAfterNewRow: true })],
//     controller: canvasController.uploadFile,
//   },
//   {
//     method: 'get',
//     path: '/canvases/labels',
//     typed: { contract: api.canvas.labels },
//     query: z.object({ canvasIds: z.string().min(1) }),
//   },
//   {
//     method: 'get',
//     path: '/canvases/labels/suggestions',
//     typed: { contract: api.canvas.labelSuggestions },
//     query: z.object({
//       query: z.string().optional(),
//       offset: z.string().regex(/^\d+$/).optional(),
//       limit: z.string().regex(/^\d+$/).optional(),
//     }),
//   },
//   {
//     method: 'post',
//     path: '/canvases/:canvasId/labels',
//     typed: { contract: api.canvas.addLabels },
//     body: z.object({ names: z.array(z.string()).min(1) }),
//   },
//   {
//     // POST rather than the product route's DELETE: it carries a body, which
//     // not every HTTP client will send on a DELETE.
//     method: 'post',
//     path: '/canvases/:canvasId/labels/remove',
//     typed: { contract: api.canvas.removeLabels },
//     body: z.object({ labelIds: z.array(z.string()).min(1) }),
//     unwrap: unwrapEnvelope,
//   },
//
//   /*
//    * Ticket field update, including custom form fields and tags. The product
//    * route is guarded only by the URL-keyed ACL, which does not apply under
//    * /api/sdk, so its protection is restated: the TICKETS write grant, and a
//    * ticket the caller can see in their own workspace.
//    */
//   {
//     method: 'patch',
//     path: '/tickets/:ticketId',
//     controller: ticketController.updateTicket,
//     guards: [middlewareGuard(authorize('TICKETS', AccessType.WRITE)), ticketVisibleGuard],
//     unwrap: unwrapEnvelope,
//   },
//
//   /*
//    * Sub-ticket links: attach an existing ticket under a parent, and detach it.
//    * The same controller as the product's /api/sub-tickets, which is guarded by
//    * session auth alone — every other rule lives in `linkExistingSubTicketTx` and
//    * `unlinkSubTicketTx`: write access to the parent, read access to the child,
//    * manual boards only, no cycles, one parent per ticket, all under a workspace
//    * lock, with the activity, system message and notification committed alongside.
//    * Not the `tickets.createSubTicket` / `updateSubTicket` mutators, which skip
//    * every one of those.
//    */
//   {
//     method: 'post',
//     path: '/sub-tickets/link',
//     typed: { contract: api.subTickets.link },
//     body: z.object({
//       ticketId: z.string().min(1),
//       mappedTicketId: z.string().min(1),
//       subTicketTitle: z.string().optional(),
//     }),
//   },
//   {
//     method: 'post',
//     path: '/sub-tickets/unlink',
//     typed: { contract: api.subTickets.unlink },
//     body: z.object({ mappingId: z.string().min(1) }),
//   },
//
//   /*
//    * Desk metrics and the desk report. The controllers enforce access
//    * themselves — channel membership, the desk's metricsEnabled preference on
//    * the dashboard handlers, and desk owner / channel admin — so nothing is
//    * restated here. Metrics responses carry no envelope and pass through as-is.
//    */
//   {
//     method: 'get',
//     path: '/channels/:channelId/metrics',
//     query: deskMetricsQuery,
//     typed: { contract: api.channels.metrics.get },
//   },
//   {
//     method: 'get',
//     path: '/desk-metrics/aggregate',
//     query: deskMetricsQuery.extend({ channelIds: z.string().min(1) }),
//     typed: { contract: api.deskMetrics.aggregate },
//   },
//   {
//     method: 'get',
//     path: '/desk-metrics/desks',
//     typed: { contract: api.deskMetrics.desks },
//   },
//   {
//     method: 'get',
//     path: '/desk-report/:channelId/latest',
//     typed: { contract: api.deskReport.latest },
//     unwrap: unwrapDeskReportLatest,
//   },
//   {
//     // HTML, not JSON: the controller sets a text/html Content-Type, so the
//     // body is passed through untouched (see directRouteHandlers).
//     method: 'get',
//     path: '/desk-report/:channelId/view',
//     controller: serveDeskReportForSdk,
//     // The controller reads `download === '1'`; anything else is inline.
//     query: z.object({ download: z.enum(['0', '1']).optional() }),
//   },
//   {
//     // Starts an agent run; owner / channel admin only, checked by the controller.
//     method: 'post',
//     path: '/desk-report/:channelId/generate',
//     typed: { contract: api.deskReport.generate },
//     unwrap: unwrapDeskReportGenerate,
//   },
//
//   /*
//    * The agent-facing desk metrics surface: the product's typed
//    * /api/desk-metrics/claw routes. The query body is checked by the
//    * contract's strict schema, whose 400s name the offending field.
//    */
//   {
//     method: 'get',
//     path: '/claw/desk-metrics/desks',
//     typed: { contract: api.deskMetrics.claw.desks },
//   },
//   {
//     method: 'post',
//     path: '/claw/desk-metrics/query',
//     typed: { contract: api.deskMetrics.claw.query },
//   },
//
//   /*
//    * Transit encryption for SDK clients: the dashboard's /api/transit/* and
//    * /api/encryption-manifest routes, served here behind the SDK API's login,
//    * which also takes the session as a Bearer header (a browser SDK client has
//    * no cookie to send). Session callers only: the key and the manifest belong
//    * to a session. Register keeps its own rate limit (typedRateLimit). The
//    * artifact bridge never forwards these: an app's request runs with the
//    * viewer's dashboard session, whose key it would replace.
//    */
//   { method: 'get', path: '/transit/config', typed: { contract: api.transit.config }, guards: [requireSession] },
//   { method: 'get', path: '/transit/server-keys', typed: { contract: api.transit.serverKeys }, guards: [requireSession] },
//   { method: 'post', path: '/transit/register', typed: { contract: api.transit.register }, guards: [requireSession] },
//   { method: 'get', path: '/encryption-manifest', typed: { contract: api.encryptionManifest.get }, guards: [requireSession] },
// ];
//
// /**
//  * The handler chain of one direct operation: its route-local middleware (multipart parsing),
//  * the typed route's rate limit, then the handler, which answers in the SDK shape. Formerly
//  * registered at `route.method route.path` under /api/sdk/v3; no HTTP route mounts it now.
//  * `req.params` must hold the path's parameters (see `findDirectRoute`).
//  */
// export function directRouteHandlers(route: DirectRoute): RequestHandler[] {
//   return [
//     ...(route.middleware ?? []),
//     ...(route.typed ? [typedLimit(route.typed.contract)] : []),
//     handle(async (req: Request, res: Response) => {
//       // Reached by operation id, the v1 handler has already named the call.
//       req.sdkCall ??= { op: `${route.method.toUpperCase()} ${route.path}`, kind: 'direct' };
//       for (const guard of route.guards ?? []) await guard(req);
//
//       if (route.typed) {
//         const { status, body, headers } = await runTyped(route, req);
//         // Only caching headers: never one an answer could carry from the request, such as its Content-Type.
//         const cacheControl = headerValue(headers ?? {}, 'cache-control');
//         if (cacheControl) res.set('Cache-Control', cacheControl);
//         if (status === 204 || body === undefined) {
//           res.status(status).end();
//           return;
//         }
//         res.status(status).json(body);
//         return;
//       }
//
//       if (route.service) {
//         const authData = await buildAuthData(req);
//         if (route.query) route.query.parse(req.query);
//         if (route.body) route.body.parse(req.body);
//         try {
//           res.status(200).json(await route.service(req, authData));
//         } catch (err) {
//           if (err instanceof SdkApiError) throw err;
//           // An unreachable agent is the caller's mistake, not the server's:
//           // 404 with the slug named, rather than a 500 whose message the
//           // error envelope replaces with a generic string.
//           if (err instanceof ClawAgentNotAvailableError) {
//             throw new SdkApiError('not_found', err.message, { cause: err });
//           }
//           if (err instanceof ClawAgentNotInstalledError) {
//             throw new SdkApiError('validation_failed', err.message, { reason: 'agent_not_installed', cause: err });
//           }
//           throw connectorError(err) ?? new SdkApiError('internal', serviceMessage(err), { cause: err });
//         }
//         return;
//       }
//
//       const result = await callController(route, req);
//       for (const [name, value] of Object.entries(result.headers)) {
//         res.setHeader(name, value);
//       }
//       if (result.status === 204 || result.body === undefined) {
//         res.status(result.status).end();
//         return;
//       }
//       // A controller that declared a non-JSON Content-Type (the desk report's
//       // HTML) is passed through as written. Every other controller writes
//       // JSON without setting one, so this is the only branch they take.
//       const contentType = headerValue(result.headers, 'content-type');
//       if (contentType && !/\bjson\b/i.test(contentType)) {
//         res.status(result.status).send(result.body);
//         return;
//       }
//       res.status(result.status).json(result.body);
//     }),
//   ];
// }
//
// /**
//  * The direct operation `method path` names, with its path parameters, matched as Express
//  * matched them: literal segments equal, `:name` segments one non-empty segment each.
//  */
// export function findDirectRoute(
//   method: string,
//   path: string,
// ): { route: DirectRoute; params: Record<string, string> } | undefined {
//   const wanted = method.toLowerCase();
//   const segments = path.split('?')[0].split('/').filter(Boolean);
//   for (const route of DIRECT_ROUTES) {
//     if (route.method !== wanted) continue;
//     const pattern = route.path.split('/').filter(Boolean);
//     if (pattern.length !== segments.length) continue;
//     const params: Record<string, string> = {};
//     const matched = pattern.every((part, i) => {
//       if (part.startsWith(':')) {
//         params[part.slice(1)] = decodeURIComponent(segments[i]);
//         return true;
//       }
//       return part === segments[i];
//     });
//     if (matched) return { route, params };
//   }
//   return undefined;
// }
//
// /**
//  * Run a route backed by a typed handler: validate with the route's own schemas first (then the
//  * contract's), call the handler with the checked request, and answer in the SDK shape.
//  */
// /** The typed handler's answer: its `withStatus` status and headers when it gave them, else the route's success status. */
// /** A caller with a Spaces session: an app guest token has none, and so no transit key or manifest. */
// async function requireSession(req: Request): Promise<void> {
//   if (!req.user?.sid) {
//     throw new SdkApiError('forbidden', 'Transit encryption needs a Spaces session; an app guest token has none.');
//   }
// }
//
// /**
//  * The typed route's own rate limit, looked up per request (the typed routes are mounted after
//  * these handlers are built), with its refusal in the SDK envelope (`rateLimitRefusal`).
//  */
// function typedLimit(contract: AnyRouteContract): RequestHandler {
//   return (req, res, next) => {
//     const limit = typedRateLimit(contract);
//     if (!limit) {
//       next();
//       return;
//     }
//     res.locals.onRateLimited = (pass: NextFunction): void =>
//       pass(new SdkApiError('rate_limited', 'Too many requests of this kind; wait a minute, then retry.'));
//     limit(req, res, next);
//   };
// }
//
// async function runTyped(
//   route: DirectRoute & { typed: TypedHandler },
//   req: Request,
// ): Promise<{ status: number; body: unknown; headers?: Record<string, string> }> {
//   if (!req.user) throw new SdkApiError('unauthenticated', 'Missing authenticated principal.');
//   // The SDK's own checks first (its query coercions, its body shape), then the typed route's.
//   const query = route.query ? (route.query.parse(req.query) as Record<string, unknown>) : req.query;
//   const body: unknown = route.body ? route.body.parse(req.body ?? {}) : req.body;
//
//   let answer: TypedAnswer;
//   try {
//     // typedLimit has run the route's own rate limit, if it has one.
//     answer = await callTyped(route.typed.contract, req, { params: req.params, query, body }, { rateLimited: true });
//   } catch (error) {
//     if (error instanceof ContractError) throw controllerError(error.status, error.body);
//     throw error;
//   }
//   return { status: answer.status, body: route.unwrap ? route.unwrap(answer.body) : answer.body, headers: answer.headers };
// }
//
// interface ControllerResult {
//   readonly status: number;
//   readonly body: unknown;
//   readonly headers: Record<string, string>;
// }
//
// /**
//  * Run a product controller as the authenticated caller.
//  *
//  * The controller is handed a request with the authenticated user on `req.user`,
//  * which is where both the controllers and `tenantScopeMiddleware` read identity from.
//  */
// export async function callController(
//   route: DirectRoute & { controller: Controller },
//   req: Request,
// ): Promise<ControllerResult> {
//   const user = req.user;
//   if (!user) throw new SdkApiError('unauthenticated', 'Missing authenticated principal.');
//
//   const query = route.query
//     ? (route.query.parse(req.query) as Record<string, unknown>)
//     : (req.query as Record<string, unknown>);
//   // The parsed body, not the raw one: the schema also strips what the route
//   // does not accept, before the controller can act on it.
//   const requestBody: unknown = route.body ? route.body.parse(req.body ?? {}) : req.body;
//
//   const proxyReq = Object.create(req) as Request;
//   Object.defineProperties(proxyReq, {
//     user: { value: user, writable: true, configurable: true },
//     params: { value: req.params, writable: true, configurable: true },
//     query: {
//       value: route.mapQuery ? route.mapQuery(query) : query,
//       writable: true,
//       configurable: true,
//     },
//     body: {
//       value: route.mapBody ? route.mapBody(requestBody) : requestBody,
//       writable: true,
//       configurable: true,
//     },
//   });
//
//   let status = 200;
//   let body: unknown;
//   let settled = false;
//   const headers = new Map<string, string>();
//
//   const stub = {
//     status(code: number) {
//       status = code;
//       return stub;
//     },
//     json(payload: unknown) {
//       body = payload;
//       settled = true;
//       return stub;
//     },
//     send(payload: unknown) {
//       body = payload;
//       settled = true;
//       return stub;
//     },
//     end() {
//       settled = true;
//       return stub;
//     },
//     setHeader(name: string, value: string | number | readonly string[]) {
//       headers.set(name, Array.isArray(value) ? value.join(', ') : String(value));
//       return stub;
//     },
//     removeHeader(name: string) {
//       for (const key of [...headers.keys()]) {
//         if (key.toLowerCase() === name.toLowerCase()) headers.delete(key);
//       }
//     },
//     get headersSent() {
//       return settled;
//     },
//   };
//
//   await route.controller(proxyReq, stub as unknown as Response);
//
//   if (!settled) {
//     throw new SdkApiError('internal', 'The handler produced no response.');
//   }
//   if (status >= 400) throw controllerError(status, body);
//
//   return {
//     status,
//     body: route.unwrap ? route.unwrap(body) : body,
//     headers: Object.fromEntries(headers),
//   };
// }
//
// /** A captured header, looked up case-insensitively as HTTP names are. */
// function headerValue(headers: Record<string, string>, name: string): string | undefined {
//   const wanted = name.toLowerCase();
//   for (const [key, value] of Object.entries(headers)) {
//     if (key.toLowerCase() === wanted) return value;
//   }
//   return undefined;
// }
//
// /** One field of a `{ success, <field> }` envelope. */
// function field(raw: unknown, name: string): unknown {
//   const body = raw as Record<string, unknown> | undefined;
//   if (body?.['success'] === false) {
//     throw new SdkApiError('internal', typeof body['error'] === 'string' ? body['error'] : 'The request failed.');
//   }
//   return body?.[name];
// }
//
// /**
//  * User search keeps its `{ data, pagination }` shape, minus the two fields that
//  * describe how a user signs in rather than who they are.
//  */
// function unwrapUserSearch(raw: unknown): unknown {
//   const body = raw as { data?: unknown; pagination?: unknown } | undefined;
//   const rows = Array.isArray(body?.data) ? (body.data as Record<string, unknown>[]) : [];
//   return {
//     data: rows.map(({ authProvider: _authProvider, orgMemberId: _orgMemberId, ...user }) => user),
//     pagination: body?.pagination,
//   };
// }
//
// /** A path parameter Express has already matched, so present by construction. */
// function pathParam(req: Request, name: string): string {
//   const value = req.params[name];
//   if (!value) throw new SdkApiError('validation_failed', `${name} is required.`);
//   return value;
// }
//
// // ----- radar -----
//
// /**
//  * The caller as radar sees them. As on the product routes, a caller with no
//  * resolved role is refused rather than evaluated under the member rule.
//  */
// function radarAuth(authData: AuthData): { userId: string; workspaceId: string; role: string } {
//   if (!authData.role) throw new SdkApiError('unauthenticated', 'Missing authenticated principal.');
//   return { userId: authData.sub, workspaceId: authData.workspaceId, role: authData.role };
// }
//
// /** A manual radar action, with its typed refusals mapped as the product route maps them. */
// async function radarAction<T>(run: () => Promise<T>): Promise<T> {
//   try {
//     return await run();
//   } catch (err) {
//     if (!(err instanceof RadarActionError)) throw err;
//     const code = err.code === 'not-found' ? 'not_found' : err.code === 'forbidden' ? 'forbidden' : 'validation_failed';
//     throw new SdkApiError(code, err.message, { cause: err });
//   }
// }
//
// /** A rule's conditions, rebuilt by the product router's own cleaner. */
// function radarConditions(req: Request): { scope: string; values: string[] }[] {
//   const cleaned = cleanConditions((req.body as { conditions?: unknown } | undefined)?.conditions);
//   if ('error' in cleaned) throw new SdkApiError('validation_failed', cleaned.error);
//   return cleaned.conditions;
// }
//
// // ----- guards -----
//
// /**
//  * Run an Express middleware as a guard.
//  *
//  * The middleware answers a refusal itself, in the product's shape; that answer
//  * is captured and re-raised as the SDK error for its status. Calling `next`
//  * means it passed.
//  */
// function middlewareGuard(middleware: RequestHandler): Guard {
//   return (req) =>
//     new Promise<void>((resolve, reject) => {
//       let status = 200;
//       const stub = {
//         status(code: number) {
//           status = code;
//           return stub;
//         },
//         json(payload: unknown) {
//           reject(controllerError(status, payload));
//           return stub;
//         },
//       };
//       const next: NextFunction = (err?: unknown) => (err ? reject(err) : resolve());
//       Promise.resolve(middleware(req, stub as unknown as Response, next)).catch(reject);
//     });
// }
//
// const BRIEF_DATE = /^\d{4}-\d{2}-\d{2}$/;
//
// async function briefDateGuard(req: Request): Promise<void> {
//   if (!BRIEF_DATE.test(req.params['date'] ?? '')) {
//     throw new SdkApiError('validation_failed', 'date must be YYYY-MM-DD.');
//   }
// }
//
// /**
//  * The access `getConversationMessage` requires, applied to the conversation a
//  * message belongs to: same workspace, membership when the channel is private,
//  * and a message not addressed only to somebody else. `getConversationByMessageId`
//  * checks none of it. Every refusal is a 404, so a message id does not reveal
//  * whether the message exists.
//  */
// async function messageAccessGuard(req: Request): Promise<void> {
//   const user = req.user;
//   if (!user) throw new SdkApiError('unauthenticated', 'Missing authenticated principal.');
//   const denied = SdkApiError.notFound('Conversation');
//
//   const message = await repositories.messages.findById(pathParam(req, 'messageId'));
//   if (!message || (message.visibleTo !== null && message.visibleTo !== user.id)) throw denied;
//
//   const conversation = await repositories.conversations.findById(message.conversationId);
//   if (!conversation) throw denied;
//
//   const channel = await repositories.channels.findById(conversation.channelId);
//   if (!channel || channel.workspaceId !== user.workspaceId) throw denied;
//   if (
//     channel.visibility === 'PRIVATE' &&
//     !(await repositories.channelParticipants.isParticipant(conversation.channelId, user.id))
//   ) {
//     throw denied;
//   }
// }
//
// /**
//  * A canvas filed in a channel must be filed by one of its members. The product
//  * route does not check; under /api/sdk it would let any caller post into any
//  * channel whose id they hold.
//  */
// async function canvasChannelGuard(req: Request): Promise<void> {
//   const user = req.user;
//   if (!user) throw new SdkApiError('unauthenticated', 'Missing authenticated principal.');
//   const channelId = (req.body as { channelId?: unknown } | undefined)?.channelId;
//   if (typeof channelId !== 'string' || !channelId) return;
//   if (!(await repositories.channelParticipants.isParticipant(channelId, user.id))) {
//     throw SdkApiError.notFound('Channel');
//   }
// }
//
// /**
//  * The ticket exists in the caller's workspace and the caller can read it, by the
//  * same rule the ticket table ACL applies to their queries. Otherwise 404.
//  */
// async function ticketVisibleGuard(req: Request): Promise<void> {
//   const user = req.user;
//   if (!user?.workspaceId || !user.role) {
//     throw new SdkApiError('unauthenticated', 'Missing authenticated principal.');
//   }
//   const ticket = await db.ticket.findUnique({
//     where: { id: pathParam(req, 'ticketId') },
//     select: { id: true, workspaceId: true, channelId: true, projectId: true },
//   });
//   if (
//     !ticket ||
//     !(await canReadTicket(db, { userId: user.id, workspaceId: user.workspaceId, role: user.role }, ticket))
//   ) {
//     throw SdkApiError.notFound('Ticket');
//   }
// }
//
// /**
//  * A starting stage the board does not have is refused, not replaced.
//  *
//  * The ticket repository falls back to the board's first stage when `stageName`
//  * matches none of its stages, and Flow boards always start at TODO whatever is
//  * sent. The app only ever sends a name it read from the board, so it never sees
//  * either; an API caller types the name, and would get a ticket in a stage it did
//  * not ask for with nothing to say so. The board is named explicitly for the same
//  * reason: without `boardId` the controller picks a default board, and a stage
//  * name cannot be checked against a board nobody chose.
//  */
// async function ticketStageGuard(req: Request): Promise<void> {
//   const body = (req.body ?? {}) as { stageName?: unknown; boardId?: unknown };
//   const stageName = typeof body.stageName === 'string' ? body.stageName : '';
//   if (!stageName) return;
//
//   const boardId = typeof body.boardId === 'string' ? body.boardId : '';
//   if (!boardId) {
//     throw new SdkApiError('validation_failed', 'stageName needs boardId: a stage is checked against the board it is on.');
//   }
//   const board = await db.board.findUnique({ where: { id: boardId }, select: { boardType: true } });
//   if (!board) throw SdkApiError.notFound('Board');
//   if (board.boardType === BoardType.FLOW) {
//     throw new SdkApiError('validation_failed', 'Tickets on a Flow board always start at TODO; omit stageName.');
//   }
//   const stages = await db.stage.findMany({
//     where: { boardId },
//     select: { name: true },
//     orderBy: { sequenceNumber: 'asc' },
//   });
//   if (!stages.some((stage) => stage.name === stageName)) {
//     throw new SdkApiError(
//       'validation_failed',
//       `Board has no stage "${stageName}". Its stages are: ${stages.map((stage) => stage.name).join(', ')}.`,
//     );
//   }
// }
//
// /**
//  * Translate a legacy `{ success, data, error }` envelope into a bare payload.
//  *
//  * Some paths report failure with HTTP 200 and `success: false`, so this raises
//  * rather than returning a body the caller would read as a result.
//  */
// function unwrapEnvelope(raw: unknown): unknown {
//   const body = raw as { success?: boolean; data?: unknown; error?: string } | undefined;
//   if (body?.success === false) {
//     throw new SdkApiError('internal', body.error ?? 'The request failed.');
//   }
//   if (body && typeof body === 'object' && 'data' in body) return body.data;
//   if (body && typeof body === 'object') {
//     // eslint-disable-next-line @typescript-eslint/no-unused-vars -- `success` is dropped from the answer
//     const { success: _success, ...rest } = body as Record<string, unknown>;
//     return rest;
//   }
//   return body;
// }
//
// /**
//  * The latest desk report: `{ success, data, canGenerate }` becomes
//  * `{ report, canGenerate }`, keeping the flag `unwrapEnvelope` would drop.
//  * `report` is null when the desk has never had one.
//  */
// function unwrapDeskReportLatest(raw: unknown): unknown {
//   const body = raw as { success?: boolean; data?: unknown; canGenerate?: unknown; error?: string } | undefined;
//   if (body?.success === false) {
//     throw new SdkApiError('internal', body.error ?? 'The request failed.');
//   }
//   return { report: body?.data ?? null, canGenerate: body?.canGenerate === true };
// }
//
// /**
//  * "Generate now" reports a refusal — no desk owner, a run already in flight, the
//  * agent not installed — as HTTP 200 with `success: false`. Each is a business
//  * rule the caller can act on, so it is a 400 carrying the controller's message.
//  */
// function unwrapDeskReportGenerate(raw: unknown): unknown {
//   const body = raw as { success?: boolean; error?: string } | undefined;
//   if (body?.success !== true) {
//     throw new SdkApiError('validation_failed', body?.error ?? 'The desk report could not be started.');
//   }
//   return { started: true };
// }
//
// function controllerError(status: number, body: unknown): SdkApiError {
//   const payload = body as { error?: unknown; message?: unknown; code?: unknown } | undefined;
//   const message =
//     // Plain-text controllers (the desk report's HTML route) fail with a string body.
//     (typeof body === 'string' && body) ||
//     (typeof payload?.message === 'string' && payload.message) ||
//     (typeof payload?.error === 'string' && payload.error) ||
//     'Request failed.';
//
//   // A route's machine-readable code (e.g. TRANSIT_KEY_REQUIRED) is kept as the reason, which the
//   // SDK reads to recover.
//   const code = (body as { code?: unknown } | undefined)?.code;
//   const opts = typeof code === 'string' && code ? { reason: code } : {};
//
//   switch (status) {
//     case 400:
//     case 409:
//     case 422:
//       return new SdkApiError('validation_failed', message, opts);
//     case 401:
//       return new SdkApiError('unauthenticated', message, opts);
//     case 403:
//       return new SdkApiError('forbidden', message, opts);
//     case 404:
//       return new SdkApiError('not_found', message, opts);
//     case 429:
//       return new SdkApiError('rate_limited', message, opts);
//     default:
//       return new SdkApiError('internal', 'The handler failed.', { ...opts, cause: body });
//   }
// }
//
// /**
//  * The connector failures an app can act on, in the SDK envelope. `details` is
//  * part of the contract: the SDK reads `connector`, and `reason: 'write_tool'`
//  * to name the refused tool.
//  */
// function connectorError(err: unknown): SdkApiError | undefined {
//   if (err instanceof ConnectorNotConnectedError) {
//     return new SdkApiError('not_connected', err.message, {
//       details: { connector: err.connector },
//       cause: err,
//     });
//   }
//   if (err instanceof ConnectorWriteToolError) {
//     return new SdkApiError('forbidden', err.message, {
//       details: { connector: err.connector, tool: err.tool, reason: 'write_tool' },
//       cause: err,
//     });
//   }
//   if (err instanceof ConnectorNotFoundError) {
//     return new SdkApiError('not_found', err.message, { cause: err });
//   }
//   if (err instanceof ConnectorRateLimitedError) {
//     return new SdkApiError('rate_limited', err.message, { cause: err });
//   }
//   if (err instanceof ConnectorValidationError) {
//     return new SdkApiError('validation_failed', err.message, { cause: err });
//   }
//   return undefined;
// }
//
// /**
//  * A service failure message.
//  *
//  * `clawAgentService` throws plain `Error`s whose text names the upstream and the
//  * status, which is worth keeping — but only the message, never the cause, since
//  * the cause can carry the deployment's service credential.
//  */
// function serviceMessage(err: unknown): string {
//   return err instanceof Error ? err.message : 'The upstream service failed.';
// }
//
// /** Parse fields that multipart delivered as JSON strings. */
// function reviveJsonFields(body: unknown, fields: readonly string[]): unknown {
//   if (!body || typeof body !== 'object') return body;
//   const revived = { ...(body as Record<string, unknown>) };
//   for (const field of fields) {
//     const value = revived[field];
//     if (typeof value !== 'string') continue;
//     try {
//       revived[field] = JSON.parse(value);
//     } catch {
//       // The controller owns validation and the eventual error response.
//     }
//   }
//   return revived;
// }
