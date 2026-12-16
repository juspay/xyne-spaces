import { ArrowDownLeft, ArrowUpRight, FileText, Hash, Lock, Phone } from 'lucide-react-native';
import { memo, useMemo, type ReactElement } from 'react';
import { Pressable, Text, View } from 'react-native';
import { useCSSVariable } from 'uniwind';

import Avatar from '@/src/components/ui/avatar';
import { ICON_SIZE, cssVar } from '@/src/design-system';
import type { CallDisplayData } from '@/src/types/calls';
import { cn } from '@/src/utils/cn';
import { haptics } from '@/src/utils/haptics';

import { useCallsSurface } from '../hooks/use-calls-surface';
import { rowDetail } from '../model/calls-list';

const LEADING_SIZE = 44;

/** A channel's tile, or the faces of the people on the call. */
export function CallLeading({
  call,
  size = LEADING_SIZE,
}: {
  call: CallDisplayData;
  size?: number;
}): ReactElement {
  const foreground = useCSSVariable(cssVar('foreground')) as string;
  const userIds = useMemo(
    () => call.participantAvatars.slice(0, 2).map(p => p.id),
    [call.participantAvatars],
  );

  if (call.isChannelCall) {
    const Glyph = call.channelVisibility === 'PRIVATE' ? Lock : Hash;
    return (
      <View
        className='items-center justify-center rounded-xl bg-spaces-surface-secondary'
        style={{ width: size, height: size }}
      >
        <Glyph size={ICON_SIZE.md} color={foreground} strokeWidth={2} />
      </View>
    );
  }

  return <Avatar userIds={userIds} size={size} />;
}

type CallRowProps = {
  call: CallDisplayData;
  /** Opens or closes its day: a light theme rounds its card there. */
  first: boolean;
  last: boolean;
  onPress: (call: CallDisplayData) => void;
  onCallBack: (call: CallDisplayData) => void;
};

/**
 * An earlier call: who, when and how it went, with tags for notes and a
 * recording. A missed call carries a call-back button; any other call is
 * called back from its detail screen.
 */
export const CallRow = memo(function CallRow({
  call,
  first,
  last,
  onPress,
  onCallBack,
}: CallRowProps): ReactElement {
  const { isDark, card } = useCallsSurface();
  const muted = useCSSVariable(cssVar('muted')) as string;
  const danger = useCSSVariable(cssVar('danger')) as string;
  const foreground = useCSSVariable(cssVar('foreground')) as string;
  const accentSoftForeground = useCSSVariable(cssVar('accent-soft-foreground')) as string;

  const Direction = call.isOutgoing ? ArrowUpRight : ArrowDownLeft;
  const directionLabel = call.isMissed ? 'Missed' : call.isOutgoing ? 'Outgoing' : 'Incoming';
  const detail = rowDetail(call);

  return (
    <View
      className={cn(
        !isDark && 'mx-4 overflow-hidden',
        !isDark && card,
        !isDark && first && 'rounded-t-2xl',
        !isDark && last && 'rounded-b-2xl',
      )}
    >
      <Pressable
        accessibilityRole='button'
        accessibilityLabel={`${call.displayTitle}, ${directionLabel}, ${detail}`}
        accessibilityHint='Opens the call'
        onPress={() => {
          void haptics.buttonTap();
          onPress(call);
        }}
        className={cn(
          'min-h-[68px] flex-row items-center gap-3 py-2 pr-3 active:bg-spaces-fill',
          isDark ? 'pl-4' : 'pl-3',
        )}
      >
        <CallLeading call={call} />

        <View className='min-w-0 flex-1 gap-0.5'>
          <Text
            numberOfLines={1}
            className={cn(
              'text-h4 font-spaces-medium',
              call.isMissed ? 'text-spaces-danger' : 'text-spaces-foreground',
            )}
          >
            {call.displayTitle}
          </Text>
          <View className='flex-row items-center gap-1'>
            <Direction
              size={14}
              color={call.isMissed ? danger : muted}
              strokeWidth={2.2}
              accessibilityElementsHidden
            />
            <Text numberOfLines={1} className='shrink text-body-sm text-spaces-muted'>
              {detail}
            </Text>
          </View>
        </View>

        {call.hasSummary || call.hasRecording ? (
          <View className='flex-row items-center gap-1'>
            {call.hasSummary ? (
              <View
                accessibilityLabel='Has notes'
                className='h-[26px] flex-row items-center gap-1 rounded-full bg-spaces-surface-secondary px-2'
              >
                <FileText size={ICON_SIZE.xs} color={foreground} strokeWidth={2.2} />
                <Text className='text-body-xs font-spaces-medium text-spaces-foreground'>
                  Notes
                </Text>
              </View>
            ) : null}
            {call.hasRecording ? (
              <View
                accessibilityLabel='Recorded'
                className='size-[26px] items-center justify-center rounded-full bg-spaces-surface-secondary'
              >
                <View className='size-2 rounded-full bg-spaces-danger' />
              </View>
            ) : null}
          </View>
        ) : null}

        {call.isMissed ? (
          <Pressable
            accessibilityRole='button'
            accessibilityLabel={`Call back ${call.displayTitle}`}
            hitSlop={4}
            onPress={() => {
              void haptics.buttonTap();
              onCallBack(call);
            }}
            className='size-11 items-center justify-center rounded-full bg-spaces-accent-soft active:opacity-pressed'
          >
            <Phone size={18} color={accentSoftForeground} strokeWidth={2} />
          </Pressable>
        ) : null}
      </Pressable>
    </View>
  );
});
