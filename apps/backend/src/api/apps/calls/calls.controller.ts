import { api } from '@xyne/spec';
import { appPermission } from '@/apps/access';
import { invalidEditRequest, invalidScheduleRequest, scheduleCallController } from '@/controllers/scheduleCallController';
import { repositories } from '@/database/repositories';
import { ContractError, controller } from '@/framework/api';
import { callShareService } from '@/services/callShareService';
import { INITIATED_BY_INSTALLED_APP_ID_KEY } from '@/services/callSummaryAppEventService';
import { convertBlockNoteToMarkdown } from '@/services/canvasService';
import { getEncryptionProvider } from '@/services/encryption';
import { transcriptService } from '@/services/transcriptService';
import { summaryTemplateService } from '@/services/summaryTemplateService';
import type { AuthenticatedUser } from '@/types/express';
import { readCanvasContent } from '@/utils/canvasContentWriter';
import { canvasRefToken, newCanvasRefNonce, type CanvasRefs } from '@/utils/canvasRef';
import { isTranscriptUnlinked } from '@/utils/transcriptUnlink';
import { logger } from '@/utils/logger';
import { requireUser } from '../calls-tickets.helpers';

// `:callId` on every app-facing call route is Call.externalId: the public id POST /schedule
// returns and the one CALL_SUMMARY_READY carries.

const DEFAULT_START_LEAD_MS = 5 * 60 * 1000;
const DEFAULT_DURATION_MS = 30 * 60 * 1000;

/** The call `callId` names, behind the native call-detail read check (404 outside the workspace, 403 without view). */
async function loadReadableCall(user: AuthenticatedUser, callId: string) {
  const call = await repositories.calls.findByExternalId(callId);
  if (!call || (call.workspaceId !== null && call.workspaceId !== user.workspaceId)) {
    throw new ContractError(404, { success: false, error: 'Call not found' });
  }
  if (!(await callShareService.hasAtLeast(call, user.id, user.workspaceId, 'view'))) {
    throw new ContractError(403, { success: false, error: 'Access denied' });
  }
  return call;
}

/** GET /apps/calls/:callId: call detail plus participants, behind the native read check. */
export const getCall = controller(api.apps.calls.get, { checks: { permission: appPermission('calls:read') }, parent: { kind: 'call', from: 'params.callId' } }, async (input) => {
  const user = requireUser(input.user);
  const { callId } = input.params;
  try {
    const call = await loadReadableCall(user, callId);

    const [participants, hasTranscript] = await Promise.all([
      repositories.calls.findParticipantsForApps(call.externalId),
      // An admin-unlinked transcript still sits in storage; report it as absent.
      isTranscriptUnlinked(call) ? false : transcriptService.transcriptExists(call.externalId),
    ]);
    const metadata =
      call.metadata && typeof call.metadata === 'object' && !Array.isArray(call.metadata) ? (call.metadata as Record<string, unknown>) : {};
    const summaryCanvasId = metadata.detailedSummaryCanvasId;
    const durationSeconds =
      call.startedAt && call.endedAt
        ? (() => {
            const ms = new Date(call.endedAt).getTime() - new Date(call.startedAt).getTime();
            return ms > 0 ? Math.round(ms / 1000) : null;
          })()
        : null;

    return {
      success: true as const,
      call: {
        callId: call.externalId,
        title: call.title,
        description: call.description,
        status: call.status,
        callType: call.callType,
        callOrigin: call.callOrigin,
        channelId: call.channelId,
        createdByUserId: call.createdByUserId,
        organizerId: call.organizerId,
        roomLink: call.roomLink,
        scheduledStartsAt: call.startsAt?.toISOString() ?? null,
        scheduledEndsAt: call.endsAt?.toISOString() ?? null,
        timezone: call.timezone,
        startedAt: call.startedAt?.toISOString() ?? null,
        endedAt: call.endedAt?.toISOString() ?? null,
        durationSeconds,
        summaryTemplateId: call.summaryTemplateId,
        hasTranscript,
        // 'ready' | 'pending' | 'failed' on the note-taker path; regular calls only ever get the
        // canvas pointer, so presence is the signal there.
        summaryStatus:
          typeof metadata.detailedSummaryStatus === 'string'
            ? metadata.detailedSummaryStatus
            : typeof summaryCanvasId === 'string'
              ? 'ready'
              : null,
        detailedSummaryCanvasId: typeof summaryCanvasId === 'string' ? summaryCanvasId : null,
        participants: participants.map((participant) => ({
          ...participant,
          joinedAt: participant.joinedAt?.toISOString() ?? null,
          leftAt: participant.leftAt?.toISOString() ?? null,
        })),
      },
    };
  } catch (error) {
    if (!(error instanceof ContractError)) logger.error(`[AppCallController] [${callId}] Failed to get call:`, error);
    throw error;
  }
});

/** GET /apps/calls/summary-templates: summary rows only (prompt bodies come from the single-template route). */
export const listSummaryTemplates = controller(api.apps.calls.summaryTemplates, { checks: { permission: appPermission('summaries:read') }, parent: 'none' }, async (input) => {
  const user = requireUser(input.user);
  try {
    const templates = await summaryTemplateService.list(user.workspaceId, user.id);
    return {
      success: true as const,
      templates: templates.map((template) => ({
        id: template.id,
        name: template.name,
        visibility: template.visibility,
        defaultOutlet: template.defaultOutlet,
        version: template.version,
        sectionCount: Array.isArray(template.sections) ? template.sections.length : 0,
        createdBy: template.createdBy,
        createdAt: template.createdAt,
        canEdit: template.canEdit,
        isSystem: template.isSystem,
      })),
    };
  } catch (error) {
    logger.error('[AppCallController] Failed to list summary templates:', error);
    throw error;
  }
});

/** GET /apps/calls/summary-templates/:templateId: full template detail. */
export const getSummaryTemplate = controller(api.apps.calls.summaryTemplate, { checks: { permission: appPermission('summaries:read') }, parent: 'none' }, async (input) => {
  const user = requireUser(input.user);
  const { templateId } = input.params;
  try {
    const template = await summaryTemplateService.findAccessibleById(templateId, user.workspaceId, user.id);
    if (!template) throw new ContractError(404, { success: false, error: 'Summary template not found' });
    return { success: true as const, template };
  } catch (error) {
    if (!(error instanceof ContractError)) logger.error(`[AppCallController] [${templateId}] Failed to get summary template:`, error);
    throw error;
  }
});
/**
 * POST /apps/calls/schedule: ScheduleCallController.schedule (the native POST /calls/schedule),
 * with default times. The new call is stamped as this app's, so its summary is delivered to the
 * app's webhook (CALL_SUMMARY_READY) when it is ready.
 */
export const scheduleAppCall = controller(
  api.apps.calls.schedule,
  { checks: { permission: appPermission('calls:write') }, rateLimit: 'appCallInvite', invalidRequest: invalidScheduleRequest, parent: 'none' },
  async ({ body, derived, user, app }) => {
    const caller = requireUser(user);
    try {
      const startsAt = typeof body.startsAt === 'number' ? body.startsAt : Date.now() + DEFAULT_START_LEAD_MS;
      const endsAt = typeof body.endsAt === 'number' ? body.endsAt : startsAt + DEFAULT_DURATION_MS;
      // The title is already an UnreadableString: the native check gets a placeholder and the title goes on as it came.
      const parsed = api.calls.schedule.create.body.safeParse({ ...body, title: '', startsAt, endsAt });
      if (!parsed.success) throw invalidScheduleRequest(parsed.error.issues);

      const created = await scheduleCallController.schedule(caller, { ...parsed.data, title: body.title! }, derived?.fields.title);
      if (app?.installedAppId) await stampOwningApp(created.callId, created.externalId, app.installedAppId);
      return created;
    } catch (error) {
      if (!(error instanceof ContractError)) logger.error('[AppCallController] Failed to schedule call:', error);
      throw error;
    }
  },
);

/**
 * GET /apps/calls/:callId/transcript: the transcript as JSON (the native route streams a .txt
 * attachment). Through the transit proxy `transcript` is sealed for the proxy.
 */
export const getCallTranscript = controller(
  api.apps.calls.transcript,
  { checks: { permission: appPermission('calls:read') }, encryptAnswer: { seal: [['transcript']] }, parent: { kind: 'call', from: 'params.callId' } },
  async (input) => {
    const user = requireUser(input.user);
    const { callId } = input.params;
    try {
      const call = await loadReadableCall(user, callId);
      if (!(await callShareService.canViewRecordings(call, user.id))) {
        throw new ContractError(403, { success: false, error: 'Access denied' });
      }
      // An admin-unlinked transcript still sits in storage; treat it as absent.
      const transcript = isTranscriptUnlinked(call) ? null : await transcriptService.getTranscriptContent(call.externalId);
      if (transcript === null) {
        throw new ContractError(404, { success: false, error: 'Transcript not available for this call' });
      }
      return { success: true as const, callId: call.externalId, transcript };
    } catch (error) {
      if (!(error instanceof ContractError)) logger.error(`[AppCallController] [${callId}] Failed to get transcript:`, error);
      throw error;
    }
  },
);

/**
 * GET /apps/calls/:callId/summary: the detailed summary as Markdown. The pull counterpart of
 * CALL_SUMMARY_READY, for apps that missed the webhook or did not schedule the call. Answers 404
 * until a summary exists; `summaryStatus` tells a 'pending' summary apart from a 'failed' one.
 */
export const getCallSummary = controller(
  api.apps.calls.summary,
  { checks: { permission: appPermission('summaries:read') }, parent: { kind: 'call', from: 'params.callId' } },
  async (input) => {
    const user = requireUser(input.user);
    const { callId } = input.params;
    const proxyClient = input.transitCaller.proxyClient;
    try {
      const call = await loadReadableCall(user, callId);
      if (!(await callShareService.canViewRecordings(call, user.id))) {
        throw new ContractError(403, { success: false, error: 'Access denied' });
      }

      const metadata =
        call.metadata && typeof call.metadata === 'object' && !Array.isArray(call.metadata)
          ? (call.metadata as Record<string, unknown>)
          : {};
      const canvasId =
        typeof metadata.detailedSummaryCanvasId === 'string' && metadata.detailedSummaryCanvasId
          ? metadata.detailedSummaryCanvasId
          : null;
      const summaryStatus =
        typeof metadata.detailedSummaryStatus === 'string' ? metadata.detailedSummaryStatus : canvasId ? 'ready' : null;

      const summary = canvasId ? await readSummaryCanvas(canvasId, call.workspaceId) : null;
      // only the ingress proxy fills the refs in; any other caller would get a bare token.
      if (summary?.canvasRefs && proxyClient?.role !== 'ingress') {
        throw new ContractError(409, { success: false, error: 'This summary is encrypted; call through the Xyne Apps gateway', code: 'CANVAS_ENCRYPTED' });
      }
      if (!summary?.markdown.trim()) {
        throw new ContractError(404, { success: false, error: 'Summary not available for this call', summaryStatus });
      }

      // The ingress proxy gets its key here, not from Enc: wrapped to its pinned key, the backend can't open it.
      const canvasGrants = summary.canvasRefs
        ? await Promise.all(
            summary.canvasRefs.refs.map(async (ref) => {
              const grant = await getEncryptionProvider().grantCanvasKey({ workspaceId: ref.workspaceId, canvasId: ref.canvasId, role: 'ingress', version: proxyClient!.version });
              if (!grant) throw new Error(`Summary canvas ${ref.canvasId} is encrypted but has no key`);
              return grant;
            }),
          )
        : undefined;

      return {
        success: true as const,
        callId: call.externalId,
        summaryStatus,
        summaryTemplateId: call.summaryTemplateId,
        detailedSummaryCanvasId: canvasId,
        detailedSummary: summary.markdown,
        ...(summary.canvasRefs ? { canvasRefs: summary.canvasRefs.refs, canvasRefNonce: summary.canvasRefs.nonce, canvasGrants } : {}),
      };
    } catch (error) {
      if (!(error instanceof ContractError)) logger.error(`[AppCallController] [${callId}] Failed to get summary:`, error);
      throw error;
    }
  },
);

/**
 * PATCH /apps/calls/:callId: edit a scheduled call (title, times, invitees, summaryTemplateId):
 * ScheduleCallController.updateCall (the native POST /calls/:callId/update). Only SCHEDULED calls.
 */
export const updateAppCall = controller(
  api.apps.calls.update,
  { checks: { permission: appPermission('calls:write') }, rateLimit: 'appCallInvite', invalidRequest: invalidEditRequest, parent: { kind: 'call', from: 'params.callId' } },
  async ({ params, body, derived, user }) => {
    try {
      return await scheduleCallController.updateCall(requireUser(user), params.callId, body, derived?.fields.title);
    } catch (error) {
      if (!(error instanceof ContractError)) logger.error(`[AppCallController] [${params.callId}] Failed to update scheduled call:`, error);
      throw error;
    }
  },
);

/**
 * DELETE /apps/calls/:callId: cancel a SCHEDULED call, ScheduleCallController.cancelCall (the native
 * DELETE /calls/:callId): only the organizer (the app's user) may cancel, the record is kept as
 * CANCELLED, and the calendar event is withdrawn.
 */
export const cancelAppCall = controller(
  api.apps.calls.cancel,
  { checks: { permission: appPermission('calls:write') }, parent: { kind: 'call', from: 'params.callId' } },
  async ({ params, query, user }) => {
    const notify = query.notifyParticipantsByEmail;
    try {
      return await scheduleCallController.cancelCall(requireUser(user), params.callId, {
        notifyParticipantsByEmail: typeof notify === 'string' ? notify : undefined,
      });
    } catch (error) {
      if (!(error instanceof ContractError)) logger.error(`[AppCallController] [${params.callId}] Failed to cancel scheduled call:`, error);
      throw error;
    }
  },
);

/**
 * A summary canvas as Markdown, or for a keyed canvas a canvasRef token + its blob: this reply
 * leaves through the ingress proxy, which fills the text in and strips `canvasRefs`.
 */
async function readSummaryCanvas(
  canvasId: string,
  workspaceId: string | null,
): Promise<{ markdown: string; canvasRefs?: CanvasRefs } | null> {
  const canvas = await repositories.calls.findSummaryCanvas(canvasId, workspaceId);
  if (!canvas) return null;

  const content = await readCanvasContent({ ...canvas, isCollaborative: true });
  if (content.encrypted) {
    const nonce = newCanvasRefNonce();
    return {
      markdown: canvasRefToken(nonce, 0),
      canvasRefs: { nonce, refs: [{ canvasId: canvas.id, workspaceId: canvas.workspaceId, content: content.blob }] },
    };
  }
  return content.blocks.length > 0 ? { markdown: await convertBlockNoteToMarkdown(content.blocks) } : null;
}

/** Merge-writes the owning app id onto Call.metadata. */
async function stampOwningApp(callId: string, externalId: string | null, installedAppId: string): Promise<void> {
  try {
    const call = await repositories.calls.findById(callId);
    if (!call) return;
    const metadata =
      call.metadata && typeof call.metadata === 'object' && !Array.isArray(call.metadata)
        ? (call.metadata as Record<string, unknown>)
        : {};
    await repositories.calls.update(call.id, {
      metadata: { ...metadata, [INITIATED_BY_INSTALLED_APP_ID_KEY]: installedAppId },
    });
  } catch (error) {
    // The call itself was created and answered for. Losing the stamp only
    // costs this app its CALL_SUMMARY_READY event, so log loudly and move on.
    logger.error(`[AppCallController] [${externalId}] Failed to stamp owning app ${installedAppId}:`, error);
  }
}
