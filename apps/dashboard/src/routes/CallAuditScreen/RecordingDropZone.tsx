import { useRef, useState, type ReactElement } from 'react';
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
            {hasFailed || status === 'waiting' ? formatFileSize(file.size) : sentText(sent)}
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

interface RecordingDropZoneProps {
  /** Of the button that opens the file picker. */
  buttonId: string;
  limits: UploadLimits;
  uploads: RecordingUploads;
}

/** Where recordings are added, by dropping them or picking them, and the files on their way. */
export const RecordingDropZone = ({
  buttonId,
  limits,
  uploads: { uploads, add, retry, remove },
}: RecordingDropZoneProps): ReactElement => {
  const inputRef = useRef<HTMLInputElement>(null);
  const [isOver, setIsOver] = useState(false);
  const { isMobile } = usePlatform();

  return (
    <div className='flex flex-col gap-2'>
      <div
        className={cn(
          'flex flex-col items-center gap-3 rounded-lg border border-dashed border-border px-4 py-7 text-center transition-colors',
          isOver && 'border-ring bg-accent/50',
        )}
        onDragOver={event => {
          event.preventDefault();
          setIsOver(true);
        }}
        onDragLeave={event => {
          // Not when the pointer only moved onto something inside.
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setIsOver(false);
        }}
        onDrop={event => {
          event.preventDefault();
          setIsOver(false);
          add([...event.dataTransfer.files]);
        }}
      >
        <UploadUp className='size-5 text-muted-foreground' aria-hidden />
        <div className='flex flex-col gap-1 text-sm text-muted-foreground'>
          <p className='font-medium text-foreground'>
            {isMobile ? 'Add recordings to audit' : 'Drop recordings here to audit them'}
          </p>
          <p>{acceptsText(limits)}</p>
        </div>
        <input
          ref={inputRef}
          type='file'
          multiple
          accept={acceptedTypes(limits)}
          className='hidden'
          onChange={event => {
            add([...(event.target.files ?? [])]);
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
      {uploads.length > 0 && (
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
      )}
    </div>
  );
};
