import { useMemo, type ReactElement, type ReactNode, type Ref } from 'react';
import { Pressable, type Insets, type ViewInstance } from 'react-native';

import { haptics } from '@/src/utils/haptics';
import { cn } from '@/src/utils/cn';

import { MIN_TOUCH_TARGET } from '../constants/interaction';

type IconButtonProps = {
  label: string;
  size: number;
  onPress: () => void;
  /** The icon, drawn by the caller: a bare 20, or a 16 on a plate (`className='bg-spaces-surface'`). */
  children: ReactNode;
  className?: string;
  disabled?: boolean;
  /** For a button that opens a panel: whether that panel is showing. */
  expanded?: boolean;
  /** For a toggle: whether it is on. */
  selected?: boolean;
  /** By default, whatever takes the touch area to 44. */
  hitSlop?: number | Insets;
  /** For a second way to do what a labelled neighbour already does: not a screen-reader stop. */
  hiddenFromAccessibility?: boolean;
  ref?: Ref<ViewInstance>;
};

/** Figma "Button / Icon": a round, square-hit-area button with a tap haptic. */
export function IconButton({
  label,
  size,
  onPress,
  children,
  className,
  disabled = false,
  expanded,
  selected,
  hitSlop,
  hiddenFromAccessibility = false,
  ref,
}: IconButtonProps): ReactElement {
  const style = useMemo(() => ({ width: size, height: size }), [size]);
  const state = useMemo(
    () =>
      expanded === undefined && selected === undefined
        ? undefined
        : {
            ...(expanded === undefined ? {} : { expanded }),
            ...(selected === undefined ? {} : { selected }),
          },
    [expanded, selected],
  );

  return (
    <Pressable
      ref={ref}
      accessibilityRole='button'
      accessibilityLabel={label}
      {...(state === undefined ? {} : { accessibilityState: state })}
      {...(hiddenFromAccessibility
        ? { accessibilityElementsHidden: true, importantForAccessibility: 'no-hide-descendants' }
        : {})}
      hitSlop={hitSlop ?? Math.max(0, (MIN_TOUCH_TARGET - size) / 2)}
      disabled={disabled}
      onPressIn={() => void haptics.buttonTap()}
      onPress={onPress}
      className={cn(
        'items-center justify-center rounded-full active:opacity-pressed',
        disabled && 'opacity-disabled',
        className,
      )}
      style={style}
    >
      {children}
    </Pressable>
  );
}
