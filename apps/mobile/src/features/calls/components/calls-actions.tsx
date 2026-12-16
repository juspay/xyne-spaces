import { Phone } from 'lucide-react-native';
import type { ReactElement } from 'react';
import { Pressable, Text, View } from 'react-native';
import { useCSSVariable } from 'uniwind';

import { ICON_SIZE, cssVar } from '@/src/design-system';
import { haptics } from '@/src/utils/haptics';

type CallsActionsProps = {
  onNewCall: () => void;
};

/**
 * The buttons above the list. New call for now; Schedule and Join link take
 * their places beside it once their screens exist.
 */
export function CallsActions({ onNewCall }: CallsActionsProps): ReactElement {
  const onAccent = useCSSVariable(cssVar('accent-foreground')) as string;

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
        <Phone size={ICON_SIZE.md} color={onAccent} strokeWidth={2} />
        <Text className='text-body-xs font-spaces-semibold text-spaces-accent-foreground'>
          New call
        </Text>
      </Pressable>
    </View>
  );
}
