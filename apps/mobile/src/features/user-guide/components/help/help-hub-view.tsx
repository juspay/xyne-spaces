import { memo, type ReactElement } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { useCSSVariable } from 'uniwind';

import { FONTS, ICON_SIZE, TEXT_STYLE, cssVar } from '@/src/design-system';
import { CloseGlyph, SearchGlyph } from '@/src/ui/icons';
import { haptics } from '@/src/utils/haptics';

import type { UserGuideHubViewProps } from '../user-guide-hub-view';
import { GuideList, HelpCard, HelpRow } from './help-rows';

const SEARCH_HEIGHT = 44;

/**
 * The front of Help, given everything as props like the classic hub: a search
 * field, the guides to start with, and the topics. While searching, the
 * matching guides, or suggestions when none match.
 */
export const HelpHubView = memo(function HelpHubView({
  query,
  onQueryChange,
  isSearching,
  results,
  suggestions,
  startHere,
  topics,
  onOpenGuide,
  onOpenTopic,
}: UserGuideHubViewProps): ReactElement {
  const surface = useCSSVariable(cssVar('background')) as string;
  const foreground = useCSSVariable(cssVar('foreground')) as string;
  const muted = useCSSVariable(cssVar('muted')) as string;
  const accent = useCSSVariable(cssVar('accent')) as string;

  return (
    <>
      <View
        className='flex-row items-center rounded-full'
        style={[styles.search, { backgroundColor: surface }]}
      >
        <SearchGlyph size={ICON_SIZE.sm} color={muted} />
        <TextInput
          value={query}
          onChangeText={onQueryChange}
          placeholder='What do you want to do?'
          placeholderTextColor={muted}
          selectionColor={accent}
          cursorColor={accent}
          autoCorrect={false}
          returnKeyType='search'
          accessibilityLabel='Search the guides'
          style={[styles.searchInput, { color: foreground }]}
        />
        {query.length > 0 ? (
          <Pressable
            accessibilityRole='button'
            accessibilityLabel='Clear search'
            hitSlop={10}
            onPress={() => onQueryChange('')}
            className='active:opacity-pressed'
          >
            <CloseGlyph size={ICON_SIZE.sm} color={muted} />
          </Pressable>
        ) : null}
      </View>

      {isSearching ? (
        results.length > 0 ? (
          <GuideList
            title={`${results.length} ${results.length === 1 ? 'guide' : 'guides'}`}
            guides={results}
            onOpen={onOpenGuide}
          />
        ) : (
          <View className='items-center' style={styles.empty}>
            <Text className='text-center text-h3 font-spaces-semibold text-spaces-foreground'>
              No guides match “{query.trim()}”
            </Text>
            <Text className='mt-1 text-center text-body-sm font-spaces-normal text-spaces-muted'>
              Try one of these instead
            </Text>
            <View className='mt-4 flex-row flex-wrap justify-center' style={styles.suggestions}>
              {suggestions.map(suggestion => (
                <Pressable
                  key={suggestion}
                  accessibilityRole='button'
                  accessibilityLabel={`Search for ${suggestion}`}
                  onPress={() => {
                    void haptics.selection();
                    onQueryChange(suggestion);
                  }}
                  className='rounded-full px-3.5 py-2 active:opacity-pressed'
                  style={{ backgroundColor: surface }}
                >
                  <Text className='text-body-sm font-spaces-medium text-spaces-foreground'>
                    {suggestion}
                  </Text>
                </Pressable>
              ))}
            </View>
          </View>
        )
      ) : (
        <>
          {startHere.length > 0 ? (
            <GuideList
              title='New here? Start with these'
              guides={startHere}
              onOpen={onOpenGuide}
              showTagline={false}
            />
          ) : null}

          {topics.length > 0 ? (
            <HelpCard title='Topics'>
              {topics.map(({ category, guides }) => (
                <HelpRow
                  key={category.id}
                  icon={category.icon}
                  label={category.title}
                  value={`${guides.length}`}
                  onPress={() => onOpenTopic(category)}
                />
              ))}
            </HelpCard>
          ) : null}
        </>
      )}
    </>
  );
});

const styles = StyleSheet.create({
  search: {
    height: SEARCH_HEIGHT,
    marginTop: 8,
    paddingHorizontal: 14,
    gap: 8,
  },
  searchInput: {
    flex: 1,
    height: SEARCH_HEIGHT,
    paddingVertical: 0,
    ...TEXT_STYLE.body,
    fontFamily: FONTS.normal,
  },
  empty: { paddingTop: 40, paddingHorizontal: 16 },
  suggestions: { gap: 8 },
});
