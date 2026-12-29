import { ReactElement, ReactNode, useEffect, useRef, useState } from 'react';
import { cn } from '@/utils/classNames';
import type { Canvas } from '../controls';
import type { KnobValues, StoryGroup } from '../stories/types';
import type { Mode, Prefs } from './state';
import { Trial, trialStyle, useTrialClasses } from './trial';

/**
 * The canvas for one group: its before and now renders in the chosen mode. Side by side puts them
 * next to each other; Overlay stacks now on before (by default as a difference blend, so only what
 * moved lights up); Strobe swaps them every 600 ms. "Both themes" repeats the view in Classic and
 * Midnight, each scoped with data-theme. The trial only ever touches the now side.
 */

const CANVAS_CLASS: Record<Canvas, string> = {
  background: 'bg-background',
  muted: 'bg-muted',
  checkerboard:
    'bg-background bg-[conic-gradient(var(--color-muted)_25%,transparent_0_50%,var(--color-muted)_0_75%,transparent_0)] bg-size-[16px_16px]',
};

// Outline mode draws every box edge inside the stage (a scoped rule: a class can't reach every descendant cheaply)
const OUTLINE_CSS =
  '[data-stage-outline] * { outline: 1px solid hsl(var(--primary) / 0.45); outline-offset: -1px; }';

export const knobValues = (group: StoryGroup, trial: Trial): KnobValues => ({
  ...Object.fromEntries((group.knobs ?? []).map(k => [k.id, k.default])),
  ...trial.knobs,
});

export const renderNow = (group: StoryGroup, knobs: KnobValues): ReactNode =>
  typeof group.now === 'function' ? group.now(knobs) : group.now;

interface StageProps {
  group: StoryGroup;
  mode: Mode;
  prefs: Prefs;
  trial: Trial;
}

const THEMES = [
  { id: 'classic', label: 'Classic' },
  { id: 'midnight', label: 'Midnight' },
] as const;

export const Stage = ({ group, mode, prefs, trial }: StageProps): ReactElement => {
  const themes = prefs.bothThemes ? THEMES : [null];
  return (
    <div
      className={cn(
        'grid min-h-0 flex-1 gap-px bg-border',
        prefs.bothThemes ? 'grid-cols-2' : 'grid-cols-1',
      )}
    >
      {prefs.outline && <style>{OUTLINE_CSS}</style>}
      {themes.map(t => (
        <ThemeColumn
          key={t?.id ?? 'page'}
          theme={t}
          group={group}
          mode={mode}
          prefs={prefs}
          trial={trial}
        />
      ))}
    </div>
  );
};

const ThemeColumn = ({
  theme,
  group,
  mode,
  prefs,
  trial,
}: StageProps & { theme: (typeof THEMES)[number] | null }): ReactElement => {
  const before = <PaneBody group={group} side='before' prefs={prefs} trial={trial} />;
  const now = <PaneBody group={group} side='now' prefs={prefs} trial={trial} />;
  let body: ReactElement;
  if (mode === 'side') {
    body = (
      <div className='grid min-h-0 flex-1 grid-rows-2 gap-px bg-border @min-[720px]:grid-cols-2 @min-[720px]:grid-rows-1'>
        <Pane label='Before'>{before}</Pane>
        <Pane label='Now' accent>
          {now}
        </Pane>
      </div>
    );
  } else if (mode === 'before') {
    body = <Pane label='Before'>{before}</Pane>;
  } else if (mode === 'now') {
    body = (
      <Pane label='Now' accent>
        {now}
      </Pane>
    );
  } else if (mode === 'overlay') {
    body = (
      <Pane
        label={
          prefs.overlayDiff
            ? 'Overlay · difference: only what moved lights up'
            : 'Overlay · now over before'
        }
      >
        <div className='isolate grid h-full w-full'>
          <div className='[grid-area:1/1]'>{before}</div>
          <div
            className={cn('[grid-area:1/1]', prefs.overlayDiff && 'mix-blend-difference')}
            style={{ opacity: prefs.overlayDiff ? 1 : prefs.overlayOpacity / 100 }}
          >
            {now}
          </div>
        </div>
      </Pane>
    );
  } else {
    body = <Strobe before={before} now={now} />;
  }
  return (
    <div
      data-theme={theme?.id}
      className='@container flex min-h-0 min-w-0 flex-col bg-background text-foreground'
    >
      {theme && (
        <div className='border-b border-border px-3 py-1 text-[11px] font-medium text-muted-foreground'>
          {theme.label}
        </div>
      )}
      {body}
    </div>
  );
};

const Pane = ({
  label,
  accent,
  children,
}: {
  label: string;
  accent?: boolean;
  children: ReactNode;
}): ReactElement => (
  <div className='relative flex min-h-0 min-w-0 flex-1 flex-col bg-background'>
    <span
      className={cn(
        'pointer-events-none absolute top-2 left-3 z-10 text-[11px] font-medium',
        accent ? 'text-foreground' : 'text-muted-foreground',
      )}
    >
      {label}
    </span>
    {children}
  </div>
);

const Strobe = ({ before, now }: { before: ReactNode; now: ReactNode }): ReactElement => {
  const [showNow, setShowNow] = useState(false);
  const [paused, setPaused] = useState(false);
  useEffect(() => {
    if (paused) return undefined;
    const id = window.setInterval(() => setShowNow(v => !v), 600);
    return () => window.clearInterval(id);
  }, [paused]);
  return (
    <Pane label={showNow ? 'Strobe · now' : 'Strobe · before'} accent={showNow}>
      <button
        data-track-category='ComponentsPlayground'
        data-track-name='Workbench strobe'
        type='button'
        onClick={() => setPaused(p => !p)}
        className='absolute top-1.5 right-3 z-10 rounded-md border border-border bg-background px-2 py-0.5 text-[11px] text-muted-foreground hover:text-foreground'
      >
        {paused ? 'Resume' : 'Pause'}
      </button>
      <div className='grid h-full w-full'>
        <div className={cn('[grid-area:1/1]', showNow && 'invisible')}>{before}</div>
        <div className={cn('[grid-area:1/1]', !showNow && 'invisible')}>{now}</div>
      </div>
    </Pane>
  );
};

/** One render, on the chosen canvas, zoomed; the now side carries the trial. */
const PaneBody = ({
  group,
  side,
  prefs,
  trial,
}: {
  group: StoryGroup;
  side: 'before' | 'now';
  prefs: Prefs;
  trial: Trial;
}): ReactElement => {
  const ref = useRef<HTMLDivElement>(null);
  useTrialClasses(ref, side === 'now' ? trial.classes : '');
  const wide = group.stage === 'wide';
  return (
    <div
      data-inspect-root
      className={cn('h-full min-h-0 w-full overflow-auto', CANVAS_CLASS[prefs.canvas])}
      style={side === 'now' ? trialStyle(trial) : undefined}
    >
      <div
        className={cn('flex min-h-full w-full items-center justify-center px-8 pt-9 pb-8')}
        data-stage-outline={prefs.outline ? '' : undefined}
        style={{ zoom: prefs.zoom }}
      >
        <div
          ref={ref}
          data-capture={side}
          className={cn(
            wide ? 'w-full max-w-3xl' : 'flex flex-wrap items-center justify-center gap-3',
          )}
        >
          {side === 'before' ? group.before : renderNow(group, knobValues(group, trial))}
        </div>
      </div>
    </div>
  );
};
