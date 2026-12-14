import type { Zero } from '@rocicorp/zero';
import { MessageType } from '@xyne/shared';
import {
  addPending,
  clearDraft,
  firePendingMutator,
  getCurrentSessionId,
  removePending,
  sendMessage,
  updatePending,
  type ConversationRef,
  type PendingMessage,
  type SendPayload,
  type SendResult,
  type ZeroStateName,
} from '@xyne/shared/messages';
import { v4 as uuidv4 } from 'uuid';

import type { ChatPendingRetrySurface } from '@/src/observability/logging/events';
import { mutators } from '@/src/zero/mutators';
import { queries } from '@/src/zero/queries';

import { pendingRetryReporter } from '../../observability/pendingRetrySink';
import { currentChatDb } from '../chatDb';
import type { ChatDb } from '../db/open';
import { HYDRATE_MS, withTimeout } from '../ops/kinds';
import { outboxEntry, patchOutbox, putOutbox, removeOutbox, type OutboxEntry } from './store';

/** This run of the app; a `sending` entry from another run may never have reached the server. */
export const RUN_ID = uuidv4();
// The run of a `sending` entry whose send nobody follows any more, like an earlier run's.
const NO_RUN = '';

// Zero retries a `zero` (transient) error itself, so only other errors are rejections.
const isRejection = (error: unknown): boolean =>
  !(error && typeof error === 'object' && (error as { type?: unknown }).type === 'zero');

const messageOf = (error: unknown): string =>
  error && typeof error === 'object' && 'message' in error ? String(error.message) : String(error);

const connectionOf = (zero: Zero): ZeroStateName =>
  zero.connection.state.current.name as ZeroStateName;

/**
 * Hands an entry to Zero and follows the server's answer. `explicitAttachments` false only for a
 * message's first send without attachments, matching shared `sendMessage`: the mutator then
 * falls back to the compose draft's attachments. A replay always names them, so it never
 * scavenges a draft the user is writing now.
 */
export function fireOutbox(
  zero: Zero,
  db: ChatDb,
  messageId: string,
  explicitAttachments = true,
): void {
  const entry = outboxEntry(db, messageId);
  if (!entry || entry.state === 'accepted') return;
  if (entry.state === 'sending' && entry.runId === RUN_ID) return;
  const timestamp = Date.now();
  patchOutbox(db, messageId, { state: 'sending', runId: RUN_ID, timestamp });

  // Only this run's send may change the entry: a later retry owns it from then on.
  const settle = (patch: Partial<OutboxEntry>): void => {
    const now = outboxEntry(db, messageId);
    if (now?.state === 'sending' && now.runId === RUN_ID && now.timestamp === timestamp) {
      patchOutbox(db, messageId, patch);
    }
  };

  const send = (): void => {
    const now = outboxEntry(db, messageId);
    if (now?.state === 'sending' && now.runId === RUN_ID && now.timestamp === timestamp) {
      dispatchOutbox(zero, entry, timestamp, explicitAttachments, settle);
    }
  };
  // If loading fails the message waits as `queued` for the next try.
  const loadThenSend = (): void => {
    hydrateThread(zero, entry).then(send, () => settle({ state: 'queued' }));
  };

  if (entry.kind === 'channel') {
    // A channel message's mutator reads only its channel from Zero's memory, so it is sent at
    // once. After a restart, before anything has loaded the channel, it throws without pushing:
    // then the channel is loaded and the message sent once more.
    dispatchOutbox(zero, entry, timestamp, explicitAttachments, settle, loadThenSend);
    return;
  }
  // A reply's mutator reads its thread and channel from Zero's memory and throws without pushing
  // when they are not there, as after a restart before the thread is opened. So they are loaded
  // first.
  loadThenSend();
}

async function hydrateThread(zero: Zero, entry: OutboxEntry): Promise<void> {
  // A new conversation (a channel message) does not exist yet: only its channel is read.
  const conversation =
    entry.kind === 'channel'
      ? null
      : queries.getConversationById({ conversationId: entry.conversationId });
  const channel = queries.getChannelById({ channelId: entry.channelId });
  const [haveConversation, haveChannel] = await Promise.all([
    conversation ? zero.run(conversation) : true,
    zero.run(channel),
  ]);
  if (haveConversation && haveChannel) return;
  await withTimeout(
    Promise.all([
      conversation && zero.run(conversation, { type: 'complete' }),
      zero.run(channel, { type: 'complete' }),
    ]),
    HYDRATE_MS,
  );
}

function dispatchOutbox(
  zero: Zero,
  entry: OutboxEntry,
  timestamp: number,
  explicitAttachments: boolean,
  settle: (patch: Partial<OutboxEntry>) => void,
  /** First try of a channel message: its channel was not in Zero's memory, so nothing was sent. */
  onChannelMissing?: () => void,
): void {
  const { messageId } = entry;
  const attachmentIds = (entry.attachments ?? []).map(a => a.attachmentId);
  const withAttachments = explicitAttachments || attachmentIds.length > 0 ? { attachmentIds } : {};
  const mutation = pendingRetryReporter.dispatch(messageId, () =>
    entry.kind === 'channel'
      ? zero.mutate(
          mutators.conversations.send({
            channelId: entry.channelId,
            content: entry.content,
            conversationId: entry.conversationId,
            messageId,
            timestamp,
            type: entry.type,
            ...withAttachments,
            ...(entry.entityLinkContext !== undefined && {
              entityLinkContext: entry.entityLinkContext,
            }),
          }),
        )
      : zero.mutate(
          mutators.messages.send({
            conversationId: entry.conversationId,
            content: entry.content,
            type: entry.type,
            timestamp,
            messageId,
            ...withAttachments,
            ...(entry.alsoSendToChannel !== undefined && {
              showInChannel: entry.alsoSendToChannel,
            }),
            ...(entry.childConversationId !== undefined && {
              childConversationId: entry.childConversationId,
            }),
          }),
        ),
  );

  // A `zero` error on the client half means Zero turned the mutation away (offline, or in its
  // error state) without running it, so Zero will not replay it: it waits as `queued` again.
  const channelMissing = (error: unknown): boolean =>
    onChannelMissing !== undefined && /Channel doesn't exist/.test(messageOf(error));
  const failClient = (error: unknown): void => {
    if (onChannelMissing && channelMissing(error)) onChannelMissing();
    else settle({ state: isRejection(error) ? 'failed' : 'queued' });
  };
  const missedChannel = mutation.client.then(
    r => r.type === 'error' && channelMissing(r.error),
    channelMissing,
  );
  // A `zero` error on the server half means Zero lost its connection with the mutation
  // outstanding: it may replay it on reconnect, and this send will never hear the answer. The
  // entry stays `sending`, so it cannot be deleted or retried while it may still land, but as no
  // run's send, so the outbox sender checks the server before it sends it again. When the
  // client half found no channel, the server half repeats that error and the retry answers.
  const failServer = (error: unknown): void =>
    void missedChannel.then(missed => {
      if (!missed) settle(isRejection(error) ? { state: 'failed' } : { runId: NO_RUN });
    });
  mutation.client.then(r => r.type === 'error' && failClient(r.error), failClient);
  mutation.server.then(
    r => (r.type === 'error' ? failServer(r.error) : settle({ state: 'accepted' })),
    failServer,
  );
}

/** Sends now when connected; otherwise it waits as `queued` for the outbox sender. */
export function sendOrQueue(zero: Zero, db: ChatDb, messageId: string, firstSend = false): void {
  if (connectionOf(zero) === 'connected') {
    fireOutbox(zero, db, messageId, !firstSend);
  } else {
    patchOutbox(db, messageId, { state: 'queued' });
  }
}

/** Retry for a failed or waiting message, reported as V2 reports a retry from `surface`. */
export function retryOutbox(
  zero: Zero,
  db: ChatDb,
  messageId: string,
  surface: ChatPendingRetrySurface,
): void {
  const entry = outboxEntry(db, messageId);
  if (entry) pendingRetryReporter.tapped(entry, surface, connectionOf(zero));
  sendOrQueue(zero, db, messageId);
}

/** Delete for a message that never reached the server (queued or failed). */
export function discardOutbox(db: ChatDb, messageId: string): void {
  const entry = outboxEntry(db, messageId);
  if (entry?.state === 'queued' || entry?.state === 'failed') removeOutbox(db, messageId);
}

/**
 * Chat V3's send. Like shared `sendMessage`, but the message is a SQLite outbox row before it
 * is sent, and stays one until the server's copy is stored (Signal's outbox).
 *
 * The composer clears its saved draft the moment send is tapped, while the SQLite commit is
 * async. So the message is also written synchronously to shared's pending store (MMKV) as a
 * write-ahead record, and removed once the outbox row commits. A crash in between leaves the
 * record, which the outbox sender moves into the outbox at the next start.
 */
export function sendFromOutbox(zero: Zero, ref: ConversationRef, payload: SendPayload): SendResult {
  const db = currentChatDb();
  // No local store (it failed to open): shared's send keeps the message in its own store.
  if (!db) return sendMessage(zero, ref, payload);
  const senderId = zero.userID;
  if (!senderId) throw new Error('sendFromOutbox: Zero has no userID');

  const messageId = payload.messageId ?? uuidv4();
  const conversationId =
    ref.kind === 'thread' ? ref.conversationId : (payload.conversationId ?? uuidv4());
  const record: PendingMessage = {
    messageId,
    conversationId,
    channelId: ref.channelId,
    workspaceId: zero.context.workspaceId ?? null,
    kind: ref.kind,
    senderId,
    content: payload.content,
    text: payload.text ?? '',
    timestamp: payload.timestamp ?? Date.now(),
    type: payload.type ?? MessageType.USER,
    ...(payload.alsoSendToChannel !== undefined && {
      alsoSendToChannel: payload.alsoSendToChannel,
    }),
    ...(ref.kind === 'thread' && payload.alsoSendToChannel && { childConversationId: uuidv4() }),
    ...(payload.attachments &&
      payload.attachments.length > 0 && { attachments: payload.attachments }),
    ...(payload.entityLinkContext !== undefined && {
      entityLinkContext: payload.entityLinkContext,
    }),
    sessionId: getCurrentSessionId(),
    // Marked fired so shared's queue never sends the write-ahead record itself.
    zeroStateAtSend: 'connected',
    mutatorFired: true,
    mutatorAppError: false,
  };
  addPending(record);
  clearDraft(ref);
  // Same order as shared: the draft clear is queued before the send.
  zero.mutate(
    mutators.draft.clearContent({
      channelId: ref.channelId,
      ...(ref.kind === 'thread' && { conversationId: ref.conversationId }),
      timestamp: Date.now(),
    }),
  );

  const entry: OutboxEntry = { ...record, state: 'queued', runId: RUN_ID };
  putOutbox(db, entry).then(
    () => {
      removePending(messageId);
      sendOrQueue(zero, db, messageId, true);
    },
    () => {
      // The outbox could not store it: hand the write-ahead record to shared's own send.
      if (connectionOf(zero) === 'connected') {
        firePendingMutator(zero, record);
      } else {
        updatePending(messageId, { mutatorFired: false, zeroStateAtSend: connectionOf(zero) });
      }
    },
  );
  return { messageId, conversationId };
}
