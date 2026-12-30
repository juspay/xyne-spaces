import { useRef, type ReactElement } from 'react';
import { FileMusicNote, MultipleCrossCancelDefault, UploadUp } from '@xyne/icons';
import { Button } from '@/components/ui/Button';
import { formatFileSize } from '@/components/ui/utils/files';
import { usePlatform } from '@/hooks/usePlatform';
import type { UploadLimits } from '@/services/clients/callAuditApi';
import { cn } from '@/utils/classNames';
import { CALL_AUDIT_TRACK } from './callAudit.utils';
import { acceptedTypes, acceptsText, sentText } from './recordings.utils';
import type { RecordingUpload, RecordingUploads } from './useRecordingUploads';

interface UploadRowProps {
  upload: RecordingUpload;
  onRetry: () => void;
  onRemove: () => void;
}

/** A file on its way, with how far it is, or why it did not get there. */
const UploadRow = ({ upload, onRetry, onRemove }: UploadRowProps): ReactElement => {
  const { file, status, sent, error, canRetry } = upload;
  const hasFailed = status === 'failed';
  return (
    <li className='flex items-center gap-3 px-4 py-2.5'>
      <FileMusicNote className='size-4 shrink-0 text-muted-foreground' aria-hidden />
      <div className='flex min-w-0 flex-1 flex-col gap-1.5'>
        <div className='flex items-baseline justify-between gap-3 text-sm'>
          <span className='truncate text-foreground'>{file.name}</span>
          <span className='shrink-0 tabular-nums text-muted-foreground'>
            {status === 'uploading' ? sentText(sent) : formatFileSize(file.size)}
          </span>
        </div>
        {hasFailed ? (
          <p role='alert' className='text-xs text-destructive'>
            {error}
          </p>
        ) : (
          <progress
            value={sent}
            max={1}
            aria-label={`Uploading ${file.name}`}
            className='h-1 w-full appearance-none overflow-hidden rounded-full bg-muted [&::-moz-progress-bar]:bg-primary [&::-webkit-progress-bar]:bg-muted [&::-webkit-progress-value]:bg-primary [&::-webkit-progress-value]:transition-[width]'
          />
        )}
      </div>
      {hasFailed && canRetry && (
        <Button
          type='button'
          variant='ghost'
          size='sm'
          onClick={onRetry}
          data-track-category={CALL_AUDIT_TRACK}
          data-track-name='Retry_Upload'
        >
          Try again
        </Button>
      )}
      <Button
        type='button'
        variant='ghost'
        size='iconSm'
        onClick={onRemove}
        aria-label={hasFailed ? `Remove ${file.name}` : `Stop uploading ${file.name}`}
        title={hasFailed ? 'Remove' : 'Stop uploading'}
        data-track-category={CALL_AUDIT_TRACK}
        data-track-name={hasFailed ? 'Remove_Failed_Upload' : 'Stop_Upload'}
      >
        <MultipleCrossCancelDefault aria-hidden />
      </Button>
    </li>
  );
};

/** The files on their way, and those that did not get there. */
export const RecordingUploadList = ({
  uploads: { uploads, retry, remove },
}: {
  uploads: RecordingUploads;
}): ReactElement => (
  <ul
    aria-label='Files being uploaded'
    className='divide-y divide-border rounded-lg border border-border'
  >
    {uploads.map(upload => (
      <UploadRow
        key={upload.key}
        upload={upload}
        onRetry={() => retry(upload.key)}
        onRemove={() => remove(upload.key)}
      />
    ))}
  </ul>
);

interface RecordingDropZoneProps {
  /** Of the button that opens the file picker. */
  buttonId: string;
  /** What can be uploaded. Undefined until that is known. */
  limits: UploadLimits | undefined;
  /** Whether files are being dragged over the part of the page that takes them. */
  isOver: boolean;
  onAdd: (files: File[]) => void;
}

/** Says where to drop recordings, and opens the file picker. The drop itself is up to what it is in. */
export const RecordingDropZone = ({
  buttonId,
  limits,
  isOver,
  onAdd,
}: RecordingDropZoneProps): ReactElement => {
  const inputRef = useRef<HTMLInputElement>(null);
  const { isMobile } = usePlatform();

  return (
    <div
      className={cn(
        'flex flex-col items-center justify-center gap-3 rounded-lg border border-dashed border-border px-4 py-6 text-center transition-colors',
        isOver && 'border-ring bg-accent/50',
      )}
    >
      <UploadUp className='size-5 text-muted-foreground' aria-hidden />
      <div className='flex flex-col gap-1'>
        <p className='text-sm font-medium text-foreground'>
          {isMobile ? 'Add recordings to audit' : 'Drop recordings here to audit them'}
        </p>
        <p className='text-xs text-muted-foreground'>
          {limits ? acceptsText(limits) : 'mp3, wav, m4a and other audio files'}
        </p>
      </div>
      <input
        ref={inputRef}
        type='file'
        multiple
        accept={limits && acceptedTypes(limits)}
        className='hidden'
        onChange={event => {
          onAdd([...(event.target.files ?? [])]);
          // So the same file can be picked again after it failed.
          event.target.value = '';
        }}
      />
      <Button
        id={buttonId}
        type='button'
        variant='outline'
        size='sm'
        onClick={() => inputRef.current?.click()}
        data-track-category={CALL_AUDIT_TRACK}
        data-track-name='Choose_Recordings'
      >
        Choose files
      </Button>
    </div>
  );
};
