import type { ReactElement } from 'react';
import type { AxiosProgressEvent } from 'axios';
import { toast } from 'sonner';
import { fileEncryptionActive } from '../services/fileEncryptionInterceptors';

/** Smaller uploads finish too quickly for a progress bar to be useful. */
const MIN_PROGRESS_UPLOAD_BYTES = 10 * 1024 * 1024;

function UploadProgressCard({
  title,
  status,
  percent,
}: {
  title: string;
  status: string;
  percent: number;
}): ReactElement {
  return (
    <div className='space-y-2'>
      <div className='truncate text-sm font-semibold'>{title}</div>
      <div
        role='progressbar'
        aria-label={`Uploading ${title}`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
        className='h-1.5 overflow-hidden rounded-full bg-muted'
      >
        <div
          className='h-full rounded-full bg-primary transition-[width] duration-300'
          style={{ width: `${percent}%` }}
        />
      </div>
      <div className='flex justify-between text-xs text-muted-foreground'>
        <span>{status}</span>
        <span>{percent}%</span>
      </div>
    </div>
  );
}

export interface UploadProgressToast {
  onUploadProgress: (event: AxiosProgressEvent) => void;
  dismiss: () => void;
}

/**
 * Top-right progress card for one upload request, or null when the files are too small to need one.
 * The caller dismisses it when the request ends, and reports a failure itself.
 */
export function showUploadProgressToast(files: File[]): UploadProgressToast | null {
  const totalBytes = files.reduce((sum, file) => sum + file.size, 0);
  if (totalBytes <= MIN_PROGRESS_UPLOAD_BYTES) return null;

  const id = `upload-progress-${crypto.randomUUID()}`;
  const title = files.length === 1 ? files[0]!.name : `${files.length} files`;
  const render = (status: string, percent: number): void => {
    toast.custom(() => <UploadProgressCard title={title} status={status} percent={percent} />, {
      id,
      duration: Infinity,
      dismissible: false,
      className: 'w-(--width) rounded-lg shadow-lg',
    });
  };

  // The files are encrypted before the first byte is sent.
  render(fileEncryptionActive() ? 'Encrypting…' : 'Preparing…', 0);

  return {
    onUploadProgress: ({ progress }): void => {
      if (progress === undefined) return;
      const percent = Math.min(100, Math.floor(progress * 100));
      render(percent === 100 ? 'Processing…' : 'Uploading…', percent);
    },
    dismiss: (): void => {
      toast.dismiss(id);
    },
  };
}
