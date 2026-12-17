import { useValue } from '@legendapp/state/react';
import { useLocalSearchParams, useRouter, type Href } from 'expo-router';
import { ChevronRight } from 'lucide-react-native';
import { useMemo, type ReactElement } from 'react';
import { useCSSVariable } from 'uniwind';

import { ICON_SIZE, cssVar } from '@/src/design-system';

import { presetOf, presetRecurrence, repeatLabel, type RepeatPreset } from '../model/recurrence';
import { scheduleDraft } from '../state/schedule-draft';
import { Card, OptionRow, SchedulePage } from './schedule-parts';

const PRESETS: readonly Exclude<RepeatPreset, 'custom'>[] = [
  'none',
  'daily',
  'weekdays',
  'monthly',
];

/** The first call's start, passed by the form so the labels name its weekday. */
export function useScheduleStart(): Date {
  const { start } = useLocalSearchParams<{ start?: string }>();
  return useMemo(() => {
    const ms = Number(start);
    return Number.isFinite(ms) && ms > 0 ? new Date(ms) : new Date();
  }, [start]);
}

/**
 * How a scheduled call repeats: the web app's menu, one tap each, and Custom
 * for anything else. A preset goes straight back to the form.
 */
export function ScheduleRepeatScreen(): ReactElement {
  const router = useRouter();
  const start = useScheduleStart();
  const repeat = useValue(scheduleDraft.repeat$);
  const current = presetOf(repeat);
  const muted = useCSSVariable(cssVar('muted')) as string;

  return (
    <SchedulePage title='Repeat'>
      <Card>
        {PRESETS.map((preset, index) => (
          <OptionRow
            key={preset}
            label={repeatLabel(presetRecurrence(preset, start), start)}
            checked={current === preset}
            divided={index > 0}
            onPress={() => {
              scheduleDraft.repeat$.set(presetRecurrence(preset, start));
              router.back();
            }}
          />
        ))}
        <OptionRow
          label='Custom…'
          detail={current === 'custom' ? repeatLabel(repeat, start) : undefined}
          checked={current === 'custom'}
          trailing={<ChevronRight size={ICON_SIZE.md} color={muted} strokeWidth={2} />}
          onPress={() =>
            router.push(`/schedule-call/repeat-custom?start=${start.getTime()}` as Href, {
              dangerouslySingular: true,
            })
          }
        />
      </Card>
    </SchedulePage>
  );
}
