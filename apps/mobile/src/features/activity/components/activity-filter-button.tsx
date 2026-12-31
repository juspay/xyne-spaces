import { useValue } from '@legendapp/state/react';
import { SlidersHorizontal } from 'lucide-react-native';
import { type ReactElement } from 'react';
import { Pressable, Text, View } from 'react-native';
import { useCSSVariable } from 'uniwind';

import { ICON_SIZE, cssVar } from '@/src/design-system';
import { haptics } from '@/src/utils/haptics';

import { countActiveFilters } from '../model/preferences';
import { openActivityTray } from '../state/filter-tray-store';
import { activityPreferences$ } from '../state/preferences-store';

/** As tall as a chip, so the row keeps its height. */
const BUTTON_SIZE = 36;

/**
 * How many of the tray's controls are narrowing the feed; hidden at zero.
 * Unreads has its own button on the screen, so it is not counted here.
 */
function ActiveCount(): ReactElement | null {
  const count = useValue(() =>
    countActiveFilters({ ...activityPreferences$.get(), unreadOnly: false }),
  );
  if (count === 0) return null;

  return (
    <View className='absolute -right-1 -top-1 h-4 min-w-4 items-center justify-center rounded-full border-2 border-spaces-background bg-spaces-foreground px-0.5'>
      <Text className='text-body-2xs font-spaces-semibold text-spaces-background'>{count}</Text>
    </View>
  );
}

/** Opens the filter tray. Sits at the left end of the tabs row. */
export function ActivityFilterButton(): ReactElement {
  // The colour of the chips beside it that are not chosen.
  const muted = useCSSVariable(cssVar('muted')) as string;

  return (
    <Pressable
      accessibilityRole='button'
      accessibilityLabel='Filter activity'
      hitSlop={6}
      onPress={() => {
        void haptics.buttonTap();
        openActivityTray();
      }}
      className='items-center justify-center rounded-xl active:bg-spaces-surface'
      style={{ width: BUTTON_SIZE, height: BUTTON_SIZE }}
    >
      <SlidersHorizontal size={ICON_SIZE.md} color={muted} strokeWidth={2} />
      <ActiveCount />
    </Pressable>
  );
}
