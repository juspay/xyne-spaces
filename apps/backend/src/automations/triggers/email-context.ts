import { db } from '@/database/client';
import { z } from 'zod';
import { EmailType, ExternalEntityType } from '@xyne/shared';
import { repositories } from '@/database/repositories';
import { extractSlackChannelId } from '@/integrations/core/deskSources';
import { logger } from '@/utils/logger';
import { buildTicketContext } from './ticket-context';
import type { EmailEventPayload } from '../types/automation-events';
import type { TicketLike } from './ticket-context';
import { matchTextSafe } from '@/services/encryption/unreadableBuilder';

/** The substring filters an email trigger's config may hold, by the field they look in. */
type EmailTextFilters = {
  subjectContains?: unknown;
  excludedSubjectContains?: unknown;
  bodyContains?: unknown;
  excludedBodyContains?: unknown;
  matchCase?: unknown;
};

/** The substrings of a trigger's filters that the email's subject / body contain (`textMatches` on the filter payload). */
export type EmailTextMatches = { subject: string[]; body: string[] };

const needlesOf = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
    : typeof value === 'string' && value.trim().length > 0
      ? [value]
      : [];

/**
 * Which of a trigger's subject / body substrings (`subjectContains` and `excludedSubjectContains`,
 * `bodyContains` and `excludedBodyContains`) the email contains. Subject and body are sealed, so the
 * encryption service checks them (matchTextSafe: substring, case-insensitive unless `matchCase`);
 * the trigger's sync matchFilters then reads `textMatches`. No call when the filter has none.
 */
export async function emailTextFilterMatches(filter: EmailTextFilters, emailId: unknown): Promise<{ textMatches?: EmailTextMatches }> {
  const subjectNeedles = [...new Set([...needlesOf(filter.subjectContains), ...needlesOf(filter.excludedSubjectContains)])];
  const bodyNeedles = [...new Set([...needlesOf(filter.bodyContains), ...needlesOf(filter.excludedBodyContains)])];
  if ((subjectNeedles.length === 0 && bodyNeedles.length === 0) || typeof emailId !== 'string') return {};
  const email = await db.email.findUnique({ where: { id: emailId }, select: { subject: true, body: true, workspaceId: true } });
  if (!email) return { textMatches: { subject: [], body: [] } };
  const options = { workspaceId: email.workspaceId, caseSensitive: filter.matchCase === true };
  const [subject, body] = await Promise.all([
    matchTextSafe(email.subject, subjectNeedles, options),
    matchTextSafe(email.body, bodyNeedles, options),
  ]);
  return { textMatches: { subject, body } };
}

export function extractEmailAddress(raw: string): string {
  if (!raw) return '';
  const bracketMatch = /<([^>]+)>/.exec(raw);
  const candidate = (bracketMatch ? bracketMatch[1] : raw.split(',')[0]) ?? '';
  return candidate.trim().toLowerCase();
}

export function extractDisplayName(raw: string): string {
  if (!raw) return '';
  const bracketIdx = raw.indexOf('<');
  if (bracketIdx <= 0) return extractEmailAddress(raw);
  const name = raw.slice(0, bracketIdx).trim().replace(/^"|"$/g, '').trim();
  return name || extractEmailAddress(raw);
}

export function extractDomain(addr: string): string {
  const email = extractEmailAddress(addr);
  return email.split('@')[1] ?? '';
}

/** Build a link to a specific email in a desk ticket. */
function buildEmailUrl(params: {
  ticketUrl: string | null | undefined;
  conversationId: string | null | undefined;
  ticketId: string | null | undefined;
  emailId: string;
}): string | null {
  const { ticketUrl, conversationId, ticketId, emailId } = params;
  if (!ticketUrl || !conversationId || !emailId) return null;

  const query = new URLSearchParams({ conversationId });
  if (ticketId) query.set('ticketId', ticketId);
  query.set('mail', emailId);
  return `${ticketUrl}?${query.toString()}`;
}

function uniqueAddresses(addrs: readonly string[]): string[] {
  const out = new Set<string>();
  for (const addr of addrs) {
    const a = extractEmailAddress(addr);
    if (a) out.add(a);
  }
  return Array.from(out);
}

function uniqueDomains(addrs: readonly string[]): string[] {
  const out = new Set<string>();
  for (const addr of addrs) {
    const dom = extractDomain(addr);
    if (dom) out.add(dom);
  }
  return Array.from(out);
}

/**
 * An email as the triggers' payload carries it. Subject and body are sealed: the payload (stored
 * with the run) holds no text, only the email id, so `{{trigger.email.subject}}` / `.body` are null
 * and the substring filters are checked by the encryption service (emailTextFilterMatches).
 */
interface EmailRow {
  id: string;
  subject: null;
  body: null;
  from: string;
  to: string[];
  cc: string[];
  bcc: string[];
  replyTo: string[];
  type: EmailType;
  conversationId: string;
  channelId: string;
  externalThreadId: string;
  externalMessageId: string;
  rating: number | null;
  createdAt: Date;
  hasAttachments?: boolean;
}

/** Flat, source-agnostic origin fields; null where the source has no such notion. */
export const EmailOriginSchema = z.object({
  sourceType: z.string().nullable(),
  sourceName: z.string().nullable(),
  sourceDisplayName: z.string().nullable(),
  externalChannelId: z.string().nullable(),
  externalChannelName: z.string().nullable(),
  /** Sender of the first email in the thread: who opened the ticket. */
  externalCreatorName: z.string(),
  externalCreatorEmail: z.string(),
});

/** Which integration ingested this email (via its ExternalMessage link) and who started the thread. */
async function loadEmailOrigin(email: {
  id: string;
  channelId: string;
  externalThreadId: string;
  from: string;
}): Promise<z.infer<typeof EmailOriginSchema>> {
  const link = await db.externalMessage
    .findFirst({
      where: { entityType: ExternalEntityType.EMAIL, entityId: email.id },
      select: { externalSourceId: true },
      orderBy: { createdAt: 'asc' },
    })
    .catch(() => null);
  const source = link
    ? await db.externalSource
        .findUnique({
          where: { id: link.externalSourceId },
          select: { sourceType: true, name: true, displayName: true, externalIdentifier: true },
        })
        .catch(() => null)
    : null;
  const root = email.externalThreadId
    ? await repositories.emails
        .findFirstByThreadAndChannel(email.externalThreadId, email.channelId)
        .catch(() => null)
    : null;
  const creator = root?.from ?? email.from;
  return {
    sourceType: source?.sourceType ?? null,
    sourceName: source?.name ?? null,
    sourceDisplayName: source?.displayName ?? null,
    // Slack desk keeps its channel id only in the source name; other sources use externalIdentifier
    externalChannelId: source ? (extractSlackChannelId(source.name) ?? source.externalIdentifier) : null,
    externalChannelName: source?.displayName ?? null,
    externalCreatorName: extractDisplayName(creator),
    externalCreatorEmail: extractEmailAddress(creator),
  };
}

async function loadTicketContextForEmail(
  conversationId: string,
): Promise<Awaited<ReturnType<typeof buildTicketContext>> | null> {
  const ticketStub = await repositories.tickets.findFirstByConversationId(conversationId);
  if (!ticketStub) return null;
  const ticket = await repositories.tickets.getTicketById(ticketStub.id);
  if (!ticket) return null;
  return buildTicketContext(ticket as TicketLike);
}

/** Derived address / domain fields shared by both email triggers. */
function deriveAddressFields(email: Pick<EmailRow, 'to' | 'cc' | 'bcc'>): {
  toAddresses: string[];
  toDomains: string[];
  ccAddresses: string[];
  ccDomains: string[];
  bccAddresses: string[];
  bccDomains: string[];
  recipients: string[];
  recipientDomains: string[];
} {
  const toAddresses = uniqueAddresses(email.to);
  const toDomains = uniqueDomains(email.to);
  const ccAddresses = uniqueAddresses(email.cc);
  const ccDomains = uniqueDomains(email.cc);
  const bccAddresses = uniqueAddresses(email.bcc);
  const bccDomains = uniqueDomains(email.bcc);
  return {
    toAddresses,
    toDomains,
    ccAddresses,
    ccDomains,
    bccAddresses,
    bccDomains,
    recipients: Array.from(new Set([...toAddresses, ...ccAddresses, ...bccAddresses])),
    recipientDomains: Array.from(new Set([...toDomains, ...ccDomains, ...bccDomains])),
  };
}

function emailRowToOutput(email: Omit<EmailRow, 'subject' | 'body'>): EmailRow {
  return {
    id: email.id,
    subject: null,
    body: null,
    from: email.from,
    to: email.to,
    cc: email.cc,
    bcc: email.bcc,
    replyTo: email.replyTo,
    type: email.type,
    conversationId: email.conversationId,
    channelId: email.channelId,
    externalThreadId: email.externalThreadId,
    externalMessageId: email.externalMessageId,
    rating: email.rating,
    createdAt: email.createdAt,
    hasAttachments: email.hasAttachments,
  };
}

export async function hydrateEmailReceivedPayload(
  payload: EmailEventPayload,
): Promise<Record<string, unknown>> {
  const email = await db.email.findUnique({ where: { id: payload.emailId } }).catch(() => null);
  if (!email) return { ...payload };

  let isReply = false;
  if (email.externalThreadId) {
    const root = await repositories.emails
      .findFirstByThreadAndChannel(email.externalThreadId, email.channelId)
      .catch(() => null);
    isReply = root !== null && root.id !== email.id;
  }

  const ticketContext = await loadTicketContextForEmail(email.conversationId);
  const hasAttachments = await repositories.messageAttachments
    .hasEmailAttachment(email.id)
    .catch(error => {
      logger.warn(
        `[automations] failed to hydrate attachment state for email=${email.id}`,
        error,
      );
      return false;
    });
  const emailUrl = buildEmailUrl({
    ticketUrl: ticketContext?.ticket.url,
    conversationId: ticketContext?.ticket.conversationId ?? email.conversationId,
    ticketId: ticketContext?.ticket.id,
    emailId: email.id,
  });

  return {
    ...payload,
    email: { ...emailRowToOutput({ ...email, type: email.type as EmailType, hasAttachments }), url: emailUrl },
    ...(ticketContext ?? {}),
    requester: {
      email: extractEmailAddress(email.from),
      name: extractDisplayName(email.from),
    },
    fromDomain: extractDomain(email.from),
    ...(await loadEmailOrigin(email)),
    ...deriveAddressFields(email),
    isReply,
  };
}

export async function hydrateEmailSentPayload(
  payload: EmailEventPayload,
): Promise<Record<string, unknown>> {
  const email = await db.email.findUnique({ where: { id: payload.emailId } }).catch(() => null);
  if (!email) return { ...payload };

  const ticketContext = await loadTicketContextForEmail(email.conversationId);
  const emailUrl = buildEmailUrl({
    ticketUrl: ticketContext?.ticket.url,
    conversationId: ticketContext?.ticket.conversationId ?? email.conversationId,
    ticketId: ticketContext?.ticket.id,
    emailId: email.id,
  });

  const priorReply = await db.email
    .findFirst({
      where: {
        conversationId: email.conversationId,
        type: { in: [EmailType.REPLY, EmailType.REPLY_ALL] },
        id: { not: email.id },
        createdAt: { lte: email.createdAt },
      },
      orderBy: { createdAt: 'asc' },
    })
    .catch(() => null);
  const isFirstReply = priorReply === null;

  return {
    ...payload,
    email: { ...emailRowToOutput({ ...email, type: email.type as EmailType }), url: emailUrl },
    ...(ticketContext ?? {}),
    sender: {
      email: extractEmailAddress(email.from),
      name: extractDisplayName(email.from),
    },
    senderDomain: extractDomain(email.from),
    ...(await loadEmailOrigin(email)),
    ...deriveAddressFields(email),
    isFirstReply,
  };
}
