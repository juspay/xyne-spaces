import { MessageType } from '@xyne/shared';
import { api, type FieldFacts, type RouteBody, UnreadableString } from '@xyne/spec';
import { findOrCreateConversation, updateConversation } from '@/apps/core/conversationUtils';
import { deliverEphemeralMessage } from '@/apps/core/ephemeralDelivery';
import { repositories } from '@/database/repositories';
import { buildBotMessage, storedContentFacts } from '@/apps/core/botMessageContent';
import { openForSocket } from '@/services/websocketService';
import type { AppCaller } from '@/framework/api';
import type { AuthenticatedUser } from '@/types/express';
import { slackError, type SlackChannel } from '../../../apps/platform-adapters/slack/access';
import { resolveSlackUserId } from '../../../apps/platform-adapters/slack/middleware';
import { transformPostEphemeralResponse, transformPostMessageResponse, transformUpdateResponse } from '../../../apps/platform-adapters/slack/response-transformers/chat';

/**
 * The Slack-compatible write methods (/apps/slack/chat.postMessage, chat.postEphemeral,
 * chat.update), for the controllers in slack.controller.ts. Same answers as the old controller
 * handlers. `text` is an UnreadableString: the handlers never read it. The content is built by
 * compose (buildBotMessage, slack style) from the ids looked up for the facts of `text` and from
 * `blocks` / `attachments`, which stay plaintext, and opened only at its exit: the write boundary
 * (written sealed through db) or, for an ephemeral message, the socket exit (openForSocket).
 */

const XYNE_MESSAGE_CONTENT_MAX_LENGTH = 10000;

/** The echoed `text` when the bot sent none: an empty string, as before. */
const NO_TEXT = UnreadableString.make("");

type SlackWriteInput<B> = {
	body: B;
	user: AuthenticatedUser | undefined;
	app: AppCaller | undefined;
	channel: SlackChannel;
	/** Facts of `text` (Slack ids, rawLength). */
	textFacts: FieldFacts | undefined;
	/** Facts of `blocks` / `attachments`, sealed whole (Slack ids, handles, rawLength). */
	partFacts?: { blocks?: FieldFacts; attachments?: FieldFacts };
};

/**
 * `msg_too_long` as before: the body's JSON over 10k characters, `text`, `blocks` and
 * `attachments` counted by the length measured from their plaintext (`rawLength`), since they
 * are not readable here.
 */
function isTooLong(body: object, textFacts: FieldFacts | undefined, partFacts: SlackWriteInput<unknown>["partFacts"]): boolean {
	const rest = JSON.stringify({ ...body, text: undefined, blocks: undefined, attachments: undefined }).length;
	const unreadable = (textFacts?.rawLength ?? 0) + (partFacts?.blocks?.rawLength ?? 0) + (partFacts?.attachments?.rawLength ?? 0);
	return rest + unreadable > XYNE_MESSAGE_CONTENT_MAX_LENGTH;
}

/** The conversation a Slack `thread_ts` (a message id) starts, if it is in `channelId`. */
export async function resolveSlackThreadConversationId(
	threadTs: string | undefined,
	channelId: string,
): Promise<{ conversationId?: string; error?: "thread_not_found" }> {
	if (!threadTs) return {};
	const parentMsg = await repositories.messages.findById(threadTs);
	if (!parentMsg) return { error: "thread_not_found" };
	const parentConversation = await repositories.conversations.findById(parentMsg.conversationId);
	if (!parentConversation || parentConversation.channelId !== channelId) return { error: "thread_not_found" };
	return { conversationId: parentMsg.conversationId };
}

function requireWorkspace(user: AuthenticatedUser | undefined): string {
	const workspaceId = user?.workspaceId;
	if (!workspaceId) throw slackError("not_authed");
	return workspaceId;
}

/** POST /apps/slack/chat.postMessage */
export async function postSlackMessage(input: SlackWriteInput<RouteBody<typeof api.apps.slack.chatPostMessage>>) {
	const { body, user, app, channel, textFacts, partFacts } = input;
	if (isTooLong(body, textFacts, partFacts)) throw slackError("msg_too_long");

	const userId = user?.id ?? "";
	const appId = app?.appId ?? "";
	const workspaceId = requireWorkspace(user);
	const channelId = channel.channelId;

	const content = await buildBotMessage({
			style: "slack",
			text: body.text,
			blocks: body.blocks,
			attachments: body.attachments,
			mrkdwn: body.mrkdwn,
			textFacts,
			partFacts,
			workspaceId,
			resolveHandles: true,
		});

	const thread = await resolveSlackThreadConversationId(body.thread_ts, channelId);
	if (thread.error) throw slackError(thread.error);

	const contentFacts = await storedContentFacts(content, workspaceId);
	const result = await findOrCreateConversation(
		channelId,
		userId,
		content,
		false,
		thread.conversationId,
		undefined,
		MessageType.BOT,
		body.metadata,
		{ version: 2, fields: { content: contentFacts } },
	);
	// `text` goes back as the bot sent it: an UnreadableString, opened by the framework only as the
	// answer goes out (the contract marks message.text), then re-encrypted for the caller.
	return transformPostMessageResponse(result, channelId, body.text ?? NO_TEXT, appId, body.username);
}

/** POST /apps/slack/chat.postEphemeral */
export async function postSlackEphemeral(input: SlackWriteInput<RouteBody<typeof api.apps.slack.chatPostEphemeral>>) {
	const { body, user, app, channel, textFacts, partFacts } = input;
	if (isTooLong(body, textFacts, partFacts)) throw slackError("msg_too_long");

	const userId = user?.id ?? "";
	const appId = app?.appId ?? "";
	const workspaceId = requireWorkspace(user);
	const channelId = channel.channelId;

	const recipientId = await resolveSlackUserId(body.user, workspaceId);
	if (!recipientId) throw slackError("user_not_found");

	const thread = await resolveSlackThreadConversationId(body.thread_ts, channelId);
	if (thread.error) throw slackError(thread.error);

	const sender = await repositories.users.findById(userId);
	const result = await deliverEphemeralMessage({
		channelId,
		conversationId: thread.conversationId,
		recipientId,
		senderId: userId,
		senderName: sender?.name,
		messageDelivery: "EPHEMERAL",
		appId,
		// Built once the card's capability token is minted, so a flow card stays interactive.
		// Never stored: opened only as it is sent to the recipient's sockets (openForSocket).
		buildContent: async (capability) =>
			openForSocket(
				await buildBotMessage({
					style: "slack",
					text: body.text,
					blocks: body.blocks,
					attachments: body.attachments,
					mrkdwn: body.mrkdwn,
					textFacts,
					partFacts,
					workspaceId,
					ephemeral: capability,
				}),
			),
		metadata: body.metadata,
	});
	if (!result.ok) {
		throw slackError(result.reason === "not_in_channel" ? "user_not_in_channel" : "invalid_arguments");
	}
	return transformPostEphemeralResponse(result.messageId);
}

/** POST /apps/slack/chat.update */
export async function updateSlackMessage(input: SlackWriteInput<RouteBody<typeof api.apps.slack.chatUpdate>>) {
	const { body, user, channel, textFacts, partFacts } = input;
	if (isTooLong(body, textFacts, partFacts)) throw slackError("msg_too_long");

	const userId = user?.id ?? "";
	const channelId = channel.channelId;
	const messageId = body.ts;

	// Checked before the content is built (the old handler built it first; the answers are the same).
	const existingMessage = await repositories.messages.findById(messageId);
	if (!existingMessage) throw slackError("message_not_found");
	if (existingMessage.senderId !== userId) throw slackError("cant_update_message");
	const existingConversation = await repositories.conversations.findById(existingMessage.conversationId);
	if (!existingConversation) throw slackError("thread_not_found");
	if (existingConversation.channelId !== channelId) throw slackError("message_not_found");

	const content = await buildBotMessage({
			style: "slack",
			text: body.text,
			blocks: body.blocks,
			attachments: body.attachments,
			textFacts,
			partFacts,
			workspaceId: requireWorkspace(user),
		});

	const result = await updateConversation(messageId, content);
	return transformUpdateResponse(result, channelId, body.text ?? NO_TEXT, userId);
}