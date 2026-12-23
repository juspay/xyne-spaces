import { InstalledAppsRepository } from '@/database/repositories/installedAppsRepository';
import { isValidUrl } from '@/utils/urlUtils';
import { AppEventType, BaseAppEvent } from '@/apps/types';
import { logger } from '@/utils/logger';
import { config } from '@/config/env';
import { getEncryptionProvider } from '@/services/encryption';
import type { CanvasRefs } from '@/utils/canvasRef';
import { decrypt } from '@/services/encryptionService';
import { prepareAppWebhookDispatch } from './appUrlResolver';
import { safeWebhookFetch } from '@/utils/ssrfGuard';
import { externalBody, type ExternalResponse } from '@/services/encryption/egress';
import { auditDlpEgress, dlpRestoreFor } from '@/services/dlp/customerReply';
import { applyDlpToBody, dlpEgressOptions, type DlpEgressCounts, type DlpRestore } from '@/services/dlp/egress';
import crypto from 'crypto';
import { repositories } from '@/database/repositories';
import { agentInstallsForUsers, dispatchAgentEvent } from '@/claw/events';

const installedAppsRepository = new InstalledAppsRepository();


export function signWebhookPayload(payload: string, signingSecret: string): string {
    return crypto
        .createHmac('sha256', signingSecret)
        .update(payload)
        .digest('hex');
}

/**
 * The app events that carry real values in place of DLP tokens: the app needs the text itself
 * (it delivers a desk reply to the customer, or acts on an email or a changed field). Every other
 * event goes out with placeholders, like everything else that leaves.
 */
const DLP_RESTORE_EVENTS: ReadonlySet<string> = new Set([AppEventType.DESK_REPLY, AppEventType.ADDITIONAL_FORM_FIELD_UPDATED, AppEventType.EMAIL]);

/**
 * The restore option for an event, or undefined when it goes out with placeholders: not one of
 * the three events, no workspace or conversation on it, or the workspace has not allowed
 * APP_WEBHOOK (dlp.egressRestore) or is not enforcing. Only tokens created in the event's own
 * conversation are restored, and for an event a user caused (a desk reply, a field change) only
 * the PII types that user may see there.
 */
async function dlpRestoreForEvent(event: BaseAppEvent): Promise<{ restore: DlpRestore; workspaceId: string } | undefined> {
    if (!DLP_RESTORE_EVENTS.has(event.eventType)) {
        return undefined;
    }
    const payload = event.payload as { workspaceId?: string | null; conversationId?: string | null; replierUserId?: string; updatedBy?: string };
    const restore = await dlpRestoreFor(payload.workspaceId, 'APP_WEBHOOK', payload.conversationId, payload.replierUserId ?? payload.updatedBy ?? null);
    return restore && payload.workspaceId ? { restore, workspaceId: payload.workspaceId } : undefined;
}

/** The reveal log row for an event that carried real values (basis EGRESS). */
function auditEventRestore(event: BaseAppEvent, workspaceId: string, counts: DlpEgressCounts | undefined): Promise<void> {
    const payload = event.payload as { conversationId?: string; ticketId?: string; replierUserId?: string; updatedBy?: string };
    return auditDlpEgress(
        {
            workspaceId,
            actorUserId: payload.replierUserId ?? payload.updatedBy ?? null,
            entityType: payload.ticketId ? 'ticket' : 'conversation',
            entityId: payload.ticketId ?? payload.conversationId ?? '',
            destination: `app-webhook:${event.eventType}`,
        },
        counts,
    );
}

export async function sendWebhookNotification(
    webhookUrl: string,
    event: BaseAppEvent,
    signingSecret: string,
    canvasRefs?: CanvasRefs,
): Promise<ExternalResponse> {
    const dlp = await dlpRestoreForEvent(event);
    // Sealed fields (message content, file names, call titles) go out as the values they hold:
    // ciphertext the egress proxy opens inside its seal, or the text when nothing is encrypted.
    // DLP tokens become placeholders here, unless this event carries real values: then they are
    // kept for the step that restores them (the seal through the gateway, or below when direct).
    let payload = externalBody(event, { keepDlpTokens: Boolean(dlp) });

    const { url, headers: baseHeaders, isInternal } = await prepareAppWebhookDispatch(webhookUrl, {
        'Content-Type': 'application/json',
        'X-Source': 'XyneSpaces',
    });

    // External bots get their events from the egress transit proxy: the encryption service
    // signs and seals the event to the proxy's key, so only the proxy can read it or see
    // where it goes. Internal targets (trusted in-cluster pods) stay direct.
    if (config.internal.transitProxyEgressUrl && !isInternal) {
        const delivered = await deliverViaEgressProxy(url, payload, signingSecret, event, canvasRefs, dlp?.restore);
        if (dlp) await auditEventRestore(event, dlp.workspaceId, delivered.dlp);
        return delivered;
    }
    // Direct: the values the backend can read are restored here, before the payload is signed.
    let restored: DlpEgressCounts | undefined;
    if (dlp) {
        const rewritten = await applyDlpToBody(JSON.parse(payload) as unknown, dlpEgressOptions(dlp.workspaceId, dlp.restore), `app-webhook:${event.eventType}`);
        payload = JSON.stringify(rewritten.body);
        restored = { restored: rewritten.restored, placeholders: rewritten.placeholders, degraded: rewritten.degraded };
    }
    const headers = { ...baseHeaders, 'X-Xyne-Signature': signWebhookPayload(payload, signingSecret) };
    // `{{canvasRef:…}}` is filled in only by the egress proxy; the backend can't.
    // TODO(claw-enc): the only internal target, claw-auth, ignores CALL_SUMMARY_READY today. If it
    // starts using it, send an empty summary and let it read the canvas by canvasId.
    if (canvasRefs) {
        throw new Error('An encrypted canvas can be delivered only through the egress transit proxy');
    }

    try {
        const init: RequestInit = {
            method: 'POST',
            headers,
            body: payload,
            // 'manual' so a 3xx to an internal host cannot bypass the guard above.
            redirect: 'manual',
        };
        // Internal targets are trusted-config pod URLs (plain client); external
        // targets are user-supplied, so validate + pin the connection (rebinding-safe).
        const response = isInternal
            ? await fetch(url, init)
            : await safeWebhookFetch(url, init);

        const text = await response.text().catch(() => '');

        if (!response.ok) {
            throw new Error(`Webhook request failed with status ${response.status}: ${text || 'Unable to read error response'}`);
        }

        logger.info('[handleAppMentionEvents] Successfully sent webhook notification', {
            webhookUrl,
            eventType: event.eventType,
            status: response.status,
        });

        let body: unknown = text;
        try { body = text ? JSON.parse(text) : undefined; } catch { /* keep raw text */ }
        if (dlp) await auditEventRestore(event, dlp.workspaceId, restored);
        return { status: response.status, body, viaGateway: false, ...(restored && { dlp: restored }) };
    } catch (error) {
        throw error;
    }
}

/**
 * Deliver one event through the egress transit proxy (`POST <egress>/deliver { sealed }`).
 * The proxy answers `{ status, body }` with the bot's own reply; a non-2xx from the bot fails
 * the delivery the same way a direct fetch does.
 */
async function deliverViaEgressProxy(
    webhookUrl: string,
    payload: string,
    signingSecret: string,
    event: BaseAppEvent,
    canvasRefs?: CanvasRefs,
    dlpRestore?: DlpRestore,
): Promise<ExternalResponse> {
    const { sealed, dlp } = await getEncryptionProvider().sealEvent({
        ...(canvasRefs ? { canvasRefs: canvasRefs.refs, canvasRefNonce: canvasRefs.nonce } : {}),
        proxyClient: { role: 'egress', version: config.internal.transitProxyEgressKeyVersion },
        body: payload,
        ...('workspaceId' in event.payload && event.payload.workspaceId ? { workspaceId: event.payload.workspaceId } : {}),
        // Real values only when asked (dlpRestoreForEvent); the encryption service allows it for this target.
        target: { type: 'webhook', url: webhookUrl, signingSecret, ...(dlpRestore && { dlp: dlpRestore }) },
    });
    const response = await fetch(`${config.internal.transitProxyEgressUrl}/deliver`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sealed }),
        redirect: 'manual',
        signal: AbortSignal.timeout(config.internal.transitProxyEgressTimeoutMs),
    });
    const text = await response.text().catch(() => '');
    // a reply may echo the canvas text the proxy put in; keep it out of errors and logs.
    const shown = (body: unknown) => (canvasRefs ? 'withheld, the event carried canvas text' : typeof body === 'string' && body ? body : 'no body');
    if (!response.ok) {
        throw new Error(`Egress transit proxy refused the delivery with status ${response.status}: ${shown(text)}`);
    }
    const result = (JSON.parse(text) as { status?: unknown; body?: unknown });
    const status = typeof result.status === 'number' ? result.status : 0;
    if (status < 200 || status >= 300) {
        throw new Error(`Webhook request failed with status ${status}`);
    }
    logger.info('[handleAppMentionEvents] Delivered webhook through the egress transit proxy', {
        eventType: event.eventType,
        status,
    });
    // The app's answer comes back encrypted for this lane (every string of it): only the facts
    // a caller asks for are read, through gatewayAnswerFacts.
    return { status, body: result.body, viaGateway: true, ...(dlp && { dlp }) };
}

export async function handleEventSubscriptionsForUsers(
    event: BaseAppEvent,
    userIds: string[],
): Promise<void> {
    if (userIds.length === 0) {
        return;
    }

    const senderUserId = 'userId' in event.payload ? event.payload.userId : undefined;

    // Claw agents (apps with an AGENT bot): delivered to claw-auth with a Spaces-signed,
    // body-bound event token (claw/events.ts), never the app webhook + signing secret.
    const agentUserIds = new Set<string>();
    try {
        const agents = await agentInstallsForUsers(userIds);
        for (const agent of agents) agentUserIds.add(agent.botUserId);
        agents
            .filter((agent) => agent.botUserId !== senderUserId)
            .map(async (agent) => {
                try {
                    await dispatchAgentEvent(agent, event);
                } catch (error) {
                    logger.error('Failed to deliver event to Claw agent', {
                        appId: agent.appId,
                        eventType: event.eventType,
                        error: error instanceof Error ? error.message : String(error),
                    });
                }
            });
    } catch (error) {
        logger.error('Failed to resolve Claw agent recipients', {
            eventType: event.eventType,
            error: error instanceof Error ? error.message : String(error),
        });
    }

    // Normal apps only: an agent never gets the HMAC webhook, even with an old webhookUrl set.
    const installedAppsWithWebhooks = await installedAppsRepository.findWithWebhooksByUserIds(
        userIds.filter((id) => !agentUserIds.has(id)),
    );

    const appsWithValidWebhooks = installedAppsWithWebhooks.filter(
        app => app.webhookUrl && isValidUrl(app.webhookUrl)
    );

    const senderId = 'userId' in event.payload ? event.payload.userId : undefined;
    const appsToNotify = senderId
        ? appsWithValidWebhooks.filter(app => app.userId !== senderId)
        : appsWithValidWebhooks;

    if (appsToNotify.length === 0) {
        logger.info(`No apps with valid webhooks found (excluding sender)`, {
            userIds,
            senderId,
        });
        return;
    }

    appsToNotify.map(async (app) => {
        try {
            const secretEnc = app.app?.signingSecret;
            if (!secretEnc) {
                logger.warn(`App has no signing secret; skipping webhook`, { userId: app.userId });
                return { success: false, userId: app.userId, webhookUrl: app.webhookUrl };
            }
            const decryptedSigningSecret = decrypt(secretEnc);
            await sendWebhookNotification(app.webhookUrl!, event, decryptedSigningSecret);
            return { success: true, userId: app.userId, webhookUrl: app.webhookUrl };
        } catch (error) {
            logger.error(`Failed to send webhook notification`, {
                userId: app.userId,
                webhookUrl: app.webhookUrl,
                eventType: event.eventType,
                error: error,
            });
            return { success: false, userId: app.userId, webhookUrl: app.webhookUrl, error };
        }
    });
}

/**
 * Emit an event to all apps installed in a workspace.
 * Apps filter on their side based on eventType and payload fields.
 * 
 * @param workspaceId - The workspace ID to find installed apps
 * @param event - The event to emit (includes eventType, payload, timestamp)
 * @param options - Optional: excludeUserId to exclude a specific user (e.g., sender)
 */
export async function emitEventToWorkspaceApps(
    workspaceId: string,
    event: BaseAppEvent,
    options?: { excludeUserId?: string }
): Promise<void> {
    try {
        const installedApps = await installedAppsRepository.findByWorkspaceId(workspaceId);
        
        let appUserIds = installedApps.map(app => app.userId);
        
        if (options?.excludeUserId) {
            appUserIds = appUserIds.filter(id => id !== options.excludeUserId);
        }
        
        if (appUserIds.length === 0) {
            logger.debug(`[emitEventToWorkspaceApps] No apps to notify for ${event.eventType} in workspace ${workspaceId}`);
            return;
        }
        
        await handleEventSubscriptionsForUsers(event, appUserIds);
        
        logger.info(`[emitEventToWorkspaceApps] Emitted ${event.eventType} to ${appUserIds.length} apps`);
    } catch (error) {
        logger.error(`[emitEventToWorkspaceApps] Failed to emit ${event.eventType}:`, error);
        // Don't throw - event emission failures should not break the main flow
    }
}

/**
 * Emit an event only to the apps that are participants of a channel — the same
 * scoping EMAIL uses (dispatchEmailEventForEmailId). Use this instead of
 * emitEventToWorkspaceApps for channel-bound events so a single edit does not
 * fan out to every install in the workspace.
 *
 * @param channelId - The channel the event belongs to; no-op when empty
 * @param event - The event to emit (includes eventType, payload, timestamp)
 * @param options - Optional: excludeUserId to exclude a specific user (e.g., sender)
 */
export async function emitEventToChannelApps(
    channelId: string,
    event: BaseAppEvent,
    options?: { excludeUserId?: string }
): Promise<void> {
    try {
        if (!channelId) {
            logger.debug(`[emitEventToChannelApps] No channelId for ${event.eventType}; skipping`);
            return;
        }

        let appUserIds = await repositories.channelParticipants.getAppParticipantUserIds(channelId);

        if (options?.excludeUserId) {
            appUserIds = appUserIds.filter(id => id !== options.excludeUserId);
        }

        if (appUserIds.length === 0) {
            logger.debug(`[emitEventToChannelApps] No apps to notify for ${event.eventType} in channel ${channelId}`);
            return;
        }

        await handleEventSubscriptionsForUsers(event, appUserIds);

        logger.info(`[emitEventToChannelApps] Emitted ${event.eventType} to ${appUserIds.length} apps in channel ${channelId}`);
    } catch (error) {
        logger.error(`[emitEventToChannelApps] Failed to emit ${event.eventType}:`, error);
        // Don't throw - event emission failures should not break the main flow
    }
}
