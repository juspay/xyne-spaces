import { ReactElement, ReactNode, useEffect } from 'react';
import { Button } from '@xyne/ui/components/button';
import {
  ArrowRight,
  CheckTickCircle,
  ClockDefault,
  EyeOn,
  Flag,
  LightningThunderElectricOn,
  SquareDashed,
} from '@xyne/icons';
import { cn } from '@/utils/classNames';
import { DecisionList } from '../playgrounds/shell';
import type { PlaygroundEntry } from '../registry';
import type {
  ChangeKind,
  ComponentStory,
  DecisionRef,
  StoryGroup,
  StoryStatus,
} from '../stories/types';
import { ArtifactLink } from './Addons';
import { DecisionChip, KindDot, KIND_META, STATUS_LABEL, shortSites } from './bits';
import {
  BlockId,
  ReviewBlock,
  decisionRefs,
  kindCounts,
  migrationFlow,
  reviewBlocks,
  reviewSequence,
} from './review';
import { renderNow } from './Stage';

/**
 * The two calm entry views. Home: every component as a card, by migration status, with how its
 * groups changed and how many were reviewed. Overview: what to review for one component, in the
 * order it matters, opened by a strip showing how the component moved onto @xyne/ui.
 */

const KIND_ORDER: ChangeKind[] = ['look', 'logic', 'undecided', 'none'];
const KIND_BAR: Record<ChangeKind, string> = {
  look: 'bg-status-pending',
  logic: 'bg-status-scheduled',
  undecided: 'bg-status-pending/35',
  none: 'bg-muted-foreground/30',
};

export const BLOCK_META: Record<BlockId, { icon: ReactElement; tone: string }> = {
  looks: { icon: <EyeOn />, tone: 'text-status-pending' },
  works: { icon: <LightningThunderElectricOn />, tone: 'text-status-scheduled' },
  sizes: { icon: <SquareDashed />, tone: 'text-status-pending' },
  decisions: { icon: <Flag />, tone: 'text-foreground' },
  unchanged: { icon: <CheckTickCircle />, tone: 'text-muted-foreground' },
  later: { icon: <ClockDefault />, tone: 'text-muted-foreground' },
};

/** Groups, behaviour changes and decisions a block holds, as one count. */
export const blockCount = (b: ReviewBlock): number =>
  b.id === 'decisions'
    ? (b.decisions?.open.length ?? 0) + (b.decisions?.ruled.length ?? 0) + b.groups.length
    : b.groups.length + (b.behaviour?.length ?? 0);

/** A thin stacked bar of how a component's groups changed, plus its legend. */
export const KindBar = ({
  story,
  legend = true,
}: {
  story: ComponentStory;
  legend?: boolean;
}): ReactElement | null => {
  const counts = kindCounts(story);
  const total = story.groups.length;
  if (!total) return null;
  return (
    <div className='flex flex-col gap-2'>
      <div className='flex h-1.5 gap-px overflow-hidden rounded-full bg-muted'>
        {KIND_ORDER.map(k =>
          counts[k] ? (
            <span
              key={k}
              className={KIND_BAR[k]}
              style={{ width: `${(counts[k] / total) * 100}%` }}
            />
          ) : null,
        )}
      </div>
      {legend && (
        <div className='flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground'>
          {KIND_ORDER.map(k =>
            counts[k] ? (
              <span key={k} className='flex items-center gap-1.5'>
                <KindDot kind={k} />
                <span className='text-foreground tabular-nums'>{counts[k]}</span>
                {KIND_META[k].label.toLowerCase()}
              </span>
            ) : null,
          )}
        </div>
      )}
    </div>
  );
};

// ---- Home ---------------------------------------------------------------------------------------

const STATUS_ORDER: StoryStatus[] = ['migrated', 'migrating', 'planned'];
const STATUS_HINT: Record<StoryStatus, string> = {
  migrated: 'On @xyne/ui in the dashboard. Review what changed.',
  migrating: 'Moving now. Groups may still change.',
  planned: 'Not moved yet. Shows the planned mapping.',
};

export const Home = ({
  entries,
  stories,
  reviewedCount,
  foundations,
  onOpen,
}: {
  entries: PlaygroundEntry[];
  stories: Record<string, ComponentStory>;
  reviewedCount: (component: string, groups: readonly { id: string }[]) => number;
  foundations: PlaygroundEntry[];
  onOpen: (component: string) => void;
}): ReactElement => {
  const withStory = entries
    .map(e => ({ entry: e, story: stories[e.id] }))
    .filter((x): x is { entry: PlaygroundEntry; story: ComponentStory } => x.story !== undefined);
  const totalGroups = withStory.reduce((n, x) => n + x.story.groups.length, 0);
  const totalReviewed = withStory.reduce(
    (n, x) => n + reviewedCount(x.entry.id, x.story.groups),
    0,
  );
  const waiting = withStory.filter(x => decisionRefs(x.story).open.length > 0).length;
  return (
    <div className='min-h-0 flex-1 overflow-y-auto'>
      <div className='mx-auto flex max-w-6xl flex-col gap-10 px-8 py-10'>
        <header className='flex flex-col gap-6'>
          <div className='flex flex-col gap-2'>
            <h2 className='text-2xl font-semibold tracking-tight text-foreground'>
              Component review
            </h2>
            <p className='max-w-2xl text-sm leading-relaxed text-muted-foreground'>
              Each dashboard component is moving onto{' '}
              <span className='text-foreground'>@xyne/ui</span>. The look now comes from the
              package; the dashboard keeps a thin wrapper for logic. Pick a component to see what
              changed, why, and what is still waiting on a decision.
            </p>
          </div>
          <FlowStrip
            steps={[
              { label: 'Before', detail: 'Dashboard component with its own look' },
              { label: 'Dashboard wrapper', detail: 'Keeps the logic only' },
              { label: '@xyne/ui', detail: 'The one source of the look' },
            ]}
          />
          <dl className='flex flex-wrap gap-x-10 gap-y-3'>
            <Stat
              label='Migrated'
              value={withStory.filter(x => x.story.status === 'migrated').length}
              of={withStory.length}
            />
            <Stat label='Groups reviewed' value={totalReviewed} of={totalGroups} />
            <Stat label='With open decisions' value={waiting} />
          </dl>
        </header>

        {STATUS_ORDER.map(status => {
          const items = withStory.filter(x => x.story.status === status);
          if (!items.length) return null;
          return (
            <section key={status} className='flex flex-col gap-3'>
              <div className='flex items-baseline gap-3'>
                <h3 className='text-sm font-semibold text-foreground'>
                  {STATUS_LABEL[status]}
                  <span className='ml-1.5 font-normal text-muted-foreground tabular-nums'>
                    {items.length}
                  </span>
                </h3>
                <p className='text-xs text-muted-foreground'>{STATUS_HINT[status]}</p>
              </div>
              <div className='grid grid-cols-[repeat(auto-fill,minmax(280px,1fr))] gap-3'>
                {items.map(({ entry, story }) => (
                  <ComponentCard
                    key={entry.id}
                    entry={entry}
                    story={story}
                    reviewed={reviewedCount(entry.id, story.groups)}
                    onOpen={() => onOpen(entry.id)}
                  />
                ))}
              </div>
            </section>
          );
        })}

        <section className='flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-border pt-6 text-xs text-muted-foreground'>
          <span>Foundations</span>
          {foundations.map(f => (
            <button
              key={f.id}
              type='button'
              data-track-category='ComponentsPlayground'
              data-track-name='Workbench home foundation'
              onClick={() => onOpen(f.id)}
              className='underline-offset-2 hover:text-foreground hover:underline'
            >
              {f.name}
            </button>
          ))}
        </section>
      </div>
    </div>
  );
};

const Stat = ({
  label,
  value,
  of,
}: {
  label: string;
  value: number;
  of?: number;
}): ReactElement => (
  <div className='flex flex-col gap-0.5'>
    <dt className='text-xs text-muted-foreground'>{label}</dt>
    <dd className='text-xl font-semibold text-foreground tabular-nums'>
      {value}
      {of !== undefined && (
        <span className='text-sm font-normal text-muted-foreground'> / {of}</span>
      )}
    </dd>
  </div>
);

const ComponentCard = ({
  entry,
  story,
  reviewed,
  onOpen,
}: {
  entry: PlaygroundEntry;
  story: ComponentStory;
  reviewed: number;
  onOpen: () => void;
}): ReactElement => {
  const total = story.groups.length;
  const open = decisionRefs(story).open.length;
  return (
    <button
      type='button'
      onClick={onOpen}
      data-track-category='ComponentsPlayground'
      data-track-name='Workbench home card'
      className='flex flex-col gap-3 rounded-xl border border-border bg-background p-4 text-left transition-colors outline-hidden hover:border-foreground/25 hover:bg-muted/30 focus-visible:ring-2 focus-visible:ring-ring/50'
    >
      <div className='flex items-baseline justify-between gap-2'>
        <span className='text-sm font-semibold text-foreground'>{entry.name}</span>
        {total > 0 && (
          <span
            className={cn(
              'text-xs tabular-nums',
              reviewed === total ? 'text-status-success' : 'text-muted-foreground',
            )}
          >
            {reviewed === total ? 'All reviewed' : `${reviewed} of ${total} reviewed`}
          </span>
        )}
      </div>
      <p className='line-clamp-2 min-h-[2lh] text-xs leading-relaxed text-muted-foreground'>
        {story.summary || entry.description}
      </p>
      <KindBar story={story} />
      {open > 0 && (
        <span className='self-start rounded-full bg-status-pending/10 px-2 py-0.5 text-[11px] font-medium text-status-pending'>
          {open === 1 ? '1 open decision' : `${open} open decisions`}
        </span>
      )}
    </button>
  );
};

// ---- How it moved -------------------------------------------------------------------------------

const FlowStrip = ({
  steps,
  removed = [],
  note,
}: {
  steps: { label: string; detail: string; planned?: boolean | undefined }[];
  removed?: readonly string[];
  note?: string | undefined;
}): ReactElement => (
  <div className='flex flex-col gap-2'>
    <ol className='flex flex-wrap items-stretch gap-2'>
      {steps.map((s, i) => (
        <li key={s.label} className='flex items-stretch gap-2'>
          {i > 0 && (
            <ArrowRight className='size-4 shrink-0 self-center text-muted-foreground' aria-hidden />
          )}
          <div
            className={cn(
              'flex min-w-40 flex-col gap-0.5 rounded-lg border px-3 py-2',
              s.planned ? 'border-dashed border-border' : 'border-border bg-muted/40',
              i === steps.length - 1 && !s.planned && 'border-foreground/25',
            )}
          >
            <span className='text-xs font-medium text-foreground'>{s.label}</span>
            <span className='max-w-64 font-mono text-[11px] break-words text-muted-foreground select-text'>
              {s.detail}
            </span>
          </div>
        </li>
      ))}
      {removed.length > 0 && (
        <li className='flex flex-wrap items-center gap-1.5 pl-2 text-xs text-muted-foreground'>
          Removed
          {removed.map(r => (
            <span
              key={r}
              className='rounded-md border border-border px-1.5 py-0.5 font-mono text-[11px] line-through decoration-muted-foreground/60'
            >
              {r}
            </span>
          ))}
        </li>
      )}
    </ol>
    {note && <p className='text-xs text-muted-foreground'>{note}</p>}
  </div>
);

// ---- Component overview -------------------------------------------------------------------------

export const Overview = ({
  story,
  entry,
  focus,
  onOpen,
  onOldPage,
  isReviewed,
  reviewed,
}: {
  story: ComponentStory;
  entry: PlaygroundEntry;
  /** A block to bring into view (from the sidebar), with a counter so the same one can repeat. */
  focus: { id: BlockId; n: number } | null;
  onOpen: (group: string) => void;
  onOldPage: () => void;
  isReviewed: (group: string) => boolean;
  reviewed: number;
}): ReactElement => {
  const blocks = reviewBlocks(story);
  const flow = migrationFlow(story, entry);
  const sequence = reviewSequence(story);
  const nextUp = sequence.find(g => !isReviewed(g.id));
  const total = story.groups.length;

  useEffect(() => {
    if (focus)
      document
        .getElementById(`block-${focus.id}`)
        ?.scrollIntoView({ block: 'start', behavior: 'smooth' });
  }, [focus]);

  return (
    <div className='min-h-0 flex-1 overflow-y-auto'>
      <div className='mx-auto flex max-w-5xl flex-col gap-8 px-8 py-8'>
        <header className='flex flex-wrap items-start justify-between gap-6'>
          <div className='flex max-w-2xl min-w-0 flex-col gap-2'>
            <div className='flex items-center gap-2'>
              <h2 className='text-2xl font-semibold tracking-tight text-foreground'>
                {entry.name}
              </h2>
              <span className='rounded-full border border-border px-2 py-px text-[11px] text-muted-foreground'>
                {STATUS_LABEL[story.status]}
              </span>
            </div>
            <p className='text-sm leading-relaxed text-muted-foreground'>
              {story.summary || entry.description}
            </p>
          </div>
          {total > 0 && (
            <div className='flex flex-col items-end gap-2'>
              <span className='text-xs text-muted-foreground tabular-nums'>
                {reviewed} of {total} groups reviewed
              </span>
              <Button
                onClick={() => onOpen((nextUp ?? sequence[0] ?? story.groups[0])?.id ?? '')}
                data-track-category='ComponentsPlayground'
                data-track-name='Workbench start review'
              >
                {reviewed === 0 ? 'Start review' : nextUp ? 'Continue review' : 'Review again'}
                <ArrowRight data-icon='inline-end' />
              </Button>
            </div>
          )}
        </header>

        <section className='flex flex-col gap-3'>
          <h3 className='text-xs font-medium text-muted-foreground'>How it moved</h3>
          <FlowStrip steps={flow.steps} removed={flow.removed} note={flow.note} />
        </section>

        <section className='flex flex-col gap-4'>
          <div className='flex flex-col gap-1'>
            <h3 className='text-base font-semibold text-foreground'>What to review</h3>
            <p className='text-sm text-muted-foreground'>
              {blocks.length
                ? 'Most important first. Open a picture to compare it large.'
                : 'Nothing recorded for this component yet.'}
            </p>
          </div>
          {blocks.map((b, i) => (
            <Block
              key={b.id}
              block={b}
              index={i + 1}
              story={story}
              onOpen={onOpen}
              isReviewed={isReviewed}
            />
          ))}
        </section>

        <footer className='flex flex-wrap items-center gap-4 border-t border-border pt-5 text-xs text-muted-foreground'>
          {story.artifact && <ArtifactLink href={story.artifact} />}
          <button
            type='button'
            onClick={onOldPage}
            data-track-category='ComponentsPlayground'
            data-track-name='Workbench old page'
            className='underline-offset-2 hover:text-foreground hover:underline'
          >
            The full page as it was before
          </button>
          <code className='font-mono select-text'>{entry.source}</code>
        </footer>
      </div>
    </div>
  );
};

const Block = ({
  block,
  index,
  story,
  onOpen,
  isReviewed,
}: {
  block: ReviewBlock;
  index: number;
  story: ComponentStory;
  onOpen: (group: string) => void;
  isReviewed: (group: string) => boolean;
}): ReactElement => {
  const meta = BLOCK_META[block.id];
  const done = block.groups.filter(g => isReviewed(g.id)).length;
  const quiet = block.id === 'unchanged' || block.id === 'later';
  return (
    <article
      id={`block-${block.id}`}
      className={cn('scroll-mt-4 rounded-xl border border-border', quiet && 'bg-muted/20')}
    >
      <header className='flex flex-wrap items-center gap-x-3 gap-y-1 px-5 pt-4 pb-3'>
        <span
          className={cn('flex size-6 items-center justify-center [&_svg]:size-4', meta.tone)}
          aria-hidden
        >
          {meta.icon}
        </span>
        <h4 className='text-sm font-semibold text-foreground'>
          <span className='mr-1.5 text-muted-foreground tabular-nums'>{index}.</span>
          {block.title}
        </h4>
        <span className='rounded-full bg-muted px-2 py-px text-xs text-foreground tabular-nums'>
          {blockCount(block)}
        </span>
        {block.groups.length > 0 && (
          <span className='ml-auto text-xs text-muted-foreground tabular-nums'>
            {done} of {block.groups.length} reviewed
          </span>
        )}
        <p className='basis-full pl-9 text-xs text-muted-foreground'>{block.hint}</p>
      </header>
      <div className='flex flex-col gap-4 px-5 pb-5'>
        {block.decisions && (
          <DecisionRows open={block.decisions.open} ruled={block.decisions.ruled} />
        )}
        {block.behaviour && block.behaviour.length > 0 && (
          <ul className='flex flex-col divide-y divide-border rounded-lg border border-border'>
            {block.behaviour.map(b => (
              <li
                key={b.id}
                className='grid gap-1 px-4 py-3 md:grid-cols-[minmax(0,14rem)_1fr] md:gap-4'
              >
                <span className='text-sm font-medium text-foreground'>{b.title}</span>
                <span className='flex flex-col gap-1 text-sm text-muted-foreground'>
                  <span>
                    <span className='line-through decoration-muted-foreground/50'>{b.before}</span>
                    <ArrowRight className='mx-1.5 inline size-3.5 align-[-2px]' aria-hidden />
                    <span className='text-foreground'>{b.now}</span>
                  </span>
                  <span className='text-xs'>{b.why}</span>
                  {b.decision && (
                    <span>
                      <DecisionChip decision={b.decision} />
                    </span>
                  )}
                </span>
              </li>
            ))}
          </ul>
        )}
        {block.groups.length > 0 && (
          <div className='grid grid-cols-[repeat(auto-fill,minmax(220px,1fr))] gap-3'>
            {block.groups.map(g => (
              <GroupCard
                key={g.id}
                group={g}
                reviewed={isReviewed(g.id)}
                onOpen={() => onOpen(g.id)}
              />
            ))}
          </div>
        )}
        {block.id === 'decisions' &&
          (block.decisions?.open.length ?? 0) > 0 &&
          (story.decisions?.length ?? 0) > 0 && (
            <details className='group rounded-lg border border-border'>
              <summary className='cursor-pointer px-4 py-2.5 text-xs text-muted-foreground select-none hover:text-foreground'>
                See every option drawn ({story.decisions?.length})
              </summary>
              <div className='border-t border-border p-4'>
                <DecisionList items={story.decisions ?? []} />
              </div>
            </details>
          )}
      </div>
    </article>
  );
};

const DecisionRows = ({
  open,
  ruled,
}: {
  open: DecisionRef[];
  ruled: DecisionRef[];
}): ReactElement | null => {
  if (!open.length && !ruled.length) return null;
  return (
    <div className='flex flex-col gap-3'>
      <p className='text-sm text-foreground'>
        {open.length === 0
          ? `All ${ruled.length} decided.`
          : `${open.length} open, ${ruled.length} decided.`}
      </p>
      <ul className='flex flex-col divide-y divide-border rounded-lg border border-border'>
        {[...open, ...ruled].map(d => (
          <li key={d.id} className='flex items-start gap-3 px-4 py-2.5'>
            <DecisionChip decision={d} />
            <span
              className={cn(
                'text-sm',
                d.state === 'open' ? 'text-foreground' : 'text-muted-foreground',
              )}
            >
              {d.note}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
};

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
      <div className='grid h-32 grid-cols-2 gap-px bg-border' inert>
        <Thumb label='Before'>{group.before}</Thumb>
        <Thumb label='Now'>
          {renderNow(group, Object.fromEntries((group.knobs ?? []).map(k => [k.id, k.default])))}
        </Thumb>
      </div>
      <div className='flex items-center gap-2 border-t border-border px-3 py-2'>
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
          <CheckTickCircle className='size-4 shrink-0 text-status-success' aria-label='Reviewed' />
        ) : (
          count && (
            <span className='shrink-0 text-[11px] text-muted-foreground tabular-nums'>
              {count} {count === '1' ? 'site' : 'sites'}
            </span>
          )
        )}
      </div>
    </div>
  );
};

const Thumb = ({ label, children }: { label: string; children: ReactNode }): ReactElement => (
  <div className='flex min-w-0 flex-col overflow-hidden bg-background'>
    <span className='shrink-0 px-2 pt-1.5 text-[10px] text-muted-foreground'>{label}</span>
    <div className='flex min-h-0 flex-1 items-center justify-center overflow-hidden'>
      <div className='pointer-events-none flex max-w-full origin-center scale-[0.65] items-center justify-center'>
        {children}
      </div>
    </div>
  </div>
);
