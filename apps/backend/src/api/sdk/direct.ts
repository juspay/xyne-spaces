/**
 * Direct API operations: everything that is not a Zero catalog query or mutator.
 *
 * Each one is a typed route, run by `callTyped`: the product's own typed route where the app has
 * one (its contract, access checks, controller and answer check, so the SDK and the product cannot
 * drift), else one of the SDK API's own routes (`sdkApi`, sdk-routes.ts). The router is a dispatch
 * router (`typedDispatchRouter`): every route names the contract it serves. What is the SDK's own
 * is kept here: its query and body checks (run first, with its error envelope), guards restating a
 * protection the product route gets elsewhere, and the unwrapping into the SDK's response shape.
 *
 * Authentication: the SDK API's login (authenticateSdk), before this router.
 */

import { type NextFunction, type Request, type RequestHandler, type Response, type Router } from 'express';
import { z, type ZodTypeAny } from 'zod';
import { AccessType, BoardType, NotificationStatus } from '@xyne/shared';
import { api, requestContractOf, sdkApi, type AnyRouteContract } from '@xyne/spec';
import { searchQuerySchema, searchSchemaQuerySchema } from './schemas/search';
import { db } from '@/database/client';
import { callTyped, ContractError, typedDispatchRouter, typedEncryption, typedRateLimit, typedUpload, type TypedAnswer } from '@/framework/api';
import { SDK_API_PREFIX } from '@/framework/contractGate';
import { decryptRequestBody, leaveBodyForRoute } from '@/middleware/decryptionMiddleware';
import { config } from '@/config/env';
import { repositories } from '@/database/repositories/index';
import { authorize } from '@/middleware/authorize';
import { canReadTicket } from '@/services/subTicketLinkService';
import { SdkApiError } from './errors';
import { controllerError } from './controllerError';
import { handle } from './handler';
import { operationCallName } from './v1';
import { V3 } from './v3';

/**
 * A check that runs before the handler and throws an `SdkApiError` to refuse.
 *
 * For the routes whose product counterpart is protected by something that does
 * not apply under /api/sdk — a URL-keyed ACL, or nothing at all — so the
 * protection is restated here rather than assumed.
 */
type Guard = (req: Request) => Promise<void>;

interface BaseRoute {
  readonly method: 'get' | 'post' | 'put' | 'patch' | 'delete';
  /** Express path relative to the /api/sdk mount. */
  readonly path: string;
  /** Validates and coerces the query string before the typed route sees it. */
  readonly query?: ZodTypeAny;
  /** Validates and coerces the body before the typed route sees it. */
  readonly body?: ZodTypeAny;
  /** Adjust the query the typed route receives. */
  readonly mapQuery?: (query: Record<string, unknown>) => Record<string, unknown>;
  /** Adjust the body the typed route receives. */
  readonly mapBody?: (body: unknown) => unknown;
  /** Unwrap the typed route's answer into the SDK's response shape. */
  readonly unwrap?: (body: unknown) => unknown;
  /** Run in order before the typed route; any of them may refuse the request. */
  readonly guards?: readonly Guard[];
}

/**
 * A route served by a typed route (callTyped): the product's own where the app has one, else the
 * SDK API's (`sdkApi`). Its request check, its access checks (its routers' included), its
 * controller and its answer check run as when it is mounted. A `ContractError` becomes the SDK
 * error envelope; an `SdkApiError` from an SDK API controller reaches the caller as it is.
 */
interface TypedHandler {
  readonly contract: AnyRouteContract;
}

type DirectRoute = BaseRoute & { readonly typed: TypedHandler };

/** The Claw relay's addresses, each served by its own typed route. */
function clawApiRoutes(): DirectRoute[] {
  const methods = { get: sdkApi.clawApi.get, post: sdkApi.clawApi.post, put: sdkApi.clawApi.put, patch: sdkApi.clawApi.patch, delete: sdkApi.clawApi.delete } as const;
  return Object.entries(methods).flatMap(([method, table]) =>
    Object.values(table as Record<string, AnyRouteContract>).map((contract) => ({
      method: method as DirectRoute['method'],
      path: contract.path,
      typed: { contract },
    })),
  );
}

/** The call log names an operation call by its id, and what it resolved to. */
async function nameOperationCall(req: Request): Promise<void> {
  const call = operationCallName(V3, (req.body as { op?: unknown } | undefined)?.op);
  if (call) req.sdkCall = call;
}

/** A query-string parameter the desk metrics controller decodes as a JSON array of strings. */
const jsonStringArrayParam = z
  .string()
  .refine((raw) => {
    try {
      const parsed: unknown = JSON.parse(raw);
      return Array.isArray(parsed) && parsed.every((v) => typeof v === 'string');
    } catch {
      return false;
    }
  }, 'Must be a JSON-encoded array of strings.')
  .optional();

/**
 * The desk metrics filters, as `parseMetricsQuery` reads them from the query
 * string. The controller silently drops malformed JSON; this refuses it, so a
 * filter the caller meant is never ignored.
 */
const deskMetricsQuery = z.object({
  timeRange: z
    .string()
    .regex(/^\d+_\d+$/, 'Use startMs_endMs.')
    .optional(),
  dateBasis: z.enum(['created', 'active']).optional(),
  assigneeIds: jsonStringArrayParam,
  stageNames: jsonStringArrayParam,
  priorities: jsonStringArrayParam,
  userGroupIds: jsonStringArrayParam,
  tagValues: jsonStringArrayParam,
  aiCategories: jsonStringArrayParam,
  customFieldKeys: jsonStringArrayParam,
  customFieldPerKeyFilters: z
    .string()
    .refine((raw) => {
      try {
        const parsed: unknown = JSON.parse(raw);
        return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed);
      } catch {
        return false;
      }
    }, 'Must be a JSON-encoded object.')
    .optional(),
});

const connectorCallBody = z
  .object({
    tool: z.string().min(1).max(200),
    args: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();

const connectorConnectBody = z
  .object({
    returnTo: z.string().url().max(2048).optional(),
  })
  .strict();

/** `GET /notifications`: the product route's paging, with its 100-row cap as a bound. */
const notificationListQuery = z.object({
  page: z.coerce.number().int().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
  status: z.nativeEnum(NotificationStatus).optional(),
});

// Kept as a string: the typed route's contract reads `limit` as a query string.
const dailyBriefLimitQuery = z.object({
  limit: z
    .string()
    .regex(/^\d+$/)
    .refine((v) => Number(v) >= 1, 'Must be at least 1.')
    .optional(),
});

const ROUTES: readonly DirectRoute[] = [
  /**
   * The operation endpoints: an SDK operation id and its arguments, run on the Zero catalog, or on
   * the direct route the id resolves to (v1/index.ts). The id names the call in the call log.
   */
  {
    method: 'post',
    path: '/query',
    typed: { contract: sdkApi.query },
    body: sdkApi.query.body,
    guards: [nameOperationCall],
  },
  {
    method: 'post',
    path: '/mutate',
    typed: { contract: sdkApi.mutate },
    body: sdkApi.mutate.body,
    guards: [nameOperationCall],
  },
  { method: 'get', path: '/encryption-rules', typed: { contract: sdkApi.encryptionRules } },
  {
    method: 'post',
    path: '/channels',
    typed: { contract: api.channels.create },
  },
  {
    method: 'post',
    path: '/channels/check-duplicate',
    typed: { contract: api.channels.checkDuplicate },
  },
  /**
   * Channels desk tickets for the caller's own threads: status fields only, and only for threads the caller
   * can open. Refused if any thread isn't theirs.
   */
  {
    method: 'post',
    path: '/channels-desk/tickets',
    typed: { contract: sdkApi.channelsDesk.tickets },
    body: z.object({ conversationIds: z.array(z.string().min(1)).min(1).max(100) }),
  },
  {
    method: 'post',
    path: '/tickets',
    // The dashboard's route: `description` reaches the controller sealed (the route's encryption steps).
    typed: { contract: api.tickets.create },
    guards: [ticketStageGuard],
    // Multipart turns every field into a string; these two arrive as JSON.
    mapBody: (body) => reviveJsonFields(body, ['metadata', 'dynamicFields']),
  },
  {
    method: 'post',
    path: '/channels/:channelId/conversations',
    typed: { contract: api.channels.createConversation },
  },
  {
    method: 'post',
    path: '/attachments',
    typed: { contract: api.attachments.upload },
  },
  {
    method: 'post',
    path: '/draft-attachments',
    typed: { contract: api.drafts.attachmentsUpload },
  },

  /*
   * Calls. The room is provisioned and the media token minted by the calls
   * controller, so starting, joining and leaving a call live here rather than in
   * the catalog. Also reached by operation id: `calls.initiate`, `calls.join` and
   * `calls.leave` resolve to these routes (see v1/mapper.ts). The product's typed
   * routes serve them: join is workspace-scoped there (the call link is the
   * invitation), and the media key is encrypted to this session's transit key.
   */
  { method: 'post', path: '/calls/initiate', typed: { contract: api.calls.initiate }, unwrap: unwrapEnvelope },
  { method: 'post', path: '/calls/join', typed: { contract: api.calls.join }, unwrap: unwrapEnvelope },
  { method: 'post', path: '/calls/:callId/leave', typed: { contract: api.calls.call.leave }, unwrap: unwrapEnvelope },
  {
    method: 'get',
    path: '/search',
    // The product's typed GET /vespaSearch: its checks, and its contract opens the hits' sealed text.
    typed: { contract: api.vespaSearch.search },
    query: searchQuerySchema,
    // The handler rejects an absent `q` even though it supports filter-only
    // searches behind an explicit flag. Set the flag so callers can omit `q`.
    mapQuery: (query) => {
      const q = typeof query['q'] === 'string' ? query['q'] : '';
      return q ? { ...query, q } : { ...query, q, filterOnly: 'true' };
    },
    unwrap: unwrapEnvelope,
  },
  {
    method: 'get',
    path: '/search/schema',
    // The raw .sd schema as text/plain (a file answer), or the config server's failure as plain text.
    typed: { contract: api.vespaSearch.schema },
    query: searchSchemaQuerySchema,
  },

  /**
   * Who the authenticated user is, from the session `authMiddleware` verified.
   */
  {
    method: 'get',
    path: '/me',
    typed: { contract: sdkApi.me },
  },

  /*
   * Claw through Spaces rather than reached directly: `clawAgentService` speaks
   * to claw-auth with the deployment's own service credential, so a caller needs
   * no second login. Read-only: the SDK can't start a run, which needs a
   * passkey-approved browser (or a scheduled job's delegation).
   */
  {
    method: 'get',
    path: '/claw/agents',
    // Scoped to the acting user, their org and workspace.
    typed: { contract: sdkApi.claw.agents },
  },
  {
    method: 'get',
    path: '/claw/runs/:sessionId',
    typed: { contract: sdkApi.claw.run },
  },

  /*
   * Connectors: an app reads external data through the VIEWER's own claw-auth
   * connection (personal, or the org's shared one). The call is relayed to
   * claw-auth, which runs the MCP tool server-side, so the credential never
   * reaches the app. Read-only in v1 — write tools are refused with 403.
   */
  {
    method: 'get',
    path: '/connectors',
    typed: { contract: sdkApi.connectors.list },
  },
  {
    method: 'get',
    path: '/connectors/:type/tools',
    typed: { contract: sdkApi.connectors.tools },
  },
  {
    method: 'post',
    path: '/connectors/:type/call',
    typed: { contract: sdkApi.connectors.call },
    body: connectorCallBody,
  },
  {
    method: 'post',
    path: '/connectors/:type/connect',
    typed: { contract: sdkApi.connectors.connect },
    body: connectorConnectBody,
  },

  /*
   * The caller: personalization weights, people search, and DMs.
   */
  {
    method: 'get',
    path: '/me/affinity',
    typed: { contract: api.users.myAffinity },
  },
  {
    method: 'get',
    path: '/users/search',
    // Kept as strings: the typed route's contract reads limit and offset as query strings.
    query: z.object({
      q: z.string().min(1),
      limit: z
        .string()
        .regex(/^\d+$/)
        .refine((v) => Number(v) >= 1 && Number(v) <= 100, 'Must be between 1 and 100.')
        .optional(),
      offset: z.string().regex(/^\d+$/).optional(),
    }),
    typed: { contract: api.users.search },
    unwrap: unwrapUserSearch,
  },
  {
    method: 'get',
    path: '/me/dms',
    typed: { contract: api.users.dms },
  },
  {
    method: 'post',
    path: '/me/dms',
    typed: { contract: api.users.createDm },
    body: z.object({
      participantIds: z.array(z.string().min(1)).min(1),
      message: z.string().optional(),
      forwardedMessage: z
        .object({ originalMessageId: z.string().min(1), optionalMessage: z.string().optional() })
        .optional(),
      silent: z.boolean().optional(),
    }),
  },

  /*
   * Notifications: the caller's in-app notification inbox and preferences.
   * Reads that are a single service call go to the service; the rest reuse the
   * controller, which also clears channel/thread unread state on markAsRead.
   */
  {
    method: 'get',
    path: '/notifications',
    typed: { contract: api.notifications.list },
    query: notificationListQuery,
  },
  {
    method: 'get',
    path: '/notifications/unread-count',
    typed: { contract: api.notifications.unreadCount },
  },
  {
    method: 'patch',
    path: '/notifications/mark-all-read',
    typed: { contract: api.notifications.markAllRead },
    // `{ success: true }` becomes `{}`, as the SDK has always answered it.
    unwrap: unwrapEnvelope,
  },
  {
    method: 'patch',
    path: '/notifications/:id/read',
    typed: { contract: api.notifications.read },
    body: z.object({
      channelId: z.string().min(1).optional(),
      conversationId: z.string().min(1).optional(),
    }),
    unwrap: unwrapEnvelope,
  },
  {
    method: 'patch',
    path: '/notifications/:id/dismiss',
    typed: { contract: api.notifications.dismiss },
    unwrap: unwrapEnvelope,
  },
  {
    method: 'get',
    path: '/notifications/preferences',
    typed: { contract: api.notifications.preferences },
  },
  {
    method: 'put',
    path: '/notifications/preferences',
    // Validated by the controller against its own preferencesSchema, after it
    // drops retired notification types — so a stale client still saves.
    typed: { contract: api.notifications.preferencesSet },
    unwrap: unwrapEnvelope,
  },

  /*
   * Daily brief. Stored and generated by claw-auth; these relay the caller's
   * request. The org-wide settings write is admin-only, enforced by claw-auth.
   */
  {
    method: 'get',
    path: '/daily-brief/latest',
    typed: { contract: api.dailyBrief.latest },
  },
  {
    method: 'get',
    path: '/daily-brief/history',
    query: dailyBriefLimitQuery,
    typed: { contract: api.dailyBrief.history },
  },
  {
    method: 'get',
    path: '/daily-brief/dates',
    query: dailyBriefLimitQuery,
    typed: { contract: api.dailyBrief.dates },
  },
  {
    method: 'get',
    path: '/daily-brief/by-date/:date',
    guards: [briefDateGuard],
    typed: { contract: api.dailyBrief.byDate },
  },
  {
    method: 'get',
    path: '/daily-brief/config',
    typed: { contract: api.dailyBrief.config },
  },
  {
    method: 'put',
    path: '/daily-brief/config',
    typed: { contract: api.dailyBrief.configSet },
    body: z.object({
      enabled: z.boolean().optional(),
      instructions: z.string().optional(),
      instructionsEnabled: z.boolean().optional(),
    }),
  },
  {
    method: 'get',
    path: '/daily-brief/settings',
    typed: { contract: api.dailyBrief.settings },
  },
  {
    method: 'put',
    path: '/daily-brief/settings',
    typed: { contract: api.dailyBrief.settingsSet },
    body: z.object({ agentSlug: z.string().min(1).nullable() }),
  },

  /*
   * Radar. These call the radar services with the caller's context; query and
   * rule-condition parsing is in services/radar/radarInput.ts.
   */
  {
    method: 'get',
    path: '/radar/feed/pending-me',
    typed: { contract: sdkApi.radar.pendingMe },
  },
  {
    method: 'get',
    path: '/radar/feed/waiting-on',
    typed: { contract: sdkApi.radar.waitingOn },
  },
  {
    method: 'get',
    path: '/radar/feed/pending-others',
    // Paged when the caller asks for a page; the whole feed otherwise, as on the product route.
    typed: { contract: sdkApi.radar.pendingOthers },
  },
  {
    method: 'post',
    path: '/radar/items/:itemId/resolve',
    typed: { contract: sdkApi.radar.resolve },
  },
  {
    method: 'post',
    path: '/radar/items/:itemId/dismiss',
    typed: { contract: sdkApi.radar.dismiss },
  },
  {
    method: 'get',
    path: '/radar/rules',
    typed: { contract: sdkApi.radar.rules },
  },
  {
    method: 'post',
    path: '/radar/rules',
    // Counted and written together, as on the product route.
    typed: { contract: sdkApi.radar.createRule },
  },
  {
    method: 'patch',
    path: '/radar/rules/:ruleId',
    typed: { contract: sdkApi.radar.updateRule },
  },
  {
    method: 'delete',
    path: '/radar/rules/:ruleId',
    typed: { contract: sdkApi.radar.deleteRule },
  },

  /*
   * Channels: mention search, member counts and a channel's roster. The roster
   * controller checks membership itself.
   */
  {
    method: 'get',
    path: '/channels/search',
    typed: { contract: api.channels.search },
    query: z.object({
      q: z.string().min(1),
      limit: z.string().regex(/^\d+$/).optional(),
      types: z.string().optional(),
    }),
  },
  {
    method: 'post',
    path: '/channels/member-counts',
    typed: { contract: api.channels.memberCounts },
    body: z.object({ channelIds: z.array(z.string()).max(10000) }),
    unwrap: unwrapEnvelope,
  },
  {
    method: 'get',
    path: '/channels/:channelId/members',
    typed: { contract: api.channels.members },
    unwrap: unwrapEnvelope,
  },

  /*
   * Conversations: the caller's thread list, recently visited conversations,
   * and a conversation looked up by one of its messages.
   */
  {
    method: 'get',
    path: '/conversations/threads',
    // Pagination is validated by the typed route, whose controller also decodes the cursor.
    typed: { contract: api.conversations.threads },
  },
  {
    method: 'get',
    path: '/conversations/recent-visited',
    typed: { contract: api.conversations.recentVisited },
  },
  {
    method: 'get',
    path: '/conversations/by-message/:messageId',
    typed: { contract: api.conversations.byMessage },
    guards: [messageAccessGuard],
  },

  /*
   * Custom emojis. Creation is multipart with the product route's own upload
   * middleware and size cap; only the emoji's creator may delete it, which the
   * controller enforces.
   */
  {
    method: 'get',
    path: '/emojis',
    typed: { contract: api.emojis.list },
    unwrap: (body) => field(body, 'emojis'),
  },
  {
    method: 'get',
    path: '/emojis/:emojiId',
    typed: { contract: api.emojis.get },
    unwrap: (body) => field(body, 'emoji'),
  },
  {
    method: 'post',
    path: '/emojis',
    typed: { contract: api.emojis.create },
    unwrap: (body) => field(body, 'emoji'),
  },
  {
    method: 'delete',
    path: '/emojis/:emojiId',
    typed: { contract: api.emojis.delete },
    unwrap: () => ({}),
  },

  /*
   * Canvases created from markdown, file uploads into a canvas, and labels.
   * Edit access for uploads and label writes is checked by the controller.
   */
  {
    method: 'post',
    path: '/canvases/create',
    typed: { contract: api.canvas.create },
    // No sdlcFolderId: SDLC is not exposed, and the schema strips it.
    body: z.object({
      title: z.string().min(1),
      // none from a transit client: it seals the content itself, with the PATCH below.
      markdown: z.string().min(1).optional(),
      visibility: z.enum(['PUBLIC', 'PRIVATE']).optional(),
      channelId: z.string().min(1).optional(),
    }),
    guards: [canvasChannelGuard],
  },
  /*
   * A canvas's content as Markdown. The content lives in the realtime document,
   * not in the canvas row, so this is the only way to read or replace it over
   * the API. The controller checks view access for a read and edit access for a
   * write.
   */
  {
    method: 'get',
    path: '/canvases/:canvasId/markdown',
    // The product's typed route: its contract opens the sealed title.
    typed: { contract: api.canvas.markdown },
  },
  {
    method: 'patch',
    path: '/canvases/:canvasId/markdown',
    typed: { contract: api.canvas.updateMarkdown },
    // a keyed canvas takes only `content` sealed under the key its GET returned, on that GET's `rev`.
    body: z.union([
      z.object({ markdown: z.string().min(1) }),
      z.object({ content: z.object({ _enc: z.literal('v1'), keyVersion: z.number().int(), data: z.string().min(1) }), baseRev: z.number().int().min(0) }),
    ]),
  },
  {
    method: 'post',
    path: '/canvases/upload',
    // Fields are checked by the controller, which also cleans up the stored
    // file when it refuses; a schema here would refuse after the upload.
    typed: { contract: api.canvas.upload },
  },
  {
    method: 'get',
    path: '/canvases/labels',
    typed: { contract: api.canvas.labels },
    query: z.object({ canvasIds: z.string().min(1) }),
  },
  {
    method: 'get',
    path: '/canvases/labels/suggestions',
    typed: { contract: api.canvas.labelSuggestions },
    query: z.object({
      query: z.string().optional(),
      offset: z.string().regex(/^\d+$/).optional(),
      limit: z.string().regex(/^\d+$/).optional(),
    }),
  },
  {
    method: 'post',
    path: '/canvases/:canvasId/labels',
    typed: { contract: api.canvas.addLabels },
    body: z.object({ names: z.array(z.string()).min(1) }),
  },
  {
    // POST rather than the product route's DELETE: it carries a body, which
    // not every HTTP client will send on a DELETE.
    method: 'post',
    path: '/canvases/:canvasId/labels/remove',
    typed: { contract: api.canvas.removeLabels },
    body: z.object({ labelIds: z.array(z.string()).min(1) }),
    unwrap: unwrapEnvelope,
  },

  /*
   * Ticket field update, including custom form fields and tags. The product
   * route is guarded only by the URL-keyed ACL, which does not apply under
   * /api/sdk, so its protection is restated: the TICKETS write grant, and a
   * ticket the caller can see in their own workspace.
   */
  {
    method: 'patch',
    path: '/tickets/:ticketId',
    typed: { contract: api.tickets.update },
    guards: [middlewareGuard(authorize('TICKETS', AccessType.WRITE)), ticketVisibleGuard],
    unwrap: unwrapEnvelope,
  },

  /*
   * Sub-ticket links: attach an existing ticket under a parent, and detach it.
   * The same controller as the product's /api/sub-tickets, which is guarded by
   * session auth alone — every other rule lives in `linkExistingSubTicketTx` and
   * `unlinkSubTicketTx`: write access to the parent, read access to the child,
   * manual boards only, no cycles, one parent per ticket, all under a workspace
   * lock, with the activity, system message and notification committed alongside.
   * Not the `tickets.createSubTicket` / `updateSubTicket` mutators, which skip
   * every one of those.
   */
  {
    method: 'post',
    path: '/sub-tickets/link',
    typed: { contract: api.subTickets.link },
    body: z.object({
      ticketId: z.string().min(1),
      mappedTicketId: z.string().min(1),
      subTicketTitle: z.string().optional(),
    }),
  },
  {
    method: 'post',
    path: '/sub-tickets/unlink',
    typed: { contract: api.subTickets.unlink },
    body: z.object({ mappingId: z.string().min(1) }),
  },

  /*
   * Desk metrics and the desk report. The controllers enforce access
   * themselves — channel membership, the desk's metricsEnabled preference on
   * the dashboard handlers, and desk owner / channel admin — so nothing is
   * restated here. Metrics responses carry no envelope and pass through as-is.
   */
  {
    method: 'get',
    path: '/channels/:channelId/metrics',
    query: deskMetricsQuery,
    typed: { contract: api.channels.metrics.get },
  },
  {
    method: 'get',
    path: '/desk-metrics/aggregate',
    query: deskMetricsQuery.extend({ channelIds: z.string().min(1) }),
    typed: { contract: api.deskMetrics.aggregate },
  },
  {
    method: 'get',
    path: '/desk-metrics/desks',
    typed: { contract: api.deskMetrics.desks },
  },
  {
    method: 'get',
    path: '/desk-report/:channelId/latest',
    typed: { contract: api.deskReport.latest },
    unwrap: unwrapDeskReportLatest,
  },
  {
    // HTML, not JSON: the typed route writes the page (a stream answer) with its frame headers.
    method: 'get',
    path: '/desk-report/:channelId/view',
    typed: { contract: api.deskReport.view },
    query: z.object({ download: z.enum(['0', '1']).optional() }),
  },
  {
    // Starts an agent run; owner / channel admin only, checked by the controller.
    method: 'post',
    path: '/desk-report/:channelId/generate',
    typed: { contract: api.deskReport.generate },
    unwrap: unwrapDeskReportGenerate,
  },

  /*
   * The agent-facing desk metrics surface: the product's typed
   * /api/desk-metrics/claw routes. The query body is checked by the
   * contract's strict schema, whose 400s name the offending field.
   */
  {
    method: 'get',
    path: '/claw/desk-metrics/desks',
    typed: { contract: api.deskMetrics.claw.desks },
  },
  {
    method: 'post',
    path: '/claw/desk-metrics/query',
    typed: { contract: api.deskMetrics.claw.query },
  },

  /*
   * Transit encryption for SDK clients: the dashboard's /api/transit/* and
   * /api/encryption-manifest routes, served here behind the SDK API's login,
   * which also takes the session as a Bearer header (a browser SDK client has
   * no cookie to send). Session callers only: the key and the manifest belong
   * to a session. Register keeps its own rate limit (typedRateLimit). The
   * artifact bridge never forwards these: an app's request runs with the
   * viewer's dashboard session, whose key it would replace.
   */
  { method: 'get', path: '/transit/config', typed: { contract: api.transit.config }, guards: [requireSession] },
  { method: 'get', path: '/transit/server-keys', typed: { contract: api.transit.serverKeys }, guards: [requireSession] },
  { method: 'post', path: '/transit/register', typed: { contract: api.transit.register }, guards: [requireSession] },
  { method: 'get', path: '/encryption-manifest', typed: { contract: api.encryptionManifest.get }, guards: [requireSession] },
  /**
   * Claw's product API, relayed as the caller (claw/proxy.ts): one route per method and number of
   * path segments (`sdkApi.clawApi`); the allowlist decides which Claw routes exist.
   */
  ...clawApiRoutes(),
];

/** Build the dispatch router for every direct operation: each route runs its typed route. */
export function createDirectRouter(): Router {
  const dispatch = typedDispatchRouter(SDK_API_PREFIX);

  for (const route of ROUTES) {
    const { contract } = route.typed;
    dispatch.route(route.method, route.path, contract, [
      typedLimit(contract),
      typedFiles(contract),
      // The body's transit fields the login could not open (a multipart body is parsed only now) or
      // left for the route (its encrypted fields, which its own encryption steps then take).
      transitFieldsOutsideContract(contract),
      ...(requestContractOf(contract) ? [typedEncryptionSteps(contract)] : []),
      handle(async (req: Request, res: Response) => {
        // Reached by operation id, the v1 handler has already named the call.
        req.sdkCall ??= { op: `${route.method.toUpperCase()} ${route.path}`, kind: 'direct' };
        for (const guard of route.guards ?? []) await guard(req);

        const { status, body, headers, send } = await runTyped(route, req);
        // A page, a file or a stream (the desk report, the Vespa schema): written as the typed route writes it.
        if (send) {
          await sendOrRefuse(res, send);
          return;
        }
        // Only caching headers: never one an answer could carry from the request, such as its Content-Type.
        const cacheControl = headerValue(headers ?? {}, 'cache-control');
        if (cacheControl) res.set('Cache-Control', cacheControl);
        if (status === 204 || body === undefined) {
          res.status(status).end();
          return;
        }
        res.status(status).json(body);
      }),
    ]);
  }

  return dispatch.router;
}

/**
 * Writes a page, file or stream answer, except a refusal: such a route writes its refusals itself,
 * as plain text with their status (a page in an iframe cannot show JSON). Here a write with a
 * status of 400 or more is not sent; it is thrown as the SDK error for that status, so the caller
 * gets the SDK error envelope as from every other route.
 */
async function sendOrRefuse(res: Response, send: (res: Response) => Promise<void>): Promise<void> {
  let status = res.statusCode;
  let refusal: { status: number; body: unknown } | undefined;
  const refuse = (body: unknown): Response => {
    refusal ??= { status, body: Buffer.isBuffer(body) ? body.toString('utf-8') : body };
    return res;
  };
  const own = res as unknown as Record<'status' | 'send' | 'json' | 'end', unknown>;
  const real = { status: res.status.bind(res), send: res.send.bind(res), json: res.json.bind(res), end: res.end.bind(res) };
  own.status = (code: number): Response => {
    status = code;
    return code >= 400 ? res : real.status(code);
  };
  own.send = (body?: unknown): Response => (status >= 400 ? refuse(body) : real.send(body));
  own.json = (body?: unknown): Response => (status >= 400 ? refuse(body) : real.json(body));
  own.end = (...args: unknown[]): Response => (status >= 400 ? refuse(args[0]) : (real.end as (...a: unknown[]) => Response)(...args));
  try {
    await send(res);
  } finally {
    // The prototype's own methods again, for the error envelope and the call log.
    delete own.status;
    delete own.send;
    delete own.json;
    delete own.end;
  }
  if (refusal) throw controllerError(refusal.status, refusal.body);
}

/** A caller with a Spaces session: an app guest token has none, and so no transit key or manifest. */
async function requireSession(req: Request): Promise<void> {
  if (!req.user?.sid) {
    throw new SdkApiError('forbidden', 'Transit encryption needs a Spaces session; an app guest token has none.');
  }
}

/**
 * The typed route's own rate limit, looked up per request (the typed routes are mounted after
 * this router is built), with its refusal in the SDK envelope (`rateLimitRefusal`).
 */
function typedLimit(contract: AnyRouteContract): RequestHandler {
  return (req, res, next) => {
    const limit = typedRateLimit(contract);
    if (!limit) {
      next();
      return;
    }
    res.locals.onRateLimited = (pass: NextFunction): void =>
      pass(new SdkApiError('rate_limited', 'Too many requests of this kind; wait a minute, then retry.'));
    limit(req, res, next);
  };
}

/**
 * The typed route's own upload parsing (multer), looked up per request as typedLimit is: before
 * the guards, which may read a multipart body's fields.
 */
function typedFiles(contract: AnyRouteContract): RequestHandler {
  return (req, res, next) => {
    const upload = typedUpload(contract);
    if (!upload) {
      next();
      return;
    }
    upload(req, res, next);
  };
}

/**
 * The request's transit fields, decrypted as the SDK API's login decrypts a body, except the
 * contract's encrypted fields: the route's encryption steps take those (the login left the body
 * for them, leaveSdkBodiesForRoutes). The SDK encrypts every string of a body, and every text
 * field of a multipart one, which the login cannot open (multer parses it after the login); the
 * encryption service transforms only the fields its rule names, so the rest is opened here. A
 * body the login already opened has nothing left. With client encryption off nothing is left
 * for the route, as the dashboard then sends plaintext.
 */
function transitFieldsOutsideContract(contract: AnyRouteContract): RequestHandler {
  const encrypted = requestContractOf(contract)?.unreadableFields ?? [];
  return (req, _res, next) => {
    const body = req.body as Record<string, unknown> | undefined;
    if (!body || typeof body !== 'object') {
      next();
      return;
    }
    const held = config.enc.apiClientEncryptionEnabled ? encrypted.filter((field) => field in body) : [];
    const kept = Object.fromEntries(held.map((field) => [field, body[field]]));
    req.body = Object.fromEntries(Object.entries(body).filter(([field]) => !held.includes(field)));
    void decryptRequestBody(req, (error?: unknown) => {
      req.body = { ...(req.body as Record<string, unknown>), ...kept };
      next(error);
    });
  };
}

/**
 * The route's encryption steps (typedEncryption), looked up per request as typedLimit is, run in
 * order as Express middleware: each passes on to the next, and the last to the handler.
 */
function typedEncryptionSteps(contract: AnyRouteContract): RequestHandler {
  return (req, res, next) => {
    const steps = typedEncryption(contract) ?? [];
    const run = (index: number, error?: unknown): void => {
      if (error) {
        next(error);
        return;
      }
      const step = steps[index];
      if (!step) {
        next();
        return;
      }
      void step(req, res, (err?: unknown) => run(index + 1, err));
    };
    run(0);
  };
}

/** The SDK direct routes whose contract has encrypted fields, as `METHOD` and a matcher of the full path. */
const ROUTES_WITH_ENCRYPTED_FIELDS = ROUTES.filter((route) => requestContractOf(route.typed.contract)).map((route) => ({
  method: route.method.toUpperCase(),
  path: new RegExp(`^${SDK_API_PREFIX}${route.path.replace(/:\w+/g, '[^/]+')}$`),
}));

/**
 * Before the SDK API's login: a request to a route with encrypted fields keeps its transit fields
 * for the route (leaveBodyForRoute), as the dashboard's call to that route does, so the backend
 * never decrypts the contract's encrypted fields: the route's encryption steps transform them.
 */
export function leaveSdkBodiesForRoutes(req: Request, _res: Response, next: NextFunction): void {
  const path = (req.originalUrl ?? '').split('?')[0] ?? '';
  if (ROUTES_WITH_ENCRYPTED_FIELDS.some((route) => route.method === req.method.toUpperCase() && route.path.test(path))) {
    leaveBodyForRoute(req);
  }
  next();
}

/**
 * Run a route's typed route: the SDK's own checks first (its query coercions, its body shape) and
 * its adjustments, then callTyped (the contract's checks, the access checks, the controller, the
 * answer check), and the answer unwrapped into the SDK's shape.
 */
async function runTyped(route: DirectRoute, req: Request): Promise<TypedAnswer> {
  if (!req.user) throw new SdkApiError('unauthenticated', 'Missing authenticated principal.');
  const checkedQuery = route.query ? (route.query.parse(req.query) as Record<string, unknown>) : (req.query as Record<string, unknown>);
  const checkedBody: unknown = route.body ? route.body.parse(req.body ?? {}) : req.body;
  const query = route.mapQuery ? route.mapQuery(checkedQuery) : checkedQuery;
  const body = route.mapBody ? route.mapBody(checkedBody) : checkedBody;

  let answer: TypedAnswer;
  try {
    // typedLimit, typedFiles and typedEncryptionSteps have run the route's own rate limit, upload
    // parsing and encryption steps, if it has them.
    answer = await callTyped(route.typed.contract, req, { params: req.params, query, body }, {
      rateLimited: true,
      uploaded: true,
      encrypted: requestContractOf(route.typed.contract) !== undefined,
    });
  } catch (error) {
    if (error instanceof ContractError) throw controllerError(error.status, error.body);
    throw error;
  }
  if (answer.send) return answer;
  return { ...answer, body: route.unwrap ? route.unwrap(answer.body) : answer.body };
}

/** A captured header, looked up case-insensitively as HTTP names are. */
function headerValue(headers: Record<string, string>, name: string): string | undefined {
  const wanted = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === wanted) return value;
  }
  return undefined;
}

/** One field of a `{ success, <field> }` envelope. */
function field(raw: unknown, name: string): unknown {
  const body = raw as Record<string, unknown> | undefined;
  if (body?.['success'] === false) {
    throw new SdkApiError('internal', typeof body['error'] === 'string' ? body['error'] : 'The request failed.');
  }
  return body?.[name];
}

/**
 * User search keeps its `{ data, pagination }` shape, minus the two fields that
 * describe how a user signs in rather than who they are.
 */
function unwrapUserSearch(raw: unknown): unknown {
  const body = raw as { data?: unknown; pagination?: unknown } | undefined;
  const rows = Array.isArray(body?.data) ? (body.data as Record<string, unknown>[]) : [];
  return {
    data: rows.map(({ authProvider: _authProvider, orgMemberId: _orgMemberId, ...user }) => user),
    pagination: body?.pagination,
  };
}

/** A path parameter Express has already matched, so present by construction. */
function pathParam(req: Request, name: string): string {
  const value = req.params[name];
  if (!value) throw new SdkApiError('validation_failed', `${name} is required.`);
  return value;
}

/**
 * Run an Express middleware as a guard.
 *
 * The middleware answers a refusal itself, in the product's shape; that answer
 * is captured and re-raised as the SDK error for its status. Calling `next`
 * means it passed.
 */
function middlewareGuard(middleware: RequestHandler): Guard {
  return (req) =>
    new Promise<void>((resolve, reject) => {
      let status = 200;
      const stub = {
        status(code: number) {
          status = code;
          return stub;
        },
        json(payload: unknown) {
          reject(controllerError(status, payload));
          return stub;
        },
      };
      const next: NextFunction = (err?: unknown) => (err ? reject(err) : resolve());
      Promise.resolve(middleware(req, stub as unknown as Response, next)).catch(reject);
    });
}

const BRIEF_DATE = /^\d{4}-\d{2}-\d{2}$/;

async function briefDateGuard(req: Request): Promise<void> {
  if (!BRIEF_DATE.test(req.params['date'] ?? '')) {
    throw new SdkApiError('validation_failed', 'date must be YYYY-MM-DD.');
  }
}

/**
 * The access `getConversationMessage` requires, applied to the conversation a
 * message belongs to: same workspace, membership when the channel is private,
 * and a message not addressed only to somebody else. `getConversationByMessageId`
 * checks none of it. Every refusal is a 404, so a message id does not reveal
 * whether the message exists.
 */
async function messageAccessGuard(req: Request): Promise<void> {
  const user = req.user;
  if (!user) throw new SdkApiError('unauthenticated', 'Missing authenticated principal.');
  const denied = SdkApiError.notFound('Conversation');

  const message = await repositories.messages.findById(pathParam(req, 'messageId'));
  if (!message || (message.visibleTo !== null && message.visibleTo !== user.id)) throw denied;

  const conversation = await repositories.conversations.findById(message.conversationId);
  if (!conversation) throw denied;

  const channel = await repositories.channels.findById(conversation.channelId);
  if (!channel || channel.workspaceId !== user.workspaceId) throw denied;
  if (
    channel.visibility === 'PRIVATE' &&
    !(await repositories.channelParticipants.isParticipant(conversation.channelId, user.id))
  ) {
    throw denied;
  }
}

/**
 * A canvas filed in a channel must be filed by one of its members. The product
 * route does not check; under /api/sdk it would let any caller post into any
 * channel whose id they hold.
 */
async function canvasChannelGuard(req: Request): Promise<void> {
  const user = req.user;
  if (!user) throw new SdkApiError('unauthenticated', 'Missing authenticated principal.');
  const channelId = (req.body as { channelId?: unknown } | undefined)?.channelId;
  if (typeof channelId !== 'string' || !channelId) return;
  if (!(await repositories.channelParticipants.isParticipant(channelId, user.id))) {
    throw SdkApiError.notFound('Channel');
  }
}

/**
 * The ticket exists in the caller's workspace and the caller can read it, by the
 * same rule the ticket table ACL applies to their queries. Otherwise 404.
 */
async function ticketVisibleGuard(req: Request): Promise<void> {
  const user = req.user;
  if (!user?.workspaceId || !user.role) {
    throw new SdkApiError('unauthenticated', 'Missing authenticated principal.');
  }
  const ticket = await db.ticket.findUnique({
    where: { id: pathParam(req, 'ticketId') },
    select: { id: true, workspaceId: true, channelId: true, projectId: true },
  });
  if (
    !ticket ||
    !(await canReadTicket(db, { userId: user.id, workspaceId: user.workspaceId, role: user.role }, ticket))
  ) {
    throw SdkApiError.notFound('Ticket');
  }
}

/**
 * A starting stage the board does not have is refused, not replaced.
 *
 * The ticket repository falls back to the board's first stage when `stageName`
 * matches none of its stages, and Flow boards always start at TODO whatever is
 * sent. The app only ever sends a name it read from the board, so it never sees
 * either; an API caller types the name, and would get a ticket in a stage it did
 * not ask for with nothing to say so. The board is named explicitly for the same
 * reason: without `boardId` the controller picks a default board, and a stage
 * name cannot be checked against a board nobody chose.
 */
async function ticketStageGuard(req: Request): Promise<void> {
  const body = (req.body ?? {}) as { stageName?: unknown; boardId?: unknown };
  const stageName = typeof body.stageName === 'string' ? body.stageName : '';
  if (!stageName) return;

  const boardId = typeof body.boardId === 'string' ? body.boardId : '';
  if (!boardId) {
    throw new SdkApiError('validation_failed', 'stageName needs boardId: a stage is checked against the board it is on.');
  }
  const board = await db.board.findUnique({ where: { id: boardId }, select: { boardType: true } });
  if (!board) throw SdkApiError.notFound('Board');
  if (board.boardType === BoardType.FLOW) {
    throw new SdkApiError('validation_failed', 'Tickets on a Flow board always start at TODO; omit stageName.');
  }
  const stages = await db.stage.findMany({
    where: { boardId },
    select: { name: true },
    orderBy: { sequenceNumber: 'asc' },
  });
  if (!stages.some((stage) => stage.name === stageName)) {
    throw new SdkApiError(
      'validation_failed',
      `Board has no stage "${stageName}". Its stages are: ${stages.map((stage) => stage.name).join(', ')}.`,
    );
  }
}

/**
 * Translate a legacy `{ success, data, error }` envelope into a bare payload.
 *
 * Some paths report failure with HTTP 200 and `success: false`, so this raises
 * rather than returning a body the caller would read as a result.
 */
function unwrapEnvelope(raw: unknown): unknown {
  const body = raw as { success?: boolean; data?: unknown; error?: string } | undefined;
  if (body?.success === false) {
    throw new SdkApiError('internal', body.error ?? 'The request failed.');
  }
  if (body && typeof body === 'object' && 'data' in body) return body.data;
  if (body && typeof body === 'object') {
    const rest = { ...(body as Record<string, unknown>) };
    delete rest['success'];
    return rest;
  }
  return body;
}

/**
 * The latest desk report: `{ success, data, canGenerate }` becomes
 * `{ report, canGenerate }`, keeping the flag `unwrapEnvelope` would drop.
 * `report` is null when the desk has never had one.
 */
function unwrapDeskReportLatest(raw: unknown): unknown {
  const body = raw as { success?: boolean; data?: unknown; canGenerate?: unknown; error?: string } | undefined;
  if (body?.success === false) {
    throw new SdkApiError('internal', body.error ?? 'The request failed.');
  }
  return { report: body?.data ?? null, canGenerate: body?.canGenerate === true };
}

/**
 * "Generate now" reports a refusal — no desk owner, a run already in flight, the
 * agent not installed — as HTTP 200 with `success: false`. Each is a business
 * rule the caller can act on, so it is a 400 carrying the controller's message.
 */
function unwrapDeskReportGenerate(raw: unknown): unknown {
  const body = raw as { success?: boolean; error?: string } | undefined;
  if (body?.success !== true) {
    throw new SdkApiError('validation_failed', body?.error ?? 'The desk report could not be started.');
  }
  return { started: true };
}


/** Parse fields that multipart delivered as JSON strings. */
function reviveJsonFields(body: unknown, fields: readonly string[]): unknown {
  if (!body || typeof body !== 'object') return body;
  const revived = { ...(body as Record<string, unknown>) };
  for (const field of fields) {
    const value = revived[field];
    if (typeof value !== 'string') continue;
    try {
      revived[field] = JSON.parse(value);
    } catch {
      // The controller owns validation and the eventual error response.
    }
  }
  return revived;
}
