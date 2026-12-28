import { type ReactElement } from 'react';
import { View } from 'react-native';
import { useSharedValue } from 'react-native-reanimated';

import { ActivityFilterTray } from './activity-filter-tray';
import { ActivityList } from './activity-list';
import { ActivityUnreadsButton } from './activity-unreads-button';
import { ScreenHeader } from '@/src/features/screen-header';
import { BlurTarget } from '@/src/ui/chrome-blur';

export function ActivityScreen(): ReactElement {
  // The list writes how far it has scrolled; the header reads it for its shadow.
  const scrollOffset = useSharedValue(0);
  return (
    <View className='flex-1 bg-spaces-background'>
      {/* The list is what the header and the bottom bar blur; the header floats over it. */}
      <BlurTarget style={{ flex: 1 }}>
        <ActivityList scrollOffset={scrollOffset} />
      </BlurTarget>
      <ScreenHeader scrollOffset={scrollOffset} title='Activity' searchTab='messages' />
      <ActivityUnreadsButton />
      <ActivityFilterTray />
    </View>
  );
}
