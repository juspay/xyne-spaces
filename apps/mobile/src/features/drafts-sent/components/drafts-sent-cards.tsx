import { useSelector } from '@xstate/react';
import type { ChannelScopeType } from '@xyne/shared';
import { useZeroOfflineState } from '@xyne/shared/hooks';
import { useNavigation, useRouter } from 'expo-router';
import {
  CircleX,
  Clock,
  Copy,
  Eye,
  Link,
  MessageSquare,
  Pencil,
  Send,
  Sparkle,
  Trash2,
  X,
} from 'lucide-react-native';
import { memo, useCallback, useState, type ReactElement } from 'react';
import { Text, View } from 'react-native';
import { useCSSVariable } from 'uniwind';

import { formatFileSize } from '@/src/components/chat/message/message-attachments.utils';
import { composerHtmlToPlainText } from '@/src/components/input-composer/utils/conversation-input.utils';
import {
  claimRemoteUserDraftDelete,
  forgetDraft,
  adoptSyncedDraft,
} from '@/src/components/input-composer/utils/drafts';
import { forgetSentDraft } from '@/src/components/input-composer/utils/flushComposerDraft';
import { useUserSnapshot } from '@/src/components/ui/avatar/avatar.utils';
import { ICON_SIZE, cssVar } from '@/src/design-system';
import {
  normalizeScopeType,
  reminderMenuLabel,
  reminderRelativeLabel,
  reminderTimeLabel,
} from '@/src/features/bookmarks/bookmark-utils';
import { buildReminderMessagePreview } from '@/src/features/chat/v3/model/reminder';
import {
  AttachmentPill,
  CARD_BODY_LINES,
  CARD_STRIP_CLASS,
  CardButton,
  HeldCard,
  MenuGlyph,
  PlaceStrip,
  TimeStrip,
  copyMessageLink,
  isDmScope,
  placeIconOf,
  placeText,
} from '@/src/features/conversation/components/card-list';
import { PersonFace } from '@/src/features/conversation/components/person-face';
import { useConversationUi } from '@/src/features/conversation/flag';
import { useNow } from '@/src/features/conversation/hooks/use-now';
import { clockLabel, formatShortRelative } from '@/src/features/conversation/model/message-time';
import { colorOf } from '@/src/features/conversation/model/token-color';
import { getChannelDisplayName } from '@/src/hooks/useChannels';
import { useQuery } from '@/src/hooks/useQuery';
import { useZero } from '@/src/hooks/useZero';
import { ContextMenu } from '@/src/ui/context-menu';
import { toast } from '@/src/ui/toast';
import { stateMachineActor } from '@/src/machines/appStateMachine';
import { copyToClipboard } from '@/src/utils/clipboard';
import { haptics } from '@/src/utils/haptics';
import { runQueuedMutation } from '@/src/utils/queued-mutation';
import { awaitMutation } from '@/src/zero/awaitMutation';
import { mutators } from '@/src/zero/mutators';
import { queries } from '@/src/zero/queries';

import {
  executeDraftsSentChatOpen,
  getDraftsSentChatOpenMode,
  twinDraftOpenMessageId,
  type DraftsSentOpenInput,
} from '../drafts-sent-open';
import {
  canSendDraft,
  composerDraftLookupId,
  draftPreviewText,
  editedLabel,
  hasAttachments,
  isScheduledDueSoon,
  isSentThreadReply,
  stripDraftHtml,
  type DelayedMessageRow,
  type DraftMessageRow,
  type SentMessageRow,
} from '../drafts-sent-utils';
import {
  approveTwinReplyDraft,
  declineTwinReplyDraft,
  isTwinDraftGoneError,
} from '../twin-draft-api';
import { dismissTwinDraftLocally, undismissTwinDraftLocally } from '../twin-draft-dismissed';
import { setTwinDraftOpenSelection } from '../twin-draft-open';
import { ClampedText } from './clamped-text';
import { confirmFullReply } from './confirm-full-reply';
import {
  formatTwinDestinationLabel,
  twinDestinationName,
  twinDraftPreview,
  type TwinReplyDraftView,
} from '../twin-draft-utils';

/** A suggested reply shows a line more than a draft: it is what the user is asked to approve. */
const TWIN_BODY_LINES = CARD_BODY_LINES + 1;

/** What a schedule tray is for: scheduling a draft, or moving a scheduled message. */
export type ScheduleTarget =
  { kind: 'draft'; draft: DraftMessageRow } | { kind: 'scheduled'; row: DelayedMessageRow };

/** A removal's toasts: "Draft deleted", and what a failure says. */
type RemovalCopy = { done: string; failed: string };

/** What the cards ask of their screen. */
export type DraftsSentHandlers = {
  /**
   * Hides a card at once and runs `commit` once its toast has gone without an
   * Undo: for removals the server cannot take back. `commit` resolves whether
   * it worked; when it did not, the card comes back.
   */
  remove: (id: string, copy: RemovalCopy, commit: () => Promise<boolean>) => void;
  schedule: (target: ScheduleTarget) => void;
  edit: (row: DelayedMessageRow) => void;
};

type CardProps<T> = { item: T; currentUserId: string; handlers: DraftsSentHandlers };

/** Opens a draft's, a suggestion's or a sent message's conversation. */
function useOpenInChat(): (input: Omit<DraftsSentOpenInput, 'openStartedAtMs'>) => void {
  const router = useRouter();
  const navigation = useNavigation();
  const conversationUi = useConversationUi();
  return useCallback(
    input => {
      if (!input.channelId) return;
      executeDraftsSentChatOpen(
        router,
        { ...input, openStartedAtMs: Date.now() },
        { mode: getDraftsSentChatOpenMode(navigation.getState()?.routes, conversationUi) },
      );
    },
    [conversationUi, navigation, router],
  );
}

const copyText = (html: string): void =>
  copyToClipboard(stripDraftHtml(html), () => toast.success('Text copied', { duration: 'short' }));

/**
 * Runs a change at once, with no Undo, and says how it went: "Sent to # eng"
 * after Send now. It waits for the server, which may refuse what the phone has already applied. A
 * failure says so, and Zero puts the card back.
 */
const runAndSay = async (
  name: string,
  start: Parameters<typeof runQueuedMutation>[1],
  done: string,
  failed: string,
): Promise<boolean> => {
  let accepted: Promise<boolean> = Promise.resolve(false);
  const applied = await runQueuedMutation(name, () => {
    const mutation = start();
    accepted = awaitMutation(mutation).then(
      () => true,
      () => false,
    );
    return mutation;
  });
  const ok = applied && (await accepted);
  if (ok) toast.success(done);
  else toast.error(failed, { description: 'Please try again.' });
  return ok;
};

/** A message's first file, as its card's pill shows it. */
const firstAttachment = (
  attachments: readonly { originalFilename: string; size: number }[] | undefined,
): { name: string; size: string } | null => {
  const file = attachments?.[0];
  return file
    ? { name: file.originalFilename, size: file.size > 0 ? formatFileSize(file.size) : '' }
    : null;
};

function MessagePanel({
  text,
  attachments,
}: {
  text: string;
  attachments: readonly { originalFilename: string; size: number }[] | undefined;
}): ReactElement {
  const file = firstAttachment(attachments);
  return (
    <View className='p-3'>
      <Text
        numberOfLines={CARD_BODY_LINES}
        className='text-body font-spaces-normal text-spaces-foreground'
      >
        {text}
      </Text>
      {file ? <AttachmentPill name={file.name} size={file.size} /> : null}
    </View>
  );
}

type ChannelPlace = {
  /** The channel's or the DM partner's name, or "Conversation" while unknown. */
  name: string;
  scopeType: ChannelScopeType | undefined;
};

function useChannelPlace(channelId: string, currentUserId: string): ChannelPlace {
  const users = useSelector(stateMachineActor, state => state.context.users);
  const channels = useSelector(stateMachineActor, state => state.context.allChannels);
  const visibleChannels = useSelector(stateMachineActor, state => state.context.visibleChannels);
  const channel =
    channels.find(entry => entry.id === channelId) ??
    visibleChannels.find(entry => entry.id === channelId);
  return {
    name:
      (channel ? getChannelDisplayName(channel, currentUserId, users) : undefined) ??
      'Conversation',
    scopeType: normalizeScopeType(channel?.scopeType),
  };
}

const placeOf = (place: ChannelPlace, isThread: boolean, withHash: boolean): string =>
  placeText(place.name, place.scopeType, isThread, withHash);

export const DraftCard = memo(function DraftCard({
  item: draft,
  currentUserId,
  handlers,
}: CardProps<DraftMessageRow>): ReactElement {
  const zero = useZero();
  const now = useNow();
  const openInChat = useOpenInChat();
  const channel = useChannelPlace(draft.channelId, currentUserId);
  const isThread = !!draft.conversationId;
  const where = placeOf(channel, isThread, true);
  const hasAttachment = hasAttachments(draft);
  const preview = draftPreviewText(draft.content, hasAttachment);

  const open = (): void => {
    if (draft.content) {
      adoptSyncedDraft(composerDraftLookupId(draft.channelId, draft.conversationId), {
        text: composerHtmlToPlainText(draft.content),
        html: draft.content,
      });
    }
    openInChat({
      channelId: draft.channelId,
      conversationId: draft.conversationId,
      isThreadReply: isThread,
      ...(channel.scopeType ? { scopeType: channel.scopeType } : {}),
    });
  };
  const sendNow = (): void => {
    if (!canSendDraft(draft.content, hasAttachment)) {
      toast.warning('Nothing to send', { description: 'Add a message or an attachment first.' });
      return;
    }
    void runAndSay(
      'draftMessages.send',
      () => zero.mutate(mutators.draftMessages.send({ id: draft.id, timestamp: Date.now() })),
      `Sent to ${where}`,
      'Send failed',
    ).then(sent => {
      if (sent)
        forgetSentDraft(
          composerDraftLookupId(draft.channelId, draft.conversationId),
          draft.content,
        );
    });
  };
  const remove = (): void =>
    handlers.remove(
      draft.id,
      { done: 'Draft deleted', failed: 'Could not delete this draft.' },
      async () => {
        forgetDraft(composerDraftLookupId(draft.channelId, draft.conversationId));
        const remoteId = claimRemoteUserDraftDelete(draft);
        if (!remoteId) return true;
        return runQueuedMutation('draftMessages.delete', () =>
          zero.mutate(mutators.draftMessages.delete({ id: remoteId })),
        );
      },
    );

  return (
    <HeldCard
      onPress={open}
      accessibilityLabel={`Draft in ${where}: ${preview}`}
      accessibilityHint='Opens the conversation with your draft. Hold for more.'
      header={
        <PlaceStrip
          icon={placeIconOf(channel.scopeType, isThread)}
          place={placeOf(channel, isThread, false)}
          trailing={editedLabel(draft.updatedAt, now)}
        />
      }
      menu={
        <ContextMenu.Content label={`Draft in ${where}`}>
          <ContextMenu.Item
            label='Open draft'
            icon={<MenuGlyph icon={MessageSquare} />}
            onSelect={open}
          />
          <ContextMenu.Item label='Send now' icon={<MenuGlyph icon={Send} />} onSelect={sendNow} />
          <ContextMenu.Item
            label='Schedule…'
            icon={<MenuGlyph icon={Clock} />}
            onSelect={() => handlers.schedule({ kind: 'draft', draft })}
          />
          <ContextMenu.Item
            label='Copy text'
            icon={<MenuGlyph icon={Copy} />}
            onSelect={() => copyText(draft.content)}
          />
          <ContextMenu.Separator />
          <ContextMenu.Item
            label='Delete draft'
            icon={<MenuGlyph icon={Trash2} token='danger' />}
            destructive
            onSelect={remove}
          />
        </ContextMenu.Content>
      }
    >
      <MessagePanel text={preview} attachments={draft.attachments} />
    </HeldCard>
  );
});

export const TwinCard = memo(function TwinCard({
  item: twin,
  currentUserId,
  handlers,
}: CardProps<TwinReplyDraftView>): ReactElement {
  const now = useNow();
  const openInChat = useOpenInChat();
  const { isOffline } = useZeroOfflineState();
  const channel = useChannelPlace(twin.channelId, currentUserId);
  const source = isDmScope(channel.scopeType)
    ? `DM with ${channel.name}`
    : placeOf(channel, false, true);
  // A reaction goes on the source message, whatever the draft's destination.
  const isReaction = twin.action === 'react';
  const destination = useSelector(stateMachineActor, state =>
    twinDestinationName(twin, state.context),
  );
  const where = isReaction
    ? `React in ${source}`
    : formatTwinDestinationLabel(twin, { source, destination });
  const reply = twinDraftPreview(twin);
  // What "Send as is" sends, as text. The preview is cut by length and by lines.
  const fullReply = stripDraftHtml(twin.message ?? '');
  const [measured, setMeasured] = useState<{ id: string; isCut: boolean } | null>(null);
  const isReplyCut = reply !== fullReply || measured?.id !== twin.id || measured.isCut;

  const review = (): void => {
    setTwinDraftOpenSelection({ conversationId: twin.conversationId, draftId: twin.id });
    const messageId = twinDraftOpenMessageId(twin);
    openInChat({
      channelId: twin.channelId,
      conversationId: twin.conversationId,
      isThreadReply: true,
      ...(messageId ? { messageId } : {}),
      ...(channel.scopeType ? { scopeType: channel.scopeType } : {}),
    });
  };
  /*
   * As the composer's Twin dock sends and rejects: hidden for this session at
   * once, so a row Zero has not dropped yet does not come back.
   */
  const sendAsIs = (): void => {
    // Never send what was not all on the card: show it whole first.
    if (!isReaction && isReplyCut) {
      void confirmFullReply(fullReply).then(ok => {
        if (ok) sendNowAsIs();
      });
      return;
    }
    sendNowAsIs();
  };
  const sendNowAsIs = (): void => {
    if (isOffline) {
      void haptics.warning();
      toast.warning("You're offline. Reconnect to send.");
      return;
    }
    dismissTwinDraftLocally(twin.id);
    approveTwinReplyDraft(twin.id).then(
      () =>
        toast.success(
          isReaction
            ? `Reacted in ${source}`
            : formatTwinDestinationLabel(twin, { source, destination, isSent: true }),
        ),
      (error: unknown) => {
        if (isTwinDraftGoneError(error)) {
          toast.warning('This draft is no longer available.');
          return;
        }
        undismissTwinDraftLocally(twin.id);
        toast.error('Could not send this draft.');
      },
    );
  };
  const dismiss = (): void =>
    handlers.remove(
      twin.id,
      { done: 'Suggestion dismissed', failed: 'Could not dismiss this suggestion.' },
      () => {
        dismissTwinDraftLocally(twin.id);
        return declineTwinReplyDraft(twin.id).then(
          () => true,
          (error: unknown) => {
            if (isTwinDraftGoneError(error)) return true;
            undismissTwinDraftLocally(twin.id);
            return false;
          },
        );
      },
    );

  return (
    <HeldCard
      onPress={review}
      accessibilityLabel={`Twin suggestion, ${where}: ${reply}`}
      accessibilityHint="Opens the thread with Twin's reply. Hold for more."
      accessibilityActions={[
        { name: 'review', label: 'Review', run: review },
        { name: 'dismiss', label: 'Dismiss', run: dismiss },
      ]}
      header={<TwinStrip where={where} ago={formatShortRelative(twin.createdAt, now)} />}
      menu={
        <ContextMenu.Content label={`Twin suggestion, ${where}`}>
          <ContextMenu.Item label='Review' icon={<MenuGlyph icon={Eye} />} onSelect={review} />
          <ContextMenu.Item
            label='Send as is'
            icon={<MenuGlyph icon={Send} />}
            onSelect={sendAsIs}
          />
          <ContextMenu.Item
            label='Copy text'
            icon={<MenuGlyph icon={Copy} />}
            onSelect={() => copyText(twin.message ?? '')}
          />
          <ContextMenu.Separator />
          <ContextMenu.Item
            label='Dismiss'
            icon={<MenuGlyph icon={X} token='danger' />}
            destructive
            onSelect={dismiss}
          />
        </ContextMenu.Content>
      }
    >
      <View className='p-3'>
        <TwinQuote twin={twin} />
        <ClampedText
          lines={TWIN_BODY_LINES}
          className='text-body font-spaces-normal text-spaces-foreground'
          onCutChange={(isCut): void => setMeasured({ id: twin.id, isCut })}
        >
          {reply}
        </ClampedText>
        <View className='mt-3 flex-row gap-2'>
          <CardButton label='Review' icon={Sparkle} iconRole='accent' onPress={review} />
          <CardButton label='Dismiss' icon={X} onPress={dismiss} />
        </View>
      </View>
    </HeldCard>
  );
});

/** Twin's sparkle, "Twin · Reply in # eng", and how long ago it suggested it. */
function TwinStrip({ where, ago }: { where: string; ago: string }): ReactElement {
  const accent = colorOf(useCSSVariable(cssVar('accent')));
  return (
    <View className={CARD_STRIP_CLASS}>
      <Sparkle size={ICON_SIZE.sm} color={accent} fill={accent} />
      <Text numberOfLines={1} className='flex-1 text-body-sm font-spaces-medium text-spaces-muted'>
        <Text className='text-spaces-foreground'>Twin</Text>
        {` · ${where}`}
      </Text>
      <Text className='shrink-0 text-body-xs font-spaces-normal text-spaces-muted'>{ago}</Text>
    </View>
  );
}

/** The message Twin answers, quoted in one line: its sender's face and name, and its words. */
function TwinQuote({ twin }: { twin: TwinReplyDraftView }): ReactElement | null {
  const [source] = useQuery(
    queries.getMessageForActivityV2({ messageId: twin.sourceMessageId ?? '' }),
    { enabled: !!twin.sourceMessageId },
  );
  const sender = useUserSnapshot(source?.senderId ?? '');
  const name = sender?.displayName || sender?.name || twin.senderName;
  const text = source ? buildReminderMessagePreview(source.content, !!source.hasAttachment) : '';
  if (!name && !text) return null;

  return (
    <View className='mb-2 flex-row items-center gap-1.5 border-l-2 border-spaces-border pl-2'>
      {source?.senderId ? <PersonFace userId={source.senderId} size={ICON_SIZE.sm} /> : null}
      {name ? (
        <Text
          numberOfLines={1}
          className='shrink-0 text-body-sm font-spaces-semibold text-spaces-foreground'
        >
          {name}
        </Text>
      ) : null}
      <Text numberOfLines={1} className='flex-1 text-body-sm font-spaces-normal text-spaces-muted'>
        {text}
      </Text>
    </View>
  );
}

export const ScheduledCard = memo(function ScheduledCard({
  item: row,
  currentUserId,
  handlers,
}: CardProps<DelayedMessageRow>): ReactElement {
  const zero = useZero();
  const now = useNow();
  const channel = useChannelPlace(row.channelId, currentUserId);
  const where = placeOf(channel, !!row.conversationId, true);
  const preview = draftPreviewText(row.content, hasAttachments(row));
  const isSoon = isScheduledDueSoon(row.scheduledFor, now);
  // Its time has passed and it has not gone: Bookmarks' overdue warning.
  const isPastDue = row.scheduledFor <= now;
  const time = reminderTimeLabel(row.scheduledFor, now);

  const edit = (): void => handlers.edit(row);
  const sendNow = (): void =>
    void runAndSay(
      'delayedMessages.sendNow',
      () => zero.mutate(mutators.delayedMessages.sendNow({ id: row.id, timestamp: Date.now() })),
      `Sent to ${where}`,
      'Send failed',
    );
  /*
   * At once, with no Undo: waiting out a toast, it could send meanwhile and
   * still be called cancelled, and nothing brings a cancelled message back.
   */
  const cancel = (): void =>
    void runAndSay(
      'delayedMessages.cancel',
      () => zero.mutate(mutators.delayedMessages.cancel({ id: row.id, timestamp: Date.now() })),
      'Scheduled message cancelled',
      'Could not cancel this message.',
    );

  return (
    <HeldCard
      onPress={edit}
      accessibilityLabel={`Scheduled ${time}, ${where}: ${preview}`}
      accessibilityHint='Edits the message. Hold for more.'
      header={
        <TimeStrip
          icon={Clock}
          time={time}
          relative={isSoon ? '' : reminderRelativeLabel(row.scheduledFor, now)}
          badge={isSoon ? 'Sending soon' : undefined}
          place={where}
          isWarning={isSoon || isPastDue}
        />
      }
      menu={
        <ContextMenu.Content label={`Scheduled message in ${where}`}>
          <ContextMenu.Item label='Send now' icon={<MenuGlyph icon={Send} />} onSelect={sendNow} />
          <ContextMenu.Item
            label='Reschedule…'
            icon={<MenuGlyph icon={Clock} />}
            value={reminderMenuLabel(row.scheduledFor, now)}
            onSelect={() => handlers.schedule({ kind: 'scheduled', row })}
          />
          <ContextMenu.Item
            label='Edit message'
            icon={<MenuGlyph icon={Pencil} />}
            onSelect={edit}
          />
          <ContextMenu.Item
            label='Copy text'
            icon={<MenuGlyph icon={Copy} />}
            onSelect={() => copyText(row.content)}
          />
          <ContextMenu.Separator />
          <ContextMenu.Item
            label='Cancel scheduled message'
            icon={<MenuGlyph icon={CircleX} token='danger' />}
            destructive
            onSelect={cancel}
          />
        </ContextMenu.Content>
      }
    >
      <MessagePanel text={preview} attachments={row.attachments} />
    </HeldCard>
  );
});

export const SentCard = memo(function SentCard({
  item: message,
  currentUserId,
}: Omit<CardProps<SentMessageRow>, 'handlers'>): ReactElement {
  const openInChat = useOpenInChat();
  const channelId = message.conversation?.channelId ?? '';
  const channel = useChannelPlace(channelId, currentUserId);
  const isThread = isSentThreadReply(message);
  const where = placeOf(channel, isThread, true);
  const preview = draftPreviewText(
    message.content,
    hasAttachments(message),
    'Attachment',
    '(no text)',
  );

  const open = (): void =>
    openInChat({
      channelId,
      conversationId: message.conversationId,
      isThreadReply: isThread,
      messageId: message.messageId,
      ...(channel.scopeType ? { scopeType: channel.scopeType } : {}),
    });
  const copyLink = (): void =>
    copyMessageLink({
      channelId,
      conversationId: message.conversationId,
      messageId: message.messageId,
      threadId: isThread ? message.conversationId : undefined,
    });

  return (
    <HeldCard
      onPress={open}
      accessibilityLabel={`Sent in ${where}: ${preview}`}
      accessibilityHint='Opens the message. Hold for more.'
      header={
        <PlaceStrip
          icon={placeIconOf(channel.scopeType, isThread)}
          place={placeOf(channel, isThread, false)}
          trailing={clockLabel(new Date(message.createdAt))}
        />
      }
      menu={
        <ContextMenu.Content label={`Sent message in ${where}`}>
          <ContextMenu.Item
            label='Open message'
            icon={<MenuGlyph icon={MessageSquare} />}
            onSelect={open}
          />
          {channelId ? (
            <ContextMenu.Item
              label='Copy link'
              icon={<MenuGlyph icon={Link} />}
              onSelect={copyLink}
            />
          ) : null}
          <ContextMenu.Item
            label='Copy text'
            icon={<MenuGlyph icon={Copy} />}
            onSelect={() => copyText(message.content)}
          />
        </ContextMenu.Content>
      }
    >
      <MessagePanel text={preview} attachments={message.attachments} />
    </HeldCard>
  );
});
