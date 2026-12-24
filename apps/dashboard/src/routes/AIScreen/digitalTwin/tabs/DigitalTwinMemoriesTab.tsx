import { lazy, ReactElement, Suspense, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { SearchDefault } from '@xyne/icons';
import { ChevronDown, ChevronUp } from 'lucide-react';
import { AdminSearchField } from '@/routes/AIScreen/library/admin/components/AdminSearchField';
import { TabMessage } from '@/routes/AIScreen/library/admin/components/TabMessage';
import { Skeleton } from '@xyne/ui/components/skeleton';
import { Button } from '@/components/ui/Button/index';
import { Dialog } from '@/components/ui/Dialog';
import { Tabs, TabsList, TabsTrigger } from '@xyne/ui/components/tabs';
import { ConfirmDialog } from '@/components/ClawAgents/ConfirmDialog';
import { useClawDigitalTwinMemories, useDeleteDigitalTwinMemory } from '@/hooks/useClawDigitalTwin';
import { MemoryCard } from '../components/MemoryCard';
import { CategoryBadge } from '../components/CategoryBadge';
import { CATEGORY_LEGEND, CATEGORY_STYLES } from '../components/subsystems';
import { resolveMemoriesView, type MemoriesView } from '../digitalTwinTabs';
import DigitalTwinHotTab from './DigitalTwinHotTab';
import DigitalTwinRecallTab from './DigitalTwinRecallTab';

// Graph pulls in @xyflow, so keep it out of the eager bundle.
const DigitalTwinGraphTab = lazy(() => import('./DigitalTwinGraphTab'));

const VIEW_OPTIONS: { value: MemoriesView; label: string }[] = [
  { value: 'list', label: 'List' },
  { value: 'hot', label: 'Hot' },
  { value: 'graph', label: 'Graph' },
];

const DELETE_COPY =
  'This removes it from Hindsight and marks all related review rows as rejected. Recall-hit history is retained.';

const MemoriesList = (): ReactElement => {
  const { data, isLoading } = useClawDigitalTwinMemories();
  const deleteMutation = useDeleteDigitalTwinMemory();
  const [search, setSearch] = useState('');
  const [legendOpen, setLegendOpen] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<string | null>(null);

  const memories = useMemo(() => data?.memories ?? [], [data]);

  const filtered = useMemo(() => {
    const q = search.toLowerCase().trim();
    if (!q) return memories;
    return memories.filter(m => m.content.toLowerCase().includes(q));
  }, [memories, search]);

  const visibleCategories = useMemo(
    () =>
      new Set(
        memories.map(m => (m.category ?? '').toLowerCase()).filter(c => c in CATEGORY_STYLES),
      ),
    [memories],
  );

  return (
    <div className='flex flex-col gap-2.5'>
      <div className='sticky top-0 z-10 -mb-2.5 bg-background pb-2.5'>
        <AdminSearchField
          value={search}
          onChange={setSearch}
          placeholder='Search memories'
          ariaLabel='Search memories'
          trackCategory='Claw Agents'
          trackName='Digital Twin: search memories'
          className='w-full'
        />
      </div>

      {visibleCategories.size > 0 && (
        <div className='rounded-lg border border-border bg-muted/40'>
          <button
            type='button'
            onClick={() => setLegendOpen(o => !o)}
            data-track-category='Claw Agents'
            data-track-name='Digital Twin category legend toggle'
            className='flex w-full items-center justify-between px-2.5 py-1.5 text-left'
          >
            <span className='text-xs font-medium uppercase tracking-wide text-muted-foreground'>
              Category guide
            </span>
            {legendOpen ? (
              <ChevronUp className='size-3 text-muted-foreground' />
            ) : (
              <ChevronDown className='size-3 text-muted-foreground' />
            )}
          </button>
          {legendOpen && (
            <div className='flex flex-col gap-1.5 border-t border-border px-2.5 py-2'>
              {CATEGORY_LEGEND.filter(row => visibleCategories.has(row.key)).map(row => (
                <div key={row.key} className='flex items-start gap-2'>
                  <CategoryBadge category={row.key} />
                  <span className='text-xs text-muted-foreground'>{row.description}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {isLoading ? (
        <div className='flex flex-col gap-1.5'>
          {Array.from({ length: 4 }).map((_, i) => (
            <Skeleton key={i} className='h-16 rounded-lg' />
          ))}
        </div>
      ) : filtered.length === 0 && search.trim() ? (
        <TabMessage>No memories match &ldquo;{search}&rdquo;</TabMessage>
      ) : memories.length === 0 ? (
        <TabMessage>
          No memories yet — go to Proposals, approve the ones that look right, and they’ll show up
          here.
        </TabMessage>
      ) : (
        <ul className='flex flex-col'>
          {filtered.map(memory => (
            <MemoryCard
              key={memory.hindsightMemoryId}
              memory={memory}
              onDelete={setPendingDelete}
              query={search}
            />
          ))}
        </ul>
      )}

      <ConfirmDialog
        open={pendingDelete !== null}
        onOpenChange={open => {
          if (!open) setPendingDelete(null);
        }}
        title='Delete this memory?'
        description={DELETE_COPY}
        confirmLabel='Delete'
        danger
        loading={deleteMutation.isPending}
        onConfirm={() => {
          if (!pendingDelete) return;
          deleteMutation.mutate(
            { hindsightMemoryId: pendingDelete },
            { onSuccess: () => setPendingDelete(null) },
          );
        }}
      />
    </div>
  );
};

const DigitalTwinMemoriesTab = (): ReactElement => {
  const [searchParams, setSearchParams] = useSearchParams();
  const view = resolveMemoriesView(searchParams.get('view'), searchParams.get('tab'));
  const [recallOpen, setRecallOpen] = useState(false);

  const setView = (next: MemoriesView): void => {
    const params = new URLSearchParams(searchParams);
    params.set('tab', 'memories');
    params.set('view', next);
    setSearchParams(params, { replace: true });
  };

  return (
    <div className='flex flex-col gap-3'>
      <div className='flex items-center justify-between gap-2'>
        <Tabs value={view} onValueChange={value => setView(value as MemoriesView)}>
          <TabsList variant='enclosed' size='sm' aria-label='Memories view'>
            {VIEW_OPTIONS.map(option => (
              <TabsTrigger
                key={option.value}
                value={option.value}
                className='flex-none'
                data-track-category='Claw Digital Twin'
                data-track-name={`Digital Twin memories view: ${option.label}`}
                data-track-metadata={JSON.stringify({ value: option.value })}
              >
                {option.label}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
        <Button
          type='button'
          variant='outline'
          size='default'
          onClick={() => setRecallOpen(true)}
          data-track-category='Claw Digital Twin'
          data-track-name='Digital Twin: open test recall'
        >
          <SearchDefault className='size-4' aria-hidden />
          Test recall
        </Button>
      </div>
      {view === 'list' && <MemoriesList />}
      {view === 'hot' && <DigitalTwinHotTab />}
      {view === 'graph' && (
        <Suspense fallback={<Skeleton className='h-[420px] w-full rounded-lg' />}>
          <DigitalTwinGraphTab />
        </Suspense>
      )}
      <Dialog
        open={recallOpen}
        onOpenChange={setRecallOpen}
        title='Test recall'
        description='Runs the retrieval your Twin uses when drafting a reply.'
        className='max-w-2xl'
      >
        <div className='p-4'>
          <DigitalTwinRecallTab />
        </div>
      </Dialog>
    </div>
  );
};

export default DigitalTwinMemoriesTab;
