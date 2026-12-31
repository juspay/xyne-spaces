import { Search } from 'lucide-react-native';
import { useCallback, useMemo, useState, type ReactElement } from 'react';
import { Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import { useCSSVariable } from 'uniwind';
import { v4 as uuidv4 } from 'uuid';

import Avatar from '@/src/components/ui/avatar';
import { ICON_SIZE } from '@/src/design-system';
import { useQuery } from '@/src/hooks/useQuery';
import { useUserSearch } from '@/src/hooks/useUsers';
import { useZero } from '@/src/hooks/useZero';
import { Checkbox } from '@/src/ui/checkbox';
import { toast } from '@/src/ui/toast';
import { Tray, useTray } from '@/src/ui/tray';
import { TrayTitle } from '@/src/ui/tray/parts';
import { cn } from '@/src/utils/cn';
import { haptics } from '@/src/utils/haptics';
import { awaitMutation } from '@/src/zero/awaitMutation';
import { mutators } from '@/src/zero/mutators';
import { queries } from '@/src/zero/queries';

import { TRAY_ROW_AVATAR_SIZE } from '../../constants/trays';
import { TrayActionButton } from './tray-action-button';

/** As many people as the search returns at once, as the classic sheet asks for. */
const SEARCH_LIMIT = 20;
const ADD_PEOPLE_VIEW = 'add-people';
const PERSON_ROW_HEIGHT = 56;
/**
 * The list shows five and a half rows, the half saying there is more. The
 * cap keeps the whole tray short enough to sit above the keyboard: on
 * Android the tray hears the keyboard's height only once it has risen, and
 * a tray that fits just springs up with it, where one at full height would
 * have to shrink, which lands in a single frame.
 */
const LIST_MAX_HEIGHT = PERSON_ROW_HEIGHT * 5.5;

type Person = { id: string; name: string; email: string };

type AddPeopleTrayProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  channelId: string;
  /** The conversation's name, for the toast once people are in. */
  conversationName: string;
};

/**
 * The channel info's "Add": people to bring into a channel or group.
 *
 * Built like the Channels screen's section tray, on the native tray, so it
 * morphs with the keyboard as the others do. The search stays at the top
 * and only the list under it scrolls; the button stays where the thumb is.
 * The view unmounts as the tray closes, so a draft never outlives it.
 */
export function AddPeopleTray({
  open,
  onOpenChange,
  channelId,
  conversationName,
}: AddPeopleTrayProps): ReactElement {
  return (
    <Tray.Root open={open} onOpenChange={onOpenChange} defaultView={ADD_PEOPLE_VIEW}>
      <Tray.Content>
        <Tray.Body>
          <Tray.View name={ADD_PEOPLE_VIEW} style={{ flexShrink: 1 }}>
            <AddPeopleView channelId={channelId} conversationName={conversationName} />
          </Tray.View>
        </Tray.Body>
      </Tray.Content>
    </Tray.Root>
  );
}

/**
 * Picks sit on top as ticked rows, a tap takes one back off; the search
 * lists who can still be added and, while searching, who is already in,
 * greyed out. "Add" closes the tray once the server has taken it, and a
 * toast says who came in.
 */
function AddPeopleView({
  channelId,
  conversationName,
}: Omit<AddPeopleTrayProps, 'open' | 'onOpenChange'>): ReactElement {
  const zero = useZero();
  const { close } = useTray();
  const muted = useCSSVariable('--color-spaces-muted') as string;

  const [query, setQuery] = useState('');
  const [picked, setPicked] = useState<readonly Person[]>([]);
  const [isAdding, setIsAdding] = useState(false);

  const [participants] = useQuery(queries.channelParticipants({ channelId }));
  const memberIds = useMemo(
    () => new Set(participants?.map(participant => participant.userId) ?? []),
    [participants],
  );
  const pickedIds = useMemo(() => new Set(picked.map(person => person.id)), [picked]);

  const found = useUserSearch(query, SEARCH_LIMIT);
  const isSearching = query.trim().length > 0;
  // Members only show while searching, so a name you look for doesn't seem missing.
  const results = found.filter(
    person => !pickedIds.has(person.id) && (isSearching || !memberIds.has(person.id)),
  );

  const toggle = useCallback(
    (person: Person): void => {
      if (memberIds.has(person.id)) return;
      void haptics.selection();
      setPicked(current =>
        current.some(each => each.id === person.id)
          ? current.filter(each => each.id !== person.id)
          : [...current, { id: person.id, name: person.name, email: person.email }],
      );
      setQuery('');
    },
    [memberIds],
  );

  const add = async (): Promise<void> => {
    if (!zero || picked.length === 0 || isAdding) return;
    setIsAdding(true);
    const userIds = picked.map(person => person.id);
    const idsFor = (): Record<string, string> =>
      Object.fromEntries(userIds.map(userId => [userId, uuidv4()]));
    try {
      await awaitMutation(
        zero.mutate(
          mutators.channel.addParticipants({
            channelId,
            userIds,
            timestamp: Date.now(),
            participantIds: idsFor(),
            userStatusIds: idsFor(),
          }),
        ),
      );
      void haptics.success();
      toast.success({
        id: 'add-people-tray',
        title: addedTitle(picked),
        description: conversationName,
      });
      close();
    } catch {
      setIsAdding(false);
      toast.error({
        id: 'add-people-tray-failed',
        title: "Couldn't add people",
        description: 'Check your connection and try again.',
      });
    }
  };

  return (
    <View className='px-3 pt-5 pb-3' style={{ flexShrink: 1 }}>
      <TrayTitle>Add people</TrayTitle>

      {/* Outside the scroller, so it stays at the top as the list moves. */}
      <View className='h-11 flex-row items-center rounded-field bg-spaces-surface px-4'>
        <Search size={ICON_SIZE.md} color={muted} strokeWidth={2} />
        <TextInput
          value={query}
          onChangeText={setQuery}
          placeholder={picked.length ? 'Add more people' : 'Search people'}
          placeholderTextColor={muted}
          autoCapitalize='none'
          autoCorrect={false}
          returnKeyType='search'
          accessibilityLabel='Search people'
          className='ml-2 flex-1 text-body font-spaces-normal text-spaces-foreground'
        />
      </View>

      <ScrollView
        bounces={false}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps='handled'
        keyboardDismissMode='on-drag'
        style={{ flexShrink: 1, marginTop: 8, maxHeight: LIST_MAX_HEIGHT }}
      >
        {picked.map(person => (
          <PersonRow key={person.id} person={person} checked onToggle={toggle} />
        ))}
        {results.map(person => (
          <PersonRow
            key={person.id}
            person={person}
            checked={memberIds.has(person.id)}
            isMember={memberIds.has(person.id)}
            onToggle={toggle}
          />
        ))}
        {picked.length === 0 && results.length === 0 ? (
          <Text className='px-3 py-6 text-center text-body-sm font-spaces-normal text-spaces-muted'>
            {isSearching ? 'No one found' : 'Search for people to add'}
          </Text>
        ) : null}
      </ScrollView>

      <View className='mt-3'>
        <TrayActionButton
          label={picked.length > 1 ? `Add ${picked.length} people` : 'Add'}
          tone='primary'
          disabled={picked.length === 0 || isAdding}
          onPress={() => void add()}
        />
      </View>
    </View>
  );
}

type PersonRowProps = {
  person: Person;
  checked: boolean;
  /** Already in: shown greyed out, ticked, and takes no taps. */
  isMember?: boolean;
  onToggle: (person: Person) => void;
};

/** One person: face, name over email (or "Already a member"), and a tick. */
function PersonRow({ person, checked, isMember = false, onToggle }: PersonRowProps): ReactElement {
  const subtitle = isMember
    ? 'Already a member'
    : person.email && person.email !== person.name
      ? person.email
      : null;

  return (
    <Pressable
      accessibilityRole='checkbox'
      accessibilityState={{ checked, disabled: isMember }}
      accessibilityLabel={person.name}
      disabled={isMember}
      onPress={() => onToggle(person)}
      className='flex-row items-center gap-3 rounded-2xl px-3 active:bg-spaces-surface'
      style={{ minHeight: PERSON_ROW_HEIGHT }}
    >
      <View style={{ opacity: isMember ? 0.5 : 1 }}>
        <Avatar userIds={[person.id]} size={TRAY_ROW_AVATAR_SIZE} />
      </View>
      <View className='flex-1'>
        <Text
          numberOfLines={1}
          className={cn(
            'text-h4 font-spaces-medium',
            isMember ? 'text-spaces-subtle' : 'text-spaces-foreground',
          )}
        >
          {person.name}
        </Text>
        {subtitle ? (
          <Text numberOfLines={1} className='text-body-xs font-spaces-normal text-spaces-muted'>
            {subtitle}
          </Text>
        ) : null}
      </View>
      <Checkbox checked={checked} />
    </Pressable>
  );
}

/** "Added Asha", "Added Asha and Ravi", "Added 3 people". */
export function addedTitle(people: readonly Pick<Person, 'name'>[]): string {
  if (people.length === 1) return `Added ${people[0]!.name}`;
  if (people.length === 2) return `Added ${people[0]!.name} and ${people[1]!.name}`;
  return `Added ${people.length} people`;
}
