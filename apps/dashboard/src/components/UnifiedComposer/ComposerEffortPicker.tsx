import {
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
  type ReactElement,
  type ReactNode,
} from 'react';
import { RotateLeft } from '@xyne/icons';
import { cn } from '@/utils/classNames';
import type { ThinkingLevel } from '../Composer/Composer.types';

/** How hard the model thinks. Auto (null) is the agent's own setting — the AI composer's stops. */
export const THINKING_LEVELS: Array<{ value: ThinkingLevel | null; label: string }> = [
  { value: null, label: 'Auto' },
  { value: 'off', label: 'Off' },
  { value: 'minimal', label: 'Minimal' },
  { value: 'low', label: 'Low' },
  { value: 'medium', label: 'Medium' },
  { value: 'high', label: 'High' },
];

/** The slider's stops, lightest first. Auto (null) is not a stop: it is what reset returns to. */
const STOPS = THINKING_LEVELS.filter(
  (l): l is { value: ThinkingLevel; label: string } => l.value !== null,
);
/** Where the thumb rests while effort is Auto. */
const AUTO_INDEX = Math.max(
  0,
  STOPS.findIndex(s => s.value === 'medium'),
);

// One blue, re-picked per surface. Midnight sets data-theme, not Tailwind's `.dark` class.
const ACCENT_TEXT =
  'text-[oklch(0.5_0.22_264)] [[data-theme=midnight]_&]:text-[oklch(0.72_0.144_264)]';
export const ACCENT_FILL =
  'bg-[oklch(0.52_0.22_264)] [[data-theme=midnight]_&]:bg-[oklch(0.6_0.2_264)]';

/**
 * The effort section of the model control: "Effort" and the current level (with a reset
 * to Auto) above a stepped slider. Changes apply as the thumb moves.
 */
export function EffortSlider({
  value,
  onChange,
  trailing,
}: {
  value: ThinkingLevel | null;
  onChange: (next: ThinkingLevel | null) => void;
  /** Shown at the end of the label row (the model control puts its Fast switch here). */
  trailing?: ReactNode;
}): ReactElement {
  const [dragging, setDragging] = useState(false);
  const trackRef = useRef<HTMLDivElement>(null);
  const isAuto = value === null;
  const index = isAuto
    ? AUTO_INDEX
    : Math.max(
        0,
        STOPS.findIndex(s => s.value === value),
      );
  const label = isAuto ? 'Auto' : (STOPS[index]?.label ?? 'Auto');
  const last = STOPS.length - 1;
  const percent = last > 0 ? (index / last) * 100 : 0;

  const setIndex = (i: number): void => {
    const stop = STOPS[Math.min(last, Math.max(0, i))];
    if (stop && stop.value !== value) onChange(stop.value);
  };

  const indexAt = (clientX: number): number => {
    const rect = trackRef.current?.getBoundingClientRect();
    if (!rect || rect.width === 0) return index;
    // The thumb's centre travels between the track's rounded ends, inset by its radius.
    const inset = rect.height / 2;
    const ratio = (clientX - rect.left - inset) / Math.max(1, rect.width - inset * 2);
    return Math.round(Math.min(1, Math.max(0, ratio)) * last);
  };

  const onPointerDown = (e: PointerEvent<HTMLDivElement>): void => {
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragging(true);
    setIndex(indexAt(e.clientX));
  };
  const onPointerMove = (e: PointerEvent<HTMLDivElement>): void => {
    if (dragging) setIndex(indexAt(e.clientX));
  };
  const endDrag = (): void => setDragging(false);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>): void => {
    const step: Record<string, number> = {
      ArrowRight: 1,
      ArrowUp: 1,
      ArrowLeft: -1,
      ArrowDown: -1,
    };
    if (e.key in step) {
      e.preventDefault();
      setIndex(index + (step[e.key] ?? 0));
    } else if (e.key === 'Home') {
      e.preventDefault();
      setIndex(0);
    } else if (e.key === 'End') {
      e.preventDefault();
      setIndex(last);
    }
  };

  return (
    <div className='px-4 pb-3.5 pt-1.5'>
      <div className='flex h-8 items-center gap-1.5'>
        {/* Label and value share a baseline; the row's controls centre on it. */}
        <span className='flex items-baseline gap-2'>
          <span className='text-[13px] font-medium text-muted-foreground'>Effort</span>
          <span
            aria-live='polite'
            className={cn('text-sm', isAuto ? 'text-foreground' : ACCENT_TEXT)}
          >
            {label}
          </span>
        </span>
        {!isAuto && (
          <button
            type='button'
            aria-label='Reset effort to Auto'
            title='Reset to Auto'
            onClick={() => onChange(null)}
            className='relative grid size-6 place-items-center rounded-full text-muted-foreground transition-[color,background-color] duration-150 before:absolute before:-inset-1.5 [@media(hover:hover)]:hover:bg-secondary [@media(hover:hover)]:hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-foreground/30'
            data-track-category='Composer'
            data-track-name='effort-reset'
          >
            <RotateLeft className='size-3.5' aria-hidden />
          </button>
        )}
        {trailing && <div className='ms-auto'>{trailing}</div>}
      </div>
      <div className='pt-2'>
        <div
          ref={trackRef}
          role='slider'
          tabIndex={0}
          aria-label='Effort'
          aria-valuemin={0}
          aria-valuemax={last}
          aria-valuenow={index}
          aria-valuetext={label}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
          onKeyDown={onKeyDown}
          className='relative h-6 cursor-pointer touch-none select-none rounded-full bg-secondary outline-hidden before:absolute before:-inset-y-2 before:inset-x-0 focus-visible:ring-2 focus-visible:ring-foreground/30'
        >
          {/* Fill: runs from the left end to the thumb's centre, plus the thumb's own radius. */}
          <div
            aria-hidden
            className={cn(
              'absolute inset-y-0 left-0 rounded-full',
              isAuto ? 'bg-foreground/10' : ACCENT_FILL,
              !dragging && 'transition-[width] duration-200 ease-out',
            )}
            style={{ width: `calc(1.5rem + (100% - 1.5rem) * ${percent / 100})` }}
          />
          {STOPS.map((stop, i) => (
            <span
              key={stop.label}
              aria-hidden
              className={cn(
                'pointer-events-none absolute top-1/2 size-1 -translate-x-1/2 -translate-y-1/2 rounded-full',
                i <= index && !isAuto ? 'bg-white/45' : 'bg-foreground/20',
                i === index && 'opacity-0',
              )}
              style={{ left: `calc(0.75rem + (100% - 1.5rem) * ${last > 0 ? i / last : 0})` }}
            />
          ))}
          <span
            aria-hidden
            className={cn(
              'pointer-events-none absolute top-1/2 size-6 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white shadow-[0_1px_3px_rgba(0,0,0,0.18),0_0_0_0.5px_rgba(0,0,0,0.08)]',
              !dragging && 'transition-[left] duration-200 ease-out',
            )}
            style={{ left: `calc(0.75rem + (100% - 1.5rem) * ${percent / 100})` }}
          />
        </div>
      </div>
    </div>
  );
}
