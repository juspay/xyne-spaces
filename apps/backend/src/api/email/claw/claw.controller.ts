import { api } from '@xyne/spec';
import { clawReader } from '@/api/clawReader';
import { controller } from '@/framework/api';

// ─── Emails for Claw's tools (/email/claw/...) ──────────────────────────────────
// Read on the replica in the caller's scope (clawReader). No email column is sealed.

/** GET /email/claw/meta?ids=: each visible email's conversation and channel. */
export const clawEmailMeta = controller(api.email.claw.meta, async ({ query, user }) => {
  const reader = clawReader(user);
  const emails = await reader.db.email.findMany({
    where: await reader.scope('email', { id: { in: query.ids } }),
    select: { id: true, conversationId: true, channelId: true },
  });
  return { emails };
});

/** GET /email/claw/by-conversation/:conversationId: one page of a conversation's emails. */
export const clawConversationEmails = controller(api.email.claw.byConversation, async ({ params, query, user }) => {
  const reader = clawReader(user);
  const rows = await reader.db.email.findMany({
    where: await reader.scope('email', { conversationId: params.conversationId }),
    orderBy: { createdAt: query.order },
    take: query.limit,
    skip: query.offset,
    select: {
      id: true,
      type: true,
      subject: true,
      body: true,
      from: true,
      to: true,
      cc: true,
      bcc: true,
      conversationId: true,
      channelId: true,
      createdAt: true,
    },
  });
  return {
    emails: rows.map(({ createdAt, subject, body, ...row }) => ({
      ...row,
      subject,
      body,
      createdAt: createdAt.toISOString(),
    })),
  };
});
