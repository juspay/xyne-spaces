import { X } from 'lucide-react-native';
import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentRef,
  type ReactElement,
  type Ref,
} from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useCSSVariable } from 'uniwind';

import type { RawReaction } from '@/src/components/chat/message/reactions/reaction-pill.utils';
import { ReactionEmojiDisplay } from '@/src/components/chat/message/reactions/reaction-emoji-display';
import { useLatestRef } from '@/src/components/input-composer/utils/use-latest-ref';
import {
  useReactionsSheetModel,
  type ReactionRow,
} from '@/src/features/chat/v2/components/conversation-composer/conversation-composer-reactions';

import {
  REACTIONS_AVATAR_SIZE,
  REACTIONS_CARD_BOTTOM_GAP,
  REACTIONS_CARD_GAP,
  REACTIONS_CARD_PADDING_BOTTOM,
  REACTIONS_CARD_PADDING_TOP,
  REACTIONS_CARD_PADDING_X,
  REACTIONS_CARD_RADIUS,
  REACTIONS_CARD_SIDE_INSET,
  REACTIONS_CARD_TOP_GAP,
  REACTIONS_CLOSE_ICON_SIZE,
  REACTIONS_CLOSE_SIZE,
  REACTIONS_EMOJI_LINE_HEIGHT,
  REACTIONS_EMOJI_SIZE,
  REACTIONS_ROW_GAP,
  REACTIONS_ROW_HEIGHT,
  REACTIONS_ROW_PADDING_X,
  REACTIONS_TAB_EMOJI_LINE_HEIGHT,
  REACTIONS_TAB_EMOJI_SIZE,
  REACTIONS_TAB_HEIGHT,
  REACTIONS_TAB_INNER_GAP,
  REACTIONS_TAB_PADDING_X,
  REACTIONS_TAB_RADIUS,
  REACTIONS_TABS_GAP,
  REACTIONS_TABS_PADDING_X,
} from '../constants/reactions';
import { colorOf } from '../model/token-color';
import { IconButton } from './icon-button';
import { PersonFace } from './person-face';
import { emojiSpokenName } from './reaction-chip';
import { TrayCard, useTrayCardMotion, type TrayCardLook } from './tray-card';

const ALL_TAB = 'all';
/** Figma 15: the card's own insets and padding; it slides and drags like the "+" tray. */
const REACTIONS_LOOK: TrayCardLook = {
  sideInset: REACTIONS_CARD_SIDE_INSET,
  topGap: REACTIONS_CARD_TOP_GAP,
  bottomGap: REACTIONS_CARD_BOTTOM_GAP,
  radius: REACTIONS_CARD_RADIUS,
  inner: {
    paddingTop: REACTIONS_CARD_PADDING_TOP,
    paddingHorizontal: REACTIONS_CARD_PADDING_X,
    paddingBottom: REACTIONS_CARD_PADDING_BOTTOM,
    rowGap: REACTIONS_CARD_GAP,
  },
};
/** Figma Type/Subtitle, 14/18 medium; the count recolours it. */
const TAB_TEXT_CLASS =
  'text-[14px] font-medium leading-[18px] tracking-[-0.14px] text-spaces-foreground';

type ReactionsSheetProps = {
  reactions: readonly RawReaction[];
  currentUserId: string | undefined;
  /**
   * Takes back your reaction with this emoji; it runs once the card has gone.
   * Omitted where you cannot react: your row is then inert.
   */
  onRemove?: ((emojiName: string) => void) | undefined;
  hydrateCustomEmoji: boolean;
  isOpen: boolean;
  onOpenChange: (open: boolean) => void;
  /** The card has left the screen. */
  onDismiss: () => void;
};

/**
 * Who reacted (Figma 15 "Who reacted"): a floating card over a 20% scrim, the
 * reactions as tabs beside a close plate, then one row per person. Your own
 * row reads "Tap to remove" and takes your reaction back. It slides up like
 * the "+" tray; the scrim, the plate, back, Escape or a drag down close it.
 */
export function ReactionsSheet({
  reactions,
  currentUserId,
  onRemove,
  hydrateCustomEmoji,
  isOpen,
  onOpenChange,
  onDismiss,
}: ReactionsSheetProps): ReactElement {
  const foreground = colorOf(useCSSVariable('--color-spaces-foreground'));
  const { groups, total, rows } = useReactionsSheetModel({
    raw: reactions,
    messageId: reactions[0]?.messageId,
    currentUserId,
  });
  const [tab, setTab] = useState(ALL_TAB);
  // A tab whose last reaction went away falls back to everyone.
  const activeTab =
    tab === ALL_TAB || groups.some(group => group.emojiName === tab) ? tab : ALL_TAB;
  const visibleRows = useMemo(
    () => (activeTab === ALL_TAB ? rows : rows.filter(row => row.emojiName === activeTab)),
    [activeTab, rows],
  );

  const motion = useTrayCardMotion();
  const { hide } = motion;
  const close = useCallback((): void => onOpenChange(false), [onOpenChange]);

  // The removal waits for the card to leave: removing the last reaction drops
  // the chips, and the card with them, which would cut its slide down short.
  const pendingRemoval = useRef<string | null>(null);
  const removeRef = useLatestRef(onRemove);
  const flushRemoval = useCallback((): void => {
    const emojiName = pendingRemoval.current;
    pendingRemoval.current = null;
    if (emojiName !== null) removeRef.current?.(emojiName);
  }, [removeRef]);
  // Unmounted some other way mid-close (the room left): the removal still happens.
  useEffect(() => flushRemoval, [flushRemoval]);

  const onDismissRef = useLatestRef(onDismiss);
  useEffect(() => {
    if (isOpen) return;
    void hide().then(() => {
      flushRemoval();
      onDismissRef.current();
    });
  }, [flushRemoval, hide, isOpen, onDismissRef]);

  const handleRemove = useCallback(
    (emojiName: string): void => {
      pendingRemoval.current = emojiName;
      close();
    },
    [close],
  );

  const firstTabRef = useRef<ComponentRef<typeof Pressable>>(null);

  return (
    <TrayCard
      motion={motion}
      look={REACTIONS_LOOK}
      focusRef={firstTabRef}
      onDismiss={close}
      header={
        <View className='flex-row items-center' style={styles.tabsRow}>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.tabs}>
            <View className='flex-row' style={styles.tabList} accessibilityRole='tablist'>
              <ReactionTab
                id={ALL_TAB}
                count={total}
                selected={activeTab === ALL_TAB}
                accessibilityLabel={`All reactions, ${total}`}
                onPress={setTab}
                tabRef={firstTabRef}
              />
              {groups.map(group => (
                <ReactionTab
                  key={group.emojiName}
                  id={group.emojiName}
                  count={group.count}
                  emojiName={group.emojiName}
                  hydrateCustomEmoji={hydrateCustomEmoji}
                  selected={activeTab === group.emojiName}
                  accessibilityLabel={`${emojiSpokenName(group.emojiName)}, ${group.count}`}
                  onPress={setTab}
                />
              ))}
            </View>
          </ScrollView>
          <IconButton
            label='Close'
            size={REACTIONS_CLOSE_SIZE}
            onPress={close}
            className='bg-spaces-surface'
          >
            <X size={REACTIONS_CLOSE_ICON_SIZE} color={foreground} />
          </IconButton>
        </View>
      }
    >
      {visibleRows.map(row => (
        <ReactorRow
          key={row.reactionId}
          row={row}
          isRemovable={onRemove !== undefined && !!currentUserId && row.userId === currentUserId}
          hydrateCustomEmoji={hydrateCustomEmoji}
          onRemove={handleRemove}
        />
      ))}
    </TrayCard>
  );
}

type ReactionTabProps = {
  /** Handed back to `onPress`, so the tabs share one handler. */
  id: string;
  count: number;
  /** Omitted on the "All" tab, which says so instead. */
  emojiName?: string | undefined;
  hydrateCustomEmoji?: boolean | undefined;
  selected: boolean;
  accessibilityLabel: string;
  onPress: (id: string) => void;
  tabRef?: Ref<ComponentRef<typeof Pressable>> | undefined;
};

/** Figma "Chip · All 4" / "Chip · 👍 4": on the selected fill when chosen, bare otherwise. */
const ReactionTab = memo(function ReactionTab({
  id,
  count,
  emojiName,
  hydrateCustomEmoji = true,
  selected,
  accessibilityLabel,
  onPress,
  tabRef,
}: ReactionTabProps): ReactElement {
  const handlePress = useCallback((): void => onPress(id), [id, onPress]);

  return (
    <Pressable
      ref={tabRef}
      accessibilityRole='tab'
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ selected }}
      onPress={handlePress}
      className={`flex-row items-center ${selected ? 'bg-spaces-surface' : ''}`}
      style={styles.tab}
    >
      {emojiName ? (
        <View className='justify-center' style={styles.tabEmoji}>
          <ReactionEmojiDisplay
            emojiName={emojiName}
            size={REACTIONS_TAB_EMOJI_SIZE}
            hydrateCustomEmoji={hydrateCustomEmoji}
          />
        </View>
      ) : (
        <Text className={TAB_TEXT_CLASS}>All</Text>
      )}
      <Text className={`${TAB_TEXT_CLASS} text-spaces-subtle`}>{count}</Text>
    </Pressable>
  );
});

type ReactorRowProps = {
  row: ReactionRow;
  /** Your own reaction, where you may take it back. */
  isRemovable: boolean;
  hydrateCustomEmoji: boolean;
  onRemove: (emojiName: string) => void;
};

/** Figma "Row · You" / "Row · Priya Raghavan": a 40 face, the name, the emoji. */
const ReactorRow = memo(function ReactorRow({
  row,
  isRemovable,
  hydrateCustomEmoji,
  onRemove,
}: ReactorRowProps): ReactElement {
  const handlePress = useCallback((): void => onRemove(row.emojiName), [onRemove, row.emojiName]);

  return (
    <Pressable
      disabled={!isRemovable}
      onPress={isRemovable ? handlePress : undefined}
      accessibilityRole={isRemovable ? 'button' : undefined}
      accessibilityHint={isRemovable ? 'Removes your reaction' : undefined}
      className='flex-row items-center active:opacity-60'
      style={styles.row}
    >
      <PersonFace userId={row.userId} size={REACTIONS_AVATAR_SIZE} />
      <View className='min-w-0 flex-1' style={styles.names}>
        <Text
          className='text-[16px] leading-[22px] tracking-[-0.176px] text-spaces-foreground'
          numberOfLines={1}
        >
          {row.name}
        </Text>
        {isRemovable ? (
          <Text className='text-[12px] leading-4 text-spaces-subtle' numberOfLines={1}>
            Tap to remove
          </Text>
        ) : null}
      </View>
      <View className='justify-center' style={styles.rowEmoji}>
        <ReactionEmojiDisplay
          emojiName={row.emojiName}
          size={REACTIONS_EMOJI_SIZE}
          hydrateCustomEmoji={hydrateCustomEmoji}
        />
      </View>
    </Pressable>
  );
});

const styles = StyleSheet.create({
  tabsRow: { paddingHorizontal: REACTIONS_TABS_PADDING_X, columnGap: REACTIONS_TABS_GAP },
  tabs: { flex: 1 },
  tabList: { columnGap: REACTIONS_TABS_GAP },
  // Minimums, so larger system text grows the tabs and rows rather than spilling out.
  tab: {
    minHeight: REACTIONS_TAB_HEIGHT,
    borderRadius: REACTIONS_TAB_RADIUS,
    paddingHorizontal: REACTIONS_TAB_PADDING_X,
    columnGap: REACTIONS_TAB_INNER_GAP,
  },
  tabEmoji: { height: REACTIONS_TAB_EMOJI_LINE_HEIGHT },
  row: {
    minHeight: REACTIONS_ROW_HEIGHT,
    paddingHorizontal: REACTIONS_ROW_PADDING_X,
    columnGap: REACTIONS_ROW_GAP,
  },
  // Figma's 1 between the name and "Tap to remove".
  names: { rowGap: 1 },
  rowEmoji: { height: REACTIONS_EMOJI_LINE_HEIGHT },
});
