import { useMemo, type ReactElement } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { useCSSVariable } from 'uniwind';

import { cssVar, useIsDark } from '@/src/design-system';
import { clockLabel } from '@/src/features/calls/model/schedule';
import { Avatar } from '@/src/ui';
import { Tray } from '@/src/ui/tray';
import { cn } from '@/src/utils/cn';

import type { RosterParticipant } from '../../hooks/use-call-timeline';

const FACE = 32;
const DARK_BACKDROP_OPACITY = 0.6;

/** "14:42", from epoch ms. */
const clockOf = (ms: number): string => {
  const date = new Date(ms);
  return clockLabel(date.getHours() * 60 + date.getMinutes());
};

/** When someone was on the call: "14:02 – 14:31", or "from 14:02" if they never left. */
function attendance(person: RosterParticipant): string | null {
  if (person.joinedAtMs === null) {
    if (person.response === 'REJECTED') return 'Request declined';
    return person.response === 'DECLINED' ? 'Declined' : null;
  }
  return person.leftAtMs !== null
    ? `${clockOf(person.joinedAtMs)} – ${clockOf(person.leftAtMs)}`
    : `from ${clockOf(person.joinedAtMs)}`;
}

/**
 * Everyone on a finished call, in a tray from Call details: the people who
 * joined with when they were on it, then the ones who were invited and didn't
 * come. The Calls screen's tray, on the same page colour.
 */
export function PeopleTray({
  people,
  open,
  onOpenChange,
}: {
  people: readonly RosterParticipant[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
}): ReactElement {
  const isDark = useIsDark();
  const pageColor = useCSSVariable(
    cssVar(isDark ? 'background' : 'background-secondary'),
  ) as string;

  return (
    <Tray.Root open={open} onOpenChange={onOpenChange}>
      <Tray.Content
        backgroundColor={pageColor}
        // A dark page is near black, so the usual dimming barely shows and the tray blends into it.
        {...(isDark ? { backdropOpacity: DARK_BACKDROP_OPACITY } : {})}
      >
        <Tray.Body>
          <PeopleList people={people} />
        </Tray.Body>
      </Tray.Content>
    </Tray.Root>
  );
}

function PeopleList({ people }: { people: readonly RosterParticipant[] }): ReactElement {
  const joined = useMemo(() => people.filter(p => p.joinedAtMs !== null), [people]);
  const missed = useMemo(() => people.filter(p => p.joinedAtMs === null), [people]);
  const summary =
    missed.length === 0
      ? `${people.length} joined`
      : `${people.length} invited · ${joined.length} joined`;

  return (
    <ScrollView
      className='px-4'
      style={{ flexShrink: 1 }}
      contentContainerStyle={{ paddingBottom: 16 }}
      bounces={false}
    >
      <View className='gap-0.5 px-1 pt-5'>
        <Text
          accessibilityRole='header'
          className='text-h3 font-spaces-semibold text-spaces-foreground'
        >
          People
        </Text>
        <Text className='text-body-sm font-spaces-normal text-spaces-muted'>{summary}</Text>
      </View>

      {joined.length > 0 ? <PeopleGroup title='Joined' people={joined} /> : null}
      {missed.length > 0 ? <PeopleGroup title="Didn't join" people={missed} /> : null}
    </ScrollView>
  );
}

function PeopleGroup({
  title,
  people,
}: {
  title: string;
  people: readonly RosterParticipant[];
}): ReactElement {
  return (
    <>
      <Text className='px-3.5 pb-2 pt-4 text-body-xs font-spaces-semibold uppercase tracking-wide text-spaces-muted'>
        {title}
      </Text>
      <View className='overflow-hidden rounded-2xl bg-spaces-background dark:bg-spaces-surface'>
        {people.map((person, index) => (
          <PersonLine key={person.userId} person={person} divided={index > 0} />
        ))}
      </View>
    </>
  );
}

function PersonLine({
  person,
  divided,
}: {
  person: RosterParticipant;
  divided: boolean;
}): ReactElement {
  const userIds = useMemo(() => [person.userId], [person.userId]);
  const fallbackUsers = useMemo(
    () => [{ id: person.userId, name: person.name, picture: person.picture }],
    [person.userId, person.name, person.picture],
  );
  const when = attendance(person);

  return (
    <View
      className={cn(
        'min-h-[52px] flex-row items-center gap-3 px-3.5 py-2',
        divided ? 'border-t border-spaces-separator' : null,
      )}
    >
      <Avatar userIds={userIds} fallbackUsers={fallbackUsers} size={FACE} />
      <View className='min-w-0 flex-1'>
        <Text numberOfLines={1} className='text-body font-spaces-normal text-spaces-foreground'>
          {person.name}
          {person.isSelf ? <Text className='text-spaces-muted'> (you)</Text> : null}
        </Text>
        {person.isHost ? (
          <Text className='text-body-xs font-spaces-normal text-spaces-muted'>Organizer</Text>
        ) : null}
      </View>
      {when ? (
        <Text className='text-body-xs font-spaces-normal tabular-nums text-spaces-muted'>
          {when}
        </Text>
      ) : null}
    </View>
  );
}
