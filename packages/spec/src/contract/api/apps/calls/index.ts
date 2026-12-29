import { route } from '../../../../core/api-route.js';
import { z } from 'zod';
import { unreadableString } from '../../../../core/unreadable-string.js';
import { derive } from '../../../../core/extractors.js';
import { call as nativeCall, callTitleEditFacts } from '../../calls/call/index.js';
import { schedule as nativeSchedule } from '../../calls/schedule/index.js';

// ─── Xyne Apps calls and ticket metadata (/apps/calls, /apps/ticket), bot token ──
// Call reads and scheduled-call writes; the call title is sealed, the transcript is sealed by its
// controller (encryptAnswer), and a keyed summary canvas leaves as canvasRef tokens the ingress
// proxy fills in. Rules are the controllers' own (AppCallController, TicketController), moved here.

const callParams = z.object({ callId: z.string().min(1, 'callId is required') });

/** `/apps/calls`: calls, for bots (literal paths before `/:callId`). Key order is the mount order. */
export const calls = route('/calls', {
  /** GET /apps/calls/summary-templates: summary rows of every template visible to the app's user. */
  summaryTemplates: {
    method: 'GET',
    path: '/summary-templates',
    response: z.object({
      success: z.literal(true),
      templates: z.array(
        z.object({
          id: z.string(),
          name: z.string(),
          visibility: z.string(),
          defaultOutlet: z.string(),
          version: z.number(),
          sectionCount: z.number(),
          createdBy: z.string(),
          createdAt: z.union([z.date(), z.string()]),
          canEdit: z.boolean(),
          isSystem: z.boolean(),
        }),
      ),
    }),
  },
  /** GET /apps/calls/summary-templates/:templateId: one template in full. */
  summaryTemplate: {
    method: 'GET',
    path: '/summary-templates/:templateId',
    params: z.object({ templateId: z.string().min(1) }),
    response: z.object({
      success: z.literal(true),
      template: z.object({
        id: z.string(),
        name: z.string(),
        workspaceId: z.string(),
        visibility: z.string(),
        /** Sealed (SummaryTemplate.autoTriggerPrompt / systemPrompt). */
        autoTriggerPrompt: unreadableString().nullable(),
        // The sections are the template's own JSON document (any shape), so they stay open.
        sections: z.unknown(),
        version: z.number(),
        systemPrompt: unreadableString(),
        defaultOutlet: z.string(),
        createdBy: z.string(),
        createdAt: z.union([z.date(), z.string()]),
      }),
    }),
  },
  /**
   * POST /apps/calls/schedule: the native schedule body (api.calls.schedule.create), with
   * `startsAt` defaulting to now + 5 minutes and `endsAt` to `startsAt` + 30 minutes when they are
   * not numbers. The fields are declared loosely: the handler fills the defaults and checks the
   * body against the native contract after the permission check, as the Express route did.
   */
  schedule: {
    method: 'POST',
    path: '/schedule',
    body: z.object({
      title: unreadableString().optional(),
      startsAt: z.unknown().optional(),
      endsAt: z.unknown().optional(),
      channelId: z.unknown().optional(),
      targetUserIds: z.unknown().optional(),
      callUpdatesChannel: z.unknown().optional(),
      conversationId: z.unknown().optional(),
      externalInvitees: z.unknown().optional(),
      externalInviteDelivery: z.unknown().optional(),
      invitation: z.unknown().optional(),
      notifyParticipantsByEmail: z.unknown().optional(),
      summaryTemplateId: z.unknown().optional(),
      ringNotification: z.unknown().optional(),
    }),
    sourceToDerived: { title: { textIsEmpty: derive.textIsEmpty } },
    response: nativeSchedule.create.response,
  },
  /**
   * GET /apps/calls/:callId/transcript: the formatted transcript inline. Stored encrypted, so
   * through the transit proxy `transcript` is sealed and re-encrypted for the proxy (encryptAnswer).
   */
  transcript: {
    method: 'GET',
    path: '/:callId/transcript',
    params: callParams,
    response: z.object({ success: z.literal(true), callId: z.string(), transcript: z.string() }),
  },
  /**
   * GET /apps/calls/:callId/summary: the detailed summary as Markdown. For a keyed (encrypted)
   * summary canvas `detailedSummary` is a canvasRef token: only the ingress proxy may call it, and
   * it gets the canvas blobs (`canvasRefs`) and their keys (`canvasGrants`) to fill the token in.
   */
  summary: {
    method: 'GET',
    path: '/:callId/summary',
    params: callParams,
    response: z.object({
      success: z.literal(true),
      callId: z.string(),
      summaryStatus: z.string().nullable(),
      summaryTemplateId: z.string().nullable(),
      detailedSummaryCanvasId: z.string().nullable(),
      detailedSummary: z.string(),
      // Passed to the ingress proxy as they are (the canvas blob envelope keeps every key).
      canvasRefs: z
        .array(z.looseObject({ canvasId: z.string(), workspaceId: z.string(), content: z.looseObject({}) }))
        .optional(),
      canvasRefNonce: z.string().optional(),
      canvasGrants: z.array(z.looseObject({ canvasId: z.string(), grant: z.string(), keyVersion: z.number() })).optional(),
    }),
  },
  /** GET /apps/calls/:callId: call detail and participants (`:callId` is Call.externalId). */
  get: {
    method: 'GET',
    path: '/:callId',
    params: callParams,
    response: z.object({
      success: z.literal(true),
      call: z.object({
        callId: z.string(),
        title: unreadableString().nullable(),
        description: unreadableString().nullable(),
        status: z.string(),
        callType: z.string(),
        callOrigin: z.string(),
        channelId: z.string().nullable(),
        createdByUserId: z.string(),
        organizerId: z.string().nullable(),
        roomLink: z.string().nullable(),
        scheduledStartsAt: z.string().nullable(),
        scheduledEndsAt: z.string().nullable(),
        timezone: z.string(),
        startedAt: z.string(),
        endedAt: z.string().nullable(),
        durationSeconds: z.number().nullable(),
        summaryTemplateId: z.string().nullable(),
        hasTranscript: z.boolean(),
        summaryStatus: z.string().nullable(),
        detailedSummaryCanvasId: z.string().nullable(),
        participants: z.array(
          z.object({
            joinedAt: z.string().nullable(),
            leftAt: z.string().nullable(),
            userId: z.string().nullable(),
            name: z.string(),
            email: z.string().nullable(),
            isExternal: z.boolean(),
          }),
        ),
      }),
    }),
  },
  /** PATCH /apps/calls/:callId: edit a SCHEDULED call; the native edit body (api.calls.call.update). */
  update: {
    method: 'PATCH',
    path: '/:callId',
    params: callParams,
    body: nativeCall.update.body,
    sourceToDerived: callTitleEditFacts,
    response: nativeCall.update.response,
  },
  /** DELETE /apps/calls/:callId: cancel a SCHEDULED call (organizer only); `notifyParticipantsByEmail=true` emails the invitees. */
  cancel: {
    method: 'DELETE',
    path: '/:callId',
    params: callParams,
    // Any other form (a repeated parameter) is ignored, as the Express route ignored it.
    query: z.object({ notifyParticipantsByEmail: z.unknown().optional() }),
    response: nativeCall.cancel.response,
  },
});
