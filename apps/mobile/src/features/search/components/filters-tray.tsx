import { UserType } from '@xyne/shared';
import { ChevronRight, X } from 'lucide-react-native';
import { useEffect, useMemo, useState, type ReactElement } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import Animated, {
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import { useCSSVariable } from 'uniwind';

import { DURATION, ICON_SIZE, OPACITY, cssVar } from '@/src/design-system';
import { useUsers } from '@/src/hooks/useUsers';
import { Switch } from '@/src/ui/switch';
import { Tray } from '@/src/ui/tray';
import { TRAY_ROW_HEIGHT } from '@/src/ui/tray/parts';
import { haptics } from '@/src/utils/haptics';

import {
  appliesTo,
  channelLabel,
  dateLabel,
  filterCount,
  mentionCount,
  NO_FILTERS,
  priorityLabel,
  statusLabel,
  toggled,
  type FilterPerson,
  type FilterTab,
  type SearchFilters,
} from '../filters';
import { DateView, DayView, startDay, type DayMode } from './filter-date';
import { ChannelPicker, MentionsPicker, PeoplePicker } from './filter-pickers';
import { BoardPicker, PriorityView, StatusView } from './ticket-filters';

type TrayView =
  | 'filters'
  | 'from'
  | 'in'
  | 'with'
  | 'mentions'
  | 'date'
  | 'day'
  | 'assignee'
  | 'board'
  | 'priority'
  | 'status';

/** Senders whose messages are hidden unless bots are included. */
const AUTOMATED: ReadonlySet<string> = new Set([UserType.BOT, UserType.APP, UserType.AGENT]);

const FOOTER_BUTTON_HEIGHT = 48;
const FOOTER_PADDING_X = 20;
const FOOTER_GAP = 12;
/** Reset making way for Search, and back. */
const FOOTER_TIMING = { duration: DURATION.normal, easing: Easing.out(Easing.cubic) };

type FiltersTrayProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Which tab's search they narrow: it decides which filters are offered. */
  tab: FilterTab;
  filters: SearchFilters;
  onFiltersChange: (filters: SearchFilters) => void;
};

/**
 * What to narrow the server search to, as the dashboard offers it: who said
 * it, where, with whom, who it mentions, and when; for tickets, who has them,
 * how far they have got, how urgent and on which board; then the switches. Each
 * list opens its picker one step in, in the same card. Picks are a draft until
 * Search applies them; Reset clears the draft. Inside a picker, Reset makes way
 * and Search takes the whole footer.
 */
export function FiltersTray({
  open,
  onOpenChange,
  tab,
  filters,
  onFiltersChange,
}: FiltersTrayProps): ReactElement {
  const [view, setView] = useState<TrayView>('filters');
  const [dayMode, setDayMode] = useState<DayMode>('on');
  const [draft, setDraft] = useState<SearchFilters>(filters);
  const back = (): void => setView('filters');
  const users = useUsers();
  const automated = useMemo(
    () => new Set(users.filter(user => AUTOMATED.has(user.userType)).map(user => user.id)),
    [users],
  );

  // Each opening starts from what is applied, not from an abandoned draft.
  useEffect(() => {
    if (open) setDraft(filters);
  }, [filters, open]);

  const close = (): void => {
    setView('filters');
    onOpenChange(false);
  };

  const search = (): void => {
    void haptics.buttonTap();
    onFiltersChange(draft);
    close();
  };

  const update = (change: (current: SearchFilters) => Partial<SearchFilters>): void =>
    setDraft(current => ({ ...current, ...change(current) }));

  // As on the dashboard: asking for a bot's messages asks for bots' messages.
  const toggleFrom = (person: FilterPerson): void =>
    update(current => {
      const adding = !current.from.some(existing => existing.id === person.id);
      return {
        from: toggled(current.from, person),
        ...(adding && automated.has(person.id) && appliesTo('includeBots', tab)
          ? { includeBots: true }
          : {}),
      };
    });

  return (
    <Tray.Root
      open={open}
      onOpenChange={next => {
        if (!next) setView('filters');
        onOpenChange(next);
      }}
      view={view}
      onViewChange={next => setView(next as TrayView)}
      defaultView='filters'
    >
      <Tray.Content>
        <Tray.Body>
          <Tray.View name='filters' style={{ flexShrink: 1 }}>
            <FiltersView
              tab={tab}
              filters={draft}
              onOpen={setView}
              onChange={change => update(() => change)}
              onClose={close}
            />
          </Tray.View>
          <Tray.View name='from' style={{ flexShrink: 1 }}>
            <PeoplePicker title='From' chosen={draft.from} onToggle={toggleFrom} onBack={back} />
          </Tray.View>
          <Tray.View name='in' style={{ flexShrink: 1 }}>
            <ChannelPicker
              chosen={draft.in}
              onToggle={channel => update(current => ({ in: toggled(current.in, channel) }))}
              onBack={back}
            />
          </Tray.View>
          <Tray.View name='with' style={{ flexShrink: 1 }}>
            <PeoplePicker
              title='With'
              chosen={draft.with}
              onToggle={person => update(current => ({ with: toggled(current.with, person) }))}
              onBack={back}
            />
          </Tray.View>
          <Tray.View name='mentions' style={{ flexShrink: 1 }}>
            <MentionsPicker
              chosen={{
                people: draft.mentionPeople,
                channels: draft.mentionChannels,
                groups: draft.mentionGroups,
              }}
              onTogglePerson={person =>
                update(current => ({ mentionPeople: toggled(current.mentionPeople, person) }))
              }
              onToggleChannel={channel =>
                update(current => ({ mentionChannels: toggled(current.mentionChannels, channel) }))
              }
              onToggleGroup={group =>
                update(current => ({ mentionGroups: toggled(current.mentionGroups, group) }))
              }
              onBack={back}
            />
          </Tray.View>
          <Tray.View name='date' style={{ flexShrink: 1 }}>
            <DateView
              chosen={draft.date}
              onPreset={date => {
                update(() => ({ date }));
                back();
              }}
              onDayMode={mode => {
                setDayMode(mode);
                update(current => ({ date: startDay(mode, current.date) }));
                setView('day');
              }}
              onBack={back}
            />
          </Tray.View>
          <Tray.View name='assignee' style={{ flexShrink: 1 }}>
            <PeoplePicker
              title='Assignee'
              chosen={draft.assignees}
              onToggle={person =>
                update(current => ({ assignees: toggled(current.assignees, person) }))
              }
              onBack={back}
            />
          </Tray.View>
          <Tray.View name='board' style={{ flexShrink: 1 }}>
            <BoardPicker
              chosen={draft.boards}
              onToggle={board => update(current => ({ boards: toggled(current.boards, board) }))}
              onBack={back}
            />
          </Tray.View>
          <Tray.View name='priority' style={{ flexShrink: 1 }}>
            <PriorityView
              chosen={draft.priority}
              onPick={priority => {
                update(() => ({ priority }));
                back();
              }}
              onBack={back}
            />
          </Tray.View>
          <Tray.View name='status' style={{ flexShrink: 1 }}>
            <StatusView
              chosen={draft.statuses}
              onToggle={status =>
                update(current => ({
                  statuses: current.statuses.includes(status)
                    ? current.statuses.filter(existing => existing !== status)
                    : [...current.statuses, status],
                }))
              }
              onBack={back}
            />
          </Tray.View>
          <Tray.View name='day' style={{ flexShrink: 1 }}>
            <DayView
              mode={dayMode}
              date={draft.date}
              onChange={date => update(() => ({ date }))}
              onBack={() => setView('date')}
            />
          </Tray.View>
        </Tray.Body>
        <Tray.Footer>
          <FiltersFooter
            picking={view !== 'filters'}
            canReset={filterCount(draft) > 0}
            onReset={() => setDraft(NO_FILTERS)}
            onSearch={search}
          />
        </Tray.Footer>
      </Tray.Content>
    </Tray.Root>
  );
}

function names(items: readonly { label: string }[], none: string): string {
  if (items.length === 0) return none;
  if (items.length === 1) return items[0]!.label;
  return `${items[0]!.label} +${items.length - 1}`;
}

function FiltersView({
  tab,
  filters,
  onOpen,
  onChange,
  onClose,
}: {
  tab: FilterTab;
  filters: SearchFilters;
  onOpen: (view: TrayView) => void;
  onChange: (change: Partial<SearchFilters>) => void;
  onClose: () => void;
}): ReactElement {
  const foreground = useCSSVariable(cssVar('foreground')) as string;
  const mentions = mentionCount(filters);
  return (
    <View className='px-5 pt-5'>
      <View className='flex-row items-center justify-between pb-4'>
        <Text className='text-h3 font-spaces-semibold text-spaces-foreground'>Filters</Text>
        <Pressable
          accessibilityRole='button'
          accessibilityLabel='Close'
          hitSlop={10}
          onPress={() => {
            void haptics.buttonTap();
            onClose();
          }}
        >
          <X size={ICON_SIZE.lg} color={foreground} strokeWidth={2} />
        </Pressable>
      </View>
      <View className='h-px bg-spaces-separator' />
      <View className='pt-1'>
        <FilterRow
          label='From'
          value={names(filters.from, 'Anyone')}
          onPress={() => onOpen('from')}
        />
        <FilterRow
          label='In'
          value={names(
            filters.in.map(channel => ({ label: channelLabel(channel) })),
            'Anywhere',
          )}
          onPress={() => onOpen('in')}
        />
        {appliesTo('with', tab) ? (
          <FilterRow
            label='With'
            value={names(filters.with, 'Anyone')}
            onPress={() => onOpen('with')}
          />
        ) : null}
        {appliesTo('mentions', tab) ? (
          <FilterRow
            label='Mentions'
            value={mentions === 0 ? 'Anyone' : `${mentions} chosen`}
            onPress={() => onOpen('mentions')}
          />
        ) : null}
        <FilterRow label='Date' value={dateLabel(filters.date)} onPress={() => onOpen('date')} />
        {appliesTo('assignee', tab) ? (
          <FilterRow
            label='Assignee'
            value={names(filters.assignees, 'Anyone')}
            onPress={() => onOpen('assignee')}
          />
        ) : null}
        {appliesTo('status', tab) ? (
          <FilterRow
            label='Status'
            value={names(
              filters.statuses.map(status => ({ label: statusLabel(status) })),
              'Any',
            )}
            onPress={() => onOpen('status')}
          />
        ) : null}
        {appliesTo('priority', tab) ? (
          <FilterRow
            label='Priority'
            value={priorityLabel(filters.priority)}
            onPress={() => onOpen('priority')}
          />
        ) : null}
        {appliesTo('board', tab) ? (
          <FilterRow
            label='Board'
            value={names(filters.boards, 'Any')}
            onPress={() => onOpen('board')}
          />
        ) : null}
      </View>
      <View className='my-1 h-px bg-spaces-separator' />
      <ToggleRow
        label='Only my channels'
        value={filters.onlyMyChannels}
        onValueChange={onlyMyChannels => onChange({ onlyMyChannels })}
      />
      <ToggleRow
        label='Exact match'
        value={filters.exactMatch}
        onValueChange={exactMatch => onChange({ exactMatch })}
      />
      {appliesTo('includeBots', tab) ? (
        <ToggleRow
          label='Include bots'
          value={filters.includeBots}
          onValueChange={includeBots => onChange({ includeBots })}
        />
      ) : null}
      {appliesTo('showArchived', tab) ? (
        <ToggleRow
          label='Show archived'
          value={filters.showArchived}
          onValueChange={showArchived => onChange({ showArchived })}
        />
      ) : null}
    </View>
  );
}

function ToggleRow({
  label,
  value,
  onValueChange,
}: {
  label: string;
  value: boolean;
  onValueChange: (value: boolean) => void;
}): ReactElement {
  return (
    <View className='flex-row items-center justify-between' style={{ height: TRAY_ROW_HEIGHT }}>
      <Text className='text-h4 font-spaces-medium text-spaces-foreground'>{label}</Text>
      <Switch value={value} onValueChange={onValueChange} accessibilityLabel={label} />
    </View>
  );
}

/** A filter's name, and what it is set to at the end of the line. */
function FilterRow({
  label,
  value,
  onPress,
}: {
  label: string;
  value: string;
  onPress: () => void;
}): ReactElement {
  const muted = useCSSVariable(cssVar('muted')) as string;
  return (
    <Pressable
      accessibilityRole='button'
      accessibilityLabel={`${label}: ${value}`}
      onPress={() => {
        void haptics.buttonTap();
        onPress();
      }}
      className='flex-row items-center gap-3 active:opacity-pressed'
      style={{ height: TRAY_ROW_HEIGHT }}
    >
      <Text className='text-h4 font-spaces-medium text-spaces-foreground'>{label}</Text>
      <Text
        numberOfLines={1}
        className='ml-auto shrink text-body-sm font-spaces-normal text-spaces-muted'
      >
        {value}
      </Text>
      <ChevronRight size={ICON_SIZE.sm} color={muted} strokeWidth={2} />
    </Pressable>
  );
}

/**
 * Reset and Search, pinned under every view. In a picker, Reset narrows to
 * nothing and fades, and Search, which takes what is left, grows into its
 * room; back on the list, Reset returns. One width animates, once per view
 * change, so the layout cost is a single view's.
 */
function FiltersFooter({
  picking,
  canReset,
  onReset,
  onSearch,
}: {
  picking: boolean;
  canReset: boolean;
  onReset: () => void;
  onSearch: () => void;
}): ReactElement {
  const accent = useCSSVariable(cssVar('accent')) as string;
  const rowWidth = useSharedValue(0);
  const hidden = useSharedValue(picking ? 1 : 0);

  useEffect(() => {
    hidden.set(withTiming(picking ? 1 : 0, FOOTER_TIMING));
  }, [hidden, picking]);

  const resetAnimatedStyle = useAnimatedStyle(() => {
    const half = Math.max(0, (rowWidth.get() - FOOTER_GAP) / 2);
    const shown = 1 - hidden.get();
    return {
      width: half * shown,
      marginRight: FOOTER_GAP * shown,
      opacity: shown,
    };
  });

  return (
    <View
      style={styles.footer}
      onLayout={event => rowWidth.set(event.nativeEvent.layout.width - FOOTER_PADDING_X * 2)}
    >
      <Animated.View style={[styles.resetClip, resetAnimatedStyle]}>
        <Pressable
          accessibilityRole='button'
          accessibilityState={{ disabled: !canReset }}
          disabled={!canReset || picking}
          onPress={() => {
            void haptics.selection();
            onReset();
          }}
          className='bg-spaces-surface'
          style={[styles.button, !canReset && styles.dim]}
        >
          <Text numberOfLines={1} className='text-body font-spaces-semibold text-spaces-foreground'>
            Reset
          </Text>
        </Pressable>
      </Animated.View>
      <Pressable
        accessibilityRole='button'
        onPress={onSearch}
        style={[styles.button, styles.search, { backgroundColor: accent }]}
      >
        <Text className='text-body font-spaces-semibold text-spaces-accent-foreground'>Search</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  footer: {
    flexDirection: 'row',
    paddingHorizontal: FOOTER_PADDING_X,
    paddingTop: 8,
    paddingBottom: 16,
  },
  resetClip: { overflow: 'hidden' },
  button: {
    height: FOOTER_BUTTON_HEIGHT,
    borderRadius: FOOTER_BUTTON_HEIGHT / 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  search: { flex: 1 },
  dim: { opacity: OPACITY.disabled },
});
