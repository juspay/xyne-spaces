import { ReactElement, ReactNode, useEffect, useState } from 'react';
import { Command } from 'cmdk';
import { Button } from '@xyne/ui/components/button';
import { ToggleGroup, ToggleGroupItem } from '@xyne/ui/components/toggle-group';
import { TooltipProvider } from '@xyne/ui/components/tooltip';
import {
  ArrowLeft,
  ArrowRight,
  CheckTickCircle,
  CheckTickSingle,
  LayoutGridTwoVertical,
  SearchDefaultZoomIn,
  SearchDefaultZoomOut,
  SidebarDefault,
  SquareDashed,
  Tools,
} from '@xyne/icons';
import { Dialog } from '@/components/ui/Dialog';
import { Switch } from '@/components/ui/Switch';
import { Theme, useTheme } from '@/hooks/useTheme';
import { CANVASES } from './controls';
import { InspectToggle, InspectorProvider } from './playgrounds/inspector';
import { GROUPS, PLAYGROUNDS, PlaygroundEntry } from './registry';
import { STORIES } from './stories';
import type { ComponentStory, StoryGroup } from './stories/types';
import { GroupPanel } from './workbench/Addons';
import { KIND_META, KindDot, sitesPhrase } from './workbench/bits';
import { BlockId, blockOf, reviewSequence } from './workbench/review';
import { Stage } from './workbench/Stage';
import {
  BEHAVIOUR,
  DECISIONS,
  MODES,
  MODE_LABEL,
  Mode,
  OVERVIEW,
  Prefs,
  WORKBENCH,
  ZOOMS,
  usePrefs,
  useReviewed,
  useViewParams,
} from './workbench/state';
import { EMPTY_TRIAL, Trial, isEmptyTrial } from './workbench/trial';
import { Tree } from './workbench/Tree';
import { Home, Overview } from './workbench/Views';

/**
 * /components-playground: the @xyne/ui review workbench. It opens on every component as a card.
 * A component opens on "What to review": how it moved onto the package, then its groups of
 * dashboard sites in blocks, most important first. A group opens calm: before and now side by
 * side, what changed and why, where it is used, the decision. Compare modes, themes, outline,
 * zoom, Try and Tokens wait under one Tools toggle that is remembered.
 */

const THEMES: Theme[] = ['classic', 'summer_breeze', 'midnight'];

/** Tools closed: the stage shows the plain page, whatever the tools were last set to. */
const CALM: Partial<Prefs> = { bothThemes: false, outline: false, zoom: 1, canvas: 'background' };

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
  const [focus, setFocus] = useState<{ id: BlockId; n: number } | null>(() =>
    view.story === BEHAVIOUR
      ? { id: 'works', n: 0 }
      : view.story === DECISIONS
        ? { id: 'decisions', n: 0 }
        : null,
  );

  // A link that names a compare mode other than side by side opens the tools it needs
  useEffect(() => {
    if (view.mode !== 'side' && !prefs.tools) setPrefs({ tools: true });
    // Only on arrival
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const entry: PlaygroundEntry | null = PLAYGROUNDS.find(p => p.id === view.component) ?? null;
  const isFoundation = entry?.group === 'foundations';
  const story = entry ? (STORIES[entry.id] ?? emptyStory(entry.id)) : null;
  const group: StoryGroup | null = story?.groups.find(g => g.id === view.story) ?? null;
  const isOldPage = view.story === WORKBENCH;
  const sequence = story ? reviewSequence(story) : [];
  const position = group ? sequence.findIndex(g => g.id === group.id) : -1;
  const trialKey = group && entry ? `${entry.id}/${group.id}` : '';
  const trial = prefs.tools ? (trials[trialKey] ?? EMPTY_TRIAL) : EMPTY_TRIAL;
  const setTrial = (t: Trial): void => setTrials(all => ({ ...all, [trialKey]: t }));
  const mode: Mode = prefs.tools ? view.mode : 'side';

  const openComponent = (id: string): void => {
    setFocus(null);
    go({ component: id, story: OVERVIEW });
  };
  const openGroup = (id: string): void => {
    if (entry) go({ component: entry.id, story: id });
  };
  const openBlock = (component: string, block: BlockId): void => {
    go({ component, story: OVERVIEW });
    setFocus(f => ({ id: block, n: (f?.n ?? 0) + 1 }));
  };
  const goHome = (): void => go({ component: null, story: OVERVIEW, mode: 'side' });
  const step = (dir: 1 | -1): void => {
    if (!entry || !sequence.length) return;
    const next =
      position < 0 ? (dir === 1 ? sequence[0] : sequence.at(-1)) : sequence[position + dir];
    // Past either end goes back to the overview
    go({ component: entry.id, story: next?.id ?? OVERVIEW });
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
      const k = e.key.toLowerCase();
      if (k === '[') setPrefs({ sidebar: !prefs.sidebar });
      else if (!entry || isFoundation || isOldPage) return;
      else if (k === 'j') step(1);
      else if (k === 'k') step(-1);
      else if (k === 'r' && group) reviewed.toggle(entry.id, group.id);
      else if (k === 'escape' && group) go({ story: OVERVIEW });
      else if (!group) return;
      else if (k === '.') setPrefs({ tools: !prefs.tools });
      else if (!prefs.tools) return;
      else if (k >= '1' && k <= '5') go({ mode: MODES[Number(k) - 1] as Mode }, { replace: true });
      else if (k === 't') setPrefs({ bothThemes: !prefs.bothThemes });
      else if (k === 'o') setPrefs({ outline: !prefs.outline });
      else return;
      e.preventDefault();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  });

  // ---- The main column ---------------------------------------------------------------------------
  let main: ReactNode;
  if (!entry || !story) {
    main = (
      <Home
        entries={PLAYGROUNDS.filter(p => p.group !== 'foundations')}
        foundations={PLAYGROUNDS.filter(p => p.group === 'foundations')}
        stories={STORIES}
        reviewedCount={reviewed.count}
        onOpen={openComponent}
      />
    );
  } else if (isFoundation) {
    const { Playground } = entry;
    main = (
      <ScrollPage>
        <Playground compare={false} />
      </ScrollPage>
    );
  } else if (isOldPage) {
    const { Playground } = entry;
    main = (
      <>
        <div className='flex h-10 shrink-0 items-center gap-3 border-b border-border px-4 text-xs text-muted-foreground'>
          <span>The page as it was before the review workbench, kept while the move finishes.</span>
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
    const isReviewed = reviewed.isReviewed(entry.id, group.id);
    const block = blockOf(story, group.id);
    main = (
      <>
        <div className='flex h-14 shrink-0 items-center gap-3 border-b border-border px-4'>
          <div className='flex min-w-0 flex-col'>
            <h2 className='truncate text-base font-semibold text-foreground'>{group.name}</h2>
            <p className='flex items-center gap-1.5 text-xs text-muted-foreground'>
              <KindDot kind={group.kind} />
              {KIND_META[group.kind].label}
              <span aria-hidden>·</span>
              {sitesPhrase(group.sites)}
              {position >= 0 && (
                <>
                  <span aria-hidden>·</span>
                  {position + 1} of {sequence.length} to review
                </>
              )}
            </p>
          </div>
          <div className='ml-auto flex items-center gap-2'>
            <Button
              variant={prefs.tools ? 'secondary' : 'ghost'}
              size='sm'
              aria-pressed={prefs.tools}
              onClick={() => setPrefs({ tools: !prefs.tools })}
              title='Compare modes, themes, outline, zoom, Try a change (.)'
              data-track-category='ComponentsPlayground'
              data-track-name='Workbench tools toggle'
            >
              <Tools data-icon='inline-start' />
              Tools
            </Button>
            <span aria-hidden className='h-5 w-px bg-border' />
            <Button
              variant='ghost'
              size='icon-sm'
              aria-label='Previous (K)'
              onClick={() => step(-1)}
            >
              <ArrowLeft />
            </Button>
            <Button
              variant={isReviewed ? 'secondary' : 'outline'}
              size='sm'
              onClick={() => reviewed.toggle(entry.id, group.id)}
              title='Mark reviewed (R)'
              data-track-category='ComponentsPlayground'
              data-track-name='Toggle reviewed'
            >
              {isReviewed ? (
                <CheckTickCircle data-icon='inline-start' className='text-status-success' />
              ) : (
                <CheckTickSingle data-icon='inline-start' />
              )}
              {isReviewed ? 'Reviewed' : 'Mark reviewed'}
            </Button>
            <Button size='sm' onClick={() => step(1)} title='Next (J)'>
              {position === sequence.length - 1 ? 'Back to overview' : 'Next'}
              <ArrowRight data-icon='inline-end' />
            </Button>
          </div>
        </div>
        {prefs.tools && (
          <Toolbar
            mode={view.mode}
            onMode={m => go({ mode: m }, { replace: true })}
            prefs={prefs}
            setPrefs={setPrefs}
          />
        )}
        <div className='flex min-h-0 flex-1'>
          <div className='flex min-h-0 min-w-0 flex-1 flex-col'>
            <Stage
              group={group}
              mode={mode}
              prefs={prefs.tools ? prefs : { ...prefs, ...CALM }}
              trial={trial}
            />
            {prefs.tools && !isEmptyTrial(trial) && (
              <p className='shrink-0 border-t border-border px-4 py-1.5 text-xs text-status-pending'>
                Trying a change on Now. Nothing is written to the package or the dashboard.
              </p>
            )}
          </div>
          <aside
            aria-label={block ? `${block.title}: details` : 'Details'}
            className='flex w-[340px] shrink-0 flex-col border-l border-border bg-background'
          >
            <GroupPanel
              key={`${entry.id}/${group.id}`}
              story={story}
              componentName={entry.name}
              group={group}
              tools={prefs.tools}
              trial={trial}
              onTrial={setTrial}
            />
          </aside>
        </div>
      </>
    );
  } else {
    main = (
      <Overview
        story={story}
        entry={entry}
        focus={focus}
        onOpen={openGroup}
        onOldPage={() => go({ component: entry.id, story: WORKBENCH })}
        isReviewed={g => reviewed.isReviewed(entry.id, g)}
        reviewed={reviewed.count(entry.id, story.groups)}
      />
    );
  }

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
              <SidebarDefault />
            </Button>
            <Crumbs
              entry={entry}
              group={group}
              isOldPage={isOldPage}
              onHome={goHome}
              onOverview={() => entry && openComponent(entry.id)}
            />
            <div className='ml-auto flex items-center gap-2'>
              {isFoundation && <InspectToggle />}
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
            </div>
          </header>

          <div className='flex min-h-0 flex-1'>
            {prefs.sidebar && (
              <aside className='flex w-60 shrink-0 flex-col border-r border-border'>
                <Tree
                  stories={STORIES}
                  active={{
                    component: entry?.id ?? null,
                    block: story && group ? (blockOf(story, group.id)?.id ?? null) : null,
                  }}
                  onHome={goHome}
                  onComponent={openComponent}
                  onBlock={openBlock}
                  onSearch={() => setSearchOpen(true)}
                  reviewedCount={reviewed.count}
                />
              </aside>
            )}
            <main className='flex min-h-0 min-w-0 flex-1 flex-col'>{main}</main>
          </div>

          <SearchDialog
            open={searchOpen}
            onOpenChange={setSearchOpen}
            onSelect={(c, s) => go({ component: c, story: s })}
          />
        </div>
      </InspectorProvider>
    </TooltipProvider>
  );
};

export default ComponentsPlayground;

const ScrollPage = ({ children }: { children: ReactNode }): ReactElement => (
  <div className='min-h-0 flex-1 overflow-y-auto px-4 py-5 md:px-6'>{children}</div>
);

const CrumbButton = ({
  onClick,
  children,
}: {
  onClick: () => void;
  children: ReactNode;
}): ReactElement => (
  <button
    data-track-category='ComponentsPlayground'
    data-track-name='Workbench crumbs'
    type='button'
    onClick={onClick}
    className='whitespace-nowrap hover:text-foreground'
  >
    {children}
  </button>
);

const Crumbs = ({
  entry,
  group,
  isOldPage,
  onHome,
  onOverview,
}: {
  entry: PlaygroundEntry | null;
  group: StoryGroup | null;
  isOldPage: boolean;
  onHome: () => void;
  onOverview: () => void;
}): ReactElement => {
  const leaf = group?.name ?? (isOldPage ? 'Full page (before)' : null);
  return (
    <nav
      aria-label='Breadcrumb'
      className='flex min-w-0 items-center gap-1.5 text-sm text-muted-foreground'
    >
      {entry ? (
        <CrumbButton onClick={onHome}>Components playground</CrumbButton>
      ) : (
        <span className='font-semibold whitespace-nowrap text-foreground'>
          Components playground
        </span>
      )}
      {entry && (
        <>
          <span aria-hidden>/</span>
          {leaf ? (
            <CrumbButton onClick={onOverview}>{entry.name}</CrumbButton>
          ) : (
            <span className='text-foreground'>{entry.name}</span>
          )}
        </>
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
}: {
  mode: Mode;
  onMode: (m: Mode) => void;
  prefs: Prefs;
  setPrefs: (patch: Partial<Prefs>) => void;
}): ReactElement => {
  const zi = ZOOMS.indexOf(prefs.zoom as (typeof ZOOMS)[number]);
  return (
    <div className='flex h-10 shrink-0 items-center gap-2 overflow-x-auto border-b border-border bg-muted/30 px-3 [scrollbar-width:none]'>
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
            Only show what moved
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
        title='Both themes (T)'
      >
        <LayoutGridTwoVertical data-icon='inline-start' />
        Both themes
      </Button>
      <Button
        variant={prefs.outline ? 'secondary' : 'ghost'}
        size='icon-sm'
        aria-pressed={prefs.outline}
        aria-label='Outline every box (O)'
        onClick={() => setPrefs({ outline: !prefs.outline })}
      >
        <SquareDashed />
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
        <SearchDefaultZoomOut />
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
        <SearchDefaultZoomIn />
      </Button>
      <Divider />
      <InspectToggle />
      <span className='ml-auto pl-3 text-[11px] whitespace-nowrap text-muted-foreground'>
        1–5 modes · T themes · O outline
      </span>
    </div>
  );
};

const Divider = (): ReactElement => <span aria-hidden className='h-5 w-px shrink-0 bg-border' />;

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
