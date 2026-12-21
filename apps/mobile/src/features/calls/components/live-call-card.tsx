import { memo, useMemo, type ReactElement } from 'react';
import { Pressable, Text, View } from 'react-native';

import Avatar from '@/src/components/ui/avatar';
import { useCurrentCallExternalId } from '@/src/hooks/useRoomMachine';
import type { CallDisplayData } from '@/src/types/calls';
import { haptics } from '@/src/utils/haptics';

import { elapsedLabel } from '../model/calls-list';

type LiveCallCardProps = {
  call: CallDisplayData;
  now: number;
  onPress: (call: CallDisplayData) => void;
  onJoin: (call: CallDisplayData) => void;
};

/** Who is on the call, by first name: "Kofi, Diego +3". */
function peopleLabel(call: CallDisplayData): string {
  const names = call.participantAvatars.map(p => p.name.split(' ')[0] ?? p.name);
  if (names.length === 0) return '';
  const shown = names.slice(0, 2).join(', ');
  const rest = call.participantCount - Math.min(names.length, 2);
  return rest > 0 ? `${shown} +${rest}` : shown;
}

/**
 * A call going on now, or a scheduled one that has started: join it from here,
 * or go back to it when this phone is already on it.
 */
export const LiveCallCard = memo(function LiveCallCard({
  call,
  now,
  onPress,
  onJoin,
}: LiveCallCardProps): ReactElement {
  const userIds = useMemo(
    () => call.participantAvatars.slice(0, 3).map(p => p.id),
    [call.participantAvatars],
  );
  const isOnThisCall = useCurrentCallExternalId() === call.externalId;
  const action = isOnThisCall ? 'Return' : 'Join';
  const people = peopleLabel(call);
  const elapsed = call.isActive ? elapsedLabel(call.startedAt, now) : 'Starting now';
  const detail = people ? `${people} · ${elapsed}` : elapsed;

  return (
    <Pressable
      accessibilityRole='button'
      accessibilityLabel={`${call.displayTitle}, live, ${detail}`}
      accessibilityHint='Shows the call'
      onPress={() => {
        void haptics.buttonTap();
        onPress(call);
      }}
      className='mx-4 mb-2 flex-row items-center gap-3 rounded-2xl bg-spaces-success-soft py-3.5 pl-4 pr-3.5 active:opacity-pressed'
    >
      <View className='min-w-0 flex-1 gap-2'>
        <View className='flex-row items-center gap-2'>
          <View className='size-2 rounded-full bg-spaces-success' />
          <Text
            numberOfLines={1}
            className='shrink text-h4 font-spaces-semibold text-spaces-foreground'
          >
            {call.displayTitle}
          </Text>
        </View>
        <View className='flex-row items-center gap-2'>
          {userIds.length > 0 ? <Avatar userIds={userIds} size={24} /> : null}
          <Text
            numberOfLines={1}
            className='shrink text-body-sm text-spaces-success-soft-foreground'
          >
            {detail}
          </Text>
        </View>
      </View>
      <Pressable
        accessibilityRole='button'
        accessibilityLabel={isOnThisCall ? 'Return to the call' : `Join ${call.displayTitle}`}
        onPress={() => {
          void haptics.buttonTap();
          onJoin(call);
        }}
        className='h-10 items-center justify-center rounded-full bg-spaces-success px-[18px] active:opacity-pressed'
      >
        <Text className='text-body-sm font-spaces-semibold text-spaces-accent-foreground'>
          {action}
        </Text>
      </Pressable>
    </Pressable>
  );
});
