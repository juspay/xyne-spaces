import DateTimePicker, { type DateTimePickerEvent } from '@react-native-community/datetimepicker';
import { Check, ChevronRight } from 'lucide-react-native';
import { useState, type ReactElement } from 'react';
import { Platform, Pressable, ScrollView, Text, View } from 'react-native';
import { useCSSVariable } from 'uniwind';

import { ICON_SIZE, cssVar } from '@/src/design-system';
import { DATE_RANGE_OPTIONS } from '@/src/features/global-search/utils/filter-model';
import { BackHeader, OptionRow } from '@/src/ui/tray/parts';
import { cn } from '@/src/utils/cn';
import { haptics } from '@/src/utils/haptics';

import { dayLabel, type DateFilter } from '../filters';

/** The days of one's own: on one, before one, after one, or between two. */
export type DayMode = 'on' | 'before' | 'after' | 'between';

const DAY_MODES: readonly { mode: DayMode; label: string }[] = [
  { mode: 'on', label: 'On a day' },
  { mode: 'before', label: 'Before a day' },
  { mode: 'after', label: 'After a day' },
  { mode: 'between', label: 'Between two days' },
];

const DAY_MS = 24 * 60 * 60 * 1000;

export function toIsoDay(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${month}-${day}`;
}

function fromIsoDay(iso: string): Date {
  const [year, month, day] = iso.split('-').map(Number);
  return year && month && day ? new Date(year, month - 1, day) : new Date();
}

/** Which of the four a custom date is. */
export function dayModeOf(date: DateFilter): DayMode | null {
  if (date.kind !== 'custom') return null;
  if (date.after && date.before) return date.after === date.before ? 'on' : 'between';
  return date.after ? 'after' : 'before';
}

/** A custom date in `mode`, starting from what was set, or from today. */
export function startDay(mode: DayMode, current: DateFilter): DateFilter {
  const today = toIsoDay(new Date());
  const previous = current.kind === 'custom' ? current.after || current.before : today;
  switch (mode) {
    case 'on':
      return { kind: 'custom', after: previous, before: previous };
    case 'before':
      return { kind: 'custom', after: '', before: previous };
    case 'after':
      return { kind: 'custom', after: previous, before: '' };
    case 'between': {
      const weekAgo = toIsoDay(new Date(Date.now() - 6 * DAY_MS));
      return current.kind === 'custom' && current.after && current.before
        ? current
        : { kind: 'custom', after: weekAgo, before: today };
    }
  }
}

/** The presets, then the days of one's own, each opening its day picker. */
export function DateView({
  chosen,
  onPreset,
  onDayMode,
  onBack,
}: {
  chosen: DateFilter;
  onPreset: (date: DateFilter) => void;
  onDayMode: (mode: DayMode) => void;
  onBack: () => void;
}): ReactElement {
  const accent = useCSSVariable(cssVar('accent')) as string;
  const muted = useCSSVariable(cssVar('muted')) as string;
  const tick = <Check size={ICON_SIZE.md} color={accent} strokeWidth={2.5} />;
  const chosenPreset =
    chosen.kind === 'preset' ? chosen.keyword : chosen.kind === 'any' ? '' : null;
  const chosenMode = dayModeOf(chosen);
  return (
    <View className='px-3 pb-3 pt-4' style={{ flexShrink: 1 }}>
      <BackHeader title='Date' onBack={onBack} />
      <ScrollView bounces={false} showsVerticalScrollIndicator={false} style={{ flexShrink: 1 }}>
        {DATE_RANGE_OPTIONS.map(option => {
          const selected = option.value === chosenPreset;
          return (
            <OptionRow
              key={option.value || 'any'}
              label={option.label}
              highlighted={selected}
              {...(selected ? { trailing: tick } : {})}
              onPress={() =>
                onPreset(
                  option.value === '' ? { kind: 'any' } : { kind: 'preset', keyword: option.value },
                )
              }
            />
          );
        })}
        <Text className='px-3 pb-1 pt-3 text-body-sm font-spaces-normal text-spaces-muted'>
          Choose days
        </Text>
        {DAY_MODES.map(({ mode, label }) => {
          const selected = mode === chosenMode;
          return (
            <OptionRow
              key={mode}
              label={label}
              highlighted={selected}
              trailing={
                selected ? tick : <ChevronRight size={ICON_SIZE.sm} color={muted} strokeWidth={2} />
              }
              onPress={() => onDayMode(mode)}
            />
          );
        })}
      </ScrollView>
    </View>
  );
}

const DAY_TITLES: Record<DayMode, string> = {
  on: 'On a day',
  before: 'Before a day',
  after: 'After a day',
  between: 'Between two days',
};

/**
 * The day, or the two days, of a custom date. Each is a field that opens the
 * platform's date picker: a dialog on Android, inline on iOS. Days between
 * are kept in order, so the end is never before the start.
 */
export function DayView({
  mode,
  date,
  onChange,
  onBack,
}: {
  mode: DayMode;
  date: DateFilter;
  onChange: (date: DateFilter) => void;
  onBack: () => void;
}): ReactElement {
  const custom = date.kind === 'custom' ? date : { after: '', before: '' };
  const [editing, setEditing] = useState<'start' | 'end' | null>(
    Platform.OS === 'ios' ? 'start' : null,
  );

  const fields: { key: 'start' | 'end'; label: string; value: string }[] =
    mode === 'between'
      ? [
          { key: 'start', label: 'From', value: custom.after },
          { key: 'end', label: 'To', value: custom.before },
        ]
      : [{ key: 'start', label: 'Day', value: mode === 'before' ? custom.before : custom.after }];

  const set = (field: 'start' | 'end', iso: string): void => {
    if (mode === 'on') return onChange({ kind: 'custom', after: iso, before: iso });
    if (mode === 'before') return onChange({ kind: 'custom', after: '', before: iso });
    if (mode === 'after') return onChange({ kind: 'custom', after: iso, before: '' });
    const after = field === 'start' ? iso : custom.after;
    const before = field === 'end' ? iso : custom.before;
    onChange({
      kind: 'custom',
      after: after <= before ? after : before,
      before: after <= before ? before : after,
    });
  };

  const pick = (event: DateTimePickerEvent, picked?: Date): void => {
    const field = editing;
    if (Platform.OS === 'android') setEditing(null);
    if (event.type !== 'set' || !picked || !field) return;
    void haptics.selection();
    set(field, toIsoDay(picked));
  };

  const editingValue = fields.find(field => field.key === editing)?.value;

  return (
    <View className='px-3 pb-3 pt-4' style={{ flexShrink: 1 }}>
      <BackHeader title={DAY_TITLES[mode]} onBack={onBack} />
      <View className='gap-2'>
        {fields.map(field => (
          <Pressable
            key={field.key}
            accessibilityRole='button'
            accessibilityLabel={`${field.label}: ${field.value ? dayLabel(field.value) : 'not set'}`}
            onPress={() => {
              void haptics.buttonTap();
              setEditing(field.key);
            }}
            className={cn(
              'rounded-2xl px-4 py-3',
              editing === field.key ? 'bg-spaces-surface' : 'border border-spaces-border',
            )}
          >
            <Text className='text-body-xs font-spaces-normal text-spaces-muted'>{field.label}</Text>
            <Text className='mt-0.5 text-body font-spaces-normal text-spaces-foreground'>
              {field.value ? dayLabel(field.value) : 'Choose a day'}
            </Text>
          </Pressable>
        ))}
      </View>
      {editing !== null ? (
        <DateTimePicker
          value={editingValue ? fromIsoDay(editingValue) : new Date()}
          mode='date'
          display={Platform.OS === 'ios' ? 'inline' : 'default'}
          maximumDate={new Date()}
          onChange={pick}
        />
      ) : null}
    </View>
  );
}
