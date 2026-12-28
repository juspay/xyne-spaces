import type { ReactElement, ReactNode } from 'react';
import { Button } from '@/components/ui/Button';
import { Skeleton } from '@/components/ui/Skeleton';
import { CALL_AUDIT_TRACK } from './callAudit.utils';
import { LoadError } from './LoadError';
import { RecordingDropZone } from './RecordingDropZone';
import { UploadedRecordingList } from './UploadedRecordingList';
import type { RecordingUploads } from './useRecordingUploads';
import type { UploadedRecordings as Recordings } from './useUploadedRecordings';

const Message = ({ children }: { children: ReactNode }): ReactElement => (
  <div className='rounded-lg border border-dashed border-border px-4 py-12 text-center text-sm text-muted-foreground'>
    {children}
  </div>
);

interface UploadedRecordingsProps {
  /** The picked desk's name. Undefined while none is picked. */
  deskName: string | undefined;
  /** Of the button that opens the file picker. */
  chooseButtonId: string;
  recordings: Recordings;
  uploads: RecordingUploads;
}

/** Recordings uploaded for the desk, to audit like its own calls: where they are added, and those there are. */
export const UploadedRecordings = ({
  deskName,
  chooseButtonId,
  recordings: picker,
  uploads,
}: UploadedRecordingsProps): ReactElement => {
  if (!deskName) return <Message>Pick a desk to upload recordings for it</Message>;

  const { recordings, limits } = picker;
  if (recordings && limits) {
    return (
      <div className='flex flex-col gap-4'>
        <RecordingDropZone buttonId={chooseButtonId} limits={limits} uploads={uploads} />
        {recordings.length > 0 && <UploadedRecordingList recordings={recordings} picker={picker} />}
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
        <p className='text-xs text-muted-foreground'>
          Everyone who manages {deskName} can audit, play and delete these recordings. They are kept
          until someone deletes them.
        </p>
      </div>
    );
  }

  if (picker.isLoadingError) {
    return (
      <Message>
        <LoadError what='recordings' onRetry={picker.refetch} />
      </Message>
    );
  }

  return (
    <div className='flex flex-col gap-2' role='status' aria-label='Loading recordings'>
      <Skeleton className='h-36 w-full' />
      <Skeleton className='h-14 w-full' />
    </div>
  );
};
