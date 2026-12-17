import { useValue } from '@legendapp/state/react';
import { useRouter } from 'expo-router';
import { Search } from 'lucide-react-native';
import { useDeferredValue, useMemo, useState, type ReactElement } from 'react';
import { Pressable, Text, TextInput, View } from 'react-native';
import { ChannelScopeType, ChannelVisibility, isDeskChannelType } from '@xyne/shared';
import { useCSSVariable } from 'uniwind';

import { ICON_SIZE, TEXT_STYLE, cssVar } from '@/src/design-system';
import { searchChannels, useAllVisibleChannels } from '@/src/hooks/useChannels';
import { Radio } from '@/src/ui/radio';
import { cn } from '@/src/utils/cn';
import { haptics } from '@/src/utils/haptics';

import { scheduleDraft } from '../state/schedule-draft';
import { ChannelTile, type CallableChannel } from './channel-row';
import { Card, Footnote, SchedulePage } from './schedule-parts';

const CHANNEL_LIMIT = 60;
const TILE = 36;

/**
 * Where a scheduled call's summary and action items are posted. Offers the
 * web app's list: workspace channels, without DMs or Desk channels. A tap
 * picks one and goes back to the form.
 */
export function ScheduleUpdatesChannelScreen(): ReactElement {
  const router = useRouter();
  const muted = useCSSVariable(cssVar('muted')) as string;
  const foreground = useCSSVariable(cssVar('foreground')) as string;
  const accent = useCSSVariable(cssVar('accent')) as string;
  const picked = useValue(scheduleDraft.updatesChannel$);
  const [query, setQuery] = useState('');
  const deferredQuery = useDeferredValue(query);

  const allChannels = useAllVisibleChannels();
  const postable = useMemo(
    () =>
      allChannels.filter(
        c => c.scopeType === ChannelScopeType.DEFAULT && !isDeskChannelType(c.type),
      ),
    [allChannels],
  );
  const channels = useMemo((): CallableChannel[] => {
    const trimmed = deferredQuery.trim();
    const found = trimmed
      ? searchChannels(postable, trimmed, CHANNEL_LIMIT)
      : [...postable].sort((a, b) => a.name.localeCompare(b.name)).slice(0, CHANNEL_LIMIT);
    return found.map(c => ({
      id: c.id,
      name: c.name,
      scopeType: c.scopeType,
      private: c.visibility === ChannelVisibility.PRIVATE,
    }));
  }, [deferredQuery, postable]);

  return (
    <SchedulePage title='Call updates'>
      <View className='mx-4 mb-3 h-11 flex-row items-center gap-2 rounded-full bg-spaces-fill px-4'>
        <Search size={ICON_SIZE.md} color={muted} strokeWidth={2} />
        <TextInput
          accessibilityLabel='Search channels'
          value={query}
          onChangeText={setQuery}
          placeholder='Search channels'
          placeholderTextColor={muted}
          selectionColor={accent}
          cursorColor={accent}
          autoCapitalize='none'
          autoCorrect={false}
          returnKeyType='search'
          style={{ ...TEXT_STYLE.body, flex: 1, color: foreground, paddingVertical: 0 }}
        />
      </View>

      <Card>
        {channels.map((channel, index) => {
          const checked = picked?.id === channel.id;
          return (
            <Pressable
              key={channel.id}
              accessibilityRole='radio'
              accessibilityState={{ checked }}
              accessibilityLabel={`#${channel.name}`}
              onPress={() => {
                void haptics.selection();
                scheduleDraft.updatesChannel$.set(channel);
                router.back();
              }}
              className={cn(
                'min-h-[56px] flex-row items-center gap-3 px-4 active:bg-spaces-fill',
                index > 0 ? 'border-t border-spaces-separator' : null,
              )}
            >
              <ChannelTile channel={channel} size={TILE} />
              <Text
                numberOfLines={1}
                className='flex-1 text-body font-spaces-medium text-spaces-foreground'
              >
                #{channel.name}
              </Text>
              <Radio checked={checked} />
            </Pressable>
          );
        })}
        {channels.length === 0 ? (
          <Text className='px-4 py-4 text-body font-spaces-normal text-spaces-muted'>
            No channels match “{query.trim()}”
          </Text>
        ) : null}
      </Card>
      <Footnote>After the call, its summary and action items are posted to this channel.</Footnote>
    </SchedulePage>
  );
}
