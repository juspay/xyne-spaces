import { memo, useCallback, type ReactElement } from 'react';
import {
  GestureDetector,
  type GestureType,
  type LegacyComposedGesture,
} from 'react-native-gesture-handler';
import Animated, { type AnimatedStyle } from 'react-native-reanimated';
import { ChevronLeft, ChevronRight } from 'lucide-react-native';
import {
  StyleSheet,
  View,
  type AccessibilityActionEvent,
  type AccessibilityActionInfo,
  type ViewStyle,
} from 'react-native';
import { useCSSVariable } from 'uniwind';

import {
  BUBBLE_TAB_GLASS_OPACITY,
  BUBBLE_TAB_HEIGHT,
  BUBBLE_TAB_ICON_SIZE,
  BUBBLE_TAB_RADIUS,
  BUBBLE_TAB_WIDTH,
} from '../../constants/bubbles';
import { MIN_TOUCH_TARGET } from '../../constants/interaction';
import type { BubbleSide } from '../../model/bubbles';
import { colorOf } from '../../model/token-color';
import { BubbleGlass } from './bubble-glass';

const TAB_ACTIONS: AccessibilityActionInfo[] = [{ name: 'activate' }];

type BubbleEdgeTabProps = {
  side: BubbleSide;
  /** Its place on the edge, driven by the stack. */
  style: AnimatedStyle<ViewStyle>;
  gesture: LegacyComposedGesture | GestureType;
  onActivate: (side: BubbleSide) => void;
};

/**
 * Figma "Bubble / Edge tab": what is left of the bubble pushed off a side
 * edge, a glass tab with a chevron pointing back in. Tapping it or pulling it
 * off the edge brings the bubble back; dragging it along the edge moves it.
 */
export const BubbleEdgeTab = memo(function BubbleEdgeTab({
  side,
  style,
  gesture,
  onActivate,
}: BubbleEdgeTabProps): ReactElement {
  const iconColor = colorOf(useCSSVariable('--color-spaces-background'));
  const Chevron = side === 'right' ? ChevronLeft : ChevronRight;
  const handleAction = useCallback(
    (event: AccessibilityActionEvent): void => {
      if (event.nativeEvent.actionName === 'activate') onActivate(side);
    },
    [onActivate, side],
  );

  return (
    <GestureDetector gesture={gesture}>
      <Animated.View
        accessible
        accessibilityRole='button'
        accessibilityLabel='Show parked threads'
        accessibilityActions={TAB_ACTIONS}
        onAccessibilityAction={handleAction}
        // The touch area reaches inward past the 22 glass to a full 44: a
        // gesture's hit slop cannot grow past its view on iOS, so the view is wider.
        className={side === 'right' ? 'absolute items-end' : 'absolute items-start'}
        style={[side === 'right' ? styles.rightTab : styles.leftTab, style]}
      >
        <View
          className='h-full items-center justify-center overflow-hidden'
          style={side === 'right' ? styles.rightGlass : styles.leftGlass}
        >
          <BubbleGlass
            tintClassName='bg-spaces-foreground'
            tintOpacity={BUBBLE_TAB_GLASS_OPACITY}
          />
          <Chevron size={BUBBLE_TAB_ICON_SIZE} color={iconColor} />
        </View>
      </Animated.View>
    </GestureDetector>
  );
});

const TAB = { top: 0, width: MIN_TOUCH_TARGET, height: BUBBLE_TAB_HEIGHT } as const;

const styles = StyleSheet.create({
  rightTab: { ...TAB, right: 0 },
  leftTab: { ...TAB, left: 0 },
  // The glass rounds only its inner side, the one facing into the screen.
  rightGlass: {
    width: BUBBLE_TAB_WIDTH,
    borderTopLeftRadius: BUBBLE_TAB_RADIUS,
    borderBottomLeftRadius: BUBBLE_TAB_RADIUS,
  },
  leftGlass: {
    width: BUBBLE_TAB_WIDTH,
    borderTopRightRadius: BUBBLE_TAB_RADIUS,
    borderBottomRightRadius: BUBBLE_TAB_RADIUS,
  },
});
