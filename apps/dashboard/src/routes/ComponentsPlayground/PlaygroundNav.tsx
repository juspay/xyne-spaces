import { ReactElement, useCallback, useEffect, useState } from 'react';
import { Tabs, TabsList, TabsTrigger } from '@xyne/ui/components/tabs';
import { ChevronRightIcon } from 'lucide-react';
import { cn } from '@/utils/classNames';
import { GROUPS, PLAYGROUNDS, PlaygroundEntry, PlaygroundGroup } from './registry';

/**
 * The playground's sidebar: one collapsible group per registry group, each drawn as a vertical
 * @xyne/ui Tabs list (default variant). It navigates between pages, so every group is its own
 * Tabs with the active page's id, or none when the page is in another group.
 */

const STORAGE_KEY = 'components-playground:nav';

interface NavPrefs {
  /** The whole sidebar is hidden (desktop). */
  collapsed: boolean;
  /** Groups the viewer folded. */
  folded: PlaygroundGroup[];
}

const DEFAULT_PREFS: NavPrefs = { collapsed: false, folded: [] };

const readPrefs = (): NavPrefs => {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_PREFS;
    const parsed = JSON.parse(raw) as Partial<NavPrefs>;
    return {
      collapsed: parsed.collapsed === true,
      folded: Array.isArray(parsed.folded)
        ? parsed.folded.filter((g): g is PlaygroundGroup => GROUPS.some(x => x.id === g))
        : [],
    };
  } catch {
    return DEFAULT_PREFS;
  }
};

/** Sidebar preferences, remembered per viewer in localStorage. */
export const useNavPrefs = (): {
  prefs: NavPrefs;
  setCollapsed: (v: boolean) => void;
  toggleGroup: (g: PlaygroundGroup) => void;
} => {
  const [prefs, setPrefs] = useState<NavPrefs>(readPrefs);
  useEffect(() => {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
    } catch {
      // storage full or blocked: the sidebar still works, it just won't remember
    }
  }, [prefs]);
  const setCollapsed = useCallback(
    (collapsed: boolean) => setPrefs(p => ({ ...p, collapsed })),
    [],
  );
  const toggleGroup = useCallback(
    (g: PlaygroundGroup) =>
      setPrefs(p => ({
        ...p,
        folded: p.folded.includes(g) ? p.folded.filter(x => x !== g) : [...p.folded, g],
      })),
    [],
  );
  return { prefs, setCollapsed, toggleGroup };
};

export const PlaygroundNav = ({
  active,
  onSelect,
  folded,
  onToggleGroup,
}: {
  active: PlaygroundEntry;
  onSelect: (id: string) => void;
  folded: readonly PlaygroundGroup[];
  onToggleGroup: (g: PlaygroundGroup) => void;
}): ReactElement => (
  <nav aria-label='Playground pages' className='flex flex-col gap-3'>
    {GROUPS.map(group => {
      const pages = PLAYGROUNDS.filter(p => p.group === group.id);
      const open = !folded.includes(group.id);
      const listId = `playground-nav-${group.id}`;
      return (
        <div key={group.id} className='flex flex-col gap-1'>
          <button
            type='button'
            aria-expanded={open}
            aria-controls={listId}
            onClick={() => onToggleGroup(group.id)}
            data-track-category='ComponentsPlayground'
            data-track-name={`Toggle ${group.label} group`}
            className='flex h-7 items-center gap-1 rounded-md px-1.5 text-xs font-semibold tracking-wide text-muted-foreground uppercase hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-hidden'
          >
            <ChevronRightIcon
              aria-hidden
              className={cn('size-3.5 transition-transform', open && 'rotate-90')}
            />
            {group.label}
            <span className='ml-auto font-normal tracking-normal normal-case'>{pages.length}</span>
          </button>
          {open && (
            <Tabs
              id={listId}
              orientation='vertical'
              animatePanels={false}
              value={active.group === group.id ? active.id : null}
              onValueChange={v => onSelect(String(v))}
            >
              <TabsList aria-label={group.label} className='w-full'>
                {pages.map(p => (
                  <TabsTrigger
                    key={p.id}
                    value={p.id}
                    data-track-category='ComponentsPlayground'
                    data-track-name={`Open ${p.name}`}
                  >
                    {p.name}
                  </TabsTrigger>
                ))}
              </TabsList>
            </Tabs>
          )}
        </div>
      );
    })}
  </nav>
);
