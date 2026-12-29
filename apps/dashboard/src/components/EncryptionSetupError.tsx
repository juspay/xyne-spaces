import { ReactElement } from 'react';
import { Button } from './ui/Button';
import { encryptionSetupErrorCopy } from '../utils/encryptionSetupErrorCopy';

interface EncryptionSetupErrorProps {
  error: Error;
  onRetry: () => void;
}

/**
 * Shown in place of the app when encryption setup fails: without a transit key Zero stays
 * closed, and the device's key store is never swapped for another, so the user has to see it.
 * It says only what kind of thing failed, never the error itself: the cause is in the error-level
 * setup log. The mobile app's EncryptionSetupErrorScreen has the same device and connection text.
 */
export function EncryptionSetupError({ error, onRetry }: EncryptionSetupErrorProps): ReactElement {
  const { title, body } = encryptionSetupErrorCopy(error);

  return (
    <div
      data-id='encryption-setup-error'
      className='flex h-screen w-full items-center justify-center bg-background'
    >
      <div className='flex flex-col items-center text-center space-y-4 max-w-xl px-4'>
        <img
          src='/svgs/icons/error.svg'
          alt='Error'
          className='w-40 h-36 select-none theme-invert'
          draggable='false'
        />
        <div className='space-y-2'>
          <p className='text-xl font-semibold text-foreground'>{title}</p>
          <p className='text-md text-muted-foreground'>{body}</p>
        </div>
        <Button
          size='lg'
          onClick={onRetry}
          trackId='retry_encryption_setup'
          data-track-category='EncryptionSetupError'
          data-track-name='Retry'
        >
          Try again
        </Button>
      </div>
    </div>
  );
}
