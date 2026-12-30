import { useState, type ReactElement } from 'react';
import { Button } from '@/components/ui/Button';
import { Skeleton } from '@/components/ui/Skeleton';
import { CALL_AUDIT_TRACK } from './callAudit.utils';
import { LoadError } from './LoadError';
import { RecordingDropZone, RecordingUploadList } from './RecordingDropZone';
import { UploadedRecordingList } from './UploadedRecordingList';
import type { RecordingUploads } from './useRecordingUploads';
import type { UploadedRecordings as Recordings } from './useUploadedRecordings';

interface UploadedRecordingsProps {
  /** Of the button that opens the file picker. */
  chooseButtonId: string;
  recordings: Recordings;
  uploads: RecordingUploads;
}

/** The user's own recordings, to audit like a desk's calls: where they are added, and those there are. */
export const UploadedRecordings = ({
  chooseButtonId,
  recordings: picker,
  uploads,
}: UploadedRecordingsProps): ReactElement => {
  const [isOver, setIsOver] = useState(false);

  const renderRecordings = (): ReactElement => {
    if (picker.recordings) {
      return (
        <>
          {picker.recordings.length > 0 && (
            <UploadedRecordingList recordings={picker.recordings} picker={picker} />
          )}
          {picker.hasOlder && (
            <Button
              type='button'
              variant='outline'
              size='sm'
              className='self-center'
              loading={picker.isLoadingOlder}
              onClick={picker.loadOlder}
              data-track-category={CALL_AUDIT_TRACK}
              data-track-name='Show_Older_Recordings'
            >
              Show older recordings
            </Button>
          )}
        </>
      );
    }
    if (picker.isLoadingError) {
      return (
        <div className='rounded-lg border border-dashed border-border px-4 py-12 text-center'>
          <LoadError what='recordings' onRetry={picker.refetch} />
        </div>
      );
    }
    return (
      <div className='flex flex-col gap-2' role='status' aria-label='Loading recordings'>
        <Skeleton className='h-14 w-full' />
        <Skeleton className='h-14 w-full' />
      </div>
    );
  };

  return (
    // All of it takes a drop: a file that misses the drop zone would open instead of the page.
    <div
      className='flex flex-col gap-4'
      onDragOver={event => {
        if (!event.dataTransfer.types.includes('Files')) return;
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
        uploads.add([...event.dataTransfer.files]);
      }}
    >
      <div className='flex flex-col gap-1.5'>
        <RecordingDropZone
          buttonId={chooseButtonId}
          limits={picker.limits}
          isOver={isOver}
          onAdd={uploads.add}
        />
        <p className='text-xs text-muted-foreground'>
          Only you can play your uploads. They are kept until you delete them.
        </p>
      </div>
      {uploads.uploads.length > 0 && <RecordingUploadList uploads={uploads} />}
      {renderRecordings()}
    </div>
  );
};
