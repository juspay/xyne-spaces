/**
 * Compose templates added for area 3 of the unreadable-db conversion (outbound mail). Each one:
 * `export const fooTemplate = defineComposeTemplate({ name: 'foo', inputs: z.object({ … }), build })`
 * and an entry `foo: fooTemplate` below; compose.ts registers them all (COMPOSE_TEMPLATES).
 *
 * Mail leaves the backend with sealed text in it (a call's title in an invite, a canvas title in
 * an attachment name). Gmail takes the whole message as one `raw` value, so `mailMime` builds all
 * of it here; Graph takes JSON, so its sealed fields are built one by one (`area3MailText`).
 */
import { z } from 'zod';
import { defineComposeTemplate } from '../composeDefine.js';
import { unreadableString } from '../unreadable-string.js';
import { buildMailMime, textToBase64, toBase64Url } from '../../utils/mailMime.js';
import { renderCallInvitationHtml } from '../../templates/callInvitation.js';
import { buildCallInvitationIcs } from '../../templates/callInvitationIcs.js';

// The builder itself, for mail without sealed parts (built in the backend, same output).
export { buildMailMime, bytesToBase64, textToBase64, toBase64Url, type MailMimeAttachment, type MailMimeInput } from '../../utils/mailMime.js';

/** One part of a mail text: plain text, or a sealed value with the steps applied to it. */
const mailTextPartSchema = z.union([
  z.string(),
  z.object({
    sealed: unreadableString().nullable(),
    /**
     * Applied in order: trim; escapeHtml (for HTML output); filenameStem (a file name's stem: the
     * characters files cannot hold become '-', spaces collapse, trailing dots go).
     */
    steps: z.array(z.enum(['trim', 'escapeHtml', 'filenameStem'])).optional(),
    /** Used when the sealed value is null or empty after the steps. */
    fallback: z.string().optional(),
  }),
]);

/** A mail text: its parts joined. */
export const mailTextSchema = z.array(mailTextPartSchema);

/** The escaping callInvitationEmailService used for its change lines. */
const escapeHtml = (text: string) =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** The stem a file name is built from (recordingEmailController's filenameStem, without its fallback). */
const filenameStem = (value: string) =>
  value
    .trim()
    .replace(/[\\/:*?"<>|]+/g, '-')
    .replace(/\s+/g, ' ')
    .replace(/\.+$/g, '')
    .trim();

/** A mail text's parts joined (the sealed ones already opened by the template runner). */
function joinMailText(parts: z.input<typeof mailTextSchema>): string {
  return parts
    .map((part) => {
      if (typeof part === 'string') return part;
      let value = (part.sealed as unknown as string | null) ?? '';
      for (const step of part.steps ?? []) value = step === 'trim' ? value.trim() : step === 'escapeHtml' ? escapeHtml(value) : filenameStem(value);
      return value === '' && part.fallback !== undefined ? part.fallback : value;
    })
    .join('');
}

/**
 * One sealed field of a JSON mail request (Graph): a subject, a body, an attachment's name, or an
 * attachment's `contentBytes` (`encoding: 'base64'`, the text's UTF-8 bytes).
 */
export const area3MailTextTemplate = defineComposeTemplate({
  name: 'area3MailText',
  inputs: z.object({ parts: mailTextSchema, encoding: z.enum(['text', 'base64']).optional() }),
  build: (inputs) => {
    const text = joinMailText(inputs.parts);
    return inputs.encoding === 'base64' ? textToBase64(text) : text;
  },
});

/** A call invite / change mail's HTML (renderCallInvitationHtml) with a sealed title or body lines. */
export const area3CallInvitationHtmlTemplate = defineComposeTemplate({
  name: 'area3CallInvitationHtml',
  inputs: z.object({
    title: mailTextSchema,
    startsAt: z.number(),
    endsAt: z.number(),
    timezone: z.string(),
    organizerName: z.string(),
    organizerEmail: z.string(),
    orgName: z.string().optional(),
    joinUrl: z.string(),
    /** Already sanitised HTML, or lines built with escapeHtml steps. */
    userBodyHtml: mailTextSchema,
    heading: z.string().optional(),
    hideJoin: z.boolean().optional(),
  }),
  build: (inputs) =>
    renderCallInvitationHtml({
      title: joinMailText(inputs.title),
      startsAt: new Date(inputs.startsAt),
      endsAt: new Date(inputs.endsAt),
      timezone: inputs.timezone,
      organizerName: inputs.organizerName,
      organizerEmail: inputs.organizerEmail,
      ...(inputs.orgName !== undefined && { orgName: inputs.orgName }),
      joinUrl: inputs.joinUrl,
      userBodyHtml: joinMailText(inputs.userBodyHtml),
      ...(inputs.heading !== undefined && { heading: inputs.heading }),
      ...(inputs.hideJoin !== undefined && { hideJoin: inputs.hideJoin }),
    }),
});

/** A call invite's `invite.ics` (buildCallInvitationIcs) with a sealed title. */
export const area3CallInvitationIcsTemplate = defineComposeTemplate({
  name: 'area3CallInvitationIcs',
  inputs: z.object({
    uid: z.string(),
    title: mailTextSchema,
    startsAt: z.number(),
    endsAt: z.number(),
    stampedAt: z.number(),
    organizerName: z.string(),
    organizerEmail: z.string(),
    attendeeEmails: z.array(z.string()),
    joinUrl: z.string(),
  }),
  build: (inputs) => {
    const title = joinMailText(inputs.title);
    return buildCallInvitationIcs({
      uid: inputs.uid,
      title,
      startsAt: new Date(inputs.startsAt),
      endsAt: new Date(inputs.endsAt),
      stampedAt: new Date(inputs.stampedAt),
      organizerName: inputs.organizerName,
      organizerEmail: inputs.organizerEmail,
      attendeeEmails: inputs.attendeeEmails,
      description: `You have been invited to "${title}" by ${inputs.organizerName}.`,
      joinUrl: inputs.joinUrl,
    });
  },
});

/**
 * A whole mail message as Gmail's `raw` (base64url of the RFC 5322 text, buildMailMime), so the
 * request body is `{ raw: <this> }`: one sealed value the egress gateway opens whole. Binary
 * attachments travel as plain base64 inputs; text attachments (an invite's ICS) as mail text.
 */
export const mailMimeTemplate = defineComposeTemplate({
  name: 'mailMime',
  inputs: z.object({
    from: z.string(),
    to: z.array(z.string()),
    cc: z.array(z.string()).optional(),
    replyTo: z.string().optional(),
    inReplyTo: z.string().optional(),
    references: z.string().optional(),
    subject: mailTextSchema,
    html: mailTextSchema,
    text: mailTextSchema.optional(),
    attachments: z
      .array(
        z.object({
          name: mailTextSchema,
          contentType: z.string(),
          cid: z.string().optional(),
          content: z.union([z.object({ base64: z.string() }), z.object({ text: mailTextSchema })]),
        }),
      )
      .optional(),
    boundaryKey: z.string(),
    messageId: z.string(),
    date: z.number(),
  }),
  build: (inputs) => {
    const raw = buildMailMime({
      from: inputs.from,
      to: inputs.to,
      ...(inputs.cc && { cc: inputs.cc }),
      ...(inputs.replyTo !== undefined && { replyTo: inputs.replyTo }),
      ...(inputs.inReplyTo !== undefined && { inReplyTo: inputs.inReplyTo }),
      ...(inputs.references !== undefined && { references: inputs.references }),
      subject: joinMailText(inputs.subject),
      html: joinMailText(inputs.html),
      ...(inputs.text && { text: joinMailText(inputs.text) }),
      attachments: (inputs.attachments ?? []).map((attachment) => ({
        name: joinMailText(attachment.name),
        contentType: attachment.contentType,
        ...(attachment.cid !== undefined && { cid: attachment.cid }),
        content: 'base64' in attachment.content ? { base64: attachment.content.base64 } : { text: joinMailText(attachment.content.text) },
      })),
      boundaryKey: inputs.boundaryKey,
      messageId: inputs.messageId,
      date: inputs.date,
    });
    return toBase64Url(textToBase64(raw));
  },
});

export const AREA_3_TEMPLATES = {
  area3MailText: area3MailTextTemplate,
  area3CallInvitationHtml: area3CallInvitationHtmlTemplate,
  area3CallInvitationIcs: area3CallInvitationIcsTemplate,
  mailMime: mailMimeTemplate,
} as const;
