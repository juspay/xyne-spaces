import { ReactElement, useMemo, useState } from 'react';
import {
  BookOpenIcon,
  ChevronRightIcon,
  CircleCheckIcon,
  FileCode2Icon,
  LayoutGridIcon,
  ListChecksIcon,
  SearchIcon,
  ZapIcon,
} from 'lucide-react';
import { cn } from '@/utils/classNames';
import { PLAYGROUNDS, PlaygroundEntry } from '../registry';
import type { ComponentStory, StoryGroup } from '../stories/types';
import { KindDot, shortSites } from './bits';
import { BEHAVIOUR, DECISIONS, OVERVIEW, WORKBENCH } from './state';

/**
 * The sidebar tree. Foundations first, then components by status (migrated, planned). A component
 * opens to its Overview board, its groups under their categories, its behaviour changes and
 * decisions, and the old full page. The filter matches component and group names.
 */

interface TreeProps {
  stories: Readonly<Record<string, ComponentStory>>;
  active: { component: string | null; story: string };
  onSelect: (component: string, story: string) => void;
  reviewedCount: (component: string, groups: readonly { id: string }[]) => number;
  isReviewed: (component: string, group: string) => boolean;
}

export const categoriesOf = (groups: readonly StoryGroup[]): [string, StoryGroup[]][] => {
  const map = new Map<string, StoryGroup[]>();
  for (const g of groups) map.set(g.category, [...(map.get(g.category) ?? []), g]);
  return [...map.entries()];
};

export const Tree = ({
  stories,
  active,
  onSelect,
  reviewedCount,
  isReviewed,
}: TreeProps): ReactElement => {
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState<string[]>([]);
  const q = query.trim().toLowerCase();

  const foundations = PLAYGROUNDS.filter(p => p.group === 'foundations');
  const components = PLAYGROUNDS.filter(p => p.group === 'components');
  const sections = useMemo(() => {
    const by = (status: string): PlaygroundEntry[] =>
      components.filter(p => (stories[p.id]?.status ?? 'planned') === status);
    return [
      { id: 'migrated', label: 'Migrated', items: by('migrated') },
      { id: 'migrating', label: 'Migrating', items: by('migrating') },
      { id: 'planned', label: 'Planned', items: by('planned') },
    ].filter(s => s.items.length > 0);
  }, [components, stories]);

  const matches = (p: PlaygroundEntry): boolean =>
    !q ||
    p.name.toLowerCase().includes(q) ||
    (stories[p.id]?.groups ?? []).some(g => g.name.toLowerCase().includes(q));

  return (
    <nav aria-label='Playground' className='flex min-h-0 flex-1 flex-col'>
      <label className='mx-3 mt-3 mb-2 flex h-8 items-center gap-2 rounded-lg border border-border px-2.5 text-sm text-muted-foreground focus-within:border-ring'>
        <SearchIcon className='size-3.5 shrink-0' aria-hidden />
        <input
          data-track-category='ComponentsPlayground'
          data-track-name='Workbench tree'
          value={query}
          onChange={e => setQuery(e.target.value)}
          placeholder='Find components'
          aria-label='Find components and groups'
          className='min-w-0 flex-1 bg-transparent text-foreground outline-hidden placeholder:text-muted-foreground'
        />
        <kbd className='rounded border border-border px-1 font-mono text-[10px]'>⌘K</kbd>
      </label>

      <div className='min-h-0 flex-1 overflow-y-auto px-2 pb-6'>
        {!q && (
          <Section label='Foundations'>
            {foundations.map(p => (
              <Item
                key={p.id}
                depth={0}
                icon={<BookOpenIcon className='size-3.5' />}
                label={p.name}
                selected={active.component === p.id}
                onClick={() => onSelect(p.id, OVERVIEW)}
              />
            ))}
          </Section>
        )}
        {sections.map(sec => {
          const items = sec.items.filter(matches);
          if (items.length === 0) return null;
          return (
            <Section key={sec.id} label={sec.label}>
              {items.map(p => {
                const story = stories[p.id];
                const groups = story?.groups ?? [];
                const isActive = active.component === p.id;
                const expanded =
                  isActive !== open.includes(p.id) || (q !== '' && groups.length > 0);
                const done = reviewedCount(p.id, groups);
                return (
                  <div key={p.id}>
                    <button
                      data-track-category='ComponentsPlayground'
                      data-track-name='Workbench tree'
                      type='button'
                      onClick={() => {
                        if (!isActive) {
                          setOpen(o => o.filter(x => x !== p.id));
                          onSelect(p.id, OVERVIEW);
                        } else
                          setOpen(o =>
                            o.includes(p.id) ? o.filter(x => x !== p.id) : [...o, p.id],
                          );
                      }}
                      aria-expanded={expanded}
                      className={cn(
                        'flex h-7 w-full items-center gap-1.5 rounded-md px-1.5 text-left text-sm transition-colors hover:bg-muted',
                        isActive ? 'font-medium text-foreground' : 'text-foreground/90',
                      )}
                    >
                      <ChevronRightIcon
                        aria-hidden
                        className={cn(
                          'size-3.5 shrink-0 text-muted-foreground transition-transform',
                          expanded && 'rotate-90',
                        )}
                      />
                      <span className='min-w-0 flex-1 truncate'>{p.name}</span>
                      {groups.length > 0 && (
                        <span
                          className={cn(
                            'flex items-center gap-1 text-[11px] tabular-nums',
                            done === groups.length
                              ? 'text-status-success'
                              : 'text-muted-foreground',
                          )}
                          title={`${done} of ${groups.length} groups reviewed`}
                        >
                          {done === groups.length && (
                            <CircleCheckIcon className='size-3' aria-hidden />
                          )}
                          {done}/{groups.length}
                        </span>
                      )}
                    </button>
                    {expanded && (
                      <div className='mb-1 flex flex-col'>
                        <Item
                          depth={1}
                          icon={<LayoutGridIcon className='size-3.5' />}
                          label='Overview'
                          selected={isActive && active.story === OVERVIEW}
                          onClick={() => onSelect(p.id, OVERVIEW)}
                        />
                        {categoriesOf(
                          groups.filter(
                            g =>
                              !q ||
                              g.name.toLowerCase().includes(q) ||
                              p.name.toLowerCase().includes(q),
                          ),
                        ).map(([cat, gs]) => (
                          <div key={cat} className='flex flex-col'>
                            <span className='mt-1.5 mb-0.5 pl-8 text-[10px] font-medium tracking-wide text-muted-foreground uppercase'>
                              {cat}
                            </span>
                            {gs.map(g => (
                              <Item
                                key={g.id}
                                depth={2}
                                icon={<KindDot kind={g.kind} />}
                                label={g.name}
                                trailing={
                                  isReviewed(p.id, g.id) ? (
                                    <CircleCheckIcon
                                      className='size-3 text-status-success'
                                      aria-label='Reviewed'
                                    />
                                  ) : (
                                    <span className='text-[10px] text-muted-foreground tabular-nums'>
                                      {shortSites(g.sites)}
                                    </span>
                                  )
                                }
                                selected={isActive && active.story === g.id}
                                onClick={() => onSelect(p.id, g.id)}
                              />
                            ))}
                          </div>
                        ))}
                        {(story?.behaviour?.length ?? 0) > 0 && (
                          <Item
                            depth={1}
                            icon={<ZapIcon className='size-3.5' />}
                            label='Behaviour changes'
                            trailing={
                              <span className='text-[10px] text-muted-foreground'>
                                {story?.behaviour?.length}
                              </span>
                            }
                            selected={isActive && active.story === BEHAVIOUR}
                            onClick={() => onSelect(p.id, BEHAVIOUR)}
                          />
                        )}
                        {(story?.decisions?.length ?? 0) > 0 && (
                          <Item
                            depth={1}
                            icon={<ListChecksIcon className='size-3.5' />}
                            label='Decisions'
                            trailing={
                              <span className='text-[10px] text-muted-foreground'>
                                {story?.decisions?.length}
                              </span>
                            }
                            selected={isActive && active.story === DECISIONS}
                            onClick={() => onSelect(p.id, DECISIONS)}
                          />
                        )}
                        <Item
                          depth={1}
                          icon={<FileCode2Icon className='size-3.5' />}
                          label='Full page (old)'
                          selected={isActive && active.story === WORKBENCH}
                          onClick={() => onSelect(p.id, WORKBENCH)}
                        />
                      </div>
                    )}
                  </div>
                );
              })}
            </Section>
          );
        })}
      </div>
    </nav>
  );
};

const Section = ({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}): ReactElement => (
  <div className='mt-3 flex flex-col'>
    <span className='mb-1 px-1.5 text-[11px] font-semibold tracking-wide text-muted-foreground uppercase'>
      {label}
    </span>
    {children}
  </div>
);

const Item = ({
  depth,
  icon,
  label,
  trailing,
  selected,
  onClick,
}: {
  depth: 0 | 1 | 2;
  icon: React.ReactNode;
  label: string;
  trailing?: React.ReactNode;
  selected: boolean;
  onClick: () => void;
}): ReactElement => (
  <button
    data-track-category='ComponentsPlayground'
    data-track-name='Workbench tree'
    type='button'
    onClick={onClick}
    aria-current={selected ? 'page' : undefined}
    className={cn(
      'flex h-7 w-full items-center gap-2 rounded-md pr-1.5 text-left text-[13px] transition-colors',
      depth === 0 && 'pl-1.5',
      depth === 1 && 'pl-6',
      depth === 2 && 'pl-8',
      selected
        ? 'bg-accent font-medium text-accent-foreground'
        : 'text-foreground/85 hover:bg-muted hover:text-foreground',
    )}
  >
    <span className='flex size-3.5 shrink-0 items-center justify-center text-muted-foreground'>
      {icon}
    </span>
    <span className='min-w-0 flex-1 truncate'>{label}</span>
    {trailing}
  </button>
);
