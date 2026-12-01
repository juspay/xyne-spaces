import type { ReactElement } from 'react';
import { Dialog } from '../../ui/Dialog';
import Button from '../../ui/Button';
import { DependencyDialogFrame } from './DependencyDialogFrame';

interface Props {
  /** How many sub-tickets are still open. The dialog is closed when this is null. */
  openCount: number | null;
  busy: boolean;
  onCancelChildren: () => void;
  onKeepOpen: () => void;
  onBack: () => void;
}

/**
 * Shown when a ticket with open sub-tickets is about to be cancelled. Cancelling the sub-tickets
 * first also clears the parent's dependency gate, so the common answer is one click.
 */
export const CancelChildrenDialog = ({
  openCount,
  busy,
  onCancelChildren,
  onKeepOpen,
  onBack,
}: Props): ReactElement | null => {
  if (openCount === null) return null;
  const noun = openCount === 1 ? 'sub-ticket' : 'sub-tickets';
  return (
    <Dialog
      open
      onOpenChange={open => {
        if (!open && !busy) onBack();
      }}
      title={`${openCount} open ${noun}`}
      description={`This ticket has ${openCount} open ${noun}. Cancel ${openCount === 1 ? 'it' : 'them'} too, or keep ${openCount === 1 ? 'it' : 'them'} open?`}
      className='max-w-md'
      testId='cancel-children-dialog'
    >
      <DependencyDialogFrame
        title={`${openCount} open ${noun}`}
        description={`This ticket has ${openCount} open ${noun}. Cancel ${openCount === 1 ? 'it' : 'them'} too, or keep ${openCount === 1 ? 'it' : 'them'} open?`}
      >
        <div className='flex flex-wrap justify-end gap-2'>
          <Button variant='outline' disabled={busy} onClick={onBack}>
            Back
          </Button>
          <Button variant='outline' disabled={busy} onClick={onKeepOpen}>
            Keep them open
          </Button>
          <Button loading={busy} onClick={onCancelChildren} data-testid='cancel-children-confirm'>
            Cancel {openCount === 1 ? 'it' : 'them'} too
          </Button>
        </div>
      </DependencyDialogFrame>
    </Dialog>
  );
};
