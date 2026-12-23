/**
 * Delivery for ephemeral messages — the step shared by chat.postEphemeral's two
 * front doors (the native app API and the Slack adapter).
 *
 * It sits in core/ for the same reason findOrCreateConversation does: the Slack
 * adapter translates Slack's request shape and Slack's response shape, but the
 * thing in between must behave identically however it was reached. Minting a
 * capability token and addressing a user room are exactly that middle, and a
 * second copy of either would be a second chance to get authorization wrong.
 *
 * Nothing here writes to the database. The card exists only as a socket frame
 * and in the recipient's browser.
 */
import crypto from 'node:crypto';
import { MessageType, flowFallbackLabel } from '@xyne/shared';
import type { FlowDefinition, MessageDelivery } from '@xyne/shared';
import type { FieldFacts, UnreadableString } from '@xyne/spec';
import { repositories } from '@/database/repositories';
import { redisService } from '@/services/redisService';
import { openForSocket } from '@/services/websocketService';
import { isAlphanumericId, encodeHtmlAttr } from '@/utils/contentUtils';
import { buildBotFlow, flowCheck } from './botMessageContent';
import { ContentFormat } from '../types';
import { mintFlowToken } from './flowToken';

/**
 * A card message's content: the FlowJSON in a `data-flow-json` tag naming the app it belongs to
 * (which is how a click on it reaches that app), around a fallback text for previews.
 */
export function flowMessageContent(flow: FlowDefinition, appId: string, flowId: string): string {
  const escapedJSON = JSON.stringify(flow).replace(/"/g, '&quot;');
  const fallback = encodeHtmlAttr(flowFallbackLabel(flow));
  return `<div data-flow-json="${escapedJSON}" data-flow-appid="${encodeHtmlAttr(appId)}" data-flow-id="${encodeHtmlAttr(flowId)}">${fallback}</div>`;
}

export interface EphemeralDeliveryArgs {
  /** Already resolved by the caller — this function does no channel lookup. */
  channelId: string;
  /** Set only when the card was posted into a thread. */
  conversationId?: string;
  /** The one user who will see the card. */
  recipientId: string;
  senderId: string;
  senderName?: string | null;
  messageDelivery: MessageDelivery;
  /**
   * The app this card belongs to, taken from the verified auth token — never
   * from the request body. Required whenever `flow` is present, because it is
   * what the capability token authorises.
   */
  appId?: string;
  /**
   * An interactive card, sealed whole (JSON text, as the app sent it): checked here by
   * `flowFacts` (flowErrors), completed and built by compose under `workspaceId`'s key.
   */
  flow?: UnreadableString;
  flowFacts?: FieldFacts;
  workspaceId?: string;
  /** Rendered HTML or markdown, used when there is no `flow`. */
  content?: string;
  /**
   * Builds the content once the card's capability token is minted (when `appId` is a valid
   * app id; null otherwise): for content built elsewhere (the encryption service, compose
   * botMessageContent) that may be an interactive flow card carrying that token. Used instead
   * of `content` / `flow`.
   */
  buildContent?: (capability: { appId: string; token: string } | null) => Promise<string>;
  isMarkdown?: boolean;
  metadata?: Record<string, unknown>;
}

export type EphemeralDeliveryResult =
  | { ok: true; messageId: string }
  | { ok: false; reason: 'not_in_channel' | 'invalid_app' | 'invalid_flow'; details?: string[] };

/**
 * Build the stored-message-shaped content for an interactive ephemeral card, and the flow itself
 * for a popup, from the card the app sent sealed (compose appFlowMessage, which completes it).
 *
 * Mirrors what postMessage embeds for a persisted flow, with one difference that
 * matters: a persisted message's appId is read back out of `data-flow-appid`,
 * which only works because the row is trusted server state. Nothing stores this
 * card, so the appId travels as a signed token (in the flow's `data`) instead and
 * the attribute is along only for the renderer. Opened only as it goes to the
 * recipient's sockets (openForSocket).
 */
async function buildFlowContent(
  flow: UnreadableString,
  flowFacts: FieldFacts | undefined,
  appId: string,
  token: string,
  workspaceId: string,
): Promise<
  | { ok: true; content: string; flowJSON: Record<string, unknown> }
  | { ok: false; reason: 'invalid_app' | 'invalid_flow'; details?: string[] }
> {
  if (!isAlphanumericId(appId)) {
    return { ok: false, reason: 'invalid_app' };
  }
  const flowErrors = flowCheck(flowFacts);
  if (flowErrors) {
    return { ok: false, reason: 'invalid_flow', details: flowErrors };
  }
  const options = { appId, flowId: crypto.randomUUID(), complete: true, idFromScreen: true, token } as const;
  const [content, json] = await Promise.all([
    buildBotFlow(flow, { ...options, output: 'content' }, workspaceId),
    buildBotFlow(flow, { ...options, output: 'json' }, workspaceId),
  ]);
  // The popup renders a screen, not HTML: the flow itself goes along so it need not re-parse the content.
  return { ok: true, content: openForSocket(content), flowJSON: JSON.parse(openForSocket(json)) as Record<string, unknown> };
}

/**
 * Mint, build and relay an ephemeral card to one user.
 *
 * Returns as soon as the frame is published. That is a broadcast, not a
 * delivery: a recipient with no live socket never receives it, and there is no
 * row for them to catch up on when they reconnect. Callers must not report it
 * as "sent".
 */
export async function deliverEphemeralMessage(
  args: EphemeralDeliveryArgs,
): Promise<EphemeralDeliveryResult> {
  // The posting bot's channel access is checked by the route's own middleware.
  // The recipient's is checked here, or an app could address a card at someone
  // with no part in the channel it claims to come from.
  const isParticipant = await repositories.channelParticipants.isParticipant(
    args.channelId,
    args.recipientId,
  );
  if (!isParticipant) {
    return { ok: false, reason: 'not_in_channel' };
  }

  // Generated before the content: the token binds this id, so the card and the
  // capability to act on it refer to the same message.
  const messageId = crypto.randomUUID();

  // A card posted into a thread belongs to that thread's conversation. One posted
  // to a channel has no conversation, but the client renders it as a conversation
  // row and FlowRenderer refuses to dispatch an action without an id — so
  // synthesize one. Like the messageId, it names nothing that was stored.
  const conversationId = args.conversationId ?? crypto.randomUUID();

  let content = args.content ?? '';
  let flowJSON: Record<string, unknown> | undefined;
  let isMarkdown = args.isMarkdown ?? false;

  if (args.buildContent) {
    const capability =
      args.appId && isAlphanumericId(args.appId)
        ? { appId: args.appId, token: mintFlowToken({ appId: args.appId, userId: args.recipientId, messageId }) }
        : null;
    content = await args.buildContent(capability);
    isMarkdown = false;
  } else if (args.flow !== undefined) {
    if (!args.appId) {
      return { ok: false, reason: 'invalid_app' };
    }
    const token = mintFlowToken({ appId: args.appId, userId: args.recipientId, messageId });
    if (!args.workspaceId) {
      return { ok: false, reason: 'invalid_flow' };
    }
    const built = await buildFlowContent(args.flow, args.flowFacts, args.appId, token, args.workspaceId);
    if (!built.ok) {
      return { ok: false, reason: built.reason, ...(built.details && { details: built.details }) };
    }
    content = built.content;
    flowJSON = built.flowJSON;
    isMarkdown = false;
  }

  // Addressed to one user, so route by user room rather than channel session: a
  // session broadcast only reaches sockets with that channel open and silently
  // drops otherwise. User rooms are joined at connect time.
  //
  // The client decides where to put it from `isThreadReply`: an EPHEMERAL card
  // renders inline in the thread it was posted to, or as a row in the channel.
  await redisService.broadcastUserEvent(args.recipientId, {
    type: args.messageDelivery === 'OPENSCREEN' ? 'open_screen_message' : 'ephemeral_message',
    userId: args.recipientId,
    data: {
      channelId: args.channelId,
      message: {
        messageId,
        conversationId,
        // Distinguishes a real thread conversation from the synthesized one
        // above, which the client must not try to open as a thread.
        isThreadReply: !!args.conversationId,
        senderId: args.senderId,
        senderName: args.senderName,
        content,
        // The popup renders a screen, not HTML — sending the object saves it
        // re-parsing the content string to recover what we already have.
        ...(flowJSON && { flowJSON }),
        msgType: MessageType.BOT,
        createdAt: new Date(),
        metadata: {
          ...(isMarkdown && { contentFormat: ContentFormat.MARKDOWN }),
          ...args.metadata,
        },
        visibleTo: args.recipientId,
        messageDelivery: args.messageDelivery,
        ephemeral: true,
      },
    },
    timestamp: new Date(),
  });

  return { ok: true, messageId };
}
