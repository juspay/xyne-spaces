import { AccessType } from '@xyne/shared';
import { api } from '@xyne/spec';
import { z } from 'zod';
import { checkAppDeskManager } from '@/api/integrations/app-desk.controller';
import { db } from '@/database/client';
import { ContractError, controller } from '@/framework/api';
import { resourceAccess } from '@/framework/dashboardAccess';
import { findCallTicket } from '@/services/ozonetel/telephonyTicketLink';
import { redisService } from '@/services/redisService';
import { callConnectionService, type CallConnection } from '@/services/telephony/callConnectionService';
import { CallConfigError, type CallProvider } from '@/services/telephony/callProvider';
import { listCallProviders } from '@/services/telephony/callProviderRegistry';
import { deskCallSettingsService, type DeskCallSettingsView } from '@/services/telephony/deskCallSettingsService';
import type { AuthenticatedUser } from '@/types/express';
import { logger } from '@/utils/logger';

// ─── Telephony: call connections and desk call settings (/integrations/telephony) ───────────
// Connection bodies carry provider secrets: never log them.

const supportAdmin = { checks: { support: resourceAccess('SUPPORT', AccessType.ADMIN) } };
const supportRead = { checks: { support: resourceAccess('SUPPORT', AccessType.READ) } };

// The contract's bodies are open objects: these schemas check them after the access checks, and a
// bad one answers zod's flatten() as before. A body that is not an object (a JSON array, the only
// other thing the JSON parser gives) fails the contract itself: the same answer zod gives for it.
const notAnObject = () =>
  new ContractError(400, { error: 'Invalid input: expected object, received array', fieldErrors: {} });

const agentMappingSchema = z.record(
  z.string(),
  z.object({ agentId: z.string().trim().min(1), skill: z.string().optional() }),
);
const credentialsSchema = z.record(z.string(), z.string());

const createConnectionSchema = z.object({
  provider: z.string().min(1),
  name: z.string(),
  credentials: credentialsSchema.default({}),
  agentMapping: agentMappingSchema.default({}),
});

const updateConnectionSchema = z.object({
  name: z.string().optional(),
  credentials: credentialsSchema.optional(),
  agentMapping: agentMappingSchema.optional(),
});

const deskSettingsSchema = z.object({
  connectionId: z.string().min(1),
  isDefault: z.boolean().optional(),
  routingKeys: z.array(z.string()).max(500).optional(),
  ticketRules: z
    .object({
      createTicketOnEvent: z.enum(['new_call', 'agent_answered']).optional(),
      callTypes: z.array(z.string()).optional(),
      subjectTemplate: z.string().max(300).optional(),
    })
    .optional(),
  phoneFieldNames: z.array(z.string()).max(20).optional(),
});

const linkCallSchema = z.object({
  connectionId: z.string().min(1),
  ticketId: z.string().min(1),
  monitorUcid: z.string().min(1),
  ucid: z.string().optional(),
});

const callTicketSchema = z.object({
  connectionId: z.string().trim().min(1),
  monitorUcid: z.string().trim().min(1),
  ucid: z.string().trim().optional(),
});

/** The body checked by `schema`, or the 400 `{ error, fieldErrors }` the routes have always answered. */
function parse<T>(schema: z.ZodType<T>, body: unknown): T {
  const parsed = schema.safeParse(body);
  if (parsed.success) return parsed.data;
  const flat = parsed.error.flatten();
  throw new ContractError(400, {
    error: flat.formErrors[0] ?? 'Invalid request',
    fieldErrors: flat.fieldErrors as Record<string, unknown>,
  });
}

type Caller = { userId: string; workspaceId: string };

/**
 * Runs a route for a caller with a workspace (401 `unauthorized` otherwise). A CallConfigError is
 * the route's refusal: its status and `{ error, fieldErrors? }`.
 */
async function telephony<T>(user: AuthenticatedUser | undefined, run: (caller: Caller) => Promise<T>): Promise<T> {
  if (!user?.id || !user.workspaceId) throw new ContractError(401, { error: 'unauthorized' });
  try {
    return await run({ userId: user.id, workspaceId: user.workspaceId });
  } catch (error) {
    if (error instanceof CallConfigError) {
      throw new ContractError(error.statusCode, {
        error: error.message,
        ...(error.fieldErrors ? { fieldErrors: error.fieldErrors } : {}),
      });
    }
    throw error;
  }
}

/** The desk's owner or a channel admin (checkAppDeskManager), else its refusal. */
async function requireDeskManager(channelId: string, caller: Caller): Promise<void> {
  const verdict = await checkAppDeskManager(channelId, caller.userId, caller.workspaceId);
  if (!verdict.ok) throw new ContractError(verdict.status, { error: verdict.error });
}

function providerView(provider: CallProvider) {
  return {
    id: provider.id,
    displayName: provider.displayName,
    fields: provider.fields,
    callTypes: provider.callTypes,
    ...(provider.routingKeyLabel ? { routingKeyLabel: provider.routingKeyLabel } : {}),
    supportsSubscribe: !!provider.subscribeEvents,
    supportsRoutingKeys: !!provider.listRoutingKeys,
  };
}

/** Desks the viewer can't see are only counted, so their ids and campaigns aren't exposed. */
function summaryView(connection: CallConnection, desks: DeskCallSettingsView[], visibleDeskIds: ReadonlySet<string>) {
  const bound = desks.filter(desk => desk.connectionId === connection.id);
  const visible = bound.filter(desk => visibleDeskIds.has(desk.channelId));
  return {
    id: connection.id,
    provider: connection.provider.id,
    providerName: connection.provider.displayName,
    name: connection.name,
    hasSoftphone: callConnectionService.softphoneUrl(connection) !== null,
    desks: visible.map(desk => ({
      channelId: desk.channelId,
      isDefault: desk.isDefault,
      routingKeys: desk.routingKeys,
    })),
    privateDeskCount: bound.length - visible.length,
  };
}

/** Admin view: no secrets, plus the webhook URL (which carries the webhook secret). */
function detailsView(connection: CallConnection) {
  let webhookUrl: string | null = null;
  try {
    webhookUrl = callConnectionService.webhookUrl(connection);
  } catch {
    webhookUrl = null;
  }
  return {
    id: connection.id,
    provider: connection.provider.id,
    name: connection.name,
    credentials: connection.provider.publicCredentials(connection.credentials),
    agentMapping: connection.agentMapping,
    webhookUrl,
  };
}

/** Registers the webhook after a save; a failure is reported to the admin, not thrown. */
async function trySubscribe(connection: CallConnection): Promise<{ ok: boolean; message: string } | null> {
  if (!connection.provider.subscribeEvents) return null;
  try {
    const message = await callConnectionService.subscribe(connection);
    logger.info('[telephony] auto_subscribe_success', {
      workspaceId: connection.workspaceId,
      connectionId: connection.id,
    });
    return { ok: true, message: message || 'Subscribed' };
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Subscription failed';
    logger.warn('[telephony] auto_subscribe_failed', {
      workspaceId: connection.workspaceId,
      connectionId: connection.id,
      error: message,
    });
    return { ok: false, message };
  }
}

async function requireConnection(workspaceId: string, connectionId: string): Promise<CallConnection> {
  const connection = await callConnectionService.get(workspaceId, connectionId);
  if (!connection) throw new CallConfigError('Call connection not found', 404);
  return connection;
}

/** A provider API failure is the provider's, not ours: answer 502 with its message. */
async function fromProvider<T>(connection: CallConnection, call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (error) {
    if (error instanceof CallConfigError) throw error;
    throw new CallConfigError(
      error instanceof Error ? error.message : `${connection.provider.displayName} request failed`,
      502,
    );
  }
}

/** GET /integrations/telephony/providers */
export const telephonyProviders = controller(api.integrations.telephony.providers, { ...supportRead }, async ({ user }) =>
  telephony(user, async () => ({ providers: listCallProviders().map(providerView) })),
);

/** GET /integrations/telephony/softphone: softphones the viewer can open; the desk's own connection and phone fields when it has them. */
export const telephonySoftphone = controller(api.integrations.telephony.softphone, { ...supportRead }, async ({ user, query }) =>
  telephony(user, async ({ workspaceId }) => {
    const channelId = typeof query.channelId === 'string' ? query.channelId.trim() : '';
    const connections = await callConnectionService.list(workspaceId);
    // Only for a desk the viewer can see.
    const desk = channelId
      ? await db.channel.findFirst({ where: { id: channelId, workspaceId }, select: { id: true } })
      : null;
    const settings = desk ? await deskCallSettingsService.get(workspaceId, desk.id) : null;
    return {
      connections: connections.flatMap(connection => {
        const url = callConnectionService.softphoneUrl(connection);
        return url ? [{ id: connection.id, name: connection.name, provider: connection.provider.id, url }] : [];
      }),
      deskConnectionId: settings?.connectionId ?? null,
      phoneFieldNames: settings?.phoneFieldNames ?? [],
    };
  }),
);

/** GET /integrations/telephony/connections */
export const telephonyConnections = controller(api.integrations.telephony.connections, { ...supportRead }, async ({ user }) =>
  telephony(user, async ({ workspaceId }) => {
    const [connections, desks] = await Promise.all([
      callConnectionService.list(workspaceId),
      deskCallSettingsService.listForWorkspace(workspaceId),
    ]);
    // Request-scoped, so only desks the caller can see.
    const visibleDesks = desks.length
      ? await db.channel.findMany({
          where: { workspaceId, id: { in: desks.map(desk => desk.channelId) } },
          select: { id: true },
        })
      : [];
    const visibleDeskIds = new Set(visibleDesks.map(desk => desk.id));
    return { connections: connections.map(connection => summaryView(connection, desks, visibleDeskIds)) };
  }),
);

/** POST /integrations/telephony/connections */
export const telephonyConnectionCreate = controller(
  api.integrations.telephony.connectionCreate,
  { ...supportAdmin, invalidRequest: notAnObject },
  async ({ user, body }, reply) =>
    telephony(user, async ({ workspaceId }) => {
      const input = parse(createConnectionSchema, body);
      const connection = await callConnectionService.create(workspaceId, input);
      const subscribe = await trySubscribe(connection);
      reply.status(201);
      return { connection: detailsView(connection), subscribe };
    }),
);

/** POST /integrations/telephony/link-call: softphone-dialled calls carry no ticket id, so the page records which ticket a call belongs to. */
export const telephonyLinkCall = controller(
  api.integrations.telephony.linkCall,
  { ...supportRead, invalidRequest: notAnObject },
  async ({ user, body }) =>
    telephony(user, async ({ workspaceId }) => {
      const { connectionId, ticketId, monitorUcid, ucid } = parse(linkCallSchema, body);

      const [ticket, connection] = await Promise.all([
        db.ticket.findFirst({ where: { id: ticketId, workspaceId }, select: { id: true } }),
        callConnectionService.get(workspaceId, connectionId),
      ]);
      if (!ticket) throw new CallConfigError('Ticket not found', 404);
      if (!connection) throw new CallConfigError('Call connection not found', 404);

      // The webhook keys on monitorUCID but falls back to ucid, so store both.
      const callIds = new Set([monitorUcid, ucid?.trim()].filter((id): id is string => !!id));
      await Promise.all([...callIds].map(callId => redisService.setCallTicketLink(connection.id, callId, ticket.id)));
      logger.info('[telephony] call_linked_to_ticket', {
        workspaceId,
        connectionId,
        ticketId,
        monitorUcid,
        ucid,
      });
      return { ok: true as const };
    }),
);

/**
 * GET /integrations/telephony/call-ticket: the ticket a call landed on, so the softphone can open it
 * when the agent answers. Null until the call's first event is ingested; the page asks again.
 */
export const telephonyCallTicket = controller(
  api.integrations.telephony.callTicket,
  { ...supportRead },
  async ({ user, query }) =>
    telephony(user, async ({ workspaceId }) => {
      const { connectionId, monitorUcid, ucid } = parse(callTicketSchema, query);
      const connection = await callConnectionService.get(workspaceId, connectionId);
      if (!connection) throw new CallConfigError('Call connection not found', 404);

      // The webhook keys a call on monitorUCID and falls back to ucid, as link-call stores both.
      const callIds = [...new Set([monitorUcid, ucid].filter((id): id is string => !!id))];
      return { ticket: await findCallTicket(connection.id, callIds) };
    }),
);

/** GET /integrations/telephony/connections/:connectionId */
export const telephonyConnection = controller(api.integrations.telephony.connection, { ...supportAdmin }, async ({ user, params }) =>
  telephony(user, async ({ workspaceId }) => {
    const connection = await requireConnection(workspaceId, params.connectionId);
    return { connection: detailsView(connection) };
  }),
);

/** POST /integrations/telephony/connections/:connectionId */
export const telephonyConnectionUpdate = controller(
  api.integrations.telephony.connectionUpdate,
  { ...supportAdmin, invalidRequest: notAnObject },
  async ({ user, params, body }) =>
    telephony(user, async ({ workspaceId }) => {
      const input = parse(updateConnectionSchema, body);
      const { connection, credentialsChanged } = await callConnectionService.update(
        workspaceId,
        params.connectionId,
        input,
      );
      // The webhook URL never changes, so only new credentials need registering again.
      const subscribe = credentialsChanged ? await trySubscribe(connection) : null;
      return { connection: detailsView(connection), subscribe };
    }),
);

/** POST /integrations/telephony/connections/:connectionId/delete */
export const telephonyConnectionDelete = controller(api.integrations.telephony.connectionDelete, { ...supportAdmin }, async ({ user, params }) =>
  telephony(user, async ({ workspaceId }) => {
    await callConnectionService.remove(workspaceId, params.connectionId);
    return { ok: true as const };
  }),
);

/** GET /integrations/telephony/connections/:connectionId/routing-keys: read access, so desk owners pick campaigns without being support admins. */
export const telephonyRoutingKeys = controller(api.integrations.telephony.routingKeys, { ...supportRead }, async ({ user, params }) =>
  telephony(user, async ({ workspaceId }) => {
    const connection = await requireConnection(workspaceId, params.connectionId);
    const listRoutingKeys = connection.provider.listRoutingKeys?.bind(connection.provider);
    const routingKeys = listRoutingKeys
      ? await fromProvider(connection, () => listRoutingKeys(connection.credentials))
      : [];
    return { routingKeys };
  }),
);

/** POST /integrations/telephony/connections/:connectionId/subscribe */
export const telephonySubscribe = controller(api.integrations.telephony.subscribe, { ...supportAdmin }, async ({ user, params }) =>
  telephony(user, async ({ workspaceId }) => {
    const connection = await requireConnection(workspaceId, params.connectionId);
    if (!connection.provider.subscribeEvents) {
      throw new CallConfigError(`${connection.provider.displayName} has no live-event subscription`);
    }
    const message = await fromProvider(connection, () => callConnectionService.subscribe(connection));
    logger.info('[telephony] subscribe_success', { workspaceId, connectionId: connection.id });
    return { ok: true as const, message: message || 'Subscribed' };
  }),
);

/** GET /integrations/telephony/desks/:channelId/call-settings */
export const deskCallSettings = controller(api.integrations.telephony.deskCallSettings, async ({ user, params }) =>
  telephony(user, async (caller) => {
    await requireDeskManager(params.channelId, caller);
    return { settings: await deskCallSettingsService.get(caller.workspaceId, params.channelId) };
  }),
);

/** POST /integrations/telephony/desks/:channelId/call-settings */
export const deskCallSettingsSet = controller(
  api.integrations.telephony.deskCallSettingsSet,
  { invalidRequest: notAnObject },
  async ({ user, params, body }) =>
    telephony(user, async (caller) => {
      const { workspaceId, userId } = caller;
      const channelId = params.channelId;
      const input = parse(deskSettingsSchema, body);
      await requireDeskManager(channelId, caller);
      const settings = await deskCallSettingsService.save(workspaceId, channelId, input);
      logger.info('[telephony] desk_call_settings_saved', {
        workspaceId,
        channelId,
        userId,
        connectionId: settings.connectionId,
        isDefault: settings.isDefault,
        routingKeys: settings.routingKeys.length,
      });
      return { settings };
    }),
);

/** POST /integrations/telephony/desks/:channelId/call-settings/delete */
export const deskCallSettingsDelete = controller(api.integrations.telephony.deskCallSettingsDelete, async ({ user, params }) =>
  telephony(user, async (caller) => {
    const { workspaceId, userId } = caller;
    const channelId = params.channelId;
    await requireDeskManager(channelId, caller);
    await deskCallSettingsService.remove(workspaceId, channelId);
    logger.info('[telephony] desk_call_settings_removed', { workspaceId, channelId, userId });
    return { ok: true as const };
  }),
);
