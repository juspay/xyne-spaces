import type { ReactElement } from 'react';
import { X } from 'lucide-react';
import {
  DEPENDENCY_FILTER_SELECTION,
  useDependencyHighlightStore,
} from './dependencyHighlightStore';
import { TRACE_TONE } from './DependencyTraceOverlay';

const Swatch = ({ className }: { className: string }): ReactElement => (
  <span className={`size-3 rounded-[3px] ${className}`} aria-hidden />
);

/**
 * Explains the trace while it is on screen, and is the way out of it. Tickets that are not part of
 * the trace are dimmed, so the clear button is always one click away. Escape does the same.
 */
export const DependencyTraceLegend = (): ReactElement | null => {
  const selectedId = useDependencyHighlightStore(state => state.selectedId);
  const relatedIds = useDependencyHighlightStore(state => state.relatedIds);
  const hiddenCount = useDependencyHighlightStore(state => state.hiddenCount);
  const clear = useDependencyHighlightStore(state => state.clear);
  if (!selectedId || selectedId === DEPENDENCY_FILTER_SELECTION) return null;
  const onScreen = [...relatedIds].filter(id =>
    document.querySelector(`[data-dependency-ticket="${CSS.escape(id)}"]`),
  ).length;
  const total = relatedIds.size + hiddenCount;
  return (
    <div
      role='status'
      className='fixed bottom-4 left-1/2 z-50 flex max-w-[calc(100vw-2rem)] -translate-x-1/2 flex-col gap-2 rounded-xl border border-border bg-popover px-4 py-2.5 text-xs text-popover-foreground shadow-lg'
      data-testid='dependency-trace-legend'
    >
      <div className='flex flex-wrap items-center gap-x-4 gap-y-1.5'>
        <span className='flex items-center gap-1.5'>
          <Swatch className='bg-foreground' /> This ticket
        </span>
        <span className='flex items-center gap-1.5'>
          <Swatch className='bg-red-500' /> Holding it up
        </span>
        <span className='flex items-center gap-1.5'>
          <Swatch className='bg-sky-500' /> Waiting on it
        </span>
        <span className='text-muted-foreground'>Arrows point to the ticket being held</span>
        <button
          type='button'
          className='ml-auto flex items-center gap-1 rounded-md border border-border px-2 py-1 font-medium hover:bg-accent'
          data-track-category='Dependencies'
          data-track-name='ClearTrace'
          onClick={clear}
        >
          <X className='size-3' aria-hidden /> Clear
        </button>
      </div>
      <div className='flex flex-wrap items-center gap-x-4 gap-y-1 text-muted-foreground'>
        {(Object.keys(TRACE_TONE) as (keyof typeof TRACE_TONE)[]).map(tone => (
          <span key={tone} className='flex items-center gap-1.5'>
            <svg width='22' height='6' aria-hidden>
              <line
                x1='1'
                y1='3'
                x2='21'
                y2='3'
                stroke={TRACE_TONE[tone].colour}
                strokeWidth='3'
                strokeLinecap='round'
                {...(TRACE_TONE[tone].dash ? { strokeDasharray: '5 4' } : {})}
              />
            </svg>
            {TRACE_TONE[tone].label}
          </span>
        ))}
        <span>
          {onScreen} of {total} related {total === 1 ? 'ticket is' : 'tickets are'} on this screen
          {hiddenCount > 0 ? ` (${hiddenCount} restricted)` : ''}
        </span>
      </div>
    </div>
  );
};
