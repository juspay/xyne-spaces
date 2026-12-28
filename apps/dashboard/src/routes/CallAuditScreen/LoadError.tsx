import type { ReactElement } from 'react';
import { CALL_AUDIT_TRACK } from './callAudit.utils';

interface LoadErrorProps {
  /** What did not load, as in "Could not load the calls". */
  what: string;
  onRetry: () => void;
}

export const LoadError = ({ what, onRetry }: LoadErrorProps): ReactElement => (
  <p role='alert' className='text-xs text-destructive'>
    Could not load the {what}.{' '}
    <button
      type='button'
      onClick={onRetry}
      className='cursor-pointer font-medium underline underline-offset-2'
      data-track-category={CALL_AUDIT_TRACK}
      data-track-name='Retry_Load'
    >
      Try again
    </button>
  </p>
);
