import type { ReactElement } from 'react';
import { Pressable, Text, View } from 'react-native';
import { useCSSVariable } from 'uniwind';

import { ICON_SIZE, cssVar, useIsDark } from '@/src/design-system';
import { AvatarFace } from '@/src/ui/avatar';
import { ChevronRightGlyph, PlusGlyph } from '@/src/ui/icons';
import { cn } from '@/src/utils/cn';
import { haptics } from '@/src/utils/haptics';

import type { CallLabel } from '../../hooks/use-call-labels';
import type { RosterParticipant } from '../../hooks/use-call-timeline';
import { LabelPill, SuggestedLabelPill } from './label-pills';

const FACE = 30;
const SHOWN_FACES = 4;
const NAMED = 3;

const firstName = (name: string): string => name.split(/\s+/)[0] || name;

/** "Aria, Kofi, Mira and 3 more · 1 missed it": others first, you last. */
export function peopleSummary(people: readonly RosterParticipant[]): string {
  const others = people.filter(p => !p.isSelf);
  const named = others.slice(0, NAMED).map(p => firstName(p.name));
  const rest = others.length - named.length;
  const names =
    named.length === 0
      ? 'Just you'
      : rest > 0
        ? `${named.join(', ')} and ${rest} more`
        : named.length === 1
          ? named[0]!
          : `${named.slice(0, -1).join(', ')} and ${named[named.length - 1]}`;
  const missed = others.filter(p => p.joinedAtMs === null).length;
  return missed > 0 ? `${names} · ${missed} missed it` : names;
}

/**
 * Who was on the call, as faces and a count that open the full list, and
 * the call's labels under them: applied ones, the ones AI suggests with a
 * tick to keep and a cross to dismiss, and a button to add more.
 */
export function PeopleLabelsCard({
  people,
  labels,
  suggestions,
  pendingCount,
  canEditLabels,
  onOpenPeople,
  onEditLabels,
  onKeepSuggestion,
  onDismissSuggestion,
}: {
  people: readonly RosterParticipant[];
  labels: readonly CallLabel[];
  suggestions: readonly CallLabel[];
  pendingCount: number;
  canEditLabels: boolean;
  onOpenPeople: () => void;
  onEditLabels: () => void;
  onKeepSuggestion: (id: string) => void;
  onDismissSuggestion: (id: string) => void;
}): ReactElement | null {
  const muted = useCSSVariable(cssVar('muted')) as string;
  const isDark = useIsDark();
  const card = useCSSVariable(cssVar(isDark ? 'surface' : 'background')) as string;

  const showPeople = people.length > 0;
  const showLabels =
    labels.length > 0 || suggestions.length > 0 || pendingCount > 0 || canEditLabels;
  if (!showPeople && !showLabels) return null;

  return (
    <View className='mx-4 overflow-hidden rounded-2xl bg-spaces-background dark:bg-spaces-surface'>
      {showPeople ? (
        <Pressable
          accessibilityRole='button'
          accessibilityLabel={`${people.length} people. ${peopleSummary(people)}`}
          accessibilityHint='Shows everyone on the call'
          onPress={() => {
            void haptics.buttonTap();
            onOpenPeople();
          }}
          className='min-h-[60px] flex-row items-center gap-3 py-2.5 pl-4 pr-3.5 active:opacity-pressed'
        >
          <View className='flex-row'>
            {people.slice(0, SHOWN_FACES).map((person, index) => (
              <View
                key={person.userId}
                className='rounded-full'
                style={{ marginLeft: index === 0 ? 0 : -9, borderWidth: 2, borderColor: card }}
              >
                <AvatarFace userId={person.userId} size={FACE - 4} radius={(FACE - 4) / 2} />
              </View>
            ))}
          </View>
          <View className='min-w-0 flex-1 gap-px'>
            <Text className='text-body font-spaces-medium text-spaces-foreground'>
              {people.length === 1 ? '1 person' : `${people.length} people`}
            </Text>
            <Text numberOfLines={1} className='text-body-xs font-spaces-normal text-spaces-muted'>
              {peopleSummary(people)}
            </Text>
          </View>
          <ChevronRightGlyph size={ICON_SIZE.sm} color={muted} />
        </Pressable>
      ) : null}

      {showLabels ? (
        <View
          className={cn(
            'flex-row flex-wrap items-center gap-2 px-4 pb-3.5 pt-3',
            showPeople && 'border-t border-spaces-separator',
          )}
        >
          {labels.map(label => (
            <Pressable
              key={label.id}
              accessibilityRole='button'
              accessibilityLabel={`Label ${label.name}`}
              disabled={!canEditLabels}
              onPress={() => {
                void haptics.buttonTap();
                onEditLabels();
              }}
              className='active:opacity-pressed'
            >
              <LabelPill name={label.name} />
            </Pressable>
          ))}
          {Array.from({ length: pendingCount }, (_, index) => (
            <View key={`pending-${index}`} className='h-7 w-16 rounded-full bg-spaces-fill' />
          ))}
          {canEditLabels
            ? suggestions.map(label => (
                <SuggestedLabelPill
                  key={label.id}
                  name={label.name}
                  onKeep={() => onKeepSuggestion(label.id)}
                  onDismiss={() => onDismissSuggestion(label.id)}
                />
              ))
            : null}
          {canEditLabels ? (
            <Pressable
              accessibilityRole='button'
              accessibilityLabel={labels.length > 0 ? 'Edit labels' : 'Add a label'}
              onPress={() => {
                void haptics.buttonTap();
                onEditLabels();
              }}
              className='h-7 flex-row items-center gap-1 rounded-full px-2 active:opacity-pressed'
            >
              <PlusGlyph size={ICON_SIZE.xs} color={muted} />
              <Text className='text-body-xs font-spaces-medium text-spaces-muted'>Label</Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}
