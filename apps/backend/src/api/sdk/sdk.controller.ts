/**
 * The SDK API's typed routes.
 *
 * - Its service endpoints, which need no login: `GET /api/sdk/version` and `GET /api/sdk/health`,
 *   so a probe can tell "the API is misconfigured" from "your session is bad". They answer as the
 *   SDK router's other responses do: with the request's correlation id in `X-Request-Id` and one
 *   `[sdk] call` log line (handler.ts `requestId`, `callLog`), which the typed routes, mounted
 *   before the SDK router, do not otherwise get.
 * - Its own routes (`sdkApi`, at /api/sdk/v3/...): the operations with no product route to share.
 *   Typed routes like any other, mounted with the SDK API's login and error envelope (direct.ts
 *   mountSdkRoutes). A refusal is an `SdkApiError`, which reaches the caller in that envelope as it is.
 */

import { api, sdkApi, type AnyRouteContract } from '@xyne/spec';
import { randomUUID } from 'node:crypto';
// DISABLED with radar (SDK 0.5.0): import { MAX_RULES } from '@xyne/shared';
import { db } from '@/database/client';
import type { AuthData } from '@/zero/mutators';
import { ContractError, controller, stream, type Controller, type Reply } from '@/framework/api';
// DISABLED: Claw (and radar and connectors, which Claw powers) comes in SDK 0.5.0. Re-enable by uncommenting.
// import { RadarActionError, radarManualActions } from '@/services/radar/radarManualActions';
// import { radarFeedService } from '@/services/radar/radarFeedService';
// import { radarRuleStore } from '@/services/radar/radarRuleStore';
// import { cleanConditions, parsePageQuery } from '@/services/radar/radarInput';

import { channelsDeskTicketsForThreads } from '@/channelsDesk/desk';
// DISABLED: Claw (and radar and connectors, which Claw powers) comes in SDK 0.5.0. Re-enable by uncommenting.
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

// DISABLED with connectors (SDK 0.5.0): import { config } from '@/config/env';
import type { AuthenticatedUser } from '@/types/express';
import { logger, loggerContext } from '@/utils/logger';
import { REQUEST_ID_HEADER, SdkApiError } from './errors';
import { readsAvailable } from './query';
import { encryptionRules } from './encryption-rules';
import { operationIds, resolveOperation } from './catalog/mapper';
import { retiredVersionRefusal, type RetiredSdkVersion } from './retired';
import { clawApiPath, relayClawRequest } from './claw/proxy';
import { errorHandler } from './handler';

import { runOperation, type OperationAnswer } from './catalog/run';
import { V3 } from './v3';


// ─── /version, /health, the retired versions ───────────────────────────────────

/**
 * The request's correlation id on the answer, as `requestId` sets it: the id `requestLogger`
 * stamped on every log line of this request (from `X-Request-Id`, or minted there).
 */
function echoRequestId(reply: Reply): string {
  const id = loggerContext.getStore()?.requestId ?? `req_${randomUUID()}`;
  reply.header(REQUEST_ID_HEADER, id);
  return id;
}

/** The call log line `callLog` writes for every /api/sdk request; these have no user and no operation. */
function logCall(requestId: string, path: string, status: number, startedAt: number): void {
  const payload = { requestId, method: 'GET', path, status, durationMs: Date.now() - startedAt };
  if (status >= 500) logger.error('[sdk] call', payload);
  else logger.info('[sdk] call', payload);
}

/** GET /api/sdk/version */
export const sdkVersion = controller(api.sdk.version, async ({ route }, reply) => {
  const startedAt = Date.now();
  const requestId = echoRequestId(reply);
  logCall(requestId, route.path, 200, startedAt);
  return { version: 'v3' as const, versions: ['v3'], service: 'xyne-spaces-api' as const };
});

/** GET /api/sdk/health: 200 when reads can be served, else 503 `degraded` with the reason. */
export const sdkHealth = controller(api.sdk.health, async ({ route }, reply) => {
  const startedAt = Date.now();
  const requestId = echoRequestId(reply);
  if (!readsAvailable()) {
    logCall(requestId, route.path, 503, startedAt);
    // Not an error envelope: the degraded health report, as the route has always answered it.
    throw new ContractError(503, {
      status: 'degraded',
      reads: {
        available: false,
        reason:
          'No read replica configured (DATABASE_READ_REPLICA_POOL_URL) and this is a production deployment, ' +
          'which does not fall back to the primary pool.',
      },
    } as unknown as ConstructorParameters<typeof ContractError>[1]);
  }
  logCall(requestId, route.path, 200, startedAt);
  return { status: 'ok' as const, reads: { available: true as const } };
});


/** The caller as the SDK's services see them: the session user, with the org their membership is in. */
async function authDataFor(user: AuthenticatedUser | undefined): Promise<AuthData> {
  if (!user) throw new SdkApiError('unauthenticated', 'Missing authenticated principal.');
  const orgMember = await db.orgMember.findUnique({ where: { memberId: user.memberId }, select: { orgId: true } });
  if (!orgMember) throw new SdkApiError('unauthenticated', 'Organization membership not found.');
  return {
    sub: user.id,
    email: user.email,
    name: user.name,
    displayName: user.displayName ?? undefined,
    workspaceId: user.workspaceId,
    orgId: orgMember.orgId,
    role: user.role,
    orgRole: user.orgRole,
    memberId: user.memberId,
  };
}

/**
 * A service call, its failures as the SDK answers them: an `SdkApiError` as it is, anything else
 * as `internal` with the service's message (never its cause, which can carry a credential).
 */
async function service<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    if (err instanceof SdkApiError || err instanceof ContractError) throw err;
    // DISABLED: Claw (and connectors) comes in SDK 0.5.0: an unreachable or uninstalled agent and the
    // connector failures an app can act on were answered with their codes here.
    // if (err instanceof ClawAgentNotAvailableError) throw new SdkApiError('not_found', err.message, { cause: err });
    // if (err instanceof ClawAgentNotInstalledError) {
    //   throw new SdkApiError('validation_failed', err.message, { reason: 'agent_not_installed', cause: err });
    // }
    // throw connectorError(err) ?? new SdkApiError('internal', err instanceof Error ? err.message : 'The upstream service failed.', { cause: err });
    throw new SdkApiError('internal', err instanceof Error ? err.message : 'The upstream service failed.', { cause: err });
  }
}

// DISABLED: Claw (and radar and connectors, which Claw powers) comes in SDK 0.5.0. Re-enable by uncommenting.
// /** The connector failures an app can act on. `details` is part of the contract: the SDK reads `connector`, and `reason: 'write_tool'`. */
// function connectorError(err: unknown): SdkApiError | undefined {
//   if (err instanceof ConnectorNotConnectedError) {
//     return new SdkApiError('not_connected', err.message, { details: { connector: err.connector }, cause: err });
//   }
//   if (err instanceof ConnectorWriteToolError) {
//     return new SdkApiError('forbidden', err.message, {
//       details: { connector: err.connector, tool: err.tool, reason: 'write_tool' },
//       cause: err,
//     });
//   }
//   if (err instanceof ConnectorNotFoundError) return new SdkApiError('not_found', err.message, { cause: err });
//   if (err instanceof ConnectorRateLimitedError) return new SdkApiError('rate_limited', err.message, { cause: err });
//   if (err instanceof ConnectorValidationError) return new SdkApiError('validation_failed', err.message, { cause: err });
//   return undefined;
// }

/** A retired version's operation endpoint: always the 503 naming the upgrade (retired.ts). */
function retired(version: RetiredSdkVersion) {
  return async (): Promise<never> => {
    throw retiredVersionRefusal(version, loggerContext.getStore()?.requestId ?? `req_${randomUUID()}`);
  };
}

/** POST /api/sdk/v1/query, /v1/mutate, /v2/query, /v2/mutate. */
export const sdkRetiredV1Query = controller(api.sdkRetired.v1Query, retired('v1'));
export const sdkRetiredV1Mutate = controller(api.sdkRetired.v1Mutate, retired('v1'));
export const sdkRetiredV2Query = controller(api.sdkRetired.v2Query, retired('v2'));
export const sdkRetiredV2Mutate = controller(api.sdkRetired.v2Mutate, retired('v2'));

// ─── /query, /mutate, /encryption-rules ──────────────────────────────────────────

/** An operation's answer: a direct route's is written by that route, on the caller's request. */
function operationAnswer<T>(answer: OperationAnswer, json: (answer: Exclude<OperationAnswer, { kind: 'direct' }>) => T) {
  if (answer.kind === 'direct') return stream((res) => answer.run(res.req, res));
  return json(answer);
}

/** POST /query: an operation that reads, by its id (catalog/run.ts runOperation). */
export const sdkQuery = controller(sdkApi.query, async ({ body, user, transitCaller }) =>
  operationAnswer(await runOperation(V3, 'query', { op: body.op, args: body.args, user, transitCaller }), (answer) => ({
    data: answer.kind === 'data' ? answer.data : null,
  })),
);

/** POST /mutate: an operation that writes, by its id (catalog/run.ts runOperation). */
export const sdkMutate = controller(sdkApi.mutate, async ({ body, user, transitCaller }) =>
  operationAnswer(await runOperation(V3, 'mutator', { op: body.op, args: body.args, user, transitCaller }), (answer) => ({
    success: true as const,
    ...(answer.kind === 'written' && answer.generated ? { generated: { ...answer.generated } } : {}),
  })),
);

/**
 * GET /encryption-rules: the operations whose mutator has an argument the client encrypts, and the
 * manifest rule each SDK address's request follows (encryption-rules.ts).
 */
export const sdkEncryptionRules = controller(sdkApi.encryptionRules, async (_input, reply) => {
  reply.header('Cache-Control', 'no-store');
  const { ops, routes } = encryptionRules(operationIds, resolveOperation);
  return {
    ops: Object.fromEntries(Object.entries(ops).map(([op, rule]) => [op, { mutator: rule.mutator, mentionFields: [...rule.mentionFields] }])),
    routes: Object.fromEntries(Object.entries(routes).map(([address, rule]) => [address, { ...rule }])),
  };
});

// ─── /claw/api/... ─────────────────────────────────────────────────────────────

/** A relayed Claw call: the request is relayed to claw-auth as the caller (claw/proxy.ts), which writes the answer. */
const relayClaw = async () =>
  stream(async (res) => {
    try {
      await relayClawRequest(res.req, res, clawApiPath(res.req));
    } catch (err) {
      // A refused route, Claw unreachable or a claw-auth error: the SDK error envelope with its own
      // status. Once part of an answer has gone out, the stream's own handler ends it.
      if (res.headersSent) throw err;
      errorHandler(err, res.req, res, () => undefined);
    }
  });

/** The relay's controller for each address of one method (`sdkApi.clawApi.<method>`). */
function relayed<T extends Record<string, AnyRouteContract>>(table: T): { [K in keyof T]: Controller<T[K]> } {
  return Object.fromEntries(
    Object.entries(table).map(([name, contract]) => [name, controller(contract as AnyRouteContract, relayClaw)]),
  ) as { [K in keyof T]: Controller<T[K]> };
}

/** `/claw/api/...`: every address relays (claw/proxy.ts; the allowlist decides which Claw routes exist). */
export const sdkClawApi = {
  get: relayed(sdkApi.clawApi.get),
  post: relayed(sdkApi.clawApi.post),
  put: relayed(sdkApi.clawApi.put),
  patch: relayed(sdkApi.clawApi.patch),
  delete: relayed(sdkApi.clawApi.delete),
};

// ─── /me ───────────────────────────────────────────────────────────────────────

/** GET /me: who the authenticated user is, from the session the SDK API's login verified. */
export const sdkMe = controller(sdkApi.me, async ({ user }) =>
  service(async () => {
    const authData = await authDataFor(user);
    return {
      id: authData.sub,
      email: authData.email,
      name: authData.name,
      displayName: authData.displayName ?? null,
      workspaceId: authData.workspaceId,
      orgId: authData.orgId,
      memberId: authData.memberId,
      role: authData.role,
      orgRole: authData.orgRole,
    };
  }),
);

// ─── /channels-desk ────────────────────────────────────────────────────────────

/** POST /channels-desk/tickets: refused if any thread is not the caller's to read. */
export const sdkChannelsDeskTickets = controller(sdkApi.channelsDesk.tickets, async ({ user, body }) =>
  service(async () => {
    const authData = await authDataFor(user);
    const tickets = await channelsDeskTicketsForThreads(authData.workspaceId, body.conversationIds);
    if (!tickets) throw new SdkApiError('forbidden', 'One or more of these conversations are not yours to read.');
    return { tickets };
  }),
);

// DISABLED: Claw (and radar and connectors, which Claw powers) comes in SDK 0.5.0. Re-enable by uncommenting.
// // ─── /claw ─────────────────────────────────────────────────────────────────────
//
// /**
//  * Who a Claw call acts as. `orgId` is passed explicitly: claw-auth derives one from a session
//  * cookie, and without it the roster is not narrowed to one org. The session cookie is built from
//  * the token the login verified, never the request's own Cookie header, which can belong to another
//  * session (with a Bearer session) whose org claw-auth would then use.
//  */
// function clawIdentity(token: string | undefined, authData: AuthData): ScopedClawIdentity {
//   const cookie = token && authData.workspaceId ? `xyne_last_workspace=${authData.workspaceId}; xyne_ws_${authData.workspaceId}_token=${token}` : undefined;
//   return {
//     userId: authData.sub,
//     ...(authData.orgId ? { orgId: authData.orgId } : {}),
//     ...(authData.workspaceId ? { workspaceId: authData.workspaceId } : {}),
//     ...(cookie ? { cookie } : {}),
//   };
// }
//
// /** GET /claw/agents: the caller's roster, scoped to their org and workspace. */
// export const sdkClawAgents = controller(sdkApi.claw.agents, async ({ user, transitCaller }) =>
//   service(async () => {
//     const agents = await listScopedClawAgents(clawIdentity(transitCaller.authToken, await authDataFor(user)));
//     return agents as unknown as Record<string, unknown>[];
//   }),
// );
//
// /** GET /claw/runs/:sessionId: a run the caller started. */
// export const sdkClawRun = controller(sdkApi.claw.run, async ({ user, params }) =>
//   service(async () => {
//     const authData = await authDataFor(user);
//     const status = await getS2SClawRunStatus(params.sessionId, authData.sub);
//     if (!status) throw SdkApiError.notFound('Claw run');
//     return status as unknown as Record<string, unknown>;
//   }),
// );
//
// // ─── /connectors ───────────────────────────────────────────────────────────────
//
// /** A connector's `McpServer.type`, as it appears in `/connectors/:type/...`. */
// const CONNECTOR_TYPE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
//
// function connectorType(type: string): string {
//   if (!CONNECTOR_TYPE.test(type)) throw new SdkApiError('validation_failed', 'Invalid connector type.');
//   return type;
// }
//
// /** The viewer, as Spaces knows them; claw-auth maps this to their Claw user. */
// function connectorViewer(authData: AuthData): ConnectorViewer {
//   return { spacesUserId: authData.sub, ...(authData.workspaceId ? { workspaceId: authData.workspaceId } : {}) };
// }
//
// /** The dashboard's connector page, where credential-form connectors are set up. */
// function connectorSettingsUrl(workspaceId: string, type: string): string {
//   const base = config.frontendUrl.replace(/\/+$/, '');
//   return `${base}/${encodeURIComponent(workspaceId)}/ai/library/mcp/${encodeURIComponent(type)}`;
// }
//
// /**
//  * Where the browser lands after an OAuth consent: the dashboard that made the request. claw-auth
//  * re-validates it against its own allowlist regardless.
//  */
// function defaultReturnTo(origin: string | undefined): string {
//   if (origin && /^https?:\/\//.test(origin)) return origin;
//   return config.frontendUrl;
// }
//
// /** GET /connectors */
// export const sdkConnectors = controller(sdkApi.connectors.list, async ({ user }) =>
//   service(async () => {
//     const authData = await authDataFor(user);
//     return { connectors: (await listConnectors(connectorViewer(authData))) as unknown as Record<string, unknown>[] };
//   }),
// );
//
// /** GET /connectors/:type/tools */
// export const sdkConnectorTools = controller(sdkApi.connectors.tools, async ({ user, params }) =>
//   service(async () => {
//     const authData = await authDataFor(user);
//     return { tools: (await listConnectorTools(connectorViewer(authData), connectorType(params.type))) as unknown as Record<string, unknown>[] };
//   }),
// );
//
// /** POST /connectors/:type/call */
// export const sdkConnectorCall = controller(sdkApi.connectors.call, async ({ user, params, body }) =>
//   service(async () => {
//     const authData = await authDataFor(user);
//     return callConnectorTool(connectorViewer(authData), connectorType(params.type), body.tool, body.args ?? {});
//   }),
// );
//
// /** POST /connectors/:type/connect */
// export const sdkConnectorConnect = controller(sdkApi.connectors.connect, async ({ user, params, body, headers }) =>
//   service(async () => {
//     const authData = await authDataFor(user);
//     const type = connectorType(params.type);
//     const result = await startConnectorConnect(connectorViewer(authData), type, {
//       returnTo: body.returnTo ?? defaultReturnTo(headers.origin),
//       settingsUrl: connectorSettingsUrl(authData.workspaceId, type),
//     });
//     return result as unknown as Record<string, unknown>;
//   }),
// );
//
// // ─── /radar ────────────────────────────────────────────────────────────────────
//
// /** The caller as radar sees them. As on the product routes, a caller with no resolved role is refused. */
// async function radarAuth(user: AuthenticatedUser | undefined): Promise<{ userId: string; workspaceId: string; role: string }> {
//   const authData = await authDataFor(user);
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
// function radarConditions(conditions: unknown): { scope: string; values: string[] }[] {
//   const cleaned = cleanConditions(conditions);
//   if ('error' in cleaned) throw new SdkApiError('validation_failed', cleaned.error);
//   return cleaned.conditions;
// }
//
// const rows = (value: unknown): Record<string, unknown>[] => value as Record<string, unknown>[];
// const row = (value: unknown): Record<string, unknown> => value as Record<string, unknown>;
//
// export const sdkRadarPendingMe = controller(sdkApi.radar.pendingMe, async ({ user }) =>
//   service(async () => ({ threads: rows(await radarFeedService.pendingMe(await radarAuth(user))) })),
// );
//
// export const sdkRadarWaitingOn = controller(sdkApi.radar.waitingOn, async ({ user }) =>
//   service(async () => ({ threads: rows(await radarFeedService.waitingOn(await radarAuth(user))) })),
// );
//
// /** Paged when the caller asks for a page; the whole feed otherwise, as on the product route. */
// export const sdkRadarPendingOthers = controller(sdkApi.radar.pendingOthers, async ({ user, query }) =>
//   service(async () => {
//     const auth = await radarAuth(user);
//     if (typeof query['page'] === 'string') return row(await radarFeedService.pendingOthersPage(auth, parsePageQuery(query as Parameters<typeof parsePageQuery>[0])));
//     return { threads: rows(await radarFeedService.pendingOthers(auth)) };
//   }),
// );
//
// export const sdkRadarResolve = controller(sdkApi.radar.resolve, async ({ user, params }) =>
//   service(async () => row(await radarAction(async () => radarManualActions.resolveItem(await radarAuth(user), params.itemId)))),
// );
//
// export const sdkRadarDismiss = controller(sdkApi.radar.dismiss, async ({ user, params }) =>
//   service(async () => row(await radarAction(async () => radarManualActions.dismissItem(await radarAuth(user), params.itemId)))),
// );
//
// export const sdkRadarRules = controller(sdkApi.radar.rules, async ({ user }) =>
//   service(async () => ({ rules: rows(await radarRuleStore.list(await radarAuth(user))) })),
// );
//
// /** POST /radar/rules: counted and written together, as on the product route. */
// export const sdkRadarCreateRule = controller(sdkApi.radar.createRule, async ({ user, body }) =>
//   service(async () => {
//     const conditions = radarConditions(body.conditions);
//     const rule = await radarRuleStore.createWithinLimit(await radarAuth(user), conditions, MAX_RULES);
//     if (!rule) throw new SdkApiError('validation_failed', `At most ${MAX_RULES} rules`);
//     return { rule: row(rule) };
//   }),
// );
//
// export const sdkRadarUpdateRule = controller(sdkApi.radar.updateRule, async ({ user, params, body }) =>
//   service(async () => {
//     const conditions = radarConditions(body.conditions);
//     const rule = await radarRuleStore.update(await radarAuth(user), params.ruleId, conditions);
//     if (!rule) throw SdkApiError.notFound('Rule');
//     return { rule: row(rule) };
//   }),
// );
//
// export const sdkRadarDeleteRule = controller(sdkApi.radar.deleteRule, async ({ user, params }) =>
//   service(async () => {
//     if (!(await radarRuleStore.remove(await radarAuth(user), params.ruleId))) throw SdkApiError.notFound('Rule');
//     return { id: params.ruleId };
//   }),
// );
