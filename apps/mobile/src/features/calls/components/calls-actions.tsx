import type { ReactElement } from 'react';
import { Pressable, Text, View } from 'react-native';
import { useCSSVariable } from 'uniwind';

import { ICON_SIZE, cssVar } from '@/src/design-system';
import { CalendarPlusGlyph, PhoneGlyph } from '@/src/ui/icons';
import { cn } from '@/src/utils/cn';
import { haptics } from '@/src/utils/haptics';

import { useCallsSurface } from '../hooks/use-calls-surface';

type CallsActionsProps = {
  onNewCall: () => void;
  onSchedule: () => void;
};

/**
 * The buttons above the list: New call in the accent, Schedule beside it in
 * the colour of a card. Join link takes its place after them once it exists.
 */
export function CallsActions({ onNewCall, onSchedule }: CallsActionsProps): ReactElement {
  const onAccent = useCSSVariable(cssVar('accent-foreground')) as string;
  const foreground = useCSSVariable(cssVar('foreground')) as string;
  const { card } = useCallsSurface();

  return (
    <View className='flex-row gap-2 px-4 pb-1 pt-5'>
      <Pressable
        accessibilityRole='button'
        onPress={() => {
          void haptics.buttonTap();
          onNewCall();
        }}
        className='h-[68px] flex-1 items-center justify-center gap-1.5 rounded-2xl bg-spaces-accent active:opacity-pressed'
      >
        <PhoneGlyph size={ICON_SIZE.md} color={onAccent} />
        <Text className='text-body-xs font-spaces-semibold text-spaces-accent-foreground'>
          New call
        </Text>
      </Pressable>
      <Pressable
        accessibilityRole='button'
        onPress={() => {
          void haptics.buttonTap();
          onSchedule();
        }}
        className={cn(
          'h-[68px] flex-1 items-center justify-center gap-1.5 rounded-2xl active:opacity-pressed',
          card,
        )}
      >
        <CalendarPlusGlyph size={ICON_SIZE.md} color={foreground} />
        <Text className='text-body-xs font-spaces-semibold text-spaces-foreground'>Schedule</Text>
      </Pressable>
    </View>
  );
}
