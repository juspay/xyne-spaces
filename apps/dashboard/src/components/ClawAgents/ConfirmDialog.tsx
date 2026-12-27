import { ReactElement, ReactNode } from 'react';
import { Dialog } from '@/components/ui/Dialog';
import { Button } from '@/components/ui/Button';
import { cn } from '@/utils/classNames';

interface ConfirmDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  /** Style the confirm button as destructive. */
  danger?: boolean;
  loading?: boolean;
  onConfirm: () => void;
  /** `data-track-category` for both buttons; defaults to the claw-agents surface. */
  trackCategory?: string;
}

/**
 * Minimal confirm dialog for the claw-agents surface, built on the shared
 * `Dialog` primitive (whose `title`/`description` are a11y-only, so the visible
 * copy is rendered in the body here).
 */
export const ConfirmDialog = ({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  danger = false,
  loading = false,
  onConfirm,
  trackCategory = 'Claw Agents',
}: ConfirmDialogProps): ReactElement => (
  <Dialog open={open} onOpenChange={onOpenChange} title={title} description={description}>
    <div className='p-6'>
      <h2 className={cn('text-[18px] font-semibold text-foreground', !!description && 'mb-2')}>
        {title}
      </h2>
      {description && (
        <p className='text-[14px] leading-6 text-muted-foreground mb-6'>{description}</p>
      )}
      <div className={cn('flex justify-end gap-3', !description && 'mt-6')}>
        <Button
          size='lg'
          type='button'
          variant='secondary'
          onClick={() => onOpenChange(false)}
          data-track-category={trackCategory}
          data-track-name='CANCEL_CONFIRM_DIALOG'
          disabled={loading}
        >
          {cancelLabel}
        </Button>
        <Button
          size='lg'
          type='button'
          variant={danger ? 'destructive' : 'default'}
          loading={loading}
          onClick={onConfirm}
          data-track-category={trackCategory}
          data-track-name='CONFIRM_DIALOG_ACTION'
        >
          {confirmLabel}
        </Button>
      </div>
    </div>
  </Dialog>
);
