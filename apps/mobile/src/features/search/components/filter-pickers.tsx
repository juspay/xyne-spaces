import { Check, Search } from 'lucide-react-native';
import { useMemo, useState, type ReactElement, type ReactNode } from 'react';
import { Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import { useCSSVariable } from 'uniwind';

import { ICON_SIZE, cssVar } from '@/src/design-system';
import { PersonFace } from '@/src/features/conversation/components/person-face';
import { usePeopleSearch } from '@/src/features/global-search/hooks/use-directory-search';
import { useUserGroups } from '@/src/hooks/useUserGroups';
import { HashGlyph, LockGlyph, PeopleGlyph } from '@/src/ui/icons';
import { BackHeader, TRAY_ROW_HEIGHT } from '@/src/ui/tray/parts';
import { cn } from '@/src/utils/cn';
import { haptics } from '@/src/utils/haptics';

import type { FilterChannel, FilterGroup, FilterPerson } from '../filters';
import { useDeviceSearch } from '../hooks/use-device-search';

/** Enough to choose from; typing reaches the rest. */
const PICK_LIMIT = 30;
/** Mentions lists three kinds at once, so fewer of each, as the dashboard does. */
const MENTION_LIMIT = 10;
export const FACE_SIZE = 32;

/** A picker's search field and its list. */
export function PickerFrame({
  title,
  placeholder,
  query,
  onQueryChange,
  onBack,
  children,
}: {
  title: string;
  placeholder: string;
  query: string;
  onQueryChange: (query: string) => void;
  onBack: () => void;
  children: ReactNode;
}): ReactElement {
  const muted = useCSSVariable(cssVar('muted')) as string;
  return (
    <View className='px-3 pb-3 pt-4' style={{ flexShrink: 1 }}>
      <BackHeader title={title} onBack={onBack} />
      <View className='h-11 flex-row items-center rounded-field bg-spaces-surface px-4'>
        <Search size={ICON_SIZE.sm} color={muted} strokeWidth={2} />
        <TextInput
          value={query}
          onChangeText={onQueryChange}
          placeholder={placeholder}
          placeholderTextColor={muted}
          autoCapitalize='none'
          autoCorrect={false}
          returnKeyType='search'
          accessibilityLabel={placeholder}
          className='ml-2 flex-1 text-body font-spaces-normal text-spaces-foreground'
        />
      </View>
      <ScrollView
        bounces={false}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps='handled'
        style={{ flexShrink: 1, marginTop: 8 }}
      >
        {children}
      </ScrollView>
    </View>
  );
}

export function PickRow({
  label,
  selected,
  leading,
  onPress,
}: {
  label: string;
  selected: boolean;
  leading: ReactElement;
  onPress: () => void;
}): ReactElement {
  const accent = useCSSVariable(cssVar('accent')) as string;
  return (
    <Pressable
      accessibilityRole='button'
      accessibilityState={{ selected }}
      onPress={() => {
        void haptics.selection();
        onPress();
      }}
      className='flex-row items-center rounded-2xl px-3 active:bg-spaces-surface'
      style={{ height: TRAY_ROW_HEIGHT }}
    >
      <View className='items-center justify-center' style={{ width: FACE_SIZE }}>
        {leading}
      </View>
      <Text
        numberOfLines={1}
        className={cn(
          'ml-3 flex-1 text-h4 font-spaces-medium',
          selected ? 'text-spaces-accent' : 'text-spaces-foreground',
        )}
      >
        {label}
      </Text>
      {selected ? <Check size={ICON_SIZE.md} color={accent} strokeWidth={2.5} /> : null}
    </Pressable>
  );
}

function SectionLabel({ children }: { children: string }): ReactElement {
  return (
    <Text className='px-3 pb-1 pt-3 text-body-sm font-spaces-normal text-spaces-muted'>
      {children}
    </Text>
  );
}

export function NoMatches(): ReactElement {
  return (
    <Text className='px-3 py-6 text-center text-body-sm font-spaces-normal text-spaces-muted'>
      No matches
    </Text>
  );
}

/** The chosen first, so their ticks stay in view; then what matches, less them. */
export function chosenFirst<T extends { id: string }>(
  chosen: readonly T[],
  found: readonly T[],
  query: string,
): T[] {
  const ids = new Set(chosen.map(item => item.id));
  const head = query.trim() === '' ? chosen : [];
  return [...head, ...found.filter(item => !ids.has(item.id) || head.length === 0)];
}

function usePeople(query: string, limit: number): FilterPerson[] {
  const found = usePeopleSearch(query, limit);
  return useMemo(() => found.map(person => ({ id: person.id, label: person.name })), [found]);
}

function useChannels(query: string, limit: number): FilterChannel[] {
  const { channels } = useDeviceSearch(null, query);
  return useMemo(
    () =>
      channels
        .slice(0, limit)
        .map(channel => ({ id: channel.id, label: channel.name, isPrivate: channel.isPrivate })),
    [channels, limit],
  );
}

function ChannelGlyph({ channel }: { channel: FilterChannel }): ReactElement {
  const foreground = useCSSVariable(cssVar('foreground')) as string;
  const Glyph = channel.isPrivate ? LockGlyph : HashGlyph;
  return <Glyph size={ICON_SIZE.md} color={foreground} />;
}

/** Several people: From and With. */
export function PeoplePicker({
  title,
  chosen,
  onToggle,
  onBack,
}: {
  title: string;
  chosen: readonly FilterPerson[];
  onToggle: (person: FilterPerson) => void;
  onBack: () => void;
}): ReactElement {
  const [query, setQuery] = useState('');
  const found = usePeople(query, PICK_LIMIT);
  const people = chosenFirst(chosen, found, query);
  const chosenIds = new Set(chosen.map(person => person.id));
  return (
    <PickerFrame
      title={title}
      placeholder='Search people'
      query={query}
      onQueryChange={setQuery}
      onBack={onBack}
    >
      {people.map(person => (
        <PickRow
          key={person.id}
          label={person.label}
          selected={chosenIds.has(person.id)}
          leading={<PersonFace userId={person.id} size={FACE_SIZE} radius={FACE_SIZE / 2} />}
          onPress={() => onToggle(person)}
        />
      ))}
      {people.length === 0 ? <NoMatches /> : null}
    </PickerFrame>
  );
}

/** Several channels: In. */
export function ChannelPicker({
  chosen,
  onToggle,
  onBack,
}: {
  chosen: readonly FilterChannel[];
  onToggle: (channel: FilterChannel) => void;
  onBack: () => void;
}): ReactElement {
  const [query, setQuery] = useState('');
  const found = useChannels(query, PICK_LIMIT);
  const channels = chosenFirst(chosen, found, query);
  const chosenIds = new Set(chosen.map(channel => channel.id));
  return (
    <PickerFrame
      title='In'
      placeholder='Search channels'
      query={query}
      onQueryChange={setQuery}
      onBack={onBack}
    >
      {channels.map(channel => (
        <PickRow
          key={channel.id}
          label={channel.label}
          selected={chosenIds.has(channel.id)}
          leading={<ChannelGlyph channel={channel} />}
          onPress={() => onToggle(channel)}
        />
      ))}
      {channels.length === 0 ? <NoMatches /> : null}
    </PickerFrame>
  );
}

export type MentionPicks = {
  people: readonly FilterPerson[];
  channels: readonly FilterChannel[];
  groups: readonly FilterGroup[];
};

/**
 * Mentions: people, channels and groups in one list, as the dashboard has it,
 * each kind under its own label and fewer of each.
 */
export function MentionsPicker({
  chosen,
  onTogglePerson,
  onToggleChannel,
  onToggleGroup,
  onBack,
}: {
  chosen: MentionPicks;
  onTogglePerson: (person: FilterPerson) => void;
  onToggleChannel: (channel: FilterChannel) => void;
  onToggleGroup: (group: FilterGroup) => void;
  onBack: () => void;
}): ReactElement {
  const [query, setQuery] = useState('');
  const foreground = useCSSVariable(cssVar('foreground')) as string;
  const people = chosenFirst(chosen.people, usePeople(query, MENTION_LIMIT), query);
  const channels = chosenFirst(chosen.channels, useChannels(query, MENTION_LIMIT), query);
  const allGroups = useUserGroups();
  const foundGroups = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return allGroups
      .filter(group => group.isActive !== false)
      .filter(group => needle === '' || group.name.toLowerCase().includes(needle))
      .slice(0, MENTION_LIMIT)
      .map(group => ({ id: group.id, label: group.name }));
  }, [allGroups, query]);
  const groups = chosenFirst(chosen.groups, foundGroups, query);

  const picked = new Set([
    ...chosen.people.map(item => `p:${item.id}`),
    ...chosen.channels.map(item => `c:${item.id}`),
    ...chosen.groups.map(item => `g:${item.id}`),
  ]);
  const nothing = people.length + channels.length + groups.length === 0;

  return (
    <PickerFrame
      title='Mentions'
      placeholder='Search people, channels, groups'
      query={query}
      onQueryChange={setQuery}
      onBack={onBack}
    >
      {people.length > 0 ? <SectionLabel>People</SectionLabel> : null}
      {people.map(person => (
        <PickRow
          key={`p:${person.id}`}
          label={person.label}
          selected={picked.has(`p:${person.id}`)}
          leading={<PersonFace userId={person.id} size={FACE_SIZE} radius={FACE_SIZE / 2} />}
          onPress={() => onTogglePerson(person)}
        />
      ))}
      {channels.length > 0 ? <SectionLabel>Channels</SectionLabel> : null}
      {channels.map(channel => (
        <PickRow
          key={`c:${channel.id}`}
          label={channel.label}
          selected={picked.has(`c:${channel.id}`)}
          leading={<ChannelGlyph channel={channel} />}
          onPress={() => onToggleChannel(channel)}
        />
      ))}
      {groups.length > 0 ? <SectionLabel>Groups</SectionLabel> : null}
      {groups.map(group => (
        <PickRow
          key={`g:${group.id}`}
          label={group.label}
          selected={picked.has(`g:${group.id}`)}
          leading={<PeopleGlyph size={ICON_SIZE.md} color={foreground} />}
          onPress={() => onToggleGroup(group)}
        />
      ))}
      {nothing ? <NoMatches /> : null}
    </PickerFrame>
  );
}
