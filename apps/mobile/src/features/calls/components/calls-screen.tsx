import { type ReactElement } from 'react';
import { View } from 'react-native';
import { useSharedValue } from 'react-native-reanimated';

import { ScreenHeader } from '@/src/features/screen-header';
import { BlurTarget } from '@/src/ui/chrome-blur';
import { useIsDark } from '@/src/design-system';

import { CallsListView } from './calls-list-view';

export function CallsScreen(): ReactElement {
  // The list writes how far it has scrolled; the header reads it for its shadow.
  const scrollOffset = useSharedValue(0);
  // Like Settings in light: a grey page under white cards. Dark is a plain page,
  // its cards a step lighter.
  const isDark = useIsDark();

  return (
    <View className='flex-1 bg-spaces-background-secondary dark:bg-spaces-background'>
      {/* The list is what the header and the bottom bar blur; the header floats over it. */}
      <BlurTarget style={{ flex: 1 }}>
        <CallsListView scrollOffset={scrollOffset} />
      </BlurTarget>
      <ScreenHeader
        scrollOffset={scrollOffset}
        title='Calls'
        searchTab='calls'
        background={isDark ? 'background' : 'background-secondary'}
      />
    </View>
  );
}
