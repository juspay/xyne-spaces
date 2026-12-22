/**
 * Cards whose click acts on ids the card carries (routes/flow-action.ts): claw-auth signs those
 * fields when it posts the card (`sealCard`) and checks them on the click (`cardSealed`), so a click
 * can't retarget a card by editing its flowJSON.data. Same key and canonical form (sorted keys) as
 * the other signed cards (routes/mcp.ts signAction). A card without its signature does nothing.
 * Each sealed card carries its own nonce (`cardNonce`, signed too), so two cards with the same
 * fields have different signatures and a click handler can claim one card's signature once.
 */
import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { CONFIG } from "../config.js";

/** Per action type, the flowJSON.data fields its click reads. */
const SIGNED_FIELDS: Readonly<Record<string, readonly string[]>> = {
  "twin-approval": [
    "mentionedUserId", "workspaceId", "targetChannelId", "targetConversationId", "sourceMessageId",
    "messageContent", "deliveryAction", "deliveryEmoji", "destinationKind", "destinationChannelId",
    "destinationConversationId", "destinationUserId", "senderId", "dmChannelId", "agentSlug",
    "spacesAppId", "incomingTask", "channelName",
  ],
  "schedule-approval": ["scheduledJobId", "creatorUserId", "agentSlug", "spacesAppId"],
  "capacity-retry": ["retryToken", "userId", "agentSlug", "channelId", "conversationId", "spacesAppId"],
};

/** The signature over a card's signed fields, or null for a type that has none. */
function signatureOf(data: Record<string, unknown>): string | null {
  const type = data["actionType"];
  const fields = typeof type === "string" ? SIGNED_FIELDS[type] : undefined;
  if (!fields) return null;
  const signed: Record<string, string> = { actionType: type as string };
  for (const key of [...fields, "cardNonce"]) signed[key] = typeof data[key] === "string" ? (data[key] as string) : "";
  const canonical = JSON.stringify(Object.fromEntries(Object.entries(signed).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))));
  return createHmac("sha256", CONFIG.actionSigningKey).update(canonical).digest("hex");
}

/** `flow` with its data's signature (`cardSignature`); call it last, after every field is set. */
export function sealCard<T extends { data?: Record<string, unknown> }>(flow: T): T {
  const data = { ...flow.data, cardNonce: randomUUID() };
  const cardSignature = signatureOf(data);
  if (!cardSignature) throw new Error(`card-signing: no signed fields for ${String(flow.data?.["actionType"])}`);
  return { ...flow, data: { ...data, cardSignature } };
}

/** Whether the card carries a signature at all (a card posted before cards were sealed has none). */
export function hasCardSignature(data: Record<string, unknown>): boolean {
  return typeof data["cardSignature"] === "string" && !!data["cardSignature"];
}

/** Whether a click's card data is as claw-auth signed it. */
export function cardSealed(data: Record<string, unknown>): boolean {
  const want = signatureOf(data);
  const given = data["cardSignature"];
  if (!want || typeof given !== "string" || given.length !== want.length) return false;
  return timingSafeEqual(Buffer.from(given), Buffer.from(want));
}
