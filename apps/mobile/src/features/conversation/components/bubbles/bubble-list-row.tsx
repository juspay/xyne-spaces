import { memo, type ReactElement } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { X } from 'lucide-react-native';
import { useCSSVariable } from 'uniwind';

import {
  BUBBLE_LIST_ICON_SIZE,
  BUBBLE_LIST_REMOVE_SIZE,
  BUBBLE_LIST_ROW_GAP,
  BUBBLE_LIST_ROW_HEIGHT,
  BUBBLE_LIST_ROW_PADDING_LEFT,
  BUBBLE_LIST_ROW_PADDING_RIGHT,
  BUBBLE_LIST_TILE_SIZE,
  BUBBLE_SHADOW,
} from '../../constants/bubbles';
import { MIN_TOUCH_TARGET } from '../../constants/interaction';
import { bubbleLabel, type BubbleLook, type ParkedThread } from '../../model/bubbles';
import { colorOf } from '../../model/token-color';
import { IconButton } from '../icon-button';
import { BubbleFaces } from './bubble-faces';

const REMOVE_HIT_SLOP = (MIN_TOUCH_TARGET - BUBBLE_LIST_REMOVE_SIZE) / 2;
/** Between the thread's title and its channel. */
const TEXT_GAP = 1;

type BubbleListRowProps = {
  thread: ParkedThread;
  /** What it shows, read live. */
  look: BubbleLook;
  width: number;
  onOpen: (thread: ParkedThread) => void;
  onRemove: (threadId: string) => void;
};

/**
 * Figma "Bubble / List row": a parked thread as a pill, its faces left, the
 * message it hangs off and its channel right, and × to let it go.
 */
export const BubbleListRow = memo(function BubbleListRow({
  thread,
  look,
  width,
  onOpen,
  onRemove,
}: BubbleListRowProps): ReactElement {
  const foreground = colorOf(useCSSVariable('--color-spaces-foreground'));

  return (
    <View
      className='flex-row items-center bg-spaces-surface-raised'
      style={[styles.row, { width }]}
    >
      <Pressable
        accessibilityRole='button'
        accessibilityLabel={`Open thread ${bubbleLabel(look)}`}
        onPress={() => onOpen(thread)}
        className='min-w-0 flex-1 flex-row items-center active:opacity-60'
        style={styles.body}
      >
        <View style={styles.tile}>
          <BubbleFaces faceIds={look.faceIds} tile='row' />
        </View>
        <View className='min-w-0 flex-1' style={styles.text}>
          <Text
            className='text-[16px] font-medium leading-5 tracking-[-0.24px] text-spaces-foreground'
            numberOfLines={1}
          >
            {look.title}
          </Text>
          <Text className='text-[12px] leading-4 text-spaces-muted' numberOfLines={1}>
            {look.channelName}
          </Text>
        </View>
      </Pressable>
      <IconButton
        label={`Let go of thread ${look.title}`}
        size={BUBBLE_LIST_REMOVE_SIZE}
        hitSlop={REMOVE_HIT_SLOP}
        onPress={() => onRemove(thread.threadId)}
      >
        <X size={BUBBLE_LIST_ICON_SIZE} color={foreground} />
      </IconButton>
    </View>
  );
});

const styles = StyleSheet.create({
  row: {
    height: BUBBLE_LIST_ROW_HEIGHT,
    borderRadius: BUBBLE_LIST_ROW_HEIGHT / 2,
    paddingLeft: BUBBLE_LIST_ROW_PADDING_LEFT,
    paddingRight: BUBBLE_LIST_ROW_PADDING_RIGHT,
    columnGap: BUBBLE_LIST_ROW_GAP,
    boxShadow: BUBBLE_SHADOW,
  },
  body: { columnGap: BUBBLE_LIST_ROW_GAP, alignSelf: 'stretch' },
  tile: { width: BUBBLE_LIST_TILE_SIZE, height: BUBBLE_LIST_TILE_SIZE },
  text: { rowGap: TEXT_GAP },
});
