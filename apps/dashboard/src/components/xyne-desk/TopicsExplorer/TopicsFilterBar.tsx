import { useEffect, useRef, useState, type ReactElement } from 'react';
import { Popover } from '../../ui/Popover';
import {
  ChevronLeft,
  FilterLines,
  MultipleCrossCancelDefault,
  SparkleAi01,
  Tag as TagIcon,
  UserDefault,
  UserTwo,
} from '@xyne/icons';
import type { TicketStatusV2 } from '@xyne/shared';
import type { TicketFilters } from '../../Tickets/TicketFilters/types';
import {
  AICategorySubmenu,
  GeneratedTagsSubmenu,
  PrioritySubmenu,
  StagesSubmenu,
  UserGroupSubmenu,
  UserSubmenu,
} from '../../Tickets/TicketFilters/Submenus';
import { Button } from '@/components/ui/Button';

/**
 * Filter bar for Topics Explorer. Reuses Desk's own filter submenus rather than
 * re-implementing pickers, so field list, search behaviour and value formats
 * (notably the `"category:tag"` composite for AI tags) match the ticket list.
 */

type FilterId = 'aiCategory' | 'generatedTags' | 'priority' | 'stages' | 'assignee' | 'userGroups';

const MENU: { id: FilterId; label: string; icon: typeof SparkleAi01 }[] = [
  { id: 'aiCategory', label: 'AI Category', icon: SparkleAi01 },
  { id: 'generatedTags', label: 'AI Tags & Sentiment', icon: TagIcon },
  { id: 'priority', label: 'Priority', icon: FilterLines },
  { id: 'stages', label: 'Stage', icon: FilterLines },
  { id: 'assignee', label: 'Assignee', icon: UserDefault },
  { id: 'userGroups', label: 'Team', icon: UserTwo },
];

/**
 * Selected values for a filter. Every `FilterId` is deliberately the
 * TicketFilters key it reads, so this is a plain lookup; `priority` is a
 * string-enum array, hence the cast.
 */
const selectedFor = (filters: TicketFilters, id: FilterId): string[] =>
  (filters[id] ?? []) as unknown as string[];

/** Filters whose values are opaque ids: their chips show a count, not a raw uuid. */
const ID_VALUED = new Set<FilterId>(['assignee', 'userGroups']);

export interface TopicsFilterBarProps {
  channelId: string;
  filters: TicketFilters;
  onChange: (filters: TicketFilters) => void;
  availableAiCategories: string[];
  availableStages: { name: string; status?: TicketStatusV2 }[];
  /** True while the window's AI tags are loading, so the tag filter cannot apply yet. */
  isLoadingTags?: boolean;
}

export const TopicsFilterBar = ({
  channelId,
  filters,
  onChange,
  availableAiCategories,
  availableStages,
  isLoadingTags,
}: TopicsFilterBarProps): ReactElement => {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState<FilterId | null>(null);
  const backRef = useRef<HTMLButtonElement | null>(null);

  // Opening a submenu replaces the items that had focus, stranding keyboard
  // users outside the popover.
  useEffect(() => {
    if (active) backRef.current?.focus();
  }, [active]);

  const activeChips = MENU.filter(item => selectedFor(filters, item.id).length > 0);

  const clear = (id: FilterId): void => {
    const next = { ...filters };
    delete next[id];
    onChange(next);
  };

  const renderSubmenu = (): ReactElement | null => {
    switch (active) {
      case 'aiCategory':
        return (
          <AICategorySubmenu
            selectedCategories={filters.aiCategory ?? []}
            onChange={v => onChange({ ...filters, aiCategory: v })}
            availableCategories={availableAiCategories}
          />
        );
      case 'generatedTags':
        return (
          <GeneratedTagsSubmenu
            selectedTags={filters.generatedTags ?? []}
            onChange={v => onChange({ ...filters, generatedTags: v })}
            channelId={channelId}
          />
        );
      case 'priority':
        return (
          <PrioritySubmenu
            selectedPriorities={filters.priority ?? []}
            onChange={v => onChange({ ...filters, priority: v })}
          />
        );
      case 'stages':
        return (
          <StagesSubmenu
            selectedStages={filters.stages ?? []}
            onChange={v => onChange({ ...filters, stages: v })}
            availableStages={availableStages}
          />
        );
      case 'assignee':
        return (
          <UserSubmenu
            selectedUsers={filters.assignee ?? []}
            onChange={v => onChange({ ...filters, assignee: v })}
            label='Assignee'
            includeUnassigned
            channelId={channelId}
          />
        );
      case 'userGroups':
        return (
          <UserGroupSubmenu
            selectedGroups={filters.userGroups ?? []}
            onChange={v => onChange({ ...filters, userGroups: v })}
            onClose={() => setActive(null)}
          />
        );
      default:
        return null;
    }
  };

  return (
    <div className='flex flex-wrap items-center gap-2'>
      <Popover
        open={open}
        onOpenChange={next => {
          setOpen(next);
          if (!next) setActive(null);
        }}
        align='start'
        sideOffset={6}
        collisionPadding={8}
        className='min-w-[220px] rounded-lg border border-border bg-popover p-1 shadow-xl'
        positionerClassName='z-10000'
        trigger={
          <Button
            variant='outline'
            size='default'
            type='button'
            className='flex items-center gap-1.5'
            aria-label={`Filter${activeChips.length ? `, ${activeChips.length} active` : ''}`}
            data-track-category='TOPICS_EXPLORER'
            data-track-name='OPEN_FILTERS'
          >
            <FilterLines className='size-3.5' size={14} />
            Filter
          </Button>
        }
      >
        {active ? (
          <>
            <Button
              variant='ghost'
              size='inline'
              ref={backRef}
              type='button'
              onClick={() => setActive(null)}
              className='px-2 py-1 justify-start text-xs mb-1 flex w-full items-center gap-1'
              data-track-category='TOPICS_EXPLORER'
              data-track-name='FILTER_BACK'
            >
              <ChevronLeft className='size-[13px]' size={13} />
              {MENU.find(m => m.id === active)?.label}
            </Button>
            {renderSubmenu()}
          </>
        ) : (
          MENU.map(item => {
            const count = selectedFor(filters, item.id).length;
            const Icon = item.icon;
            return (
              <Button
                size='default'
                variant='ghost'
                key={item.id}
                type='button'
                onClick={() => setActive(item.id)}
                className='justify-start flex w-full items-center gap-2'
                data-track-category='TOPICS_EXPLORER'
                data-track-name='OPEN_FILTER_SUBMENU'
              >
                <Icon size={14} className='text-muted-foreground size-3.5' />
                <span className='flex-1 text-left'>{item.label}</span>
                {count > 0 && <span className='text-xs text-muted-foreground'>{count}</span>}
              </Button>
            );
          })
        )}
      </Popover>

      {activeChips.map(item => {
        const values = selectedFor(filters, item.id);
        const opaque = ID_VALUED.has(item.id);
        // The value truncates at 160px, so the full selection needs a tooltip.
        const summary =
          values.length === 1 && !opaque ? (values[0] ?? '') : `${values.length} selected`;
        return (
          <span
            key={item.id}
            className='flex items-center gap-1 rounded-md border border-primary/40 bg-primary/10 px-2 py-1 text-xs'
            title={opaque ? `${item.label}: ${summary}` : `${item.label}: ${values.join(', ')}`}
          >
            <span className='text-muted-foreground'>{item.label}</span>
            <span className='max-w-[160px] truncate font-medium'>{summary}</span>
            <Button
              variant='ghost'
              size='icon'
              type='button'
              onClick={() => clear(item.id)}
              aria-label={`Clear ${item.label} filter`}
              data-track-category='TOPICS_EXPLORER'
              data-track-name='CLEAR_ONE_FILTER'
            >
              <MultipleCrossCancelDefault className='size-3' size={12} />
            </Button>
          </span>
        );
      })}

      {activeChips.length > 0 && (
        <Button
          className='text-xs'
          variant='ghost'
          size='inline'
          type='button'
          onClick={() => onChange({})}
          data-track-category='TOPICS_EXPLORER'
          data-track-name='CLEAR_FILTERS'
        >
          Clear all
        </Button>
      )}

      {isLoadingTags && <span className='text-xs text-muted-foreground'>Loading tags…</span>}
    </div>
  );
};
