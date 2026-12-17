import { ReactElement, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Command } from 'cmdk';
import { Button } from '@xyne/ui/components/button';
import { MenuIcon, PanelLeftIcon, SearchIcon } from 'lucide-react';
import { Dialog } from '@/components/ui/Dialog';
import { Drawer } from '@/components/ui/Drawer';
import { Switch } from '@/components/ui/Switch';
import { Theme, useTheme } from '@/hooks/useTheme';
import { PlaygroundNav, useNavPrefs } from './PlaygroundNav';
import { InspectToggle, InspectorProvider } from './playgrounds/inspector';
import { DEFAULT_PLAYGROUND, GROUPS, PLAYGROUNDS } from './registry';

const THEMES: Theme[] = ['classic', 'summer_breeze', 'midnight'];

const DESKTOP_QUERY = '(min-width: 768px)';
const useIsDesktop = (): boolean => {
  const [match, setMatch] = useState(() => window.matchMedia(DESKTOP_QUERY).matches);
  useEffect(() => {
    const mq = window.matchMedia(DESKTOP_QUERY);
    const onChange = (): void => setMatch(mq.matches);
    mq.addEventListener('change', onChange);
    return (): void => mq.removeEventListener('change', onChange);
  }, []);
  return match;
};

/**
 * /components-playground: what @xyne/ui follows (Foundations: type, sizes, color tokens) and every
 * component with settings to try its props, variants and sizes against the live dashboard tokens.
 * Pages switch from the sidebar or ⌘K; "Inspect tokens" shows which color token paints each part
 * of a preview. The sidebar folds away for full width, and is a bottom drawer on phones.
 */
const ComponentsPlayground = (): ReactElement => {
  const { theme, changeTheme } = useTheme();
  const [params, setParams] = useSearchParams();
  const active = PLAYGROUNDS.find(p => p.id === params.get('c')) ?? DEFAULT_PLAYGROUND;
  const { Playground } = active;
  const isComponent = active.group === 'components';
  // The switch only means something on component pages; foundations keep the param for the trip back
  const compareParam = params.get('compare') === '1';
  const compare = isComponent && compareParam;
  const go = (c: string, cmp: boolean): void => setParams(cmp ? { c, compare: '1' } : { c });
  const [searchOpen, setSearchOpen] = useState(false);
  const isDesktop = useIsDesktop();
  const { prefs, setCollapsed, toggleGroup } = useNavPrefs();
  const [drawerOpen, setDrawerOpen] = useState(false);
  const sidebarShown = isDesktop && !prefs.collapsed;

  // Pages offset their sticky columns by the header's live height: --playground-header-h
  const rootRef = useRef<HTMLDivElement>(null);
  const headerRef = useRef<HTMLElement>(null);
  useEffect(() => {
    const header = headerRef.current;
    const root = rootRef.current;
    if (!header || !root) return undefined;
    const obs = new ResizeObserver(() =>
      root.style.setProperty('--playground-header-h', `${header.offsetHeight}px`),
    );
    obs.observe(header);
    return (): void => obs.disconnect();
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setSearchOpen(open => !open);
      }
    };
    document.addEventListener('keydown', onKey);
    return (): void => document.removeEventListener('keydown', onKey);
  }, []);

  const nav = (
    <PlaygroundNav
      active={active}
      onSelect={id => {
        go(id, compareParam);
        setDrawerOpen(false);
      }}
      folded={prefs.folded}
      onToggleGroup={toggleGroup}
    />
  );

  return (
    <InspectorProvider>
      <div ref={rootRef} className='min-h-screen bg-background text-foreground'>
        <header
          ref={headerRef}
          className='top-0 z-20 border-b border-border bg-background/95 px-4 py-3 backdrop-blur-sm md:sticky md:px-6'
        >
          <div className='flex flex-wrap items-center justify-between gap-3'>
            <div className='flex min-w-0 items-center gap-2'>
              {isDesktop ? (
                <Button
                  variant='ghost'
                  size='icon-sm'
                  aria-label={prefs.collapsed ? 'Show sidebar' : 'Hide sidebar'}
                  aria-pressed={!prefs.collapsed}
                  onClick={() => setCollapsed(!prefs.collapsed)}
                  data-track-category='ComponentsPlayground'
                  data-track-name='Toggle sidebar'
                >
                  <PanelLeftIcon />
                </Button>
              ) : (
                <Button
                  variant='outline'
                  size='sm'
                  onClick={() => setDrawerOpen(true)}
                  data-track-category='ComponentsPlayground'
                  data-track-name='Open pages drawer'
                >
                  <MenuIcon data-icon='inline-start' />
                  {active.name}
                </Button>
              )}
              <h1 className='text-base font-semibold whitespace-nowrap'>Components playground</h1>
              <p className='hidden truncate text-sm text-muted-foreground lg:block'>
                <code>@xyne/ui</code> on this app&apos;s tokens
              </p>
            </div>
            <div className='flex flex-wrap items-center gap-3'>
              <button
                type='button'
                onClick={() => setSearchOpen(true)}
                data-track-category='ComponentsPlayground'
                data-track-name='Open component search'
                className='inline-flex h-8 items-center gap-2 rounded-lg border border-border px-2.5 text-sm text-muted-foreground hover:text-foreground'
              >
                <SearchIcon className='size-4' aria-hidden />
                Search
                <kbd className='rounded border border-border bg-muted px-1 font-mono text-[11px]'>
                  ⌘K
                </kbd>
              </button>
              <InspectToggle />
              <Switch
                checked={compare}
                disabled={!isComponent}
                onCheckedChange={v => go(active.id, v)}
                label='Dashboard usage'
                aria-label='Show dashboard usage'
                data-track-category='ComponentsPlayground'
                data-track-name='Toggle dashboard usage'
              />
              <div className='flex gap-1' role='group' aria-label='Theme'>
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
          </div>
        </header>

        <div className='flex'>
          {sidebarShown && (
            <aside className='sticky top-(--playground-header-h,0px) h-[calc(100vh-var(--playground-header-h,0px))] w-52 shrink-0 overflow-y-auto border-r border-border px-3 py-4'>
              {nav}
            </aside>
          )}

          <main className='min-w-0 flex-1 px-4 py-5 md:px-6'>
            <div className='mb-4 flex flex-col gap-1'>
              <div className='flex items-baseline gap-2'>
                <h2 className='text-lg font-semibold text-foreground'>{active.name}</h2>
                <span className='text-xs text-muted-foreground'>
                  {GROUPS.find(g => g.id === active.group)?.label}
                </span>
              </div>
              <p className='text-sm text-muted-foreground'>
                {active.description} <code className='select-text'>{active.source}</code>
                {compare && active.dashboardSource && (
                  <>
                    {' '}
                    · compared with <code className='select-text'>{active.dashboardSource}</code>
                  </>
                )}
              </p>
            </div>
            <Playground key={active.id} compare={compare} />
          </main>
        </div>

        {!isDesktop && (
          <Drawer open={drawerOpen} onOpenChange={setDrawerOpen} title='Playground pages'>
            <div className='px-4 pt-3 pb-8'>{nav}</div>
          </Drawer>
        )}

        <Dialog
          open={searchOpen}
          onOpenChange={setSearchOpen}
          title='Search the playground'
          className='overflow-hidden p-0 sm:max-w-md'
        >
          <Command label='Search the playground' className='flex flex-col'>
            <Command.Input
              autoFocus
              placeholder='Search components and foundations…'
              className='h-11 w-full border-b border-border bg-transparent px-4 text-sm outline-hidden placeholder:text-muted-foreground'
            />
            <Command.List className='max-h-80 overflow-y-auto p-2'>
              <Command.Empty className='px-3 py-6 text-center text-sm text-muted-foreground'>
                Nothing matches.
              </Command.Empty>
              {GROUPS.map(group => (
                <Command.Group
                  key={group.id}
                  heading={group.label}
                  className='[&_[cmdk-group-heading]]:px-3 [&_[cmdk-group-heading]]:pt-2 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:text-xs [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:text-muted-foreground'
                >
                  {PLAYGROUNDS.filter(p => p.group === group.id).map(p => (
                    <Command.Item
                      key={p.id}
                      value={`${p.name} ${group.label} ${p.source} ${p.description}`}
                      onSelect={() => {
                        go(p.id, compareParam);
                        setSearchOpen(false);
                      }}
                      className='flex cursor-pointer flex-col gap-0.5 rounded-md px-3 py-2 text-sm data-[selected=true]:bg-muted'
                    >
                      <span className='font-medium text-foreground'>{p.name}</span>
                      <span className='truncate text-xs text-muted-foreground'>
                        {p.description}
                      </span>
                    </Command.Item>
                  ))}
                </Command.Group>
              ))}
            </Command.List>
          </Command>
        </Dialog>
      </div>
    </InspectorProvider>
  );
};

export default ComponentsPlayground;
