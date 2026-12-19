import { renderCallInvitationHtml } from '@xyne/shared';
import { buildCallInvitationIcs } from '@xyne/transform';
import { callInvitationHtmlTemplate, callInvitationIcsTemplate } from '@xyne/spec';
import { type UnreadableString } from '@xyne/spec';
import { composeSafe } from '@/services/encryption/unreadableBuilder';
import {
  concatMailText,
  escapeHtmlMailText,
  mailTextParts,
  plainMailText,
  type MailText,
} from '@/services/email/unreadableMail';
import { repositories } from '@/database/repositories';
import { emailService } from '@/services/emailService';
import { sanitizeEmailBodyHtml } from '@/utils/contentUtils';
import { logger } from '@/utils/logger';
import { normalizeEmailList } from '@/utils/email';
import type { DbTx } from '@/database/db';

export interface CallInvitationParams {
  externalId: string;
  /** Call.title is sealed; it goes into the mail (subject, HTML, ICS) as it is. */
  callTitle: string | UnreadableString;
  startsAt: Date;
  endsAt: Date;
  organizerUserId: string;
  externalInvitees: string[];
  invitation: {
    bodyHtml: string;
    title?: string;
    organizerName?: string;
    organizerEmail?: string;
    orgName?: string;
    timezone?: string;
  };
}

/** The title shown when the mail must be stored without the sealed one (Email.body is not sealed). */
const GENERIC_INVITE_TITLE = 'Scheduled call';

/** A box from a compose (it never answers `unchanged`: no current value is passed). */
async function composed(result: Promise<{ unchanged: true } | { unchanged: false; value: UnreadableString }>): Promise<UnreadableString> {
  const r = await result;
  if (r.unchanged) throw new Error('compose returned no value');
  return r.value;
}

async function buildInvitationPayload(params: CallInvitationParams) {
  const [organizer, call] = await Promise.all([
    repositories.users.findById(params.organizerUserId),
    repositories.calls.findByExternalId(params.externalId),
  ]);
  if (!call?.roomLink) {
    throw new Error(`Stored roomLink not found for call ${params.externalId}`);
  }

  const title: MailText = params.invitation.title || params.callTitle;
  const organizerName =
    params.invitation.organizerName || organizer?.name || organizer?.email || 'A colleague';
  const organizerEmail = params.invitation.organizerEmail || organizer?.email || '';
  const timezone = params.invitation.timezone || 'UTC';
  const joinUrl = call.roomLink;
  const userBodyHtml = sanitizeEmailBodyHtml(params.invitation.bodyHtml);

  const htmlInput = {
    startsAt: params.startsAt,
    endsAt: params.endsAt,
    timezone,
    organizerName,
    organizerEmail,
    ...(params.invitation.orgName && { orgName: params.invitation.orgName }),
    joinUrl,
    userBodyHtml,
  };
  const icsInput = {
    uid: params.externalId,
    startsAt: params.startsAt,
    endsAt: params.endsAt,
    organizerName,
    organizerEmail,
    attendeeEmails: params.externalInvitees,
    joinUrl,
  };

  const plainTitle = plainMailText(title);
  if (plainTitle !== null) {
    const renderedBody = renderCallInvitationHtml({ ...htmlInput, title: plainTitle });
    const ics = buildCallInvitationIcs({
      ...icsInput,
      title: plainTitle,
      description: `You have been invited to "${plainTitle}" by ${organizerName}.`,
    });
    return { title, organizerName, organizerEmail, timezone, joinUrl, renderedBody, storedBody: renderedBody, ics };
  }

  // The call's title is sealed: the HTML and the ICS are built where it can be read.
  const workspaceId = call.workspaceId;
  const titleParts = mailTextParts(title);
  const [renderedBody, ics] = await Promise.all([
    composed(
      composeSafe(
        {
          template: callInvitationHtmlTemplate,
          inputs: {
            ...htmlInput,
            startsAt: params.startsAt.getTime(),
            endsAt: params.endsAt.getTime(),
            title: titleParts,
            userBodyHtml: [userBodyHtml],
          },
        },
        { workspaceId },
      ),
    ),
    composed(
      composeSafe(
        {
          template: callInvitationIcsTemplate,
          inputs: {
            ...icsInput,
            startsAt: params.startsAt.getTime(),
            endsAt: params.endsAt.getTime(),
            stampedAt: Date.now(),
            title: titleParts,
          },
        },
        { workspaceId },
      ),
    ),
  ]);
  const storedBody = renderCallInvitationHtml({ ...htmlInput, title: GENERIC_INVITE_TITLE });
  return { title, organizerName, organizerEmail, timezone, joinUrl, renderedBody, storedBody, ics, workspaceId };
}

export async function sendCallInvitationReply(
  params: CallInvitationParams & { conversationId: string },
  tx?: DbTx,
): Promise<void> {
  logger.info(
    `[sendCallInvitationReply] Starting call invitation reply | callExternalId=${params.externalId} conversationId=${params.conversationId} organizerUserId=${params.organizerUserId} invitees=${params.externalInvitees.length}`,
  );

  const { organizerName, organizerEmail, timezone, joinUrl, renderedBody, storedBody, ics } =
    await buildInvitationPayload(params);

  // The title is not logged: it may be sealed.
  logger.info(
    `[sendCallInvitationReply] Rendering invitation | organizer="${organizerName}" organizerEmail="${organizerEmail}" timezone=${timezone} joinUrl=${joinUrl}`,
  );

  logger.info(
    `[sendCallInvitationReply] Sending reply on conversation | conversationId=${params.conversationId} recipients=[${params.externalInvitees.join(', ')}]`,
  );

  try {
    const result = await emailService.sendReplyOnConversation(
      {
        conversationId: params.conversationId,
        body: renderedBody,
        storedBody,
        type: 'REPLY',
        to: params.externalInvitees,
        fileAttachments: [
          { name: 'invite.ics', contentType: 'text/calendar', content: typeof ics === 'string' ? ics : { text: ics } },
        ],
      },
      tx,
    );

    logger.info(
      `[sendCallInvitationReply] Call invitation reply sent successfully | callExternalId=${params.externalId} emailId=${result.emailId} threadId=${result.threadId} externalMessageId=${result.externalMessageId}`,
    );
  } catch (err) {
    logger.error(
      `[sendCallInvitationReply] Failed to send call invitation reply | callExternalId=${params.externalId} conversationId=${params.conversationId} error=${err instanceof Error ? err.message : String(err)}`,
    );
    throw err;
  }
}

/**
 * Send a call invitation email to external invitees when there is no conversation/thread.
 * Uses the generic email service to send a standalone email with the invitation.
 */
export async function sendCallInvitationEmail(params: CallInvitationParams): Promise<void> {
  logger.info(
    `[sendCallInvitationEmail] Starting standalone call invitation | callExternalId=${params.externalId} organizerUserId=${params.organizerUserId} invitees=${params.externalInvitees.length}`,
  );

  const { title, organizerName, organizerEmail, timezone, joinUrl, renderedBody, ics, workspaceId } =
    await buildInvitationPayload(params);

  // The title is not logged: it may be sealed.
  logger.info(
    `[sendCallInvitationEmail] Rendering invitation | organizer="${organizerName}" organizerEmail="${organizerEmail}" timezone=${timezone} joinUrl=${joinUrl}`,
  );

  // Import the generic email service factory for sending standalone emails
  const { emailService: genericEmailService } = await import('@/services/email/factory');

  logger.info(
    `[sendCallInvitationEmail] Sending standalone invitation email | callExternalId=${sanitizeForLog(params.externalId)} recipients=[${sanitizeForLog(params.externalInvitees.join(', '))}]`,
  );

  try {
    const result = await genericEmailService.sendEmail({
      to: params.externalInvitees,
      subject: concatMailText('Invitation: ', title),
      html: renderedBody,
      attachments: [
        {
          filename: 'invite.ics',
          content: typeof ics === 'string' ? ics : { text: ics },
          contentType: 'text/calendar',
        },
      ],
      ...(workspaceId && { workspaceId }),
    });

    if (result.success) {
      logger.info(
        `[sendCallInvitationEmail] Standalone invitation sent successfully | callExternalId=${params.externalId} messageId=${result.messageId}`,
      );
    } else {
      logger.error(
        `[sendCallInvitationEmail] Failed to send standalone invitation | callExternalId=${params.externalId} error=${result.error}`,
      );
    }
  } catch (err) {
    logger.error(
      `[sendCallInvitationEmail] Exception sending standalone invitation | callExternalId=${params.externalId} error=${err instanceof Error ? err.message : String(err)}`,
    );
    throw err;
  }
}

/** Internal participants are only emailed when the call has at most this many of them. */
export const MAX_INTERNAL_EMAIL_RECIPIENTS = 100;

/** Single calls are stored as UTC, so their emails are shown in IST. */
export const resolveEmailTimezone = (stored?: string | null): string =>
  !stored || stored === 'UTC' ? 'Asia/Kolkata' : stored;

/** Strips line breaks from user-derived values before they go into a log line. */
export const sanitizeForLog = (value: unknown): string => String(value ?? '').replace(/[\r\n]+/g, ' ');

export type CallChangeEmailKind = 'created' | 'updated' | 'cancelled';

const CHANGE_EMAIL_COPY: Record<CallChangeEmailKind, { heading: string; subject: string }> = {
  created: { heading: 'Meeting invitation', subject: 'Invitation' },
  updated: { heading: 'Meeting updated', subject: 'Updated' },
  cancelled: { heading: 'Meeting cancelled', subject: 'Cancelled' },
};

export interface CallChangeEmailParams {
  kind: CallChangeEmailKind;
  /** Any instance of the call; supplies the join link. */
  externalId: string;
  /** Call.title is sealed; it goes into the mail as it is. */
  callTitle: string | UnreadableString;
  startsAt: Date;
  endsAt: Date;
  timezone?: string | null | undefined;
  organizerUserId: string;
  externalEmails: string[];
  /** Skipped entirely when there are more than MAX_INTERNAL_EMAIL_RECIPIENTS. */
  internalUserIds: string[];
  excludeUserIds?: string[];
  /** Plain-text lines shown in the body (what changed), maybe with sealed parts (an old title). Escaped here. */
  changeLines?: MailText[];
  bodyHtml?: string;
}

const escapeHtml = (v: string): string =>
  v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** "Wed, Oct 8, 04:00 PM – 05:00 PM" in the given zone (falls back to UTC on a bad zone). */
export function formatCallWindow(startsAt: Date, endsAt: Date, timezone?: string | null): string {
  const fmt = (tz: string) => {
    const day = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      weekday: 'short',
      month: 'short',
      day: 'numeric',
    }).format(startsAt);
    const time = (d: Date) =>
      new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: '2-digit', minute: '2-digit' }).format(d);
    return `${day}, ${time(startsAt)} – ${time(endsAt)} (${tz})`;
  };
  try {
    return fmt(timezone || 'UTC');
  } catch {
    return fmt('UTC');
  }
}

/**
 * Email a call's participants about a create / update / cancel / removal.
 * Callers invoke this only when the organizer opted in.
 * Recipients are deduped by address and sent a single email (all in To), like a calendar invite.
 */
export async function sendCallChangeEmails(params: CallChangeEmailParams): Promise<void> {
  const exclude = new Set(params.excludeUserIds ?? []);
  exclude.add(params.organizerUserId);

  let internalUserIds = [...new Set(params.internalUserIds)].filter((id) => !exclude.has(id));
  if (internalUserIds.length > MAX_INTERNAL_EMAIL_RECIPIENTS) {
    logger.warn(
      `[sendCallChangeEmails] Skipping internal participants, over cap | externalId=${sanitizeForLog(params.externalId)} kind=${params.kind} count=${internalUserIds.length}`,
    );
    internalUserIds = [];
  }

  const [organizer, call, internalUsers] = await Promise.all([
    repositories.users.findById(params.organizerUserId),
    repositories.calls.findByExternalId(params.externalId),
    internalUserIds.length > 0
      ? repositories.users.getEmailsByIds(internalUserIds)
      : Promise.resolve([]),
  ]);

  const organizerEmail = organizer?.email?.toLowerCase();
  const recipients = normalizeEmailList([
    ...params.externalEmails,
    ...internalUsers.map((u) => u.email),
  ]).filter((email) => email !== organizerEmail);
  if (recipients.length === 0) return;

  const copy = CHANGE_EMAIL_COPY[params.kind];
  const timezone = resolveEmailTimezone(params.timezone || call?.timezone);
  const joinUrl = call?.roomLink ?? '';
  const lines = params.changeLines ?? [];
  const userBodyHtml: MailText =
    params.kind === 'created' && params.bodyHtml
      ? sanitizeEmailBodyHtml(params.bodyHtml)
      : concatMailText(
          '<ul style="margin:0;padding-left:20px">',
          lines.flatMap((l) => concatMailText('<li>', escapeHtmlMailText(l, escapeHtml), '</li>')),
          '</ul>',
        );

  const htmlInput = {
    startsAt: params.startsAt,
    endsAt: params.endsAt,
    timezone,
    organizerName: organizer?.name || organizer?.email || 'A colleague',
    organizerEmail: organizer?.email ?? '',
    joinUrl,
    heading: copy.heading,
    hideJoin: params.kind === 'cancelled' || !joinUrl,
  };
  const plainTitle = plainMailText(params.callTitle);
  const plainBody = plainMailText(userBodyHtml);
  let html: MailText;
  if (plainTitle !== null && plainBody !== null) {
    html = renderCallInvitationHtml({ ...htmlInput, title: plainTitle, userBodyHtml: plainBody });
  } else if (call?.workspaceId) {
    // A sealed title (or old title in a change line): the HTML is built where it can be read.
    html = await composed(
      composeSafe(
        {
          template: callInvitationHtmlTemplate,
          inputs: {
            ...htmlInput,
            startsAt: params.startsAt.getTime(),
            endsAt: params.endsAt.getTime(),
            title: mailTextParts(params.callTitle),
            userBodyHtml: mailTextParts(userBodyHtml),
          },
        },
        { workspaceId: call.workspaceId },
      ),
    );
  } else {
    logger.error(
      `[sendCallChangeEmails] Call not found, cannot build the mail | externalId=${sanitizeForLog(params.externalId)} kind=${params.kind}`,
    );
    return;
  }

  const { emailService: genericEmailService } = await import('@/services/email/factory');
  const result = await genericEmailService.sendEmail({
    to: recipients,
    subject: concatMailText(`${copy.subject}: `, params.callTitle),
    html,
    ...(call?.workspaceId && { workspaceId: call.workspaceId }),
  });
  if (!result.success) {
    logger.error(
      `[sendCallChangeEmails] Failed | externalId=${sanitizeForLog(params.externalId)} kind=${params.kind} recipients=${recipients.length} error=${sanitizeForLog(result.error)}`,
    );
  }
  logger.info(
    `[sendCallChangeEmails] Done | externalId=${sanitizeForLog(params.externalId)} kind=${params.kind} recipients=${recipients.length}`,
  );
}
