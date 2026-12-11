import { useRouter } from 'expo-router';
import type { ReactElement } from 'react';
import { View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { SearchHeader } from './search-header';

/**
 * The redesigned search screen, built a piece at a time behind `ui.search`:
 * so far its top row.
 */
export function SearchScreen(): ReactElement {
  const router = useRouter();
  const { top } = useSafeAreaInsets();
  return (
    <View className='flex-1 bg-spaces-background' style={{ paddingTop: top }}>
      <SearchHeader onCancel={() => router.back()} />
    </View>
  );
}
