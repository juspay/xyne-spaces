import { type ReactElement } from 'react';
import { View } from 'react-native';

import { ScreenHeader } from '@/src/features/screen-header';
import { BlurTarget } from '@/src/ui/chrome-blur';
import { cn } from '@/src/utils/cn';

import { useCallsSurface } from '../hooks/use-calls-surface';
import { CallsListView } from './calls-list-view';

export function CallsScreen(): ReactElement {
  const { page, pageRole } = useCallsSurface();

  return (
    <View className={cn('flex-1', page)}>
      {/* The list is what the header and the bottom bar blur; the header floats over it. */}
      <BlurTarget style={{ flex: 1 }}>
        <CallsListView />
      </BlurTarget>
      <ScreenHeader title='Calls' searchTab='calls' background={pageRole} />
    </View>
  );
}
