import { ReactElement, ReactNode } from 'react';
import { GridDashboard01, SearchDefault } from '@xyne/icons';
import { cn } from '@/utils/classNames';
import { PLAYGROUNDS } from '../registry';
import type { ComponentStory, StoryStatus } from '../stories/types';
import { STATUS_LABEL } from './bits';
import { BlockId, reviewBlocks } from './review';
import { BLOCK_META, blockCount } from './Views';

/**
 * The sidebar: every component by migration status with how far its review got. The open
 * component lists its review blocks (Looks different, Works differently…) rather than every group,
 * so the sidebar says what matters without becoming a second canvas. Foundations sit quietly at the
 * bottom.
 */

const STATUS_ORDER: StoryStatus[] = ['migrated', 'migrating', 'planned'];

interface SidebarProps {
  stories: Record<string, ComponentStory>;
  /** The open component (null on the front page) and the block its open group sits in. */
  active: { component: string | null; block: BlockId | null };
  onHome: () => void;
  onComponent: (id: string) => void;
  onBlock: (component: string, block: BlockId) => void;
  onSearch: () => void;
  reviewedCount: (component: string, groups: readonly { id: string }[]) => number;
}

export const Tree = ({
  stories,
  active,
  onHome,
  onComponent,
  onBlock,
  onSearch,
  reviewedCount,
}: SidebarProps): ReactElement => {
  const components = PLAYGROUNDS.filter(p => p.group !== 'foundations');
  const foundations = PLAYGROUNDS.filter(p => p.group === 'foundations');
  return (
    <nav aria-label='Components' className='flex min-h-0 flex-1 flex-col'>
      <div className='flex flex-col gap-1 p-3'>
        <button
          type='button'
          onClick={onSearch}
          data-track-category='ComponentsPlayground'
          data-track-name='Workbench tree search'
          className='flex h-8 items-center gap-2 rounded-md border border-border px-2.5 text-sm text-muted-foreground transition-colors hover:text-foreground'
        >
          <SearchDefault className='size-4' aria-hidden />
          Find a component
          <kbd className='ml-auto font-mono text-[10px]'>⌘K</kbd>
        </button>
        <Row active={active.component === null} onClick={onHome}>
          <GridDashboard01 className='size-4 text-muted-foreground' aria-hidden />
          All components
        </Row>
      </div>
      <div className='min-h-0 flex-1 overflow-y-auto px-3 pb-3'>
        {STATUS_ORDER.map(status => {
          const items = components.filter(c => stories[c.id]?.status === status);
          if (!items.length) return null;
          return (
            <section key={status} className='mt-3 flex flex-col gap-px'>
              <h3 className='px-2 pb-1 text-xs font-medium text-muted-foreground'>
                {STATUS_LABEL[status]}
              </h3>
              {items.map(c => {
                const story = stories[c.id];
                if (!story) return null;
                const isOpen = active.component === c.id;
                const total = story.groups.length;
                return (
                  <div key={c.id} className='flex flex-col'>
                    <Row active={isOpen && active.block === null} onClick={() => onComponent(c.id)}>
                      <span className={cn('flex-1 truncate', isOpen && 'font-medium')}>
                        {c.name}
                      </span>
                      {total > 0 && (
                        <Progress done={reviewedCount(c.id, story.groups)} total={total} />
                      )}
                    </Row>
                    {isOpen && (
                      <ul className='mb-1 ml-3 flex flex-col gap-px border-l border-border pl-2'>
                        {reviewBlocks(story).map(b => (
                          <li key={b.id}>
                            <Row
                              active={active.block === b.id}
                              onClick={() => onBlock(c.id, b.id)}
                              small
                            >
                              <span
                                className={cn('flex [&_svg]:size-3.5', BLOCK_META[b.id].tone)}
                                aria-hidden
                              >
                                {BLOCK_META[b.id].icon}
                              </span>
                              <span className='flex-1 truncate'>{b.title}</span>
                              <span className='text-muted-foreground tabular-nums'>
                                {blockCount(b)}
                              </span>
                            </Row>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                );
              })}
            </section>
          );
        })}
        <section className='mt-6 flex flex-col gap-px border-t border-border pt-3'>
          <h3 className='px-2 pb-1 text-xs font-medium text-muted-foreground'>Foundations</h3>
          {foundations.map(f => (
            <Row
              key={f.id}
              active={active.component === f.id}
              onClick={() => onComponent(f.id)}
              small
            >
              <span className='text-muted-foreground'>{f.name}</span>
            </Row>
          ))}
        </section>
      </div>
    </nav>
  );
};

/** A small ring: how many of a component's groups were reviewed. */
const Progress = ({ done, total }: { done: number; total: number }): ReactElement => {
  const r = 5;
  const c = 2 * Math.PI * r;
  return (
    <span className='flex items-center gap-1.5 text-[11px] text-muted-foreground tabular-nums'>
      {done}/{total}
      <svg viewBox='0 0 14 14' className='size-3.5 -rotate-90' aria-hidden>
        <circle cx='7' cy='7' r={r} fill='none' strokeWidth='2' className='stroke-muted' />
        <circle
          cx='7'
          cy='7'
          r={r}
          fill='none'
          strokeWidth='2'
          strokeDasharray={c}
          strokeDashoffset={c * (1 - done / total)}
          className={done === total ? 'stroke-status-success' : 'stroke-foreground/70'}
        />
      </svg>
    </span>
  );
};

const Row = ({
  active,
  onClick,
  small,
  children,
}: {
  active: boolean;
  onClick: () => void;
  small?: boolean;
  children: ReactNode;
}): ReactElement => (
  <button
    type='button'
    onClick={onClick}
    aria-current={active ? 'page' : undefined}
    data-track-category='ComponentsPlayground'
    data-track-name='Workbench tree'
    className={cn(
      'flex w-full items-center gap-2 rounded-md px-2 text-left text-foreground transition-colors outline-hidden hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/50',
      small ? 'h-7 text-xs' : 'h-8 text-sm',
      active && 'bg-muted',
    )}
  >
    {children}
  </button>
);
