import DateTimePicker, { type DateTimePickerEvent } from '@react-native-community/datetimepicker';
import { useRouter, type Href } from 'expo-router';
import { useState, type ReactElement } from 'react';
import { Platform, Pressable, Text, View } from 'react-native';

import { StepButton } from '@/src/features/people-picker';
import { SegmentedControl } from '@/src/ui/segmented-control';
import { toast } from '@/src/ui/toast';
import { cn } from '@/src/utils/cn';
import { haptics } from '@/src/utils/haptics';

import {
  DAY_OPTIONS,
  MAX_INTERVAL,
  MAX_OCCURRENCES,
  getWeekdayOccurrence,
  presetOf,
  presetRecurrence,
  recurrenceProblem,
  repeatLabel,
  toggleDay,
  type Recurrence,
  type RecurrenceFrequency,
  type SeriesEndsType,
} from '../model/recurrence';
import { startOfDay } from '../model/schedule';
import { scheduleDraft } from '../state/schedule-draft';
import { useScheduleStart } from './schedule-repeat-screen';
import { Card, Footnote, OptionRow, SchedulePage, SectionLabel, Stepper } from './schedule-parts';

const SCHEDULE_FORM_HREF = '/schedule-call' as Href;

const DAY_NAMES: Record<string, string> = {
  SU: 'Sunday',
  MO: 'Monday',
  TU: 'Tuesday',
  WE: 'Wednesday',
  TH: 'Thursday',
  FR: 'Friday',
  SA: 'Saturday',
};

const UNITS: Record<RecurrenceFrequency, [one: string, many: string]> = {
  DAY: ['Day', 'Days'],
  WEEK: ['Week', 'Weeks'],
  MONTH: ['Month', 'Months'],
};

/**
 * A repeat the presets don't cover, as the web app's Custom panel builds it:
 * every N days, weeks or months; which weekdays, or which day of the month;
 * and when it ends. Done goes back to the form, past the Repeat screen.
 */
export function ScheduleCustomRepeatScreen(): ReactElement {
  const router = useRouter();
  const start = useScheduleStart();
  const startDay = startOfDay(start);
  // Opens on the series being edited, or on weekly on the start's weekday.
  const [draft, setDraft] = useState<Recurrence>(() => {
    const current = scheduleDraft.repeat$.peek();
    return current && presetOf(current) !== 'none'
      ? current
      : (presetRecurrence('custom', start) as Recurrence);
  });
  const [pickingEnd, setPickingEnd] = useState(false);
  const update = (patch: Partial<Recurrence>): void =>
    setDraft(current => ({ ...current, ...patch }));

  const nth = getWeekdayOccurrence(start);
  // The picker opens on a month after the first call, or on the end already picked.
  const endValue =
    draft.endsOn ?? new Date(startDay.getFullYear(), startDay.getMonth() + 1, startDay.getDate());

  const pickEnds = (ends: SeriesEndsType): void => {
    update({ ends, ...(ends === 'on' && !draft.endsOn ? { endsOn: endValue } : {}) });
    setPickingEnd(ends === 'on');
  };

  const onEndPicked = (event: DateTimePickerEvent, date?: Date): void => {
    if (Platform.OS === 'android') setPickingEnd(false);
    if (event.type === 'set' && date) update({ endsOn: startOfDay(date) });
  };

  const done = (): void => {
    const problem = recurrenceProblem(draft, startDay);
    if (problem) {
      void haptics.error();
      toast.warning({ id: 'schedule-repeat-problem', title: problem });
      return;
    }
    scheduleDraft.repeat$.set(draft);
    router.dismissTo(SCHEDULE_FORM_HREF);
  };

  return (
    <SchedulePage
      title='Custom repeat'
      footer={<StepButton icon='done' accessibilityLabel='Done' onPress={done} />}
    >
      <SectionLabel>Repeat every</SectionLabel>
      <Card>
        <View className='min-h-[56px] flex-row items-center gap-3 px-4 py-2'>
          <Stepper
            value={draft.interval}
            min={1}
            max={MAX_INTERVAL}
            onChange={interval => update({ interval })}
            accessibilityLabel={`Every ${draft.interval}`}
          />
          <View className='flex-1'>
            <SegmentedControl
              options={(Object.keys(UNITS) as RecurrenceFrequency[]).map(id => ({
                id,
                label: UNITS[id][draft.interval === 1 ? 0 : 1],
              }))}
              value={draft.frequency}
              onValueChange={frequency =>
                update({
                  frequency,
                  // Weekly needs a day; it starts on the first call's.
                  ...(frequency === 'WEEK' && draft.days.length === 0
                    ? { days: presetRecurrence('custom', start)?.days ?? [] }
                    : {}),
                })
              }
              accessibilityLabel='Repeat unit'
            />
          </View>
        </View>
      </Card>

      {draft.frequency === 'WEEK' ? (
        <>
          <SectionLabel>On</SectionLabel>
          <Card>
            <View className='flex-row justify-between px-4 py-3'>
              {DAY_OPTIONS.map(({ key, label }) => {
                const on = draft.days.includes(key);
                return (
                  <Pressable
                    key={key}
                    accessibilityRole='checkbox'
                    accessibilityState={{ checked: on }}
                    accessibilityLabel={DAY_NAMES[key]}
                    onPress={() => {
                      void haptics.selection();
                      update({ days: toggleDay(draft.days, key) });
                    }}
                    className={cn(
                      'h-10 w-10 items-center justify-center rounded-full active:opacity-pressed',
                      on ? 'bg-spaces-accent' : 'bg-spaces-fill',
                    )}
                  >
                    <Text
                      className={cn(
                        'text-body font-spaces-semibold',
                        on ? 'text-spaces-accent-foreground' : 'text-spaces-foreground',
                      )}
                    >
                      {label}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          </Card>
          {draft.days.length === 0 ? (
            <Footnote tone='danger'>Select at least one day</Footnote>
          ) : null}
        </>
      ) : null}

      {draft.frequency === 'MONTH' ? (
        <>
          <SectionLabel>On</SectionLabel>
          <Card>
            <OptionRow
              label={`Monthly on day ${start.getDate()}`}
              checked={draft.monthlyType === 'monthly_day'}
              divided={false}
              onPress={() => update({ monthlyType: 'monthly_day' })}
            />
            <OptionRow
              label={`Monthly on the ${nth.ordinalWord} ${nth.weekday}`}
              checked={draft.monthlyType === 'monthly_nth_weekday'}
              onPress={() => update({ monthlyType: 'monthly_nth_weekday' })}
            />
          </Card>
        </>
      ) : null}

      <SectionLabel>Ends</SectionLabel>
      <Card>
        <OptionRow
          label='Never'
          checked={draft.ends === 'never'}
          divided={false}
          onPress={() => pickEnds('never')}
        />
        <OptionRow
          label='On a date'
          detail={
            draft.ends === 'on' && draft.endsOn
              ? draft.endsOn.toLocaleDateString('en-GB', {
                  weekday: 'short',
                  day: 'numeric',
                  month: 'short',
                  year: 'numeric',
                })
              : undefined
          }
          checked={draft.ends === 'on'}
          onPress={() => pickEnds('on')}
        />
        {pickingEnd && Platform.OS === 'ios' ? (
          <DateTimePicker
            value={endValue}
            mode='date'
            display='inline'
            minimumDate={startDay}
            onChange={onEndPicked}
          />
        ) : null}
        <OptionRow
          label='After'
          checked={draft.ends === 'after'}
          onPress={() => pickEnds('after')}
        />
        {draft.ends === 'after' ? (
          <View className='flex-row items-center gap-3 px-4 pb-3'>
            <Stepper
              value={draft.count}
              min={1}
              max={MAX_OCCURRENCES}
              onChange={count => update({ count })}
              accessibilityLabel={`After ${draft.count} calls`}
            />
            <Text className='text-body font-spaces-normal text-spaces-muted'>
              {draft.count === 1 ? 'occurrence' : 'occurrences'}
            </Text>
          </View>
        ) : null}
      </Card>
      <Footnote>{repeatLabel(draft, start)}</Footnote>

      {pickingEnd && Platform.OS === 'android' ? (
        <DateTimePicker
          value={endValue}
          mode='date'
          display='calendar'
          minimumDate={startDay}
          onChange={onEndPicked}
        />
      ) : null}
    </SchedulePage>
  );
}
