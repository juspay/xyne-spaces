import { AnimatedLegendList } from '@legendapp/list/reanimated';
import { useRouter, type Href } from 'expo-router';
import { useCallback, useDeferredValue, useState, type ReactElement } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import Animated, { useAnimatedStyle, useSharedValue } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { User } from '@xyne/shared/machines';
import { useUniwind } from 'uniwind';

import { BlurTarget } from '@/src/ui/chrome-blur';

import { usePickablePeople } from '../hooks/use-pickable-people';
import { STEP_BUTTON_CLEARANCE, StepButton } from './step-button';
import { CHIPS_MAX_HEIGHT, PeopleHeader, usePeopleHeaderBaseHeight } from './people-header';
import { PERSON_ROW_HEIGHT, PersonRow } from './person-row';

/** Space between the header and the first row. */
const LIST_TOP_GAP = 4;

const keyExtractor = (person: User): string => person.id;
// Fixed: the list never measures a row, so it never corrects its scroll
// position after one lands.
const getFixedItemSize = (): number => PERSON_ROW_HEIGHT;
/** The second step, pushed by the button. */
const DETAILS_HREF = '/create-channel/details' as Href;

/**
 * The first step of creating a channel: who is in it. Picking is optional —
 * the button goes on with nobody, and people can be added later.
 *
 * The list scrolls under a frosted header holding the picked people and the
 * search. When the header grows a row of chips, the list slides down with it
 * on the UI thread, so the first rows stay just under it.
 */
export function PeopleScreen(): ReactElement {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { theme } = useUniwind();
  const headerBaseHeight = usePeopleHeaderBaseHeight();

  const [query, setQuery] = useState('');
  // Searching every user on each keystroke can lag behind fast typing on a
  // big workspace; the field stays responsive and the list catches up.
  const people = usePickablePeople(useDeferredValue(query));

  const chipsHeight = useSharedValue(0);
  const listAnimatedStyle = useAnimatedStyle(() => ({
    transform: [{ translateY: chipsHeight.get() }],
  }));

  // A pick clears the search, ready for the next name.
  const clearQuery = useCallback(() => setQuery(''), []);

  const renderItem = useCallback(
    ({ item }: { item: User }) => <PersonRow person={item} onPicked={clearQuery} />,
    [clearQuery],
  );

  return (
    <View className='flex-1 bg-spaces-background'>
      {/* The list is what the header frosts; the header floats over it. */}
      <BlurTarget style={styles.fill}>
        <Animated.View style={[styles.fill, listAnimatedStyle]}>
          <AnimatedLegendList
            data={people}
            renderItem={renderItem}
            keyExtractor={keyExtractor}
            getFixedItemSize={getFixedItemSize}
            estimatedItemSize={PERSON_ROW_HEIGHT}
            recycleItems
            drawDistance={600}
            // Recycled rows keep their instance; a theme switch must redraw them.
            extraData={theme}
            keyboardDismissMode='on-drag'
            keyboardShouldPersistTaps='handled'
            showsVerticalScrollIndicator={false}
            style={styles.fill}
            contentContainerStyle={{
              paddingTop: headerBaseHeight + LIST_TOP_GAP,
              // The list sits lower by the chips' height, so its end needs as
              // much more room to scroll clear of the button.
              paddingBottom: insets.bottom + STEP_BUTTON_CLEARANCE + CHIPS_MAX_HEIGHT,
              flexGrow: people.length === 0 ? 1 : undefined,
            }}
            ListEmptyComponent={<NoPeople searching={query.trim().length > 0} />}
          />
        </Animated.View>
      </BlurTarget>

      <PeopleHeader chipsHeight={chipsHeight} query={query} onChangeQuery={setQuery} />

      <StepButton
        icon='next'
        accessibilityLabel='Next'
        // Singular: a double tap that lands before the push settles must not
        // stack the details screen twice.
        onPress={() => router.push(DETAILS_HREF, { dangerouslySingular: true })}
      />
    </View>
  );
}

function NoPeople({ searching }: { searching: boolean }): ReactElement {
  return (
    <View className='flex-1 items-center px-8 pt-16'>
      <Text className='mb-1 text-base font-medium text-spaces-foreground'>
        {searching ? 'No one found' : 'No one to add yet'}
      </Text>
      <Text className='text-center text-sm text-spaces-muted'>
        {searching
          ? 'Try another name or email.'
          : 'You can still create the channel and invite people later.'}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: {
    flex: 1,
  },
});
