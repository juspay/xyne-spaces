import { Plus } from 'lucide-react-native';
import { memo, useCallback, type ReactElement } from 'react';
import { Pressable, Text, View } from 'react-native';

import { ReactionEmojiDisplay } from '@/src/components/chat/message/reactions/reaction-emoji-display';
import { parseCustomEmoji } from '@/src/utils/customEmoji';

import {
  ADD_REACTION_CHIP_WIDTH,
  ADD_REACTION_ICON_SIZE,
  REACTION_CHIP_GAP,
  REACTION_CHIP_HEIGHT,
  REACTION_CHIP_INNER_GAP,
  REACTION_CHIP_PADDING_X,
  REACTION_CHIP_RADIUS,
  REACTION_EMOJI_LINE_HEIGHT,
  REACTION_EMOJI_SIZE,
} from '../constants/reactions';
import { FIXED_ROW_MAX_FONT_SCALE, MIN_TOUCH_TARGET } from '../constants/interaction';

const CHIP_STYLE = {
  height: REACTION_CHIP_HEIGHT,
  borderRadius: REACTION_CHIP_RADIUS,
  paddingHorizontal: REACTION_CHIP_PADDING_X,
  columnGap: REACTION_CHIP_INNER_GAP,
} as const;
const ADD_CHIP_STYLE = {
  width: ADD_REACTION_CHIP_WIDTH,
  height: REACTION_CHIP_HEIGHT,
  borderRadius: REACTION_CHIP_RADIUS,
} as const;
const EMOJI_BOX_STYLE = { height: REACTION_EMOJI_LINE_HEIGHT } as const;
/** Up and down to 44; sideways only to half the gap, so neighbours' touch areas meet. */
const CHIP_SLOP_Y = (MIN_TOUCH_TARGET - REACTION_CHIP_HEIGHT) / 2;
const CHIP_HIT_SLOP = {
  top: CHIP_SLOP_Y,
  bottom: CHIP_SLOP_Y,
  left: REACTION_CHIP_GAP / 2,
  right: REACTION_CHIP_GAP / 2,
} as const;
/** The add pill ends the row, so its right side takes the rest of the 44. */
const ADD_CHIP_HIT_SLOP = {
  ...CHIP_HIT_SLOP,
  right: MIN_TOUCH_TARGET - ADD_REACTION_CHIP_WIDTH - REACTION_CHIP_GAP / 2,
} as const;

/** How a reaction's emoji is spoken: a custom emoji by its name, others as they are. */
export function emojiSpokenName(emojiName: string): string {
  return parseCustomEmoji(emojiName)?.name ?? emojiName;
}

type ReactionChipProps = {
  /** Handed back to `onPress`, so a list of chips can share one handler. */
  id: string;
  /** The count. */
  label: string;
  emojiName: string;
  hydrateCustomEmoji?: boolean | undefined;
  accessibilityLabel: string;
  accessibilityHint?: string | undefined;
  /** Whether the reaction is yours, for screen readers. */
  selected?: boolean | undefined;
  onPress: (id: string) => void;
  onLongPress?: ((id: string) => void) | undefined;
};

/** Figma "Room / Reaction": one reaction pill under a message, the emoji and its count. */
export const ReactionChip = memo(function ReactionChip({
  id,
  label,
  emojiName,
  hydrateCustomEmoji = true,
  accessibilityLabel,
  accessibilityHint,
  selected,
  onPress,
  onLongPress,
}: ReactionChipProps): ReactElement {
  const handlePress = useCallback((): void => onPress(id), [id, onPress]);
  const handleLongPress = useCallback((): void => onLongPress?.(id), [id, onLongPress]);

  return (
    <Pressable
      accessibilityRole='button'
      accessibilityLabel={accessibilityLabel}
      {...(accessibilityHint ? { accessibilityHint } : {})}
      {...(selected !== undefined ? { accessibilityState: { selected } } : {})}
      hitSlop={CHIP_HIT_SLOP}
      onPress={handlePress}
      {...(onLongPress ? { onLongPress: handleLongPress } : {})}
      className='flex-row items-center bg-spaces-surface'
      style={CHIP_STYLE}
    >
      <View className='justify-center' style={EMOJI_BOX_STYLE}>
        <ReactionEmojiDisplay
          emojiName={emojiName}
          size={REACTION_EMOJI_SIZE}
          hydrateCustomEmoji={hydrateCustomEmoji}
        />
      </View>
      {/* The chip's height is counted on by the row estimates, so the count grows only so far. */}
      <Text
        className='text-[12px] font-medium leading-4 text-spaces-muted'
        maxFontSizeMultiplier={FIXED_ROW_MAX_FONT_SCALE}
      >
        {label}
      </Text>
    </Pressable>
  );
});

type AddReactionChipProps = {
  iconColor: string;
  onPress: () => void;
};

/** The pill ending a row of reactions: a plus that opens the emoji picker. */
export const AddReactionChip = memo(function AddReactionChip({
  iconColor,
  onPress,
}: AddReactionChipProps): ReactElement {
  return (
    <Pressable
      accessibilityRole='button'
      accessibilityLabel='Add reaction'
      hitSlop={ADD_CHIP_HIT_SLOP}
      onPress={onPress}
      className='items-center justify-center bg-spaces-surface'
      style={ADD_CHIP_STYLE}
    >
      <Plus size={ADD_REACTION_ICON_SIZE} color={iconColor} />
    </Pressable>
  );
});
