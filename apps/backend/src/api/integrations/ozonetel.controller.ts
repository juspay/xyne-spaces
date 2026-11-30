import { AccessType, api } from '@xyne/shared';
import { z } from 'zod';
import { config } from '@/config/env';
import { ContractError, controller } from '@/framework/api';
import { OzonetelConfigValidationError, ozonetelConfigService } from '@/services/ozonetel/ozonetelConfigService';
import { OzonetelError, ozonetelService } from '@/services/ozonetel/ozonetelService';
import { db } from '@/database/client';
import { redisService } from '@/services/redisService';
import { logger } from '@/utils/logger';
import { resourceAccess } from '@/framework/dashboardAccess';

const supportRead = resourceAccess('SUPPORT', AccessType.READ);
const supportAdmin = resourceAccess('SUPPORT', AccessType.ADMIN);



const agentMappingSchema = z.record(
  z.string(),
  z.object({ agentId: z.string().min(1), skill: z.string().optional() }),
);

const saveConfigSchema = z.object({
  channelId: z.string().optional(),
  apiKey: z.preprocess(
    value => (typeof value === 'string' ? value.trim() : value),
    z.string().optional(),
  ),
  apiUser: z.string().min(1),
  baseUrl: z.string().url(),
  toolbarUrl: z.string().url().optional(),
  agentMapping: agentMappingSchema.default({}),
  ticketRules: z.object({
    defaultChannelId: z.string().optional(),
    campaignRouting: z.record(z.string(), z.string()).optional(),
    createTicketOnEvent: z.enum(['new_call', 'agent_answered']).optional(),
    createTicketOnInbound: z.boolean().optional(),
    createTicketOnManual: z.boolean().optional(),
    createTicketOnPreview: z.boolean().optional(),
    createTicketOnProgressive: z.boolean().optional(),
    createTicketOnPredictive: z.boolean().optional(),
    ticketSubjectTemplate: z.string().optional(),
    phoneFieldNames: z.array(z.string()).optional(),
    customerPhoneFieldName: z.string().optional(),
  }).optional(),
});

function resolveAutoSubscribePublicBaseUrl(): string {
  const configured = String(config.backendUrl ?? '').trim().replace(/\/$/, '');
  if (!configured) {
    throw new Error('Cannot build Ozonetel callback URLs without BACKEND_URL');
  }
  return configured;
}

function buildPostCallWebhookUrl(sourceName: string): string {
  const publicBaseUrl = resolveAutoSubscribePublicBaseUrl();
  return `${publicBaseUrl}/api/external-source-sync/${sourceName}/ingest`;
}

async function autoSubscribeWorkspaceTelephony(params: {
  workspaceId: string;
  sourceName: string;
}): Promise<{
  ok: true;
  message: string;
  subscribeBaseUrl: string;
}> {
  const callEventsURL = buildPostCallWebhookUrl(params.sourceName);
  const result = await ozonetelService.subscribeEvents({
    workspaceId: params.workspaceId,
    callEventsURL,
  });

  logger.info('[telephony] auto_subscribe_success', {
    workspaceId: params.workspaceId,
    subscribeBaseUrl: result.subscribeBaseUrl,
    callEventsURL,
  });

  return {
    ok: true,
    message: result.message,
    subscribeBaseUrl: result.subscribeBaseUrl,
  };
}

function buildOzonetelMutationResponse(
  subscribeResult: { message: string } | null,
): {
  ok: true;
  subscribeMessage?: string;
} {
  return subscribeResult
    ? {
        ok: true,
        subscribeMessage: subscribeResult.message,
      }
    : { ok: true };
}

/** The caller's workspace; 401 `{ error: 'unauthorized' }` without one. */
function ensureWorkspaceId(req: { user?: { workspaceId?: string } }): string {
  const workspaceId = req.user?.workspaceId;
  if (!workspaceId) throw new ContractError(401, { error: 'unauthorized' });
  return workspaceId;
}

/** 400 when the workspace has no Ozonetel configuration. */
async function ensureConfiguredWorkspace(workspaceId: string): Promise<void> {
  const cfg = await ozonetelConfigService.getConfig(workspaceId);
  if (!cfg) throw new ContractError(400, { message: 'Ozonetel is not configured for this workspace.' });
}

async function tryAutoSubscribe(params: {
  workspaceId: string;
  reason: 'save';
  channelId?: string;
}): Promise<
  | { ok: true; message: string; subscribeBaseUrl: string }
  | null
> {
  try {
    const sourceName = await ozonetelConfigService.getSourceName(params.workspaceId);
    if (!sourceName) {
      throw new Error(`Ozonetel source name missing after ${params.reason}`);
    }
    return await autoSubscribeWorkspaceTelephony({
      workspaceId: params.workspaceId,
      sourceName,
    });
  } catch (error) {
    logger.warn(`[telephony] auto_subscribe_after_${params.reason}_failed`, {
      workspaceId: params.workspaceId,
      ...(params.channelId ? { channelId: params.channelId } : {}),
      error: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}

/** An Ozonetel API failure as its 400, else the error as it was. */
function ozonetelRefusal(error: unknown): unknown {
  return error instanceof OzonetelError ? new ContractError(400, { message: error.message }) : error;
}

/** An invalid configuration as its 400 (the form's field errors), else the error as it was. */
function configValidationRefusal(error: unknown): unknown {
  return error instanceof OzonetelConfigValidationError
    ? new ContractError(400, { error: 'invalid config', details: { formErrors: [], fieldErrors: error.details.fieldErrors } })
    : error;
}

export const toolbar = controller(api.integrations.ozonetel.toolbar, { checks: { support: supportRead } }, async (input) => {
  const workspaceId = ensureWorkspaceId(input);

  const cfg = await ozonetelConfigService.getConfig(workspaceId);
  const phoneFieldNames = cfg?.ticketRules?.phoneFieldNames ?? [];
  return {
    configured: !!cfg,
    toolbarUrl: cfg?.toolbarUrl ?? null,
    phoneFieldNames,
    // Legacy single field, still read by dashboards built before phoneFieldNames.
    customerPhoneFieldName: phoneFieldNames[0] ?? null,
  };
});

export const getConfig = controller(api.integrations.ozonetel.getConfig, { checks: { support: supportAdmin } }, async (input) => {
  const workspaceId = ensureWorkspaceId(input);

  const channelId = typeof input.query.channelId === 'string' ? input.query.channelId.trim() : '';
  const cfg = await ozonetelConfigService.getConfig(workspaceId);
  if (!cfg) {
    return { configured: false };
  }

  const sourceName = await ozonetelConfigService.getSourceName(workspaceId);
  if (!sourceName) {
    return { configured: false };
  }

  const postCallWebhookURL = buildPostCallWebhookUrl(sourceName);
  const defaultChannelId = cfg.ticketRules?.defaultChannelId?.trim() || '';
  const campaignRouting = cfg.ticketRules?.campaignRouting ?? {};
  const mappedCampaigns =
    channelId
      ? Object.entries(campaignRouting)
          .filter(([, mappedChannelId]) => mappedChannelId.trim() === channelId)
          .map(([campaignName]) => campaignName)
      : [];

  return {
    configured: true,
    apiUser: cfg.apiUser,
    baseUrl: cfg.baseUrl,
    toolbarUrl: cfg.toolbarUrl ?? null,
    postCallWebhookURL,
    agentMapping: cfg.agentMapping,
    ticketRules: {
      ...(cfg.ticketRules ?? {}),
      ...(cfg.ticketRules?.phoneFieldNames?.[0]
        ? { customerPhoneFieldName: cfg.ticketRules.phoneFieldNames[0] }
        : {}),
    },
    ...(channelId
      ? {
          channelRouting: {
            usesChannel:
              defaultChannelId === channelId ||
              mappedCampaigns.length > 0,
            isDefaultChannel: defaultChannelId === channelId,
            mappedCampaigns,
          },
        }
      : {}),
  };
});

export const campaigns = controller(api.integrations.ozonetel.campaigns, { checks: { support: supportAdmin } }, async (input) => {
  const workspaceId = ensureWorkspaceId(input);
  await ensureConfiguredWorkspace(workspaceId);

  try {
    const result = await ozonetelService.listAvailableCampaigns({ workspaceId });
    return {
      ok: true,
      campaigns: result.campaigns,
      raw: result.data,
    };
  } catch (error) {
    if (error instanceof ContractError) throw error;
    throw ozonetelRefusal(error);
  }
});

export const saveConfig = controller(api.integrations.ozonetel.saveConfig, { checks: { support: supportAdmin } }, async (input) => {
  const workspaceId = ensureWorkspaceId(input);

  const parsed = saveConfigSchema.safeParse(input.body);
  if (!parsed.success) {
    throw new ContractError(400, { error: 'invalid config', details: parsed.error.flatten() });
  }

  const existing = await ozonetelConfigService.getConfig(workspaceId);
  const currentChannelId = parsed.data.channelId?.trim() || '';
  const apiKey = parsed.data.apiKey || existing?.apiKey;
  if (!apiKey) {
    throw new ContractError(400, {
      error: 'invalid config',
      details: { formErrors: [], fieldErrors: { apiKey: ['API key is required'] } },
    });
  }

  try {
    await ozonetelConfigService.saveConfig(workspaceId, {
      ...parsed.data,
      apiKey,
      ticketRules: {
        ...(existing?.ticketRules ?? {}),
        ...parsed.data.ticketRules,
        ...(currentChannelId &&
        !(parsed.data.ticketRules?.defaultChannelId?.trim() || existing?.ticketRules?.defaultChannelId?.trim())
          ? { defaultChannelId: currentChannelId }
          : {}),
      },
      webhookSecret: existing?.webhookSecret,
    });
    const subscribeResult = await tryAutoSubscribe({ workspaceId, reason: 'save' });
    return buildOzonetelMutationResponse(subscribeResult);
  } catch (error) {
    if (error instanceof ContractError) throw error;
    throw configValidationRefusal(error);
  }
});

export const subscribeLiveEvents = controller(api.integrations.ozonetel.subscribeLiveEvents, { checks: { support: supportAdmin } }, async (input) => {
  const workspaceId = ensureWorkspaceId(input);
  await ensureConfiguredWorkspace(workspaceId);

  try {
    const sourceName = await ozonetelConfigService.getSourceName(workspaceId);
    if (!sourceName) {
      throw new ContractError(400, { message: 'Ozonetel is not configured for this workspace.' });
    }
    const result = await autoSubscribeWorkspaceTelephony({
      workspaceId,
      sourceName,
    });
    return buildOzonetelMutationResponse(result);
  } catch (error) {
    if (error instanceof ContractError) throw error;
    throw ozonetelRefusal(error);
  }
});

const linkCallSchema = z.object({
  ticketId: z.string().min(1),
  monitorUcid: z.string().min(1),
  ucid: z.string().optional(),
});

// Toolbar-dialled calls carry no ticket id, so the page records which ticket a call belongs to.
export const linkCall = controller(api.integrations.ozonetel.linkCall, { checks: { support: supportRead } }, async (input) => {
  const workspaceId = ensureWorkspaceId(input);

  const parsed = linkCallSchema.safeParse(input.body);
  if (!parsed.success) {
    throw new ContractError(400, { error: 'invalid request', details: parsed.error.flatten() });
  }
  const { ticketId, monitorUcid, ucid } = parsed.data;

  const ticket = await db.ticket.findFirst({
    where: { id: ticketId, workspaceId },
    select: { id: true },
  });
  if (!ticket) {
    throw new ContractError(404, { message: 'Ticket not found.' });
  }

  // The webhook keys on monitorUCID but falls back to ucid, so store both.
  const callIds = new Set([monitorUcid, ucid?.trim()].filter((id): id is string => !!id));
  await Promise.all(
    [...callIds].map(callId => redisService.setOzonetelCallTicket(workspaceId, callId, ticket.id)),
  );
  logger.info('[telephony] call_linked_to_ticket', { workspaceId, ticketId, monitorUcid, ucid });
  return { ok: true };
});

