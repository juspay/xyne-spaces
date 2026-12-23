import { route } from '../../../core/api-route.js';
import { unreadableString } from '../../../core/unreadable-string.js';
import { z } from 'zod';
import { unreadableFile } from '../../../core/unreadable-file.js';
import { claw } from './claw/index.js';

// Email channels (dashboard login; channel members): compose, contact lookups, auto-draft,
// attachment uploads (multipart `files`, up to 10, 25MB each), demerge and the reply. The send
// bodies are checked by the controller (its messages are shown to the user), so their fields are
// declared loosely here.

const field = z.unknown().optional();
const conversationId = z.object({ conversationId: z.string().min(1) });
const channelId = z.object({ channelId: z.string().min(1) });
const person = z.object({ name: z.string().nullable(), email: z.string(), count: z.number() });
/** A reply body field the controller checks itself, answering its own 400. */
const replyField = z.unknown().optional();

/** The ids of the staged files, and the files that failed (only when some did). */
const uploaded = z.object({
  success: z.literal(true),
  attachmentIds: z.array(z.string()),
  failures: z.array(z.object({ filename: z.string(), error: z.string() })).optional(),
});

/** A ticket a demerge touched. */
const ticketRef = z.object({ ticketId: z.string(), xyneId: z.string(), conversationId: z.string() });

/** `/email`. Key order is the mount order (`/claw`, `/compose` and `/people` before the `/:id/...` ones). */
export const email = route('/email', {
  /** Claw's reads (`/claw/...`, app login), before anything a `:param` path could capture. */
  claw,
  /** A new outbound email from an email channel. */
  composeEmail: {
    method: 'POST',
    path: '/compose',
    body: z.object({ channelId: field, to: field, cc: field, bcc: field, subject: field, body: field, attachmentIds: field }),
    response: z.object({
      success: z.boolean(),
      sent: z.boolean(),
      threadId: z.string(),
      /** Set when the email opened a ticket on the desk. */
      ticketId: z.unknown().optional(),
      ticketXyneId: z.unknown().optional(),
      conversationId: z.unknown().optional(),
      channelId: z.string().optional(),
      emailId: z.unknown().optional(),
      /** Set when the email was sent but a follow-up step failed. */
      warning: z.unknown().optional(),
    }),
  },
  /** The desk's email contacts, for the recipient picker (cached privately for 5 minutes). */
  contacts: {
    method: 'GET',
    path: '/:channelId/contacts',
    params: channelId,
    // The name is sealed: it comes back from Google through the egress gateway, for the browser alone.
    response: z.object({ contacts: z.array(z.object({ name: unreadableString().nullable(), email: z.string() })) }),
  },
  /** Workspace people for the recipient picker, without a channel. */
  people: { method: 'GET', path: '/people', response: z.object({ senders: z.array(person), recipients: z.array(person) }) },
  /** Workspace people for the recipient picker, for one channel (members only). */
  channelPeople: { method: 'GET', path: '/:channelId/people', params: channelId, response: z.object({ senders: z.array(person), recipients: z.array(person) }) },
  /** The Claw agents added to the channel (the auto-draft agent picker). */
  clawAgents: { method: 'GET', path: '/:channelId/claw-agents', params: channelId, response: z.object({ agents: z.array(z.object({ slug: z.string(), name: z.string(), color: z.string() })) }) },
  /** The full auto-draft conversation, read through from claw (not stored). */
  autoDraftTranscript: {
    method: 'GET',
    path: '/:conversationId/autodraft-transcript',
    params: conversationId,
    query: z.object({ channelId: z.string().optional() }),
    response: z.object({
      available: z.boolean(),
      /** Without an auto-draft run: an empty list. */
      messages: z.array(z.unknown()).optional(),
      agentSlug: z.string().optional(),
      success: z.boolean().optional(),
      data: z.array(z.object({ id: z.string(), role: z.string(), reasoning: z.string().nullable().optional(), content: z.string().nullable().optional() })).optional(),
      toolInvocations: z.array(z.unknown()).optional(),
      invocationsByMsgId: z.record(z.string(), z.array(z.unknown())).optional(),
      icons: z.record(z.string(), z.string()).optional(),
      runByMsgId: z.record(z.string(), z.string()).optional(),
      ratingByMsgId: z.record(z.string(), z.unknown()).optional(),
    }),
  },
  /** Forks the auto-draft session into a private thread for the caller. `deviceSignature`: the
   *  caller's Claw device asking for the fork (op "refs-copy"), passed on to Claw. */
  autoDraftContinue: {
    method: 'POST',
    path: '/:conversationId/autodraft-continue',
    params: conversationId,
    body: z.object({ channelId: field, deviceSignature: z.string().min(1).max(4096).optional() }),
    response: z.object({ conversationId: z.string(), agentSlug: z.string() }),
  },
  /** Attachments for a reply in a conversation: multipart, up to 10 `files`; no text fields. */
  uploadAttachments: {
    method: 'POST',
    path: '/:conversationId/upload-attachments',
    params: z.object({ conversationId: z.string() }),
    // The files reach the mail only through the egress gateway (sealedMail: storedFile).
    body: z.object({ files: unreadableFile() }),
    response: uploaded,
  },
  /** Attachments for a new email in a channel (no conversation yet): multipart, up to 10 `files`; no text fields. */
  uploadComposeAttachments: {
    method: 'POST',
    path: '/channels/:channelId/upload-attachments',
    params: z.object({ channelId: z.string() }),
    body: z.object({ files: unreadableFile() }),
    response: uploaded,
  },
  /**
   * Moves an auto-merged email's provider-thread group out of its ticket into a new ticket.
   * The handler checks `emailId` itself (400 `{ error: 'Email ID is required' }`).
   */
  demerge: {
    method: 'POST',
    path: '/demerge',
    body: z.object({ emailId: z.unknown().optional() }),
    response: z.object({
      success: z.literal(true),
      oldTicket: ticketRef,
      newTicket: ticketRef,
      demergedEmailId: z.string(),
      emailsMoved: z.number(),
      splitThreadId: z.string(),
    }),
  },
  /**
   * Sends a reply (REPLY or REPLY_ALL) in a conversation, or the first email of a ticket that has
   * none yet. The body fields are checked by the controller, which answers its own 400s, so they
   * are not typed here beyond their names.
   */
  reply: {
    method: 'POST',
    path: '/:conversationId/reply',
    params: z.object({ conversationId: z.string() }),
    body: z.object({
      body: replyField,
      type: replyField,
      to: replyField,
      cc: replyField,
      bcc: replyField,
      attachmentIds: replyField,
      replyToEmailId: replyField,
      subject: replyField,
      draftId: replyField,
      from: replyField,
    }),
    response: z.object({
      success: z.literal(true),
      emailId: z.string(),
      threadId: z.string(),
      attachments: z.array(
        z.object({ id: z.string(), url: z.string(), originalFilename: z.string(), size: z.number(), mimetype: z.string() }),
      ),
    }),
  },
});
