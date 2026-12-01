import { useMemo, useState, type ReactElement, type ReactNode } from 'react';
import { toast } from 'sonner';
import { Lock } from 'lucide-react';
import Button from '../../ui/Button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../ui/Select';
import { useCachedQuery } from '../../../hooks/useCachedQuery';
import { queries } from '../../../zero/queries';
import {
  useInvalidateDependencyState,
  useTicketDependencyState,
  type DependencySnapshot,
} from '../../../hooks/useDependencyState';
import {
  createDependency,
  dependencyErrorMessage,
  nudgeBlocker,
  removeDependency,
  satisfyDependency,
  updateDependency,
  updateSubTicketGating,
  type DependencyEdgeView,
  type DependencyStrength,
} from '../../../services/clients/dependenciesApi';
import { formatShortDate, isRestrictedId, RESTRICTED_LABEL } from './dependencyPresentation';

interface StageOption {
  id: string;
  name: string;
}

interface Props {
  ticket: {
    id: string;
    boardId: string;
    stageName: string;
    statusV2?: string | null | undefined;
    eta?: number | null | undefined;
    updatedAt?: number | null | undefined;
  };
  /** Stages of this ticket's own board, in order. */
  ownStages: readonly StageOption[];
  /** Renders the shared ticket search picker; calls back with the chosen ticket id. */
  renderTicketPicker: (onSelect: (ticketId: string) => void, placeholder: string) => ReactNode;
  /** LINKED rows by the other ticket's id, so a pair that is also a dependency shows once. */
  linkedReferenceIdByTicketId: ReadonlyMap<string, string>;
  onUnlinkReference: (referenceId: string) => void;
  onOpenTicket?: ((ticketId: string) => void) | undefined;
}

const DEFAULT_STAGE = '__default__';

export const StageSelect = ({
  label,
  hint,
  value,
  stages,
  defaultLabel,
  onChange,
}: {
  label: string;
  hint: string;
  value: string | null;
  stages: readonly StageOption[];
  defaultLabel: string;
  onChange: (stageId: string | null) => void;
}): ReactElement => (
  <div
    role='group'
    aria-label={label}
    className='flex flex-col gap-1 text-xs font-medium text-foreground'
  >
    {label}
    <Select
      value={value ?? DEFAULT_STAGE}
      onValueChange={next => onChange(next === DEFAULT_STAGE ? null : next)}
    >
      <SelectTrigger size='sm' className='w-full'>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={DEFAULT_STAGE}>{defaultLabel}</SelectItem>
        {stages.map(stage => (
          <SelectItem key={stage.id} value={stage.id}>
            {stage.name}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
    <span className='text-[11px] font-normal text-muted-foreground'>{hint}</span>
  </div>
);

export const StrengthSelect = ({
  value,
  onChange,
}: {
  value: DependencyStrength;
  onChange: (value: DependencyStrength) => void;
}): ReactElement => (
  <div
    role='group'
    aria-label='Strength'
    className='flex flex-col gap-1 text-xs font-medium text-foreground'
  >
    If someone moves it anyway
    <Select value={value} onValueChange={next => onChange(next as DependencyStrength)}>
      <SelectTrigger size='sm' className='w-full'>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value='SOFT'>Warn: moving needs a reason</SelectItem>
        <SelectItem value='HARD'>Stop: only an admin can move it</SelectItem>
      </SelectContent>
    </Select>
  </div>
);

/** Stages of a board the viewer picked a ticket from. Empty until the ticket's board is known. */
function useStagesOfTicket(ticketId: string | null): readonly StageOption[] {
  const [row] = useCachedQuery(queries.ticketRowById({ ticketId: ticketId ?? '' }), {
    enabled: !!ticketId,
  });
  const boardId = row?.boardId ?? '';
  const [stages] = useCachedQuery(queries.stagesByBoard({ boardId }), { enabled: !!boardId });
  return useMemo(
    () =>
      [...(stages ?? [])]
        .sort((a, b) => a.sequenceNumber - b.sequenceNumber)
        .map(stage => ({ id: stage.id, name: stage.name })),
    [stages],
  );
}

const AddForm = ({
  ticketId,
  ownStages,
  renderTicketPicker,
  onDone,
}: {
  ticketId: string;
  ownStages: readonly StageOption[];
  renderTicketPicker: Props['renderTicketPicker'];
  onDone: () => void;
}): ReactElement => {
  const invalidate = useInvalidateDependencyState();
  const [direction, setDirection] = useState<'BLOCKS' | 'BLOCKED_BY'>('BLOCKED_BY');
  const [otherId, setOtherId] = useState<string | null>(null);
  const [strength, setStrength] = useState<DependencyStrength>('SOFT');
  const [gatedStageId, setGatedStageId] = useState<string | null>(null);
  const [satisfiedStageId, setSatisfiedStageId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const otherStages = useStagesOfTicket(otherId);

  // The dependent is the ticket being held; the blocker is the one it waits on.
  const thisIsBlocker = direction === 'BLOCKS';
  const gatedStages = thisIsBlocker ? otherStages : ownStages;
  const satisfiedStages = thisIsBlocker ? ownStages : otherStages;

  const save = async (): Promise<void> => {
    if (!otherId) return;
    setSaving(true);
    try {
      await createDependency({
        sourceTicketId: thisIsBlocker ? ticketId : otherId,
        targetTicketId: thisIsBlocker ? otherId : ticketId,
        strength,
        gatedStageId,
        satisfiedStageId,
      });
      await invalidate();
      toast.success('Dependency added');
      onDone();
    } catch (error) {
      toast.error(dependencyErrorMessage(error, 'Could not add the dependency'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className='flex flex-col gap-3 rounded-[11px] border border-border p-3'
      data-testid='dependency-add-form'
    >
      <div className='flex gap-2'>
        {(['BLOCKED_BY', 'BLOCKS'] as const).map(value => (
          <Button
            key={value}
            size='sm'
            variant={direction === value ? 'default' : 'outline'}
            onClick={() => {
              setDirection(value);
              setGatedStageId(null);
              setSatisfiedStageId(null);
            }}
          >
            {value === 'BLOCKED_BY' ? 'Blocked by' : 'Blocks'}
          </Button>
        ))}
      </div>
      {renderTicketPicker(id => setOtherId(id), otherId ? 'Change ticket' : '+ Choose a ticket')}
      {otherId && (
        <>
          <StrengthSelect value={strength} onChange={setStrength} />
          <StageSelect
            label={thisIsBlocker ? 'The other ticket is held before' : 'This ticket is held before'}
            hint='It cannot enter this stage, or any stage after it, until the blocker is done.'
            value={gatedStageId}
            stages={gatedStages}
            defaultLabel='Closing: Completed or Cancelled (default)'
            onChange={setGatedStageId}
          />
          <StageSelect
            label='Cleared once the blocker reaches'
            hint='Any later stage clears it too.'
            value={satisfiedStageId}
            stages={satisfiedStages}
            defaultLabel='Completed'
            onChange={setSatisfiedStageId}
          />
        </>
      )}
      <div className='flex justify-end gap-2'>
        <Button variant='outline' size='sm' onClick={onDone}>
          Cancel
        </Button>
        <Button size='sm' disabled={!otherId} loading={saving} onClick={() => void save()}>
          Add dependency
        </Button>
      </div>
    </div>
  );
};

const EditForm = ({
  edge,
  snapshot,
  thisIsDependent,
  onDone,
}: {
  edge: DependencyEdgeView;
  snapshot: DependencySnapshot;
  thisIsDependent: boolean;
  onDone: () => void;
}): ReactElement => {
  const invalidate = useInvalidateDependencyState();
  const [strength, setStrength] = useState<DependencyStrength>(edge.strength);
  const [gatedStageId, setGatedStageId] = useState<string | null>(edge.gatedStageId);
  const [satisfiedStageId, setSatisfiedStageId] = useState<string | null>(edge.satisfiedStageId);
  const [saving, setSaving] = useState(false);

  const stagesOf = (ticketId: string): StageOption[] => {
    const boardId = snapshot.ticketsById.get(ticketId)?.boardId;
    return [...snapshot.stagesById.values()]
      .filter(stage => stage.boardId === boardId)
      .sort((a, b) => a.sequenceNumber - b.sequenceNumber)
      .map(stage => ({ id: stage.id, name: stage.name }));
  };

  const save = async (): Promise<void> => {
    setSaving(true);
    try {
      if (edge.kind === 'CHILD') {
        await updateSubTicketGating(edge.id, { strength, gatedStageId });
      } else {
        await updateDependency(edge.id, { strength, gatedStageId, satisfiedStageId });
      }
      await invalidate();
      toast.success('Dependency updated');
      onDone();
    } catch (error) {
      toast.error(dependencyErrorMessage(error, 'Could not update the dependency'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className='mt-2 flex flex-col gap-3 rounded-md bg-muted/40 p-3'>
      <StrengthSelect value={strength} onChange={setStrength} />
      {thisIsDependent && (
        <StageSelect
          label='Locks this stage'
          hint='It cannot enter this stage, or any stage after it, until the blocker is done.'
          value={gatedStageId}
          stages={stagesOf(edge.dependentTicketId)}
          defaultLabel='Closing: Completed or Cancelled (default)'
          onChange={setGatedStageId}
        />
      )}
      {edge.kind === 'BLOCKS' && (
        <StageSelect
          label='Cleared once the blocker reaches'
          hint='Any later stage clears it too.'
          value={satisfiedStageId}
          stages={stagesOf(edge.blockerTicketId)}
          defaultLabel='Completed'
          onChange={setSatisfiedStageId}
        />
      )}
      <div className='flex justify-end gap-2'>
        <Button variant='outline' size='sm' onClick={onDone}>
          Cancel
        </Button>
        <Button size='sm' loading={saving} onClick={() => void save()}>
          Save
        </Button>
      </div>
    </div>
  );
};

const EdgeRow = ({
  edge,
  ticketId,
  snapshot,
  linkedReferenceId,
  onUnlinkReference,
  onOpenTicket,
}: {
  edge: DependencyEdgeView;
  ticketId: string;
  snapshot: DependencySnapshot;
  linkedReferenceId: string | undefined;
  onUnlinkReference: (referenceId: string) => void;
  onOpenTicket?: ((ticketId: string) => void) | undefined;
}): ReactElement => {
  const invalidate = useInvalidateDependencyState();
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState<'remove' | 'satisfy' | 'nudge' | null>(null);
  const thisIsDependent = edge.dependentTicketId === ticketId;
  const otherId = thisIsDependent ? edge.blockerTicketId : edge.dependentTicketId;
  const other = isRestrictedId(otherId) ? null : snapshot.ticketsById.get(otherId);
  const stageId = thisIsDependent ? edge.satisfiedStageId : edge.gatedStageId;
  const stageName = stageId ? snapshot.stagesById.get(stageId)?.name : null;
  const eta = formatShortDate(other?.eta);
  const needsReview = edge.reviewNeededAt !== null;

  const run = async (
    kind: 'remove' | 'satisfy' | 'nudge',
    work: () => Promise<void>,
    done: string,
  ): Promise<void> => {
    setBusy(kind);
    try {
      await work();
      await invalidate();
      toast.success(done);
    } catch (error) {
      toast.error(dependencyErrorMessage(error, 'That did not work'));
    } finally {
      setBusy(null);
    }
  };

  return (
    <li className='rounded-[11px] border border-border px-3 py-2' data-testid='dependency-row'>
      <div className='flex items-start justify-between gap-3'>
        <div className='min-w-0'>
          {other ? (
            <p className='truncate text-[13px] font-medium text-foreground'>
              {other.xyneId ? `${other.xyneId} · ` : ''}
              {other.title}
            </p>
          ) : (
            <p className='flex items-center gap-1.5 text-[13px] text-muted-foreground'>
              <Lock className='size-3' aria-hidden />
              {RESTRICTED_LABEL}
            </p>
          )}
          <p className='text-[11px] text-muted-foreground'>
            {edge.kind === 'CHILD' ? 'Sub-ticket · ' : ''}
            {edge.strength === 'HARD' ? 'Hard' : 'Soft'}
            {other ? ` · ${other.stageName}` : ''}
            {thisIsDependent
              ? ` · needs ${stageName ?? 'Completed'}`
              : ` · gates ${stageName ?? 'its final stages'}`}
            {eta ? ` · ETA ${eta}` : ''}
            {needsReview ? ' · needs review: the blocker was cancelled or archived' : ''}
          </p>
          {linkedReferenceId && (
            <p className='mt-0.5 flex items-center gap-1.5 text-[11px] text-muted-foreground'>
              Also linked
              <Button
                variant='link'
                size='inline'
                className='h-auto p-0 text-[11px]'
                onClick={() => onUnlinkReference(linkedReferenceId)}
              >
                Unlink
              </Button>
            </p>
          )}
        </div>
        <div className='flex shrink-0 flex-wrap justify-end gap-1'>
          {other && onOpenTicket && (
            <Button variant='ghost' size='sm' onClick={() => onOpenTicket(other.id)}>
              Open
            </Button>
          )}
          {thisIsDependent && edge.kind === 'BLOCKS' && other && !needsReview && (
            <Button
              variant='ghost'
              size='sm'
              loading={busy === 'nudge'}
              onClick={() =>
                void run('nudge', () => nudgeBlocker(edge.id), 'Asked the owner for an update')
              }
            >
              Nudge
            </Button>
          )}
          {needsReview && edge.kind === 'BLOCKS' && (
            <Button
              variant='outline'
              size='sm'
              loading={busy === 'satisfy'}
              onClick={() =>
                void run('satisfy', () => satisfyDependency(edge.id), 'Marked as satisfied')
              }
            >
              Mark as satisfied
            </Button>
          )}
          {!edge.restricted && (
            <Button variant='ghost' size='sm' onClick={() => setEditing(open => !open)}>
              {editing ? 'Close' : 'Edit'}
            </Button>
          )}
          {edge.kind === 'BLOCKS' && !edge.restricted && (
            <Button
              variant='ghost'
              size='sm'
              loading={busy === 'remove'}
              onClick={() =>
                void run('remove', () => removeDependency(edge.id), 'Dependency removed')
              }
            >
              Remove
            </Button>
          )}
        </div>
      </div>
      {editing && (
        <EditForm
          edge={edge}
          snapshot={snapshot}
          thisIsDependent={thisIsDependent}
          onDone={() => setEditing(false)}
        />
      )}
    </li>
  );
};

const GroupHeading = ({ label, count }: { label: string; count: number }): ReactElement => (
  <div className='flex items-center gap-2 py-0.5'>
    <span className='text-[10px] font-semibold uppercase tracking-[0.4px] text-muted-foreground/80'>
      {label}
    </span>
    <span className='font-mono text-[10.5px] tabular-nums text-muted-foreground/60'>{count}</span>
  </div>
);

/**
 * The Dependencies group of the Relationships section: who this ticket waits on, who waits on it,
 * and where to add or change a dependency. It is the one place dependencies are edited; the
 * header strip and the badges only point here. Renders nothing while dependencies are off.
 */
export const DependenciesSection = ({
  ticket,
  ownStages,
  renderTicketPicker,
  linkedReferenceIdByTicketId,
  onUnlinkReference,
  onOpenTicket,
}: Props): ReactElement | null => {
  const [adding, setAdding] = useState(false);
  const { enabled, snapshot, view } = useTicketDependencyState({
    id: ticket.id,
    stageName: ticket.stageName,
    statusV2: ticket.statusV2,
    eta: ticket.eta,
    updatedAt: ticket.updatedAt,
  });
  if (!enabled) return null;

  const waitingOn = view?.blockedBy ?? [];
  const waitingOnThis = view?.blocking ?? [];
  const rows = (edges: DependencyEdgeView[]): ReactElement[] =>
    snapshot
      ? edges.map(edge => {
          const otherId =
            edge.dependentTicketId === ticket.id ? edge.blockerTicketId : edge.dependentTicketId;
          return (
            <EdgeRow
              key={edge.id}
              edge={edge}
              ticketId={ticket.id}
              snapshot={snapshot}
              linkedReferenceId={linkedReferenceIdByTicketId.get(otherId)}
              onUnlinkReference={onUnlinkReference}
              onOpenTicket={onOpenTicket}
            />
          );
        })
      : [];

  return (
    <div className='flex flex-col gap-1.5' data-testid='dependencies-section'>
      <GroupHeading label='Dependencies' count={waitingOn.length + waitingOnThis.length} />
      {waitingOn.length > 0 && (
        <>
          <p className='text-[11px] text-muted-foreground'>Waiting on</p>
          <ul className='flex flex-col gap-1.5'>{rows(waitingOn)}</ul>
        </>
      )}
      {waitingOnThis.length > 0 && (
        <>
          <p className='text-[11px] text-muted-foreground'>Waiting on this</p>
          <ul className='flex flex-col gap-1.5'>{rows(waitingOnThis)}</ul>
        </>
      )}
      {adding ? (
        <AddForm
          ticketId={ticket.id}
          ownStages={ownStages}
          renderTicketPicker={renderTicketPicker}
          onDone={() => setAdding(false)}
        />
      ) : (
        <Button variant='outline' size='sm' className='self-start' onClick={() => setAdding(true)}>
          + Add dependency
        </Button>
      )}
    </div>
  );
};
