import { useEffect, useState, type ReactElement } from 'react';
import { useBlocker } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { MultipleCrossCancelDefault } from '@xyne/icons';
import { toast } from 'sonner';
import { ConfirmDialog } from '@/components/ClawAgents/ConfirmDialog';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { Skeleton } from '@/components/ui/Skeleton';
import { CALL_AUDIT_QUERY_KEYS, getRuleBook } from '@/services/clients/callAuditApi';
import { CALL_AUDIT_TRACK, failedWith } from './callAudit.utils';
import { LoadError } from './LoadError';
import { RuleBookForm, type RuleBookFormProps } from './RuleBookForm';

interface RuleBookEditorProps extends Omit<RuleBookFormProps, 'book' | 'onReload'> {
  ruleBookId: string | null;
  fallbackFocusId: string;
}

/** The form, once the book is here. */
const RuleBookEditor = ({
  ruleBookId,
  fallbackFocusId,
  ...formProps
}: RuleBookEditorProps): ReactElement => {
  const {
    data: book,
    error,
    refetch,
  } = useQuery({
    queryKey: CALL_AUDIT_QUERY_KEYS.ruleBook(ruleBookId ?? ''),
    queryFn: () => getRuleBook(ruleBookId ?? ''),
    enabled: ruleBookId !== null,
    // Read on every opening, and after that only when asked: a new version starts the form over.
    gcTime: 0,
    staleTime: Infinity,
  });

  // The dialog has no trigger of its own to give the focus back to when it closes.
  useEffect(() => {
    const opener = document.activeElement;
    return (): void => {
      const isGone = !opener?.isConnected || opener === document.body;
      const next = isGone ? document.getElementById(fallbackFocusId) : opener;
      if (next instanceof HTMLElement) next.focus();
    };
  }, [fallbackFocusId]);

  const handleReload = async (): Promise<void> => {
    const { isError } = await refetch();
    if (isError) toast.error('Could not load the rule book');
  };

  if (book || ruleBookId === null) {
    return (
      <RuleBookForm
        key={book?.updatedAt}
        book={book ?? null}
        onReload={() => void handleReload()}
        {...formProps}
      />
    );
  }

  if (error) {
    return (
      <div className='flex flex-col items-center gap-4 px-6 py-16 text-center'>
        {failedWith(error, 404) ? (
          <>
            <p role='alert' className='text-sm text-muted-foreground'>
              Someone deleted this rule book.
            </p>
            <Button
              type='button'
              variant='outline'
              size='sm'
              onClick={() => void formProps.onDone(null)}
              data-track-category={CALL_AUDIT_TRACK}
              data-track-name='Close_Deleted_Rule_Book'
            >
              Close
            </Button>
          </>
        ) : (
          <LoadError what='rule book' onRetry={() => void refetch()} />
        )}
      </div>
    );
  }

  return (
    <div
      role='status'
      aria-label='Loading the rule book'
      className='flex flex-col gap-4 overflow-hidden px-6 py-5'
    >
      <Skeleton className='h-9 w-full' />
      <Skeleton className='h-9 w-full' />
      <Skeleton className='h-44 w-full' />
      <Skeleton className='h-44 w-full' />
    </div>
  );
};

interface RuleBookDialogProps {
  open: boolean;
  /** The book to edit, or null for a new one. */
  ruleBookId: string | null;
  /** Gets the focus on closing when what opened the dialog is gone: an item of a list, or a deleted book's "Edit". */
  fallbackFocusId: string;
  onClose: () => void;
  /** Saved under this id, or deleted (null). */
  onDone: (ruleBookId: string | null) => Promise<void>;
}

/** Writes a rule book: a new one, or one that is saved already. For Support admins. */
export const RuleBookDialog = ({
  open,
  ruleBookId,
  fallbackFocusId,
  onClose,
  onDone,
}: RuleBookDialogProps): ReactElement => {
  const [changed, setChanged] = useState(false);
  const [askingToDiscard, setAskingToDiscard] = useState(false);

  // Unsaved changes are not lost without asking: not by closing, not by Back, not by a reload.
  const blocker = useBlocker(
    ({ currentLocation, nextLocation }) =>
      changed && currentLocation.pathname !== nextLocation.pathname,
  );
  useEffect(() => {
    if (!changed) return;
    const warn = (event: BeforeUnloadEvent): void => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    return (): void => window.removeEventListener('beforeunload', warn);
  }, [changed]);

  const handleClose = (): void => (changed ? setAskingToDiscard(true) : onClose());
  const handleKeep = (): void => {
    setAskingToDiscard(false);
    blocker.reset?.();
  };
  const handleDiscard = (): void => {
    setAskingToDiscard(false);
    if (blocker.state === 'blocked') blocker.proceed();
    else onClose();
  };

  const title = ruleBookId === null ? 'New rule book' : 'Edit rule book';

  return (
    <>
      <Dialog
        open={open}
        onOpenChange={next => {
          if (!next) handleClose();
        }}
        title={title}
        className='w-[96vw] max-w-2xl'
        // The drawer takes a tap on a toast's Undo for a tap outside.
        mobileVariant='dialog'
      >
        <div className='flex max-h-[88vh] flex-col overflow-hidden'>
          <div className='flex items-start justify-between gap-4 border-b border-border px-6 py-4'>
            <div className='flex flex-col gap-1'>
              <h2 className='text-lg font-semibold text-foreground'>{title}</h2>
              <p className='text-sm text-muted-foreground'>
                The rules calls are checked against. Shared with everyone who runs audits in this
                workspace.
              </p>
            </div>
            <Button
              type='button'
              variant='ghost'
              size='iconSm'
              aria-label='Close'
              onClick={handleClose}
              data-track-category={CALL_AUDIT_TRACK}
              data-track-name='Close_Rule_Book'
            >
              <MultipleCrossCancelDefault aria-hidden />
            </Button>
          </div>
          <RuleBookEditor
            ruleBookId={ruleBookId}
            fallbackFocusId={fallbackFocusId}
            onChangedChange={setChanged}
            onCancel={handleClose}
            onDone={onDone}
          />
        </div>
      </Dialog>
      <ConfirmDialog
        open={askingToDiscard || blocker.state === 'blocked'}
        onOpenChange={next => {
          if (!next) handleKeep();
        }}
        title='Discard your changes?'
        description='What you changed in this rule book is not saved yet.'
        confirmLabel='Discard'
        cancelLabel='Keep editing'
        danger
        onConfirm={handleDiscard}
        trackCategory={CALL_AUDIT_TRACK}
      />
    </>
  );
};
