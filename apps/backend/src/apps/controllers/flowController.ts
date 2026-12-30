import { MessageType } from '@xyne/shared';
import { api } from '@xyne/spec';
import { ContractError, controller } from '@/framework/api';
import { logger } from '@/utils/logger';
import { repositories } from '@/database/repositories';
import { SsrfBlockedError, safeWebhookFetch } from '@/utils/ssrfGuard';
import { signForApp } from '@/services/encryption/appSecret';
import { prepareAppWebhookDispatch } from '@/apps/core/appUrlResolver';
import { SNS_CONFIRM_ACTION_ID } from './amazonSnsWebhookParser';
import { mintFlowToken, verifyFlowToken } from '@/auth/core/tokens/flowToken';
import { incomingWebhookController } from './incomingWebhookController';
import { findAgentInstall } from '@/claw/agentApps';
import { botNoteHeader } from '@/auth/core/tokens/botNote';
import { mintRunAgentToken, postAgentFlowAction } from '@/claw/events';
import { clawUserTokenHeader } from '@/auth/core/tokens/clawUserToken';
import { getFrontendUrl } from '@/utils/publicUrls';
import { WORKFLOW_APP_ID } from '@/services/workflowChat/adapters/spaces/cards';
import { getAutomationsBotUserId } from '@/automations/steps/automations-bot';
import { handleWorkflowClick } from '@/services/workflowChat/adapters/spaces/spacesChatHandlers';
import {
  validateActionRequest,
  validateFlowDefinition,
  validateAppActionResponse,
  formatValidationErrors,
  flowActionErrorCodeFromStatus,
  isRetryableFlowActionError,
  FLOW_ACTION_ERROR_DEFAULT_MESSAGES,
  type FlowActionErrorCode,
  UserType,
} from '@xyne/shared';
import { derive } from '@xyne/spec';
import { readRowFacts } from '@/database/readFacts';

/**
 * Error body for failures the Spaces backend itself detects (XYNE-66467).
 * `error` keeps its historical text for existing consumers; `code` + `message`
 * are what the dashboard shows. Never put raw upstream bodies in here.
 */
function flowError(
  status: number,
  code: FlowActionErrorCode,
  error: string,
  message: string = FLOW_ACTION_ERROR_DEFAULT_MESSAGES[code]
): ContractError {
  return new ContractError(status, { error, code, message, retryable: isRetryableFlowActionError(code) });
}

/**
 * When an app backend answers non-2xx with a well-formed
 * `{ type: 'error', message, code? }` body, that body IS the user-facing
 * answer. Return it (code defaulted from the HTTP status) instead of wrapping
 * it as "App backend error N" with the JSON stringified into `details`.
 */
function typedAppError(status: number, text: string) {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  const result = validateAppActionResponse(parsed);
  if (!result.success || result.data.type !== 'error') return null;
  const code = result.data.code ?? flowActionErrorCodeFromStatus(status);
  return {
    type: 'error' as const,
    message: result.data.message,
    code,
    retryable: result.data.retryable ?? isRetryableFlowActionError(code),
  };
}


/**
 * Execute a flow action — synchronous, stateless.
 * POST /api/flow/action
 *
 * The full current screen JSON (context.flowJSON) travels in the request body,
 * so this endpoint needs no DB read to process the action.
 * It validates, proxies to the app backend, validates the response, and returns it.
 */
export const executeFlowAction = controller(api.flow.action, async (input) => {
  // 1. Validate incoming ActionRequest
  const reqResult = validateActionRequest(input.body);
  if (!reqResult.success) {
    throw new ContractError(400, {
      error: 'Invalid request',
      code: 'INVALID_REQUEST',
      message: FLOW_ACTION_ERROR_DEFAULT_MESSAGES.INVALID_REQUEST,
      retryable: false,
      // Request-shape errors describe the caller's own payload (no upstream data).
      details: formatValidationErrors(reqResult),
    });
  }

  const { actionId, type, values, context, applyToDraft, deviceSignature, runSignature } = reqResult.data;
  const { messageId, conversationId, flowJSON } = context;
  const userId = input.user?.id;

  // 2. Validate the flowJSON carried inside the context
  const flowResult = validateFlowDefinition(flowJSON);
  if (!flowResult.success) {
    logger.warn('[FLOW-ACTION] Invalid flowJSON in context', {
      errors: formatValidationErrors(flowResult),
    });
    throw flowError(400, 'INVALID_REQUEST', 'Invalid flowJSON in context');
  }

  // 2b. Amazon SNS confirmation is owned by the incoming-webhook controller,
  // not proxied: an incoming webhook has no outbound webhookUrl to proxy to.
  if (actionId === SNS_CONFIRM_ACTION_ID) {
    return await incomingWebhookController.confirmSnsSubscription(values);
  }

  try {
    // 3. Resolve the appId — the decision that picks which app's signing secret
    // and webhook this action is dispatched to, so it must never come from the
    // client unverified.
    //
    // A token means the card was posted via chat.postEphemeral and was never
    // persisted: the signed token is the only record of its owning app, and it
    // is bound to this user and this messageId. Without one, this is an ordinary
    // persisted flow message and the appId is read back from its stored content,
    // exactly as before.
    let appId: string | null;
    // The stored card; none for an ephemeral one.
    let card: { senderId: string; conversationId: string; msgType: string } | null = null;
    if (context.token) {
      if (!userId) {
        throw flowError(401, 'SESSION_EXPIRED', 'Unauthenticated');
      }
      appId = verifyFlowToken(context.token, userId, messageId);
      if (!appId) {
        throw flowError(403, 'SESSION_EXPIRED', 'Invalid or expired flow token');
      }
    } else {
      const message = await repositories.messages.findById(messageId);
      if (!message) {
        throw flowError(
          404,
          'NOT_FOUND',
          `Message not found: ${messageId}`,
          'This message no longer exists.'
        );
      }
      card = message;
      // The content is sealed: the appId of its <div data-flow-appid="..."> tag comes as a fact.
      const facts = await readRowFacts('Message', message, { content: { flowAppId: derive.flowAppId } }, message.workspaceId);
      appId = facts.content?.flowAppId ?? null;
    }
    if (!appId) {
      throw flowError(
        400,
        'INVALID_REQUEST',
        'Message is not a flow UI message or missing appId'
      );
    }

    const workspaceId = input.user?.workspaceId;
    if (!workspaceId) {
      throw flowError(400, 'MISCONFIGURED', 'Workspace not found for user');
    }

    // The token is Xyne's own capability, not the app's business — strip it so
    // it is neither logged nor stored downstream.
    let outboundFlowJSON = flowResult.data;
    if (context.token && flowResult.data.data) {
      const rest = { ...(flowResult.data.data as Record<string, unknown>) };
      delete rest['__xyneFlowToken'];
      outboundFlowJSON = { ...flowResult.data, data: rest };
    }

    // A card posted by a Claw agent (an app with an AGENT bot): send the click to claw-auth
    // with a Spaces-signed event token naming the clicking user, never the app HMAC.
    const agent = userId ? await findAgentInstall(appId, workspaceId) : null;

    // 5. Build the payload sent to the app backend
    const appPayload = {
      actionId,
      type,
      values,
      context: {
        flowJSON: outboundFlowJSON,
        messageId,
        conversationId,
        userId: userId ?? null,
      },
      ...(applyToDraft ? { applyToDraft: true } : {}),
      // The clicking browser's signature over a write card's tool call: only a Claw agent
      // (claw-auth relays it to its data plane) gets it, inside the body the event token's
      // `bh` covers.
      ...(agent && deviceSignature ? { deviceSignature } : {}),
      // Its signature for the run the click starts (a card's message, action and values, as
      // sent here unchanged), the same way: claw-auth hands it to its data plane, with Spaces'
      // word that the card's message is this agent's (claw/events.ts mintRunAgentToken).
      ...(agent && runSignature ? { runSignature, ...(messageId ? { clawRunAgent: mintRunAgentToken(agent.appId, messageId) } : {}) } : {}),
    };
    // Serialize exactly once: the HMAC must cover the same bytes fetch sends.
    const body = JSON.stringify(appPayload);
    let appResponse: globalThis.Response;
    if (userId && appId === WORKFLOW_APP_ID) {
      // Anyone can write a message that looks like a card; only the bot's own may act for whoever clicks.
      if (card && card.senderId !== (await getAutomationsBotUserId(workspaceId))) {
        throw flowError(403, 'INVALID_REQUEST', 'Not a card posted by a workflow');
      }
      const click = { actionId, values, cardData: outboundFlowJSON.data, frontendUrl: getFrontendUrl(input) };
      appResponse = Response.json(await handleWorkflowClick({ userId, workspaceId }, click));
    } else if (agent) {
      logger.info('[FLOW-ACTION] Calling Claw agent', { appId, actionId, type, messageId });
      // The clicking user's Claw user token: an approved write then runs as them, as their runs' calls do.
      // The bot note for the answer (auth/core/tokens/botNote.ts), for a stored card the agent's own bot posted.
      // An ephemeral card has no stored sender to check, so it gets none.
      const note =
        card?.senderId === agent.botUserId && card.msgType === MessageType.BOT
          ? botNoteHeader(agent, { kind: 'event', person: userId!, thread: card.conversationId, msg: messageId })
          : {};
      appResponse = await postAgentFlowAction(agent, userId!, body, { ...clawUserTokenHeader(input.user), ...note });
    } else {
      // 4. Look up the installed app to get its webhook/action URL. Multiple InstalledApps
      // rows can exist for the same appId (one per workspace) and only some carry a
      // webhookUrl, so scope the lookup to the user's workspace and require a configured
      // webhook.
      const installedApp = await repositories.installedApps.findFirst({
        where: {
          appId,
          webhookUrl: { not: null },
          AND: [{ webhookUrl: { not: '' } }],
          user: { workspaceId },
        },
      });
      if (!installedApp?.webhookUrl) {
        throw flowError(502, 'MISCONFIGURED', `No webhook URL configured for app: ${appId}`);
      }
      // A disabled Claw agent: never fall back to the app webhook for it.
      if ((await repositories.users.findById(installedApp.userId))?.userType === UserType.AGENT) {
        throw flowError(404, 'NOT_FOUND', `Agent not available: ${appId}`, 'This agent is no longer available in this workspace.');
      }

      // Flow actions are sent to the same app webhook as ordinary Spaces
      // events, so they must carry the same app-level HMAC. claw-auth treats
      // fields such as context.userId as authoritative; never forward the
      // action unsigned when signing material is missing.
      const app = await repositories.apps.findById(appId);
      if (!app?.signingSecret) {
        logger.error('[FLOW-ACTION] App signing secret is missing', { appId, messageId });
        throw flowError(502, 'MISCONFIGURED', `No signing secret configured for app: ${appId}`);
      }

      const signature = await signForApp(app, body);

      logger.info('[FLOW-ACTION] Calling app backend', { appId, actionId, type, messageId });

      // Resolve INTERNAL apps to their in-cluster pod URL; EXTERNAL apps go through the SSRF guard.
      const dispatchHeaders: Record<string, string> = {
        'Content-Type': 'application/json',
        'X-Xyne-Event': 'flow_action',
        'X-Xyne-Signature': signature,
        'X-Source': 'XyneSpaces',
      };
      let dispatchUrl: string;
      let dispatchIsInternal = false;
      try {
        const prepared = await prepareAppWebhookDispatch(installedApp.webhookUrl, dispatchHeaders);
        dispatchUrl = prepared.url;
        dispatchIsInternal = prepared.isInternal;
      } catch (err) {
        if (err instanceof SsrfBlockedError) {
          logger.warn('[FLOW-ACTION] Blocked SSRF-unsafe webhook URL', { appId, reason: err.message });
        } else {
          logger.error('[FLOW-ACTION] Could not resolve app webhook URL', { appId, error: err });
        }
        throw flowError(502, 'MISCONFIGURED', 'App webhook URL is not allowed');
      }

      // 6. Call the app backend synchronously. Internal = trusted-config pod URL
      // (plain client); external = user-supplied, so pin the connection (rebinding-safe).
      const dispatchInit: RequestInit = {
        method: 'POST',
        headers: dispatchHeaders,
        body,
        redirect: 'manual',
        signal: AbortSignal.timeout(30_000),
      };
      appResponse = dispatchIsInternal
        ? await fetch(dispatchUrl, dispatchInit)
        : await safeWebhookFetch(dispatchUrl, dispatchInit);
    }

    if (!appResponse.ok) {
      const text = await appResponse.text().catch(() => 'unknown error');
      logger.error('[FLOW-ACTION] App backend returned error', {
        status: appResponse.status,
        body: text.slice(0, 300),
      });
      const typed = typedAppError(appResponse.status, text);
      if (typed) {
        // The app answered with a proper typed error — that is the outcome
        // the card renders (FlowRenderer handles `type: 'error'`).
        logger.info('[FLOW-ACTION] App backend returned typed error', {
          appId,
          actionId,
          status: appResponse.status,
          code: typed.code,
        });
        return typed;
      }
      const code = flowActionErrorCodeFromStatus(appResponse.status);
      throw flowError(
        502,
        code === 'INTERNAL' ? 'UPSTREAM_UNAVAILABLE' : code,
        `App backend error ${appResponse.status}`
      );
    }

    const rawAppResponse: unknown = await appResponse.json();

    // 7. Validate the app backend's response
    const responseResult = validateAppActionResponse(rawAppResponse);
    if (!responseResult.success) {
      logger.error('[FLOW-ACTION] App backend returned invalid response', {
        errors: formatValidationErrors(responseResult),
      });
      throw flowError(
        502,
        'INTERNAL',
        'App backend returned invalid response',
        'The app returned a response this card cannot show.'
      );
    }

    // 8. If the response contains a new screen, validate it too
    const appData = responseResult.data;
    if (appData.type === 'open_screen' || appData.type === 'next_screen') {
      const screenResult = validateFlowDefinition(appData.flowJSON);
      if (!screenResult.success) {
        logger.error('[FLOW-ACTION] App backend returned malformed screen', {
          errors: formatValidationErrors(screenResult),
        });
        throw flowError(
          502,
          'INTERNAL',
          'App backend returned malformed screen',
          'The app returned a screen this card cannot show.'
        );
      }

      // Re-mint for the screen the user is about to see. An ephemeral flow holds
      // no server state, so the next step's authority has to travel with it —
      // and a multi-step flow left open past the TTL would otherwise 403 on a
      // step the user has no way to retry.
      if (context.token && userId) {
        appData.flowJSON = {
          ...appData.flowJSON,
          data: {
            ...(appData.flowJSON.data ?? {}),
            __xyneFlowToken: mintFlowToken({ appId, userId, messageId }),
          },
        };
      }
    }

    logger.info('[FLOW-ACTION] Success', { appId, actionId, responseType: appData.type });
    return appData;
  } catch (error) {
    if (error instanceof ContractError) throw error;
    if (error instanceof Error && error.name === 'TimeoutError') {
      logger.error('[FLOW-ACTION] App backend timed out', { messageId });
      throw flowError(
        504,
        'UPSTREAM_UNAVAILABLE',
        'App backend timed out',
        'The app took too long to respond. It is safe to try again.'
      );
    }
    logger.error('[FLOW-ACTION] Unexpected error', error);
    throw flowError(500, 'INTERNAL', 'Internal server error');
  }
});
