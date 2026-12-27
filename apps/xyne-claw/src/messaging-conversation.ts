/**
 * Whether `id` is a WhatsApp chat's conversation, in the exact form claw-auth mints it
 * (surfaces/messaging/ids.ts): `<channel>-acct_<24 hex>-<agent>-<chat>`, with `-t-<task>` for one
 * task in it. A Spaces thread's id (a cuid or a UUID) and a chat's (`chat-<uuid>`) never are.
 */
export function isMessagingConversationId(id: string): boolean {
  const rest = /^whatsapp(?:-cloud)?-acct_[0-9a-f]{24}-([A-Za-z0-9_-]+)$/.exec(id)?.[1];
  // An agent and a chat: a dash with something on both sides.
  return !!rest && rest.slice(1, -1).includes("-");
}
