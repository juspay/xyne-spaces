import { useRouter } from 'expo-router';
import { useCallback, useDeferredValue, useState, type ReactElement } from 'react';
import { StyleSheet, View } from 'react-native';
import { useCSSVariable } from 'uniwind';

import { cssVar } from '@/src/design-system';
import { ListEmpty } from '@/src/features/conversation/components/channel-lists/list-empty';
import { useSearchNavigation } from '@/src/features/global-search/hooks/use-search-navigation';
import { BlurTarget } from '@/src/ui/chrome-blur';
import { SearchGlyph } from '@/src/ui/icons';

import { useDeviceSearch } from '../hooks/use-device-search';
import { DeviceResultsList } from './device-results';
import { SearchChrome, useSearchChromeHeight } from './search-chrome';
import { SearchHeader } from './search-header';
import { SearchTabs, type SearchTab } from './search-tabs';

/** Their results come from the server, in a later piece. */
const SERVER_TABS: ReadonlySet<SearchTab> = new Set(['messages', 'files', 'tickets']);

/**
 * The redesigned search screen, built a piece at a time behind `ui.search`.
 *
 * The text is typed at full priority, and the results follow it at a lower
 * one: a burst of typing renders the field on every key and the results once
 * React catches up, so the keyboard never waits for the lists.
 */
export function SearchScreen(): ReactElement {
  const router = useRouter();
  const background = useCSSVariable(cssVar('background')) as string;
  const chromeHeight = useSearchChromeHeight();
  const [tab, setTab] = useState<SearchTab>('all');
  const [query, setQuery] = useState('');
  const deferredQuery = useDeferredValue(query);
  const results = useDeviceSearch(deferredQuery);
  const navigation = useSearchNavigation(noop);
  const seeAll = useCallback(() => setTab('people'), []);

  return (
    <View style={[styles.fill, { backgroundColor: background }]}>
      {/* The glass field and tabs show the results, so they sit in a target and the chrome outside it. */}
      <BlurTarget style={styles.fill}>
        {SERVER_TABS.has(tab) ? (
          <View style={[styles.fill, { paddingTop: chromeHeight }]}>
            <ListEmpty
              icon={SearchGlyph}
              title='Coming soon'
              body='Searching here arrives in a later update. People, channels and groups work now.'
            />
          </View>
        ) : (
          <DeviceResultsList
            results={results}
            query={deferredQuery}
            mode={tab === 'people' ? 'people' : 'all'}
            contentTop={chromeHeight}
            navigation={navigation}
            onSeeAll={seeAll}
          />
        )}
      </BlurTarget>

      <SearchChrome backgroundColor={background}>
        <SearchHeader onQueryChange={setQuery} onCancel={() => router.back()} />
        <SearchTabs value={tab} onValueChange={setTab} />
      </SearchChrome>
    </View>
  );
}

function noop(): void {}

const styles = StyleSheet.create({
  fill: { flex: 1 },
});
