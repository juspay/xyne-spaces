import { useRouter } from 'expo-router';
import { useState, type ReactElement } from 'react';
import { View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { SearchHeader } from './search-header';
import { SearchTabs, type SearchTab } from './search-tabs';

/**
 * The redesigned search screen, built a piece at a time behind `ui.search`:
 * so far its top row and what to search.
 */
export function SearchScreen(): ReactElement {
  const router = useRouter();
  const { top } = useSafeAreaInsets();
  const [tab, setTab] = useState<SearchTab>('all');
  return (
    <View className='flex-1 bg-spaces-background' style={{ paddingTop: top }}>
      <SearchHeader onCancel={() => router.back()} />
      <SearchTabs value={tab} onValueChange={setTab} />
    </View>
  );
}
