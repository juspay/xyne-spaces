import { memo, type ReactElement } from 'react';
import Svg, { Circle, G, Path } from 'react-native-svg';
import { useCSSVariable } from 'uniwind';

import { ICON_SIZE, cssVar, type SemanticRole } from '@/src/design-system/tokens';

/* Signal, alert, status and progress icons by Hugeicons (MIT); the check by
 * Health Icons (resolvetosavelives/healthicons, MIT); the cancel by Material
 * Symbols (Google, Apache 2.0). */

const SIZE = ICON_SIZE.sm;

/** Each signal bar's outline, as the Hugeicons signal icons draw it, shortest first. */
const SIGNAL_BARS = [
  'M5.5 19c.466 0 .699 0 .883-.076a1 1 0 0 0 .54-.541C7 18.199 7 17.966 7 17.5v-4c0-.466 0-.699-.076-.883a1 1 0 0 0-.541-.54C6.199 12 5.966 12 5.5 12m0 7c-.466 0-.699 0-.883-.076a1 1 0 0 1-.54-.541C4 18.199 4 17.966 4 17.5v-4c0-.466 0-.699.076-.883a1 1 0 0 1 .541-.54C4.801 12 5.034 12 5.5 12',
  'M12 19c.466 0 .699 0 .883-.076a1 1 0 0 0 .54-.541c.077-.184.077-.417.077-.883v-8c0-.466 0-.699-.076-.883a1 1 0 0 0-.541-.54C12.699 8 12.466 8 12 8m0 11c-.466 0-.699 0-.883-.076a1 1 0 0 1-.54-.541c-.077-.184-.077-.417-.077-.883v-8c0-.466 0-.699.076-.883a1 1 0 0 1 .541-.54C11.301 8 11.534 8 12 8',
  'M18.5 19c.466 0 .699 0 .883-.076a1 1 0 0 0 .54-.541c.077-.184.077-.417.077-.883v-11c0-.466 0-.699-.076-.883a1 1 0 0 0-.541-.54C19.199 5 18.966 5 18.5 5m0 14c-.466 0-.699 0-.883-.076a1 1 0 0 1-.54-.541C17 18.199 17 17.966 17 17.5v-11c0-.466 0-.699.076-.883a1 1 0 0 1 .541-.54C17.801 5 18.034 5 18.5 5',
] as const;
/** How strong a bar the priority has not reached is drawn. */
const UNLIT_OPACITY = 0.35;

const ALERT =
  'M13.925 21h-3.85c-4.63 0-6.945 0-7.799-1.506c-.853-1.506.331-3.503 2.7-7.495L6.9 8.753C9.176 4.918 10.313 3 12 3s2.824 1.918 5.1 5.753L19.023 12c2.369 3.992 3.553 5.989 2.7 7.495C20.87 21 18.555 21 13.924 21M12 9v4';
const ALERT_DOT = 'M12.125 16.75H12m.25 0a.25.25 0 1 1-.5 0a.25.25 0 0 1 .5 0';

/** High and critical share the danger colour; critical's alert sets it apart. */
const PRIORITY: Readonly<Record<string, { lit: number; role: SemanticRole }>> = {
  LOW: { lit: 1, role: 'success' },
  MEDIUM: { lit: 2, role: 'warning' },
  HIGH: { lit: 3, role: 'danger' },
  CRITICAL: { lit: 0, role: 'danger' },
};

/** Whether a priority has an icon: one of the four, in any case. */
export function isTicketPriority(priority: string | null | undefined): boolean {
  return (priority ?? '').toUpperCase() in PRIORITY;
}

/**
 * A ticket's priority in its colour: rising bars filled as far as the
 * priority goes and the rest left faint, or an alert for critical. Nothing for
 * no priority or an unknown one.
 */
export const TicketPriorityIcon = memo(function TicketPriorityIcon({
  priority,
  size = SIZE,
}: {
  priority: string | null | undefined;
  size?: number;
}): ReactElement | null {
  const spec = PRIORITY[(priority ?? '').toUpperCase()];
  const color = useCSSVariable(cssVar(spec?.role ?? 'success')) as string;
  if (!spec) return null;

  if (spec.lit === 0) {
    return (
      <Svg width={size} height={size} viewBox='0 0 24 24' fill='none'>
        <G stroke={color} strokeLinecap='round' strokeLinejoin='round' strokeWidth={1.5}>
          <Path d={ALERT} />
          <Path d={ALERT_DOT} />
        </G>
      </Svg>
    );
  }
  return (
    <Svg width={size} height={size} viewBox='0 0 24 24' fill='none'>
      {SIGNAL_BARS.map((d, index) => {
        const lit = index < spec.lit;
        return (
          <Path
            key={d}
            d={d}
            fill={lit ? color : 'none'}
            stroke={color}
            strokeOpacity={lit ? 1 : UNLIT_OPACITY}
            strokeLinecap='round'
            strokeLinejoin='round'
            strokeWidth={1.5}
          />
        );
      })}
    </Svg>
  );
});

/** The progress slices, a quarter to three quarters, from the top clockwise. */
const SLICES = [
  'M19.5 12A7.5 7.5 0 0 0 12 4.5V12z',
  'M12 4.5a7.5 7.5 0 0 1 0 15z',
  'M12 4.5A7.5 7.5 0 1 1 4.5 12H12z',
] as const;
const RING = 'M22 12c0 5.523-4.477 10-10 10S2 17.523 2 12S6.477 2 12 2s10 4.477 10 10';
const CHECK =
  'M24 44c11.046 0 20-8.954 20-20S35.046 4 24 4S4 12.954 4 24s8.954 20 20 20m10.742-26.33a1 1 0 1 0-1.483-1.34L21.28 29.567l-6.59-6.291a1 1 0 0 0-1.382 1.446l7.334 7l.743.71l.689-.762z';
const CANCEL =
  'm12 13.4l2.9 2.9q.275.275.7.275t.7-.275t.275-.7t-.275-.7L13.4 12l2.9-2.9q.275-.275.275-.7t-.275-.7t-.7-.275t-.7.275L12 10.6L9.1 7.7q-.275-.275-.7-.275t-.7.275t-.275.7t.275.7l2.9 2.9l-2.9 2.9q-.275.275-.275.7t.275.7t.7.275t.7-.275zm0 8.6q-2.075 0-3.9-.788t-3.175-2.137T2.788 15.9T2 12t.788-3.9t2.137-3.175T8.1 2.788T12 2t3.9.788t3.175 2.137T21.213 8.1T22 12t-.788 3.9t-2.137 3.175t-3.175 2.138T12 22';

type Status = 'TODO' | 'STARTED' | 'PAUSED' | 'COMPLETED' | 'CANCELLED';

/** Paused is muted: stopped, its ring still showing how far it got. */
const STATUS_ROLE: Readonly<Record<Status, SemanticRole>> = {
  TODO: 'subtle',
  STARTED: 'warning',
  PAUSED: 'muted',
  COMPLETED: 'success',
  CANCELLED: 'danger',
};
/** How far a started or paused ticket reads when its place on the board is not known. */
const DEFAULT_PROGRESS: Readonly<Record<'STARTED' | 'PAUSED', number>> = {
  STARTED: 0.25,
  PAUSED: 0.5,
};

function statusOf(status: string | null | undefined): Status {
  const value = (status ?? '').toUpperCase();
  return value in STATUS_ROLE ? (value as Status) : 'TODO';
}

/** Which slice a share of the way through the board shows: a quarter, a half or three quarters. */
export function progressSlice(progress: number): 0 | 1 | 2 {
  if (progress < 0.5) return 0;
  if (progress < 0.75) return 1;
  return 2;
}

type BoardStage = {
  name?: string | null | undefined;
  defaultTicketStatusV2?: string | null | undefined;
};

/**
 * How far through its board a ticket's stage is, as the dashboard reckons it:
 * its place among the stages that are neither to-do nor cancelled, in board
 * order. Null when the stage is not one of those.
 */
export function stageProgress(
  stages: readonly BoardStage[] | null | undefined,
  stageName: string | null | undefined,
): number | null {
  const working = (stages ?? []).filter(
    stage => stage.defaultTicketStatusV2 !== 'TODO' && stage.defaultTicketStatusV2 !== 'CANCELLED',
  );
  const index = working.findIndex(stage => stage.name === stageName);
  return index < 0 ? null : (index + 1) / working.length;
}

/** Each board stage's status and how far through the board it is, by stage name. */
export type StageMark = { status: string | null; progress: number | null };

export function stageMarks(
  stages: readonly BoardStage[] | null | undefined,
): Readonly<Record<string, StageMark>> {
  const marks: Record<string, StageMark> = {};
  for (const stage of stages ?? []) {
    if (!stage.name || stage.name in marks) continue;
    marks[stage.name] = {
      status: stage.defaultTicketStatusV2 ?? null,
      progress: stageProgress(stages, stage.name),
    };
  }
  return marks;
}

/**
 * A ticket's status in its colour: a dashed ring to do, a ring filling with
 * progress while started or paused, a check when completed and a cross when
 * cancelled. An unknown status reads as to do. `progress` (0 to 1, from
 * `stageProgress`) sets the fill; without it started shows a quarter and
 * paused a half.
 */
export const TicketStatusIcon = memo(function TicketStatusIcon({
  status,
  progress,
  size = SIZE,
}: {
  status: string | null | undefined;
  progress?: number | null | undefined;
  size?: number;
}): ReactElement {
  const value = statusOf(status);
  const color = useCSSVariable(cssVar(STATUS_ROLE[value])) as string;

  if (value === 'COMPLETED') {
    return (
      <Svg width={size} height={size} viewBox='0 0 48 48'>
        <Path fill={color} fillRule='evenodd' clipRule='evenodd' d={CHECK} />
      </Svg>
    );
  }
  if (value === 'CANCELLED') {
    return (
      <Svg width={size} height={size} viewBox='0 0 24 24'>
        <Path fill={color} d={CANCEL} />
      </Svg>
    );
  }
  if (value === 'TODO') {
    return (
      <Svg width={size} height={size} viewBox='0 0 24 24' fill='none'>
        <Path
          d={RING}
          stroke={color}
          strokeDasharray='4 4'
          strokeLinecap='round'
          strokeLinejoin='round'
          strokeWidth={1.5}
        />
      </Svg>
    );
  }
  const slice = SLICES[progressSlice(progress ?? DEFAULT_PROGRESS[value])];
  return (
    <Svg width={size} height={size} viewBox='0 0 24 24' fill='none'>
      <Circle cx={12} cy={12} r={10} stroke={color} strokeWidth={1.5} />
      <Path fill={color} d={slice} />
    </Svg>
  );
});
