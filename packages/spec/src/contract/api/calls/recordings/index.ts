import { route } from '../../../../core/api-route.js';
import { derive } from '../../../../core/extractors.js';
import { unreadableString } from '../../../../core/unreadable-string.js';
import { z } from 'zod';
import { CallVisibility, EntityUserAccess } from '../../../enums.js';

// ── Recordings (/calls/recordings), the caller's HEADLESS recordings ──

const callParams = z.object({ callId: z.string().min(1) });
/** A recording row: its sealed title is opened at the response boundary; the other fields are as they were (unchecked). */
const recordingRow = z.object({ title: unreadableString().nullable().optional() }).catchall(z.unknown());
const rows = z.array(recordingRow);

/** A recording's editable fields; at least one is required. `title` is an UnreadableString: the handler checks its length on facts. */
const recordingEdit = z
  .object({
    title: unreadableString().optional(),
    labels: z.array(z.string().trim().min(1).max(80)).max(50).optional(),
    markedItems: z.array(z.record(z.string(), z.unknown())).max(200).optional(),
    summaryTemplateId: z.string().min(1).nullable().optional(),
  })
  .refine((value) => Object.keys(value).length > 0, { message: 'At least one recording field is required' });

const shareTarget = z.object({ type: z.enum(['user', 'user_group', 'channel']), id: z.string().min(1) });

// The sharing and email routes are the same under /calls/recordings/:callId and /calls/:callId.

/** Share a call or recording with people, groups or channels, link a ticket, or set its visibility. */
export const recordingSharing = {
  method: 'POST',
  path: '/:callId/sharing',
  params: callParams,
  body: z.discriminatedUnion('action', [
    z.object({
      action: z.literal('grant'),
      targets: z.array(shareTarget).min(1).max(100),
      access: z.enum([EntityUserAccess.VIEW, EntityUserAccess.EDIT]).optional(),
      // Optional rich-text share message.
      messageContent: z.string().trim().min(1).max(10000).optional(),
    }),
    z.object({ action: z.literal('revoke'), targets: z.array(shareTarget).min(1).max(100) }),
    z.object({ action: z.literal('link_ticket'), ticketId: z.string().min(1) }),
    z.object({ action: z.literal('unlink_ticket') }),
    z.object({ action: z.literal('set_visibility'), visibility: z.enum([CallVisibility.PUBLIC, CallVisibility.PRIVATE]) }),
  ]),
  response: z.object({
    success: z.literal(true),
    action: z.enum(['grant', 'revoke', 'link_ticket', 'unlink_ticket', 'set_visibility']),
    linkedTicketId: z.string().nullable().optional(),
    linkedTicketMessageId: z.string().nullable().optional(),
    shares: z.array(z.object({ id: z.string(), target: shareTarget, access: z.string() })).optional(),
    visibility: z.enum(CallVisibility).optional(),
  }),
} as const;

/** What a follow-up email can attach. */
const emailAttachmentKind = z.enum(['transcript', 'recording', 'notes', 'detailed-summary']);
const MAX_RECIPIENTS = 50;

/** The sender and the attachments a follow-up email can carry. */
export const recordingEmailContext = {
  method: 'GET',
  path: '/:callId/email-compose-context',
  params: callParams,
  response: z.object({
    from: z.object({ name: z.string(), email: z.string() }),
    canSend: z.boolean(),
    channelId: z.string().nullable(),
    unavailableReason: z.string().optional(),
    attachments: z.array(
      z.object({ kind: emailAttachmentKind, label: z.string(), filename: z.string(), mimeType: z.string(), detail: z.string() }),
    ),
  }),
} as const;

/** Send a follow-up email from the caller's connected email account. */
export const recordingSendEmail = {
  method: 'POST',
  path: '/:callId/send-email',
  params: callParams,
  body: z
    .object({
      to: z.array(z.string().trim().email()).min(1).max(MAX_RECIPIENTS),
      cc: z.array(z.string().trim().email()).max(MAX_RECIPIENTS).default([]),
      subject: z.string().trim().min(1).max(255),
      body: z.string().max(250_000).default(''),
      attachments: z.array(emailAttachmentKind).max(10).default([]),
    })
    .superRefine((value, ctx) => {
      if (!value.body.trim() && value.attachments.length === 0) {
        ctx.addIssue({ code: 'custom', message: 'Email body or at least one attachment is required', path: ['body'] });
      }
    }),
  // no threadId when Graph sends an encrypted canvas through the egress proxy (sendMail answers 202).
  response: z.object({ success: z.literal(true), messageId: z.string().optional(), threadId: z.string().optional() }),
} as const;

/** `/calls/recordings` (literal paths before `/:callId`). Key order is the mount order. */
export const recordings = route('/recordings', {
  /** Delete up to 100 of the caller's recordings; ids it cannot delete come back in `failed`. */
  bulkDelete: {
    method: 'POST',
    path: '/bulk-delete',
    body: z.object({ callIds: z.array(z.string().min(1)).min(1) }),
    response: z.object({
      success: z.literal(true),
      deleted: z.array(z.string()),
      failed: z.array(z.object({ callId: z.string(), reason: z.string() })),
    }),
  },
  /** The caller's recordings, newest first; `cursor` is the opaque `nextCursor` of the page before. */
  list: {
    method: 'GET',
    path: '',
    query: z.object({ limit: z.string().optional(), cursor: z.string().optional() }),
    response: z.object({ success: z.literal(true), recordings: rows, nextCursor: z.string().nullable(), hasMore: z.boolean() }),
  },
  /** Add or remove a recording's participant (edit access). */
  participants: {
    method: 'POST',
    path: '/:callId/participants',
    params: callParams,
    body: z.object({ action: z.enum(['add', 'remove']), userId: z.string().min(1).max(64) }),
    response: z.object({ success: z.literal(true) }),
  },
  emailContext: recordingEmailContext,
  sendEmail: recordingSendEmail,
  sharing: recordingSharing,
  /**
   * One recording with its transcript and summary. `scope=status` answers only whether the
   * recording file is there; `scope=metadata` skips reading the transcripts.
   */
  detail: {
    method: 'GET',
    path: '/:callId',
    params: callParams,
    query: z.object({ scope: z.string().optional() }),
    response: z.object({
      success: z.literal(true),
      recording: recordingRow.extend({ aiSummary: unreadableString().nullable().optional() }),
    }),
  },
  /** Edit a recording's title, labels, marked items or summary template (edit access). */
  update: {
    method: 'POST',
    path: '/:callId/update',
    params: callParams,
    body: recordingEdit,
    sourceToDerived: { title: { textIsEmpty: derive.textIsEmpty, textLength: derive.textLength } },
    response: z.object({ success: z.literal(true), message: z.string() }),
  },
  /** Delete one of the caller's recordings (409 while it is still recording). */
  delete: {
    method: 'POST',
    path: '/:callId/delete',
    params: callParams,
    response: z.object({ success: z.literal(true) }),
  },
});
