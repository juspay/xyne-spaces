import { ReactElement } from 'react';
import { CircleCheckIcon } from 'lucide-react';
import { cn } from '@/utils/classNames';
import { DecisionList } from '../playgrounds/shell';
import type { ComponentStory, StoryGroup } from '../stories/types';
import { DecisionChip, Empty, KindDot, KIND_META, STATUS_LABEL, shortSites } from './bits';
import { renderNow } from './Stage';
import { categoriesOf } from './Tree';

/**
 * Canvas views that aren't one group: the Overview board (every group as a card with a small
 * before → now pair), the behaviour changes, and the decisions.
 */

export const Overview = ({
  story,
  name,
  source,
  onOpen,
  isReviewed,
}: {
  story: ComponentStory;
  name: string;
  source: string;
  onOpen: (group: string) => void;
  isReviewed: (group: string) => boolean;
}): ReactElement => (
  <div className='flex min-h-0 flex-1 flex-col overflow-y-auto'>
    <header className='flex flex-wrap items-end justify-between gap-3 border-b border-border px-6 pt-5 pb-4'>
      <div className='flex min-w-0 flex-col gap-1'>
        <div className='flex items-center gap-2'>
          <h2 className='text-xl font-semibold text-foreground'>{name}</h2>
          <span className='rounded-full border border-border px-2 py-px text-[11px] text-muted-foreground'>
            {STATUS_LABEL[story.status]}
          </span>
        </div>
        <p className='max-w-3xl text-sm text-muted-foreground'>
          {story.summary || 'Not filled in yet.'}{' '}
          <code className='text-xs text-foreground/80 select-text'>{source}</code>
        </p>
      </div>
      <div className='flex flex-wrap gap-3 text-xs text-muted-foreground'>
        {(['look', 'logic', 'none', 'undecided'] as const).map(k => {
          const n = story.groups.filter(g => g.kind === k).length;
          return n ? (
            <span key={k} className='flex items-center gap-1.5'>
              <KindDot kind={k} />
              {n} {KIND_META[k].label.toLowerCase()}
            </span>
          ) : null;
        })}
      </div>
    </header>
    {story.groups.length === 0 ? (
      <Empty>No groups yet. The old full page is under “Full page (old)” in the tree.</Empty>
    ) : (
      <div className='flex flex-col gap-5 px-6 py-5'>
        {categoriesOf(story.groups).map(([cat, groups]) => (
          <section key={cat} className='flex flex-col gap-2'>
            <h3 className='text-[11px] font-medium tracking-wide text-muted-foreground uppercase'>
              {cat}
            </h3>
            <div className='grid grid-cols-[repeat(auto-fill,minmax(260px,1fr))] gap-3'>
              {groups.map(g => (
                <GroupCard
                  key={g.id}
                  group={g}
                  reviewed={isReviewed(g.id)}
                  onOpen={() => onOpen(g.id)}
                />
              ))}
            </div>
          </section>
        ))}
      </div>
    )}
  </div>
);

const GroupCard = ({
  group,
  reviewed,
  onOpen,
}: {
  group: StoryGroup;
  reviewed: boolean;
  onOpen: () => void;
}): ReactElement => {
  const count = shortSites(group.sites);
  return (
    <div className='relative flex flex-col overflow-hidden rounded-lg border border-border bg-background transition-colors hover:border-foreground/30 has-focus-visible:ring-2 has-focus-visible:ring-ring/50'>
      <div className='grid h-28 grid-cols-2 gap-px bg-border' inert>
        <Thumb label='Before'>{group.before}</Thumb>
        <Thumb label='Now'>
          {renderNow(group, Object.fromEntries((group.knobs ?? []).map(k => [k.id, k.default])))}
        </Thumb>
      </div>
      <div className='flex flex-col gap-1 border-t border-border px-3 py-2'>
        <div className='flex items-center gap-2'>
          <KindDot kind={group.kind} />
          {/* The name is the card's one control; its ::after covers the whole card */}
          <button
            type='button'
            onClick={onOpen}
            data-track-category='ComponentsPlayground'
            data-track-name='Workbench overview card'
            className='min-w-0 flex-1 truncate text-left text-sm font-medium text-foreground outline-hidden after:absolute after:inset-0'
          >
            {group.name}
          </button>
          {reviewed ? (
            <CircleCheckIcon className='size-3.5 text-status-success' aria-label='Reviewed' />
          ) : (
            count && (
              <span className='text-[11px] text-muted-foreground tabular-nums'>
                {count} {count === '1' ? 'site' : 'sites'}
              </span>
            )
          )}
        </div>
        <p className='line-clamp-2 text-xs text-muted-foreground'>{group.what}</p>
      </div>
    </div>
  );
};

const Thumb = ({ label, children }: { label: string; children: React.ReactNode }): ReactElement => (
  <div className='relative flex min-w-0 items-center justify-center overflow-hidden bg-background'>
    <span className='absolute top-1 left-1.5 text-[10px] text-muted-foreground'>{label}</span>
    <div className='pointer-events-none flex max-w-full origin-center scale-[0.7] items-center justify-center'>
      {children}
    </div>
  </div>
);

export const BehaviourView = ({ story }: { story: ComponentStory }): ReactElement => (
  <div className='flex min-h-0 flex-1 flex-col overflow-y-auto px-6 py-5'>
    <h2 className='mb-1 text-lg font-semibold text-foreground'>Behaviour changes</h2>
    <p className='mb-4 text-sm text-muted-foreground'>
      What works differently now, with the look unchanged or aside.
    </p>
    {(story.behaviour ?? []).length === 0 ? (
      <Empty>None recorded.</Empty>
    ) : (
      <div className='flex flex-col gap-3'>
        {(story.behaviour ?? []).map(b => (
          <article key={b.id} className='rounded-lg border border-border'>
            <div className='flex flex-wrap items-center gap-2 border-b border-border px-4 py-2.5'>
              <KindDot kind='logic' />
              <h3 className='flex-1 text-sm font-medium text-foreground'>{b.title}</h3>
              {b.decision && <DecisionChip decision={b.decision} />}
            </div>
            <div className='grid gap-px bg-border md:grid-cols-2'>
              <div className='bg-background px-4 py-3'>
                <span className='text-[11px] font-medium text-muted-foreground uppercase'>
                  Before
                </span>
                <p className='mt-1 text-sm text-foreground'>{b.before}</p>
              </div>
              <div className='bg-background px-4 py-3'>
                <span className='text-[11px] font-medium text-muted-foreground uppercase'>Now</span>
                <p className='mt-1 text-sm text-foreground'>{b.now}</p>
              </div>
            </div>
            <p className={cn('border-t border-border px-4 py-2.5 text-xs text-muted-foreground')}>
              <span className='font-medium text-foreground'>Why: </span>
              {b.why}
            </p>
          </article>
        ))}
      </div>
    )}
  </div>
);

export const DecisionsView = ({ story }: { story: ComponentStory }): ReactElement => (
  <div className='flex min-h-0 flex-1 flex-col overflow-y-auto px-6 py-5'>
    <h2 className='mb-3 text-lg font-semibold text-foreground'>Decisions</h2>
    {(story.decisions ?? []).length === 0 ? (
      <Empty>None recorded.</Empty>
    ) : (
      <DecisionList items={story.decisions ?? []} />
    )}
  </div>
);
