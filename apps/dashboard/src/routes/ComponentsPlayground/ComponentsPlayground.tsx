import { ReactElement, ReactNode, useEffect, useMemo, useState } from 'react';
import { Command } from 'cmdk';
import { Button } from '@xyne/ui/components/button';
import { ToggleGroup, ToggleGroupItem } from '@xyne/ui/components/toggle-group';
import { TooltipProvider } from '@xyne/ui/components/tooltip';
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  Columns2Icon,
  PanelBottomIcon,
  PanelLeftIcon,
  PanelRightIcon,
  SquareDashedIcon,
  ZoomInIcon,
  ZoomOutIcon,
} from 'lucide-react';
import { Dialog } from '@/components/ui/Dialog';
import { Switch } from '@/components/ui/Switch';
import { Theme, useTheme } from '@/hooks/useTheme';
import { cn } from '@/utils/classNames';
import { CANVASES } from './controls';
import { InspectToggle, InspectorProvider } from './playgrounds/inspector';
import { GROUPS, PLAYGROUNDS, PlaygroundEntry } from './registry';
import { STORIES } from './stories';
import type { ComponentStory, StoryGroup } from './stories/types';
import { Addons } from './workbench/Addons';
import { KIND_META, KindDot, sitesPhrase } from './workbench/bits';
import { Stage } from './workbench/Stage';
import {
  BEHAVIOUR,
  DECISIONS,
  MODES,
  MODE_LABEL,
  Mode,
  OVERVIEW,
  WORKBENCH,
  ZOOMS,
  usePrefs,
  useReviewed,
  useViewParams,
} from './workbench/state';
import { EMPTY_TRIAL, Trial } from './workbench/trial';
import { Tree } from './workbench/Tree';
import { BehaviourView, DecisionsView, Overview } from './workbench/Views';

/**
 * /components-playground: a review workbench for @xyne/ui, laid out like Storybook. The tree on the
 * left lists Foundations and every component with its groups of dashboard sites. The canvas shows a
 * group before the migration and now (side by side, overlay, strobe; one theme or both). The panel
 * says what changed, why and which decision ruled it, and lets a reviewer try token, scale, class
 * and prop changes on the now side. Nothing scrolls the page; each pane scrolls on its own.
 */

const THEMES: Theme[] = ['classic', 'summer_breeze', 'midnight'];

const emptyStory = (id: string): ComponentStory => ({
  id,
  status: 'planned',
  summary: '',
  groups: [],
});

const ComponentsPlayground = (): ReactElement => {
  const { theme, changeTheme } = useTheme();
  const [view, go] = useViewParams();
  const [prefs, setPrefs] = usePrefs();
  const reviewed = useReviewed();
  const [searchOpen, setSearchOpen] = useState(false);
  const [legacyCompare, setLegacyCompare] = useState(true);
  const [trials, setTrials] = useState<Record<string, Trial>>({});

  const entry: PlaygroundEntry =
    PLAYGROUNDS.find(p => p.id === view.component) ??
    PLAYGROUNDS.find(p => p.id === 'button') ??
    (PLAYGROUNDS[0] as PlaygroundEntry);
  const isFoundation = entry.group === 'foundations';
  const story = STORIES[entry.id] ?? emptyStory(entry.id);
  const group: StoryGroup | null = story.groups.find(g => g.id === view.story) ?? null;
  const storyId = group
    ? group.id
    : [BEHAVIOUR, DECISIONS, WORKBENCH].includes(view.story)
      ? view.story
      : OVERVIEW;
  const trialKey = group ? `${entry.id}/${group.id}` : '';
  const trial = trials[trialKey] ?? EMPTY_TRIAL;
  const setTrial = (t: Trial): void => setTrials(all => ({ ...all, [trialKey]: t }));

  // Stepping order: the Overview, then every group as the tree lists them (by category)
  const sequence = useMemo(() => {
    const cats: string[] = [];
    for (const g of story.groups) if (!cats.includes(g.category)) cats.push(g.category);
    return [
      OVERVIEW,
      ...cats.flatMap(c => story.groups.filter(g => g.category === c).map(g => g.id)),
    ];
  }, [story.groups]);
  const step = (dir: 1 | -1): void => {
    const i = sequence.indexOf(storyId);
    const next = sequence[(i + dir + sequence.length) % sequence.length];
    if (next) go({ component: entry.id, story: next });
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setSearchOpen(o => !o);
        return;
      }
      const t = e.target as HTMLElement | null;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (t && (t.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName))) return;
      if (isFoundation) return;
      const k = e.key.toLowerCase();
      if (k === 'j') step(1);
      else if (k === 'k') step(-1);
      else if (k >= '1' && k <= '5' && group)
        go({ mode: MODES[Number(k) - 1] as Mode }, { replace: true });
      else if (k === 'r' && group) reviewed.toggle(entry.id, group.id);
      else if (k === 't') setPrefs({ bothThemes: !prefs.bothThemes });
      else if (k === 'o') setPrefs({ outline: !prefs.outline });
      else if (k === '[') setPrefs({ sidebar: !prefs.sidebar });
      else if (k === ']') setPrefs({ panel: prefs.panel === 'hidden' ? 'right' : 'hidden' });
      else return;
      e.preventDefault();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  });

  const select = (component: string, s: string): void => go({ component, story: s });

  // ---- The canvas column -------------------------------------------------------------------------
  let canvas: ReactNode;
  if (isFoundation) {
    const { Playground } = entry;
    canvas = (
      <ScrollPage>
        <Playground compare={false} />
      </ScrollPage>
    );
  } else if (storyId === WORKBENCH) {
    const { Playground } = entry;
    canvas = (
      <>
        <div className='flex h-10 shrink-0 items-center gap-3 border-b border-border px-3 text-xs text-muted-foreground'>
          <span>The page as it was before the revamp, kept while the move finishes.</span>
          <span className='ml-auto' />
          <Switch
            checked={legacyCompare}
            onCheckedChange={setLegacyCompare}
            label='Dashboard usage'
            aria-label='Show dashboard usage'
          />
        </div>
        <ScrollPage>
          <Playground key={entry.id} compare={legacyCompare} />
        </ScrollPage>
      </>
    );
  } else if (group) {
    canvas = (
      <>
        <Toolbar
          mode={view.mode}
          onMode={m => go({ mode: m }, { replace: true })}
          prefs={prefs}
          setPrefs={setPrefs}
          onStep={step}
        />
        <Stage group={group} mode={view.mode} prefs={prefs} trial={trial} />
        <StatusBar
          group={group}
          position={sequence.indexOf(group.id)}
          total={sequence.length - 1}
          reviewedCount={reviewed.count(entry.id, story.groups)}
          groups={story.groups.length}
          tried={trial !== EMPTY_TRIAL}
        />
      </>
    );
  } else if (storyId === BEHAVIOUR) {
    canvas = <BehaviourView story={story} />;
  } else if (storyId === DECISIONS) {
    canvas = <DecisionsView story={story} />;
  } else {
    canvas = (
      <Overview
        story={story}
        name={entry.name}
        source={entry.source}
        onOpen={g => go({ component: entry.id, story: g })}
        isReviewed={g => reviewed.isReviewed(entry.id, g)}
      />
    );
  }

  const showPanel = !isFoundation && storyId !== WORKBENCH && prefs.panel !== 'hidden';
  const panel = showPanel && (
    <aside
      aria-label='Addons'
      className={cn(
        'flex min-h-0 shrink-0 flex-col bg-background',
        prefs.panel === 'right'
          ? 'w-[340px] border-l border-border'
          : 'h-[40%] border-t border-border',
      )}
    >
      <Addons
        key={`${entry.id}/${storyId}`}
        story={story}
        componentName={entry.name}
        group={group}
        trial={trial}
        onTrial={setTrial}
        reviewed={group ? reviewed.isReviewed(entry.id, group.id) : false}
        onToggleReviewed={() => group && reviewed.toggle(entry.id, group.id)}
      />
    </aside>
  );

  return (
    <TooltipProvider delay={300}>
      <InspectorProvider>
        <div
          className='flex h-screen flex-col overflow-hidden bg-background text-foreground'
          style={{ '--playground-header-h': '0px' } as React.CSSProperties}
        >
          <header className='flex h-11 shrink-0 items-center gap-2 border-b border-border px-3'>
            <Button
              variant='ghost'
              size='icon-sm'
              aria-label={prefs.sidebar ? 'Hide sidebar ([)' : 'Show sidebar ([)'}
              aria-pressed={prefs.sidebar}
              onClick={() => setPrefs({ sidebar: !prefs.sidebar })}
            >
              <PanelLeftIcon />
            </Button>
            <h1 className='text-sm font-semibold whitespace-nowrap'>Components playground</h1>
            <Crumbs
              entry={entry}
              group={group}
              storyId={storyId}
              onOverview={() => select(entry.id, OVERVIEW)}
            />
            <div className='ml-auto flex items-center gap-2'>
              <InspectToggle />
              <div className='flex gap-0.5' role='group' aria-label='Theme'>
                {THEMES.map(t => (
                  <Button
                    key={t}
                    size='sm'
                    variant={theme === t ? 'secondary' : 'ghost'}
                    aria-pressed={theme === t}
                    onClick={() => changeTheme(t)}
                    className='capitalize'
                  >
                    {t.replace('_', ' ')}
                  </Button>
                ))}
              </div>
              {!isFoundation && storyId !== WORKBENCH && (
                <div className='flex gap-0.5' role='group' aria-label='Panel position'>
                  <Button
                    variant={prefs.panel === 'right' ? 'secondary' : 'ghost'}
                    size='icon-sm'
                    aria-label='Panel on the right'
                    aria-pressed={prefs.panel === 'right'}
                    onClick={() =>
                      setPrefs({ panel: prefs.panel === 'right' ? 'hidden' : 'right' })
                    }
                  >
                    <PanelRightIcon />
                  </Button>
                  <Button
                    variant={prefs.panel === 'bottom' ? 'secondary' : 'ghost'}
                    size='icon-sm'
                    aria-label='Panel at the bottom'
                    aria-pressed={prefs.panel === 'bottom'}
                    onClick={() =>
                      setPrefs({ panel: prefs.panel === 'bottom' ? 'hidden' : 'bottom' })
                    }
                  >
                    <PanelBottomIcon />
                  </Button>
                </div>
              )}
            </div>
          </header>

          <div className='flex min-h-0 flex-1'>
            {prefs.sidebar && (
              <aside className='flex w-64 shrink-0 flex-col border-r border-border'>
                <Tree
                  stories={STORIES}
                  active={{ component: entry.id, story: storyId }}
                  onSelect={select}
                  reviewedCount={reviewed.count}
                  isReviewed={reviewed.isReviewed}
                />
              </aside>
            )}
            <div
              className={cn(
                'flex min-h-0 min-w-0 flex-1',
                prefs.panel === 'bottom' ? 'flex-col' : 'flex-row',
              )}
            >
              <main className='flex min-h-0 min-w-0 flex-1 flex-col'>{canvas}</main>
              {panel}
            </div>
          </div>

          <SearchDialog open={searchOpen} onOpenChange={setSearchOpen} onSelect={select} />
        </div>
      </InspectorProvider>
    </TooltipProvider>
  );
};

export default ComponentsPlayground;

const ScrollPage = ({ children }: { children: ReactNode }): ReactElement => (
  <div className='min-h-0 flex-1 overflow-y-auto px-4 py-5 md:px-6'>{children}</div>
);

const Crumbs = ({
  entry,
  group,
  storyId,
  onOverview,
}: {
  entry: PlaygroundEntry;
  group: StoryGroup | null;
  storyId: string;
  onOverview: () => void;
}): ReactElement => {
  const leaf =
    group?.name ??
    (
      {
        [BEHAVIOUR]: 'Behaviour changes',
        [DECISIONS]: 'Decisions',
        [WORKBENCH]: 'Full page (old)',
      } as Record<string, string>
    )[storyId];
  return (
    <nav
      aria-label='Breadcrumb'
      className='flex min-w-0 items-center gap-1.5 text-sm text-muted-foreground'
    >
      <span aria-hidden>/</span>
      {leaf ? (
        <button
          data-track-category='ComponentsPlayground'
          data-track-name='Workbench toolbar'
          type='button'
          onClick={onOverview}
          className='hover:text-foreground'
        >
          {entry.name}
        </button>
      ) : (
        <span className='text-foreground'>{entry.name}</span>
      )}
      {leaf && (
        <>
          <span aria-hidden>/</span>
          <span className='truncate text-foreground'>{leaf}</span>
        </>
      )}
    </nav>
  );
};

const Toolbar = ({
  mode,
  onMode,
  prefs,
  setPrefs,
  onStep,
}: {
  mode: Mode;
  onMode: (m: Mode) => void;
  prefs: ReturnType<typeof usePrefs>[0];
  setPrefs: ReturnType<typeof usePrefs>[1];
  onStep: (dir: 1 | -1) => void;
}): ReactElement => {
  const zi = ZOOMS.indexOf(prefs.zoom as (typeof ZOOMS)[number]);
  return (
    <div className='flex h-10 shrink-0 items-center gap-2 overflow-x-auto border-b border-border px-2 [scrollbar-width:none]'>
      <Button
        variant='ghost'
        size='icon-sm'
        aria-label='Previous group (K)'
        onClick={() => onStep(-1)}
      >
        <ChevronLeftIcon />
      </Button>
      <Button variant='ghost' size='icon-sm' aria-label='Next group (J)' onClick={() => onStep(1)}>
        <ChevronRightIcon />
      </Button>
      <Divider />
      <ToggleGroup
        size='sm'
        spacing={0}
        value={[mode]}
        onValueChange={v => {
          const next = v[0];
          if (typeof next === 'string') onMode(next as Mode);
        }}
        aria-label='Compare mode'
      >
        {MODES.map((m, i) => (
          <ToggleGroupItem
            key={m}
            value={m}
            className='px-2 text-xs'
            aria-label={`${MODE_LABEL[m]} (${i + 1})`}
          >
            {MODE_LABEL[m]}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
      {mode === 'overlay' && (
        <>
          <label className='flex items-center gap-1.5 text-xs whitespace-nowrap text-muted-foreground'>
            <input
              data-track-category='ComponentsPlayground'
              data-track-name='Workbench toolbar'
              type='checkbox'
              checked={prefs.overlayDiff}
              onChange={e => setPrefs({ overlayDiff: e.target.checked })}
              className='accent-foreground'
            />
            Difference
          </label>
          {!prefs.overlayDiff && (
            <input
              data-track-category='ComponentsPlayground'
              data-track-name='Workbench toolbar'
              type='range'
              min={0}
              max={100}
              value={prefs.overlayOpacity}
              onChange={e => setPrefs({ overlayOpacity: Number(e.target.value) })}
              aria-label='Now layer opacity'
              className='w-24 accent-foreground'
            />
          )}
        </>
      )}
      <Divider />
      <Button
        variant={prefs.bothThemes ? 'secondary' : 'ghost'}
        size='sm'
        aria-pressed={prefs.bothThemes}
        onClick={() => setPrefs({ bothThemes: !prefs.bothThemes })}
        className='text-xs'
      >
        <Columns2Icon data-icon='inline-start' />
        Both themes
      </Button>
      <Button
        variant={prefs.outline ? 'secondary' : 'ghost'}
        size='icon-sm'
        aria-pressed={prefs.outline}
        aria-label='Outline every box (O)'
        onClick={() => setPrefs({ outline: !prefs.outline })}
      >
        <SquareDashedIcon />
      </Button>
      <select
        data-track-category='ComponentsPlayground'
        data-track-name='Workbench toolbar'
        value={prefs.canvas}
        onChange={e => setPrefs({ canvas: e.target.value as (typeof CANVASES)[number] })}
        aria-label='Canvas background'
        className='h-7 rounded-md border border-border bg-background px-1.5 text-xs text-foreground'
      >
        {CANVASES.map(c => (
          <option key={c} value={c}>
            {c}
          </option>
        ))}
      </select>
      <Divider />
      <Button
        variant='ghost'
        size='icon-sm'
        aria-label='Zoom out'
        disabled={zi <= 0}
        onClick={() => setPrefs({ zoom: ZOOMS[Math.max(0, zi - 1)] ?? 1 })}
      >
        <ZoomOutIcon />
      </Button>
      <button
        data-track-category='ComponentsPlayground'
        data-track-name='Workbench toolbar'
        type='button'
        onClick={() => setPrefs({ zoom: 1 })}
        className='w-11 text-center text-xs text-muted-foreground tabular-nums hover:text-foreground'
        aria-label='Reset zoom'
      >
        {Math.round(prefs.zoom * 100)}%
      </button>
      <Button
        variant='ghost'
        size='icon-sm'
        aria-label='Zoom in'
        disabled={zi >= ZOOMS.length - 1}
        onClick={() => setPrefs({ zoom: ZOOMS[Math.min(ZOOMS.length - 1, zi + 1)] ?? 1 })}
      >
        <ZoomInIcon />
      </Button>
    </div>
  );
};

const Divider = (): ReactElement => <span aria-hidden className='h-5 w-px shrink-0 bg-border' />;

const StatusBar = ({
  group,
  position,
  total,
  reviewedCount,
  groups,
  tried,
}: {
  group: StoryGroup;
  position: number;
  total: number;
  reviewedCount: number;
  groups: number;
  tried: boolean;
}): ReactElement => (
  <div className='flex h-8 shrink-0 items-center gap-4 overflow-x-auto border-t border-border px-3 text-[11px] whitespace-nowrap text-muted-foreground [scrollbar-width:none]'>
    <span className='flex items-center gap-1.5 text-foreground'>
      <KindDot kind={group.kind} />
      {KIND_META[group.kind].label}
    </span>
    <span>
      Group {position} of {total}
    </span>
    <span>{sitesPhrase(group.sites)}</span>
    <span>
      {reviewedCount}/{groups} reviewed
    </span>
    {tried && <span className='text-status-pending'>Trying a change on Now</span>}
    <span className='ml-auto flex items-center gap-3'>
      {[
        ['J K', 'groups'],
        ['1–5', 'modes'],
        ['T', 'themes'],
        ['O', 'outline'],
        ['R', 'reviewed'],
      ].map(([k, l]) => (
        <span key={k}>
          <kbd className='rounded border border-border px-1 font-mono text-[10px]'>{k}</kbd> {l}
        </span>
      ))}
    </span>
  </div>
);

const SearchDialog = ({
  open,
  onOpenChange,
  onSelect,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSelect: (component: string, story: string) => void;
}): ReactElement => (
  <Dialog
    open={open}
    onOpenChange={onOpenChange}
    title='Search the playground'
    className='overflow-hidden p-0 sm:max-w-md'
  >
    <Command label='Search the playground' className='flex flex-col'>
      <Command.Input
        autoFocus
        placeholder='Search components and groups…'
        className='h-11 w-full border-b border-border bg-transparent px-4 text-sm outline-hidden placeholder:text-muted-foreground'
      />
      <Command.List className='max-h-96 overflow-y-auto p-2'>
        <Command.Empty className='px-3 py-6 text-center text-sm text-muted-foreground'>
          Nothing matches.
        </Command.Empty>
        {GROUPS.map(g => (
          <Command.Group
            key={g.id}
            heading={g.label}
            className='[&_[cmdk-group-heading]]:px-3 [&_[cmdk-group-heading]]:pt-2 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:text-xs [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:text-muted-foreground'
          >
            {PLAYGROUNDS.filter(p => p.group === g.id).flatMap(p => [
              <SearchItem
                key={p.id}
                value={`${p.name} ${p.description}`}
                title={p.name}
                sub={STORIES[p.id]?.summary || p.description}
                onSelect={() => {
                  onSelect(p.id, OVERVIEW);
                  onOpenChange(false);
                }}
              />,
              ...(STORIES[p.id]?.groups ?? []).map(sg => (
                <SearchItem
                  key={`${p.id}/${sg.id}`}
                  value={`${p.name} ${sg.name} ${sg.category}`}
                  title={`${p.name} · ${sg.name}`}
                  sub={sg.what}
                  onSelect={() => {
                    onSelect(p.id, sg.id);
                    onOpenChange(false);
                  }}
                />
              )),
            ])}
          </Command.Group>
        ))}
      </Command.List>
    </Command>
  </Dialog>
);

const SearchItem = ({
  value,
  title,
  sub,
  onSelect,
}: {
  value: string;
  title: string;
  sub: string;
  onSelect: () => void;
}): ReactElement => (
  <Command.Item
    value={value}
    onSelect={onSelect}
    className='flex cursor-pointer flex-col gap-0.5 rounded-md px-3 py-2 text-sm data-[selected=true]:bg-muted'
  >
    <span className='font-medium text-foreground'>{title}</span>
    <span className='truncate text-xs text-muted-foreground'>{sub}</span>
  </Command.Item>
);
