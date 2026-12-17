import { useCallback, useRef, type ReactElement, type ReactNode } from 'react';
import { View, type AccessibilityActionEvent } from 'react-native';
import Animated, { ReduceMotion, useAnimatedStyle, withTiming } from 'react-native-reanimated';

import { DURATION } from '@/src/design-system';
import { ContextMenu, useContextMenuState } from '@/src/ui/context-menu';
import { haptics } from '@/src/utils/haptics';

import { TICKET_CARD_RADIUS, TICKET_STUB_RADIUS } from '../../constants/message-rows';
import { TARGET_HIGHLIGHT_FADE_MS } from '../../constants/reactions';
import { MessageCardFrame } from '../cards/message-card-frame';
import { CARD_LIFT_SCALE } from './constants';

/** Screen readers reach the hold menu through this, as they cannot hold. */
const MORE_ACTIONS = { name: 'longpress', label: 'More actions' };

const LIFT_MOTION = { duration: DURATION.normal, reduceMotion: ReduceMotion.System } as const;
const TARGET_FADE = {
  duration: TARGET_HIGHLIGHT_FADE_MS,
  reduceMotion: ReduceMotion.System,
} as const;

/** A button inside the card's pressable, offered to screen readers as one of its actions. */
export type CardAccessibilityAction = { name: string; label: string; run: () => void };

type HeldCardProps = {
  /** Above the panel: what kind of card, where and when. */
  header: ReactNode;
  /** The panel: the message. */
  children: ReactNode;
  /** What a hold offers: a `ContextMenu.Content`. */
  menu: ReactNode;
  onPress: () => void;
  accessibilityLabel: string;
  accessibilityHint: string;
  /** The card's own buttons, for screen readers, after "More actions". */
  accessibilityActions?: readonly CardAccessibilityAction[];
  /** The frame's fill; the surface by default. */
  frameClassName?: string | undefined;
  /** The message a notification opened on, lit with an accent ring. */
  isTarget?: boolean;
};

/**
 * One card in the new design's card lists (Bookmarks, Drafts & Sent): the
 * conversation's message card frame, which opens on a tap and lifts with its
 * hold menu on a hold.
 */
export function HeldCard(props: HeldCardProps): ReactElement {
  return (
    <ContextMenu.Root>
      <HeldCardBody {...props} />
    </ContextMenu.Root>
  );
}

function HeldCardBody({
  header,
  children,
  menu,
  onPress,
  accessibilityLabel,
  accessibilityHint,
  accessibilityActions = [],
  frameClassName,
  isTarget = false,
}: HeldCardProps): ReactElement {
  const { open: openMenu, isOpen } = useContextMenuState('HeldCard');
  const anchorRef = useRef<View>(null);

  /*
   * The frame's own pressable holds as well as taps, so it keeps its pressed
   * fade; `ContextMenu.Trigger` would wash a background the opaque frame hides.
   * Measured on the hold, as the trigger does. While its menu is open the
   * card lifts by scale alone: a shadow cannot fade in with it on Android.
   */
  const liftStyle = useAnimatedStyle(() => ({
    transform: [{ scale: withTiming(isOpen ? CARD_LIFT_SCALE : 1, LIFT_MOTION) }],
  }));
  const handleLongPress = useCallback((): void => {
    anchorRef.current?.measureInWindow((x, y, width, height) => {
      void haptics.buttonTap();
      openMenu({ x, y, width, height });
    });
  }, [openMenu]);
  const handleAccessibilityAction = (event: AccessibilityActionEvent): void => {
    const { actionName } = event.nativeEvent;
    const action = accessibilityActions.find(entry => entry.name === actionName);
    if (action) action.run();
    else handleLongPress();
  };

  return (
    <Animated.View ref={anchorRef} collapsable={false} style={liftStyle}>
      <MessageCardFrame
        radius={TICKET_CARD_RADIUS}
        innerRadius={TICKET_STUB_RADIUS}
        onPress={onPress}
        onLongPress={handleLongPress}
        accessibilityRole='button'
        accessibilityLabel={accessibilityLabel}
        accessibilityHint={accessibilityHint}
        accessibilityActions={[
          MORE_ACTIONS,
          ...accessibilityActions.map(({ name, label }) => ({ name, label })),
        ]}
        onAccessibilityAction={handleAccessibilityAction}
        frameClassName={frameClassName}
        header={header}
      >
        {children}
      </MessageCardFrame>
      <TargetRing isLit={isTarget} />
      {menu}
    </Animated.View>
  );
}

/**
 * The ring around the card a notification opened on. A ring rather than the
 * conversation's warning-soft fill, which an overdue card already wears; it
 * eases in and out on the conversation's target timing.
 */
function TargetRing({ isLit }: { isLit: boolean }): ReactElement {
  const style = useAnimatedStyle(() => ({ opacity: withTiming(isLit ? 1 : 0, TARGET_FADE) }));
  return (
    <Animated.View
      pointerEvents='none'
      className='absolute inset-0 border-2 border-spaces-accent'
      style={[{ borderRadius: TICKET_CARD_RADIUS }, style]}
    />
  );
}
