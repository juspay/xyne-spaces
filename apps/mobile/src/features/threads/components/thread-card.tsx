import { useRouter, type Href } from 'expo-router';
import { Ellipsis } from 'lucide-react-native';
import { memo, useCallback, type ComponentType, type ReactElement } from 'react';
import { Pressable, Text, View } from 'react-native';
import { useCSSVariable } from 'uniwind';

import { ICON_SIZE, cssVar } from '@/src/design-system';
import { useNow } from '@/src/features/conversation/hooks/use-now';
import { DropdownMenu } from '@/src/ui/dropdown-menu';
import {
  BellOffGlyph,
  CheckGlyph,
  HashGlyph,
  LockGlyph,
  PeopleGlyph,
  PersonGlyph,
  type GlyphProps,
} from '@/src/ui/icons';
import { haptics } from '@/src/utils/haptics';
import type { ConversationParticipantRow } from '@/src/utils/threadsSnapshotCache';

import type { ThreadActions } from '../hooks/use-thread-actions';
import { useThreadCard, type ThreadPlaceKind } from '../hooks/use-thread-card';
import { newRepliesLabel } from '../model/thread-card';
import { MESSAGE_FACE, ThreadMessageRow } from './thread-message';

/** Where links and actions start: under the text, past the face and its gap. */
const INDENT = MESSAGE_FACE + 10;
const ROOT_LINES = 4;
const REPLY_LINES = 3;

const PLACE_GLYPH: Record<ThreadPlaceKind, ComponentType<GlyphProps>> = {
  channel: HashGlyph,
  private: LockGlyph,
  dm: PersonGlyph,
  group: PeopleGlyph,
};

type Props = {
  row: ConversationParticipantRow;
  selfId: string;
  markRead: ThreadActions['markRead'];
  unfollow: ThreadActions['unfollow'];
};

/**
 * One thread, with enough of it to decide whether it needs you: where it
 * lives and who's in it, the first message, then the newest replies. What
 * came in since you last read it sits in one tinted block under a count.
 *
 * Everything that is not the menu opens the thread.
 */
export const ThreadCard = memo(function ThreadCard({
  row,
  selfId,
  markRead,
  unfollow,
}: Props): ReactElement | null {
  const data = useThreadCard(row, selfId);
  const now = useNow();
  const router = useRouter();
  const foreground = useCSSVariable(cssVar('foreground')) as string;

  const channelId = data.status === 'ready' ? data.channelId : '';
  const conversationId = row.conversationId;
  const openThread = useCallback((): void => {
    void haptics.buttonTap();
    router.push(`/chat/${channelId}/${conversationId}` as Href);
  }, [channelId, conversationId, router]);

  if (data.status === 'loading') return <ThreadCardSkeleton />;
  if (data.status === 'unfollowed') return null;

  const { card, place, placeKind, people, isYourThread } = data;
  const Glyph = PLACE_GLYPH[placeKind];

  return (
    <View className='mx-4 mb-3 rounded-2xl bg-spaces-background p-4 dark:bg-spaces-surface'>
      <Pressable
        accessibilityRole='button'
        accessibilityLabel={`Open thread in ${place}`}
        onPress={openThread}
        className='flex-row items-center gap-2.5 active:opacity-pressed'
      >
        <View className='size-8 items-center justify-center rounded-[10px] bg-spaces-surface-secondary'>
          <Glyph size={ICON_SIZE.sm} color={foreground} />
        </View>
        <View className='min-w-0 flex-1'>
          <Text numberOfLines={1} className='text-h4 font-spaces-semibold text-spaces-foreground'>
            {place}
          </Text>
          {people ? (
            <Text numberOfLines={1} className='text-body-sm font-spaces-normal text-spaces-muted'>
              {people}
            </Text>
          ) : null}
        </View>
      </Pressable>

      {card.root ? (
        <View className='mt-3.5'>
          <ThreadMessageRow
            message={card.root}
            conversationId={conversationId}
            now={now}
            lines={ROOT_LINES}
          />
        </View>
      ) : null}

      {card.earlierCount > 0 ? (
        <Pressable
          accessibilityRole='button'
          onPress={openThread}
          style={{ marginLeft: INDENT }}
          className='mt-1 min-h-9 justify-center self-start active:opacity-pressed'
        >
          <Text className='text-body-sm font-spaces-semibold text-spaces-link'>
            {card.earlierCount === 1 ? '1 earlier reply' : `${card.earlierCount} earlier replies`}
          </Text>
        </Pressable>
      ) : (
        <View className='h-3' />
      )}

      {card.older.map(message => (
        <View key={message.messageId} className='mb-2.5'>
          <ThreadMessageRow
            message={message}
            conversationId={conversationId}
            now={now}
            lines={REPLY_LINES}
          />
        </View>
      ))}

      {card.fresh.length > 0 ? (
        <View className='-mx-3 mb-2.5 gap-2.5 rounded-2xl bg-spaces-accent/8 px-3 pb-3 pt-2.5'>
          <Text className='text-body-xs font-spaces-semibold text-spaces-link'>
            {newRepliesLabel(card.newCount, isYourThread)}
          </Text>
          {card.fresh.map(item =>
            item.kind === 'fold' ? (
              <Pressable
                key='fold'
                accessibilityRole='button'
                onPress={openThread}
                style={{ marginLeft: INDENT }}
                className='min-h-7 justify-center self-start active:opacity-pressed'
              >
                <Text className='text-body-sm font-spaces-semibold text-spaces-link'>
                  {item.count === 1
                    ? 'Show 1 more new reply'
                    : `Show ${item.count} more new replies`}
                </Text>
              </Pressable>
            ) : (
              <ThreadMessageRow
                key={item.message.messageId}
                message={item.message}
                conversationId={conversationId}
                now={now}
                lines={REPLY_LINES}
              />
            ),
          )}
        </View>
      ) : null}

      <View style={{ marginLeft: INDENT }} className='mt-1 flex-row items-center'>
        <Pressable
          accessibilityRole='button'
          accessibilityLabel='Reply in thread'
          onPress={openThread}
          className='h-9 justify-center rounded-full bg-spaces-surface-secondary px-4 active:opacity-pressed'
        >
          <Text className='text-body-sm font-spaces-semibold text-spaces-foreground'>Reply</Text>
        </Pressable>
        <View className='flex-1' />
        <DropdownMenu>
          <DropdownMenu.Trigger accessibilityLabel='More for this thread' glass={false} width={40}>
            <Ellipsis size={ICON_SIZE.md} color={foreground} strokeWidth={2} />
          </DropdownMenu.Trigger>
          <DropdownMenu.Content align='end'>
            {card.newCount > 0 ? (
              <DropdownMenu.Item
                icon={CheckGlyph}
                onSelect={() => markRead(channelId, conversationId)}
              >
                Mark read
              </DropdownMenu.Item>
            ) : null}
            <DropdownMenu.Item icon={BellOffGlyph} onSelect={() => unfollow(row)}>
              Unfollow thread
            </DropdownMenu.Item>
          </DropdownMenu.Content>
        </DropdownMenu>
      </View>
    </View>
  );
});

/** A card's shape while its thread loads, so the list keeps its height. */
function ThreadCardSkeleton(): ReactElement {
  return (
    <View className='mx-4 mb-3 gap-3.5 rounded-2xl bg-spaces-background p-4 dark:bg-spaces-surface'>
      <View className='flex-row items-center gap-2.5'>
        <View className='size-8 rounded-[10px] bg-spaces-surface-secondary' />
        <View className='h-3.5 w-28 rounded bg-spaces-surface-secondary' />
      </View>
      <View className='flex-row gap-2.5'>
        <View className='size-9 rounded-full bg-spaces-surface-secondary' />
        <View className='flex-1 gap-2 pt-1'>
          <View className='h-3 w-32 rounded bg-spaces-surface-secondary' />
          <View className='h-3 w-full rounded bg-spaces-surface-secondary' />
          <View className='h-3 w-3/4 rounded bg-spaces-surface-secondary' />
        </View>
      </View>
    </View>
  );
}
