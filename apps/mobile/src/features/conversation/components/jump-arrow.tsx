import type { ReactElement } from 'react';
import { StyleSheet } from 'react-native';
import Animated, { Easing, useAnimatedStyle } from 'react-native-reanimated';
import { ChevronDown } from 'lucide-react-native';
import { useCSSVariable } from 'uniwind';

import type { ChatComposerScrollToBottomButtonProps } from '@/src/features/chat/v2/components/chat/chat-composer-dock';

import {
  JUMP_ARROW_ENTER_MS,
  JUMP_ARROW_ENTER_SCALE,
  JUMP_ARROW_EXIT_MS,
  JUMP_ARROW_GAP,
  JUMP_ARROW_ICON_SIZE,
  JUMP_ARROW_SHADOW,
  JUMP_ARROW_SIZE,
} from '../constants/room';
import { fadeScaleTransition } from '../model/fade-scale-transition';
import { colorOf } from '../model/token-color';
import { IconButton } from './icon-button';

const { entering, exiting } = fadeScaleTransition({
  enterMs: JUMP_ARROW_ENTER_MS,
  exitMs: JUMP_ARROW_EXIT_MS,
  scale: JUMP_ARROW_ENTER_SCALE,
  enterEasing: Easing.out(Easing.cubic),
  exitEasing: Easing.in(Easing.cubic),
});

/**
 * Figma "Room / Jump arrow": shown while the room is scrolled up from the
 * newest message, centred and riding 12 above the typing bar whatever it holds. It stands
 * in for the classic scroll-to-bottom button, so visibility stays the
 * controller's.
 */
export function ConversationJumpArrow({
  composerHeight,
  enabled,
  onPress,
  visible,
}: ChatComposerScrollToBottomButtonProps): ReactElement {
  const foreground = colorOf(useCSSVariable('--color-spaces-foreground'));
  // Lifted from the bottom by a transform, so following the bar frame by frame
  // takes no layout pass. It lifts a holder, as the arrow's own transform is its enter and exit scale.
  const liftStyle = useAnimatedStyle(
    () => ({ transform: [{ translateY: -(composerHeight.get() + JUMP_ARROW_GAP) }] }),
    [composerHeight],
  );

  return (
    <Animated.View pointerEvents='box-none' style={[styles.anchor, liftStyle]}>
      {enabled && visible ? (
        <Animated.View
          entering={entering}
          exiting={exiting}
          pointerEvents='box-none'
          style={styles.arrow}
        >
          <IconButton
            label='Scroll to bottom'
            size={JUMP_ARROW_SIZE}
            onPress={onPress}
            className='bg-spaces-surface-raised'
          >
            <ChevronDown size={JUMP_ARROW_ICON_SIZE} color={foreground} />
          </IconButton>
        </Animated.View>
      ) : null}
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  anchor: {
    position: 'absolute',
    bottom: 0,
    left: '50%',
    marginLeft: -JUMP_ARROW_SIZE / 2,
    width: JUMP_ARROW_SIZE,
    height: JUMP_ARROW_SIZE,
  },
  arrow: {
    width: JUMP_ARROW_SIZE,
    height: JUMP_ARROW_SIZE,
    borderRadius: JUMP_ARROW_SIZE / 2,
    boxShadow: JUMP_ARROW_SHADOW,
  },
});
