import { useDeferredValue, useState, type ReactElement } from 'react';
import { StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useCSSVariable } from 'uniwind';

import { cssVar } from '@/src/design-system';
import { ListEmpty } from '@/src/features/conversation/components/channel-lists/list-empty';
import { useSearchNavigation } from '@/src/features/global-search/hooks/use-search-navigation';
import { BlurTarget } from '@/src/ui/chrome-blur';
import { SearchGlyph } from '@/src/ui/icons';

import { filterCount, forTab, NO_FILTERS, type FilterTab, type SearchFilters } from '../filters';
import { useDeviceSearch } from '../hooks/use-device-search';
import { useServerSearch } from '../hooks/use-server-search';
import { DeviceResultsList } from './device-results';
import { FileResults } from './file-results';
import { FILTER_CHIPS_HEIGHT, FilterChips } from './filter-chips';
import { FiltersTray } from './filters-tray';
import { MessageResults } from './message-results';
import { SearchChrome, useSearchChromeHeight } from './search-chrome';
import { SearchHeader } from './search-header';
import { SearchTabs, type SearchTab } from './search-tabs';
import { EmptyRoom } from './server-results';

/** The tabs the server searches, and so the ones filters narrow. */
function serverTab(tab: SearchTab): FilterTab | null {
  return tab === 'messages' || tab === 'files' || tab === 'tickets' ? tab : null;
}

/**
 * The redesigned search screen, built a piece at a time behind `ui.search`.
 *
 * The text is typed at full priority, and the results follow it at a lower
 * one: a burst of typing renders the field on every key and the results once
 * React catches up, so the keyboard never waits for the lists.
 */
export function SearchScreen(): ReactElement {
  const background = useCSSVariable(cssVar('background')) as string;
  const { bottom } = useSafeAreaInsets();
  const [tab, setTab] = useState<SearchTab>('messages');
  // Another server tab keeps the filters it can use and drops the rest, as the
  // dashboard does; People and Channels search the device and leave them be.
  const changeTab = (next: SearchTab): void => {
    setTab(next);
    const server = serverTab(next);
    if (server) setFilters(current => forTab(current, server));
  };
  const [filters, setFilters] = useState<SearchFilters>(NO_FILTERS);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const activeFilters = filterCount(filters);
  // The chips show, and the filters apply, only where the server searches.
  const filterTab = serverTab(tab);
  const showChips = activeFilters > 0 && filterTab !== null;
  const chromeHeight = useSearchChromeHeight() + (showChips ? FILTER_CHIPS_HEIGHT : 0);
  const [query, setQuery] = useState('');
  const deferredQuery = useDeferredValue(query);
  const results = useDeviceSearch(deferredQuery);
  // Only the tab on screen asks the server; the others keep their last page cached.
  const messages = useServerSearch('messages', deferredQuery, filters, tab === 'messages');
  const files = useServerSearch('files', deferredQuery, filters, tab === 'files');
  const navigation = useSearchNavigation(noop);

  return (
    <View style={[styles.fill, { backgroundColor: background }]}>
      {/* The glass field and tabs show the results, so they sit in a target and the chrome outside it. */}
      <BlurTarget style={styles.fill}>
        {tab === 'messages' ? (
          <MessageResults
            results={messages}
            query={deferredQuery}
            contentTop={chromeHeight}
            onOpen={navigation.openResult}
          />
        ) : tab === 'files' ? (
          <FileResults results={files} query={deferredQuery} contentTop={chromeHeight} />
        ) : tab === 'tickets' ? (
          // Padded like the result lists, so the state sits where theirs does.
          <View style={[styles.fill, { paddingTop: chromeHeight, paddingBottom: bottom + 24 }]}>
            <EmptyRoom>
              <ListEmpty
                icon={SearchGlyph}
                title='Coming soon'
                body='Searching tickets arrives in a later update.'
              />
            </EmptyRoom>
          </View>
        ) : (
          <DeviceResultsList
            results={results}
            query={deferredQuery}
            mode={tab === 'people' ? 'people' : 'channels'}
            contentTop={chromeHeight}
            navigation={navigation}
          />
        )}
      </BlurTarget>

      <SearchChrome backgroundColor={background} extraHeight={showChips ? FILTER_CHIPS_HEIGHT : 0}>
        <SearchHeader
          onQueryChange={setQuery}
          onOpenFilters={() => setFiltersOpen(true)}
          filterCount={activeFilters}
        />
        <SearchTabs value={tab} onValueChange={changeTab} />
        {showChips ? <FilterChips filters={filters} onFiltersChange={setFilters} /> : null}
      </SearchChrome>

      <FiltersTray
        tab={filterTab ?? 'messages'}
        open={filtersOpen}
        onOpenChange={setFiltersOpen}
        filters={filters}
        onFiltersChange={setFilters}
      />
    </View>
  );
}

function noop(): void {}

const styles = StyleSheet.create({
  fill: { flex: 1 },
});
