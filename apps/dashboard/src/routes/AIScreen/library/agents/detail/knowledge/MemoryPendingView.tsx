import { useState, type ReactElement, type ReactNode } from 'react';
import { useQueryClient, type QueryKey, type UseQueryResult } from '@tanstack/react-query';
import { toast } from 'sonner';
import { CheckTickCircle, MultipleCrossCancelDefault } from '@xyne/icons';
import { ConfirmDialog } from '@/components/ClawAgents/ConfirmDialog';
import { Button } from '@/components/ui/Button/index';
import { Skeleton } from '@/components/ui/Skeleton';
import { Switch } from '@/components/ui/Switch';
import { clawAgentDetailKey } from '@/hooks/useClawAgentDetail';
import { updateClawAgent } from '@/services/claw/clawAuthAgentsService';
import { clawErrorText } from '@/services/claw/clawRequest';
import {
  agentMemoryKey,
  pendingBatchesKey,
  pendingCandidatesKey,
  reviewAllCandidates,
  reviewBatch,
  reviewCandidate,
  type MemoryCandidate,
  type PendingBatch,
  type ReviewAction,
} from './agentMemoryService';

const DEFAULT_MIN_CONFIDENCE = 0.8;

type ReviewRow = { readonly id: string };

function PendingSection({
  title,
  children,
  actions,
}: {
  title: string;
  children: ReactNode;
  actions?: ReactNode;
}): ReactElement {
  return (
    <section className='flex w-full flex-col gap-2'>
      <div className='flex items-center justify-between gap-2'>
        <span className='text-sm font-medium leading-[1.2] tracking-[-0.1px] text-foreground'>
          {title}
        </span>
        {actions}
      </div>
      {children}
    </section>
  );
}

function ReviewButtons({
  disabled,
  label,
  onDecide,
}: {
  disabled?: boolean;
  label: string;
  onDecide: (action: ReviewAction) => void;
}): ReactElement {
  return (
    <div data-person-only className='flex shrink-0 items-center gap-1'>
      <Button
        variant='ghost'
        size='sm'
        disabled={disabled}
        aria-label={`Approve ${label}`}
        onClick={() => onDecide('approve')}
        className='h-8 gap-1 px-2 text-sm'
        data-track-category='Claw Agents'
        data-track-name='Agent detail v2: approve memory'
      >
        <CheckTickCircle className='size-4' aria-hidden />
        Approve
      </Button>
      <Button
        variant='ghost'
        size='sm'
        disabled={disabled}
        aria-label={`Reject ${label}`}
        onClick={() => onDecide('reject')}
        className='h-8 gap-1 px-2 text-sm text-muted-foreground'
        data-track-category='Claw Agents'
        data-track-name='Agent detail v2: reject memory'
      >
        <MultipleCrossCancelDefault className='size-4' aria-hidden />
        Reject
      </Button>
    </div>
  );
}

function AutoApproveRow({
  slug,
  config,
}: {
  slug: string;
  config: Record<string, unknown>;
}): ReactElement {
  const queryClient = useQueryClient();
  const saved = config['memoryAutoApproveMinConfidence'];
  const savedMin =
    typeof saved === 'number' && saved >= 0.5 && saved <= 1 ? saved : DEFAULT_MIN_CONFIDENCE;
  const [auto, setAuto] = useState(config['memoryAutoApprove'] === true);
  const [min, setMin] = useState(String(savedMin));
  const [saving, setSaving] = useState(false);

  const save = async (nextAuto: boolean, nextMin: number): Promise<void> => {
    setSaving(true);
    try {
      // PUT replaces the whole config bag, so the existing keys must be spread back in.
      const updated = await updateClawAgent(slug, {
        config: {
          ...config,
          memoryAutoApprove: nextAuto,
          memoryAutoApproveMinConfidence: nextMin,
        },
      });
      queryClient.setQueryData(clawAgentDetailKey(slug), updated);
    } catch (err) {
      setAuto(config['memoryAutoApprove'] === true);
      setMin(String(savedMin));
      toast.error(clawErrorText(err, 'Could not save the auto-approve setting'));
    } finally {
      setSaving(false);
    }
  };

  const commitMin = (): void => {
    const value = Number(min);
    if (!(value >= 0.5 && value <= 1)) {
      setMin(String(savedMin));
      return;
    }
    if (auto && value !== savedMin) void save(true, value);
  };

  return (
    <div
      data-person-only
      className='flex items-center gap-3 rounded-xl border border-border px-3 py-2.5'
    >
      <Switch
        checked={auto}
        disabled={saving}
        aria-label='Auto-approve confident memories'
        onCheckedChange={next => {
          setAuto(next);
          void save(next, Number(min) >= 0.5 && Number(min) <= 1 ? Number(min) : savedMin);
        }}
        data-track-category='Claw Agents'
        data-track-name='Agent detail v2: toggle memory auto-approve'
      />
      <span className='text-sm leading-5 text-foreground'>Auto-approve above</span>
      <input
        type='number'
        min={0.5}
        max={1}
        step={0.05}
        value={min}
        disabled={!auto || saving}
        aria-label='Auto-approve confidence threshold'
        onChange={e => setMin(e.target.value)}
        onBlur={commitMin}
        data-track-category='Claw Agents'
        data-track-name='Agent detail v2: memory auto-approve threshold'
        className='h-8 w-20 rounded-lg border border-border bg-background px-2 text-sm text-foreground focus:outline-hidden focus:ring-1 focus:ring-ring disabled:opacity-50'
      />
      <span className='text-sm leading-5 text-muted-foreground'>
        Lower-confidence candidates still wait here.
      </span>
    </div>
  );
}

export function PendingView({
  slug,
  canEdit,
  config,
  batches,
  candidates,
}: {
  slug: string;
  canEdit: boolean;
  config: Record<string, unknown>;
  batches: UseQueryResult<PendingBatch[], Error>;
  candidates: UseQueryResult<MemoryCandidate[], Error>;
}): ReactElement {
  const queryClient = useQueryClient();
  const [confirmAll, setConfirmAll] = useState<ReviewAction | null>(null);
  const [bulkBusy, setBulkBusy] = useState(false);

  // Remove the row up front; put the old list back and toast if the call fails.
  const decide = async <T extends ReviewRow>(
    key: QueryKey,
    id: string,
    action: ReviewAction,
    call: () => Promise<unknown>,
  ): Promise<void> => {
    const previous = queryClient.getQueryData<T[]>(key);
    queryClient.setQueryData<T[]>(key, old => old?.filter(row => row.id !== id));
    try {
      await call();
      if (action === 'approve')
        void queryClient.invalidateQueries({ queryKey: agentMemoryKey(slug) });
    } catch (err) {
      queryClient.setQueryData(key, previous);
      toast.error(clawErrorText(err, `Could not ${action} this memory`));
    }
  };

  const decideAll = async (action: ReviewAction): Promise<void> => {
    const key = pendingCandidatesKey(slug);
    const previous = queryClient.getQueryData<MemoryCandidate[]>(key);
    setBulkBusy(true);
    queryClient.setQueryData<MemoryCandidate[]>(key, []);
    try {
      await reviewAllCandidates(slug, action);
      if (action === 'approve')
        void queryClient.invalidateQueries({ queryKey: agentMemoryKey(slug) });
      // Approve-all is capped server-side, so re-read whatever is left.
      void queryClient.invalidateQueries({ queryKey: key });
    } catch (err) {
      queryClient.setQueryData(key, previous);
      toast.error(clawErrorText(err, `Could not ${action} all candidates`));
    } finally {
      setBulkBusy(false);
      setConfirmAll(null);
    }
  };

  const failed = batches.isError || candidates.isError;
  if (failed) {
    return (
      <div className='flex flex-col items-start gap-2'>
        <p className='text-sm text-destructive'>Could not load pending memories.</p>
        <Button
          variant='outline'
          size='sm'
          onClick={() => {
            void batches.refetch();
            void candidates.refetch();
          }}
          data-track-category='Claw Agents'
          data-track-name='Agent detail v2: retry pending memories'
        >
          Retry
        </Button>
      </div>
    );
  }
  if (batches.isLoading || candidates.isLoading) {
    return (
      <div className='flex flex-col gap-2'>
        <Skeleton className='h-14 w-full' />
        <Skeleton className='h-14 w-full' />
      </div>
    );
  }

  const batchRows = batches.data ?? [];
  const candidateRows = candidates.data ?? [];

  return (
    <div className='flex w-full flex-col gap-4'>
      {batchRows.length === 0 && candidateRows.length === 0 && (
        <p className='text-sm text-muted-foreground'>Nothing to review</p>
      )}

      {batchRows.length > 0 && (
        <PendingSection title='Session batches'>
          {batchRows.map(batch => (
            <div
              key={batch.id}
              className='flex items-center gap-3 rounded-xl border border-border p-3'
            >
              <div className='min-w-0 flex-1'>
                <p className='text-sm leading-5 text-foreground'>{batch.reviewDate}</p>
                <p className='text-sm leading-5 text-muted-foreground'>
                  {batch.sessionIds.length} {batch.sessionIds.length === 1 ? 'session' : 'sessions'}
                  {batch.processing ? ' · processing' : ''}
                </p>
              </div>
              {canEdit && (
                <ReviewButtons
                  disabled={batch.processing === true}
                  label={`batch ${batch.reviewDate}`}
                  onDecide={action =>
                    void decide<PendingBatch>(pendingBatchesKey(slug), batch.id, action, () =>
                      reviewBatch(batch.id, action),
                    )
                  }
                />
              )}
            </div>
          ))}
        </PendingSection>
      )}

      {candidateRows.length > 0 && (
        <PendingSection
          title='Candidates'
          actions={
            canEdit && (
              <div data-person-only className='flex items-center gap-1'>
                {(['approve', 'reject'] as const).map(action => (
                  <Button
                    key={action}
                    variant='ghost'
                    size='sm'
                    disabled={bulkBusy}
                    onClick={() => setConfirmAll(action)}
                    className='h-8 px-2 text-sm'
                    data-track-category='Claw Agents'
                    data-track-name={`Agent detail v2: ${action} all memories`}
                  >
                    {action === 'approve' ? 'Approve all' : 'Reject all'}
                  </Button>
                ))}
              </div>
            )
          }
        >
          {candidateRows.map(candidate => (
            <div
              key={candidate.id}
              className='flex items-start gap-3 rounded-xl border border-border p-3'
            >
              <div className='min-w-0 flex-1'>
                <p className='line-clamp-3 text-sm leading-5 text-foreground'>
                  {candidate.content ?? 'Only visible to the person whose session this is'}
                </p>
                <p className='mt-1 text-sm leading-5 text-muted-foreground'>
                  {[
                    candidate.category ?? candidate.subsystem,
                    candidate.curatorConfidence !== null
                      ? `${Math.round(candidate.curatorConfidence * 100)}% confident`
                      : null,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </p>
              </div>
              {canEdit && (
                <ReviewButtons
                  label='memory'
                  onDecide={action =>
                    void decide<MemoryCandidate>(
                      pendingCandidatesKey(slug),
                      candidate.id,
                      action,
                      () => reviewCandidate(candidate.id, action),
                    )
                  }
                />
              )}
            </div>
          ))}
        </PendingSection>
      )}

      {canEdit && <AutoApproveRow slug={slug} config={config} />}

      <ConfirmDialog
        open={confirmAll !== null}
        onOpenChange={next => {
          if (!next) setConfirmAll(null);
        }}
        title={confirmAll === 'approve' ? 'Approve all candidates?' : 'Reject all candidates?'}
        description={
          confirmAll === 'approve'
            ? `All ${candidateRows.length} pending candidates are added to this agent's memory.`
            : `All ${candidateRows.length} pending candidates are discarded.`
        }
        confirmLabel={confirmAll === 'approve' ? 'Approve all' : 'Reject all'}
        danger={confirmAll === 'reject'}
        loading={bulkBusy}
        personOnly
        onConfirm={() => confirmAll && void decideAll(confirmAll)}
      />
    </div>
  );
}
