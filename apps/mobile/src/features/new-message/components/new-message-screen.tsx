import { AnimatedLegendList } from '@legendapp/list/reanimated';
import { useRouter, type Href } from 'expo-router';
import { Hash, Users, type LucideProps } from 'lucide-react-native';
import { LinearGradient } from 'expo-linear-gradient';
import {
  memo,
  useCallback,
  useDeferredValue,
  useState,
  type ComponentType,
  type ReactElement,
} from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSharedValue } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { User } from '@xyne/shared/machines';
import { useCSSVariable, useUniwind } from 'uniwind';

import { ICON_SIZE, cssVar, tileGlyph, tileGradient, type TileGradient } from '@/src/design-system';
import { useAuth } from '@/src/contexts/AuthContext';
import { openCreateChannelScreen } from '@/src/features/create-channel';
import {
  PERSON_ROW_HEIGHT,
  PeopleHeader,
  PersonRowFrame,
  usePeopleHeaderBaseHeight,
} from '@/src/features/people-picker';
import { useFlag } from '@/src/flags';
import { useDmPickerSearch } from '@/src/hooks/useDmPickerSearch';
import { avatarRadius } from '@/src/ui/avatar/avatar.geometry';
import { BlurTarget } from '@/src/ui/chrome-blur';
import { haptics } from '@/src/utils/haptics';

import { useCloseFlow } from '../hooks/use-close-flow';
import { useOpenDm } from '../hooks/use-open-dm';

/** Space between the header and the first row. */
const LIST_TOP_GAP = 4;
const ROW_INSET = 16;
const TILE_SIZE = 46;
const SECTION_HEIGHT = 40;

const keyExtractor = (person: User): string => person.id;
// Fixed: the list never measures a row, so it never corrects its scroll
// position after one lands.
const getFixedItemSize = (): number => PERSON_ROW_HEIGHT;
const GROUP_HREF = '/new-message/group' as Href;
/** The people you message most, then others; searching reaches the rest. */
const PEOPLE_LIMIT = 50;

/**
 * Starting a conversation. A tap on a person opens the DM with them; the rows
 * above lead to making a group, or a channel.
 *
 * Before anything is typed it offers the people you message most, then
 * others, fifty in all; the search reaches everyone. The list scrolls under
 * the same frosted header as the people pickers, without chips.
 */
export function NewMessageScreen(): ReactElement {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { theme } = useUniwind();
  const headerBaseHeight = usePeopleHeaderBaseHeight();
  const closeFlow = useCloseFlow();
  const canCreateChannel = useFlag('ui.createChannel');
  const selfId = useAuth().user?.user_id;

  const [query, setQuery] = useState('');
  // Searching every user on each keystroke can lag behind fast typing on a
  // big workspace; the field stays responsive and the list catches up.
  const deferredQuery = useDeferredValue(query);
  const people = useDmPickerSearch(deferredQuery, PEOPLE_LIMIT, selfId);
  const searching = deferredQuery.trim().length > 0;
  const { openDm, pendingId } = useOpenDm();

  // No chips here: the header never grows.
  const chipsHeight = useSharedValue(0);

  const renderItem = useCallback(
    ({ item }: { item: User }) => (
      <ContactRow person={item} pending={item.id === pendingId} onOpen={openDm} />
    ),
    [openDm, pendingId],
  );

  return (
    <View className='flex-1 bg-spaces-background'>
      {/* The list is what the header frosts; the header floats over it. */}
      <BlurTarget style={styles.fill}>
        <AnimatedLegendList
          data={people}
          renderItem={renderItem}
          keyExtractor={keyExtractor}
          getFixedItemSize={getFixedItemSize}
          estimatedItemSize={PERSON_ROW_HEIGHT}
          recycleItems
          drawDistance={600}
          // Recycled rows keep their instance; a theme switch or a DM on its
          // way must redraw them.
          extraData={`${theme}:${pendingId ?? ''}`}
          keyboardDismissMode='on-drag'
          keyboardShouldPersistTaps='handled'
          showsVerticalScrollIndicator={false}
          style={styles.fill}
          contentContainerStyle={{
            paddingTop: headerBaseHeight + LIST_TOP_GAP,
            paddingBottom: insets.bottom + 16,
            flexGrow: people.length === 0 ? 1 : undefined,
          }}
          ListHeaderComponent={
            searching ? null : (
              <StartRows
                showChannel={canCreateChannel}
                hasPeople={people.length > 0}
                onNewGroup={() => router.push(GROUP_HREF, { dangerouslySingular: true })}
                onNewChannel={() => {
                  closeFlow();
                  openCreateChannelScreen(router);
                }}
              />
            )
          }
          ListEmptyComponent={searching ? <NoOneFound /> : null}
        />
      </BlurTarget>

      <PeopleHeader
        title='New message'
        searchPlaceholder='Search people'
        chipsHeight={chipsHeight}
        query={query}
        onChangeQuery={setQuery}
      />
    </View>
  );
}

type StartRowsProps = {
  showChannel: boolean;
  hasPeople: boolean;
  onNewGroup: () => void;
  onNewChannel: () => void;
};

/** What else can be started, above the people, and the people's heading. */
function StartRows({
  showChannel,
  hasPeople,
  onNewGroup,
  onNewChannel,
}: StartRowsProps): ReactElement {
  return (
    <View>
      <StartRow icon={Users} color='blue' title='New group' onPress={onNewGroup} />
      {showChannel ? (
        <StartRow icon={Hash} color='green' title='New channel' onPress={onNewChannel} />
      ) : null}
      {hasPeople ? (
        <Text
          accessibilityRole='header'
          style={styles.section}
          className='text-body-xs font-spaces-semibold text-spaces-muted'
        >
          Suggested
        </Text>
      ) : null}
    </View>
  );
}

type StartRowProps = {
  icon: ComponentType<LucideProps>;
  color: TileGradient;
  title: string;
  onPress: () => void;
};

function StartRow({ icon, color, title, onPress }: StartRowProps): ReactElement {
  const Icon = icon;
  const highlight = useCSSVariable(cssVar('fill')) as string;
  const [top, bottom] = tileGradient[color];
  return (
    <Pressable
      accessibilityRole='button'
      accessibilityLabel={title}
      onPress={() => {
        void haptics.buttonTap();
        onPress();
      }}
      style={({ pressed }) => [styles.row, pressed ? { backgroundColor: highlight } : null]}
    >
      <LinearGradient colors={[top, bottom]} style={styles.tile}>
        <Icon size={ICON_SIZE.lg} color={tileGlyph} strokeWidth={2.2} />
      </LinearGradient>
      <Text
        numberOfLines={1}
        style={styles.rowTitle}
        className='text-h4 font-spaces-medium text-spaces-foreground'
      >
        {title}
      </Text>
    </Pressable>
  );
}

type ContactRowProps = {
  person: User;
  /** Their DM is being made: a spinner, and no second tap. */
  pending: boolean;
  onOpen: (personId: string) => void;
};

const ContactRow = memo(function ContactRow({
  person,
  pending,
  onOpen,
}: ContactRowProps): ReactElement {
  const muted = useCSSVariable(cssVar('muted')) as string;
  return (
    <PersonRowFrame
      person={person}
      accessibilityRole='button'
      accessibilityState={{ busy: pending }}
      onPress={() => {
        void haptics.selection();
        onOpen(person.id);
      }}
      trailing={pending ? <ActivityIndicator size='small' color={muted} /> : null}
    />
  );
});

function NoOneFound(): ReactElement {
  return (
    <View className='flex-1 items-center px-8 pt-16'>
      <Text className='mb-1 text-h4 font-spaces-medium text-spaces-foreground'>No one found</Text>
      <Text className='text-center text-body-sm font-spaces-normal text-spaces-muted'>
        Try another name or email.
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: {
    flex: 1,
  },
  row: {
    height: PERSON_ROW_HEIGHT,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: ROW_INSET,
  },
  tile: {
    width: TILE_SIZE,
    height: TILE_SIZE,
    // The avatars' shape, so the tiles line up with the faces below them.
    borderRadius: avatarRadius(TILE_SIZE),
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
  },
  rowTitle: {
    flex: 1,
    marginLeft: 14,
  },
  section: {
    height: SECTION_HEIGHT,
    paddingTop: 16,
    paddingHorizontal: ROW_INSET,
  },
});
