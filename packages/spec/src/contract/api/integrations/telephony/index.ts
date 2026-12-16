import { route } from '../../../../core/api-route.js';
import { z } from 'zod';

// ─── Telephony (/integrations/telephony/...): dashboard login. ───────────────────────────
// Call connections (a provider account), the providers to pick from, the softphones a viewer can
// open, and a desk's call settings. Connection bodies carry provider secrets: they are never
// answered back (`credentials` in an answer holds only the provider's public fields).
//
// The bodies are open here (each field `unknown`): the controller checks them with its own
// schemas, after the access checks, so a bad body answers `{ error, fieldErrors }` from zod's
// `flatten()` as it always has.

const connectionId = z.object({ connectionId: z.string() });
const channelId = z.object({ channelId: z.string() });

const providerField = z.object({
  key: z.string(),
  label: z.string(),
  type: z.enum(['text', 'secret', 'url']),
  required: z.boolean(),
  placeholder: z.string().optional(),
  help: z.string().optional(),
  defaultValue: z.string().optional(),
});

const provider = z.object({
  id: z.string(),
  displayName: z.string(),
  fields: z.array(providerField),
  callTypes: z.array(z.object({ id: z.string(), label: z.string() })),
  routingKeyLabel: z.string().optional(),
  supportsSubscribe: z.boolean(),
  supportsRoutingKeys: z.boolean(),
});

/** A connection in the list. Desks the viewer can't see are only counted (`privateDeskCount`). */
const connectionSummary = z.object({
  id: z.string(),
  provider: z.string(),
  providerName: z.string(),
  name: z.string(),
  hasSoftphone: z.boolean(),
  desks: z.array(z.object({ channelId: z.string(), isDefault: z.boolean(), routingKeys: z.array(z.string()) })),
  privateDeskCount: z.number(),
});

/** The admin view of a connection: no secrets, plus the webhook URL (which carries the webhook secret). */
const connectionDetails = z.object({
  id: z.string(),
  provider: z.string(),
  name: z.string(),
  credentials: z.record(z.string(), z.string()),
  agentMapping: z.record(z.string(), z.unknown()),
  webhookUrl: z.string().nullable(),
});

/** The webhook registration after a save: null when the provider has none (or nothing to register). */
const subscribeResult = z.object({ ok: z.boolean(), message: z.string() }).nullable();

const deskCallSettings = z.object({
  channelId: z.string(),
  connectionId: z.string(),
  isDefault: z.boolean(),
  routingKeys: z.array(z.string()),
  ticketRules: z.object({
    createTicketOnEvent: z.enum(['new_call', 'agent_answered']),
    callTypes: z.array(z.string()),
    subjectTemplate: z.string().optional(),
  }),
  phoneFieldNames: z.array(z.string()),
});

const ok = z.object({ ok: z.literal(true) });

/** `/integrations/telephony`: call connections and desk call settings. Key order is the mount order. */
export const telephony = route('/telephony', {
  providers: {
    method: 'GET',
    path: '/providers',
    response: z.object({ providers: z.array(provider) }),
  },
  /** Softphones the viewer can open; with `channelId`, the desk's own connection and phone fields. */
  softphone: {
    method: 'GET',
    path: '/softphone',
    query: z.object({ channelId: z.unknown().optional() }),
    response: z.object({
      connections: z.array(z.object({ id: z.string(), name: z.string(), provider: z.string(), url: z.string() })),
      deskConnectionId: z.string().nullable(),
      phoneFieldNames: z.array(z.string()),
    }),
  },
  connections: {
    method: 'GET',
    path: '/connections',
    response: z.object({ connections: z.array(connectionSummary) }),
  },
  /** Support admins only. `provider` and `name` required; `credentials` and `agentMapping` default to `{}`. */
  connectionCreate: {
    method: 'POST',
    path: '/connections',
    body: z.object({
      provider: z.unknown().optional(),
      name: z.unknown().optional(),
      credentials: z.unknown().optional(),
      agentMapping: z.unknown().optional(),
    }),
    response: z.object({ connection: connectionDetails, subscribe: subscribeResult }),
  },
  /** Records which ticket a softphone-dialled call belongs to (those calls carry no ticket id). */
  linkCall: {
    method: 'POST',
    path: '/link-call',
    body: z.object({
      connectionId: z.unknown().optional(),
      ticketId: z.unknown().optional(),
      monitorUcid: z.unknown().optional(),
      ucid: z.unknown().optional(),
    }),
    response: ok,
  },
  /**
   * The ticket a call landed on, for the softphone to open when the agent answers. `ticket` is null
   * until the call's first event is ingested, for a call no desk took, and on a desk the viewer can't open.
   */
  callTicket: {
    method: 'GET',
    path: '/call-ticket',
    query: z.object({
      connectionId: z.unknown().optional(),
      monitorUcid: z.unknown().optional(),
      ucid: z.unknown().optional(),
    }),
    response: z.object({
      ticket: z
        .object({ id: z.string(), xyneId: z.string(), channelId: z.string(), conversationId: z.string() })
        .nullable(),
    }),
  },
  connection: {
    method: 'GET',
    path: '/connections/:connectionId',
    params: connectionId,
    response: z.object({ connection: connectionDetails }),
  },
  connectionUpdate: {
    method: 'POST',
    path: '/connections/:connectionId',
    params: connectionId,
    body: z.object({
      name: z.unknown().optional(),
      credentials: z.unknown().optional(),
      agentMapping: z.unknown().optional(),
    }),
    response: z.object({ connection: connectionDetails, subscribe: subscribeResult }),
  },
  connectionDelete: {
    method: 'POST',
    path: '/connections/:connectionId/delete',
    params: connectionId,
    response: ok,
  },
  /** The provider's routing keys (campaigns). Read access: desk owners pick them for their desk. */
  routingKeys: {
    method: 'GET',
    path: '/connections/:connectionId/routing-keys',
    params: connectionId,
    response: z.object({ routingKeys: z.array(z.string()) }),
  },
  subscribe: {
    method: 'POST',
    path: '/connections/:connectionId/subscribe',
    params: connectionId,
    response: z.object({ ok: z.literal(true), message: z.string() }),
  },
  /** A desk's call settings (null when it has none). Desk owner or channel admin. */
  deskCallSettings: {
    method: 'GET',
    path: '/desks/:channelId/call-settings',
    params: channelId,
    response: z.object({ settings: deskCallSettings.nullable() }),
  },
  deskCallSettingsSet: {
    method: 'POST',
    path: '/desks/:channelId/call-settings',
    params: channelId,
    body: z.object({
      connectionId: z.unknown().optional(),
      isDefault: z.unknown().optional(),
      routingKeys: z.unknown().optional(),
      ticketRules: z.unknown().optional(),
      phoneFieldNames: z.unknown().optional(),
    }),
    response: z.object({ settings: deskCallSettings }),
  },
  deskCallSettingsDelete: {
    method: 'POST',
    path: '/desks/:channelId/call-settings/delete',
    params: channelId,
    response: ok,
  },
});
