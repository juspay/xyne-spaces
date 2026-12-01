import { useMemo, useState, type ReactElement } from 'react';
import { toast } from 'sonner';
import { Dialog } from '../../ui/Dialog';
import Button from '../../ui/Button';
import { useCachedQuery } from '../../../hooks/useCachedQuery';
import { queries } from '../../../zero/queries';
import { useInvalidateDependencyState } from '../../../hooks/useDependencyState';
import {
  dependencyErrorMessage,
  updateSubTicketGating,
  type DependencyStrength,
} from '../../../services/clients/dependenciesApi';
import { DependencyDialogFrame } from './DependencyDialogFrame';
import { StageSelect, StrengthSelect } from './DependenciesSection';

interface Props {
  /** The sub-ticket mapping just created, or null when the dialog is closed. */
  mappingId: string | null;
  parentBoardId: string;
  onClose: () => void;
}

/**
 * Asked once, right after a sub-ticket is created: how far may the parent move before this
 * sub-ticket is done? Skipping keeps the default (soft, and the parent's final stages), which is
 * what a sub-ticket with no choice made has always meant.
 */
export const SubTicketGatingDialog = ({
  mappingId,
  parentBoardId,
  onClose,
}: Props): ReactElement | null => {
  const invalidate = useInvalidateDependencyState();
  const [stageId, setStageId] = useState<string | null>(null);
  const [strength, setStrength] = useState<DependencyStrength>('SOFT');
  const [saving, setSaving] = useState(false);
  const [stages] = useCachedQuery(queries.stagesByBoard({ boardId: parentBoardId }), {
    enabled: !!mappingId && !!parentBoardId,
  });
  const options = useMemo(
    () =>
      [...(stages ?? [])]
        .sort((a, b) => a.sequenceNumber - b.sequenceNumber)
        .map(stage => ({ id: stage.id, name: stage.name })),
    [stages],
  );
  if (!mappingId) return null;

  const save = async (): Promise<void> => {
    setSaving(true);
    try {
      await updateSubTicketGating(mappingId, { strength, gatedStageId: stageId });
      await invalidate();
      onClose();
    } catch (error) {
      toast.error(dependencyErrorMessage(error, 'Could not save the sub-ticket gate'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog
      open
      onOpenChange={open => {
        if (!open && !saving) onClose();
      }}
      title='Hold the parent for this sub-ticket?'
      description='Choose what the parent waits for.'
      className='max-w-md'
      testId='sub-ticket-gating-dialog'
    >
      <DependencyDialogFrame
        title='Hold the parent for this sub-ticket?'
        description='By default the parent cannot be closed until this sub-ticket is done. You can hold it back earlier instead.'
      >
        <StageSelect
          label='Parent is held before'
          hint='The parent cannot enter this stage, or any stage after it, until this sub-ticket is done.'
          value={stageId}
          stages={options}
          defaultLabel='Closing: Completed or Cancelled (default)'
          onChange={setStageId}
        />
        <StrengthSelect value={strength} onChange={setStrength} />
        <div className='flex justify-end gap-2'>
          <Button variant='outline' disabled={saving} onClick={onClose}>
            Keep the default
          </Button>
          <Button loading={saving} onClick={() => void save()}>
            Save
          </Button>
        </div>
      </DependencyDialogFrame>
    </Dialog>
  );
};
