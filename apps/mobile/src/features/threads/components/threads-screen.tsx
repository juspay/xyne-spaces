import { type ReactElement } from 'react';
import { View } from 'react-native';

import { useIsDark } from '@/src/design-system';
import { ScreenHeader } from '@/src/features/screen-header';
import { BlurTarget } from '@/src/ui/chrome-blur';

import { ThreadsListView } from './threads-list-view';

/** The redesigned Threads tab: its cards on the grouped page, under the shared header. */
export function ThreadsScreen(): ReactElement {
  const isDark = useIsDark();
  return (
    <View className='flex-1 bg-spaces-background-secondary dark:bg-spaces-background'>
      <BlurTarget style={{ flex: 1 }}>
        <ThreadsListView />
      </BlurTarget>
      <ScreenHeader title='Threads' background={isDark ? 'background' : 'background-secondary'} />
    </View>
  );
}
