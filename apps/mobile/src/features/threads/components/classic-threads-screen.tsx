import { useRouter } from 'expo-router';
import { type ReactElement } from 'react';
import { View } from 'react-native';

import { AppHeader } from '@/src/components/app-header';
import { AllThreadsList } from '@/src/components/chat/all-threads-list';
import { HeaderBackButton } from '@/src/components/ui/header-icon-button';

/** The Threads screen as it was before `ui.threads`. */
export function ClassicThreadsScreen(): ReactElement {
  const router = useRouter();

  return (
    <View className='flex-1 bg-primary-bg'>
      <AppHeader>
        <View className='flex-row flex-1 items-center gap-3'>
          <HeaderBackButton
            liquidGlass
            accessibilityLabel='Go back'
            onPress={() => router.back()}
          />
          <AppHeader.Title>Threads</AppHeader.Title>
        </View>
        <View className='flex-row items-center gap-4'>
          <AppHeader.XyneAI />
          <AppHeader.UserProfile />
        </View>
      </AppHeader>

      <AllThreadsList />
    </View>
  );
}
