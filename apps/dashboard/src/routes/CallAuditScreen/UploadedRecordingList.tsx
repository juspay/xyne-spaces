import { useState, type ReactElement } from 'react';
import { DeleteDustbin01, FileMusicNote } from '@xyne/icons';
import { ConfirmDialog } from '@/components/ClawAgents/ConfirmDialog';
import { Button } from '@/components/ui/Button';
import { Checkbox } from '@/components/ui/Checkbox/Checkbox';
import { TruncatedTooltip } from '@/components/ui/Tooltip';
import { formatFileSize } from '@/components/ui/utils/files';
import { usePlatform } from '@/hooks/usePlatform';
import { useUsersById } from '@/hooks/useUsers';
import type { DeskRecording } from '@/services/clients/callAuditApi';
import { cn } from '@/utils/classNames';
import { formatDate, formatTimeAmPm } from '@/utils/dateUtils';
import { getUserDisplayName } from '@/utils/userDisplayName';
import { CALL_AUDIT_TRACK, pluralize } from './callAudit.utils';
import { auditedText } from './recordings.utils';
import type { UploadedRecordings } from './useUploadedRecordings';

interface RecordingRowProps {
  recording: DeskRecording;
  uploadedBy: string;
  checked: boolean;
  onToggle: () => void;
  onDelete: () => void;
}

const RecordingRow = ({
  recording,
  uploadedBy,
  checked,
  onToggle,
  onDelete,
}: RecordingRowProps): ReactElement => {
  const checkboxId = `audit-recording-${recording.id}`;
  const createdAt = new Date(recording.createdAt);

  return (
    <li className='flex items-center gap-3 pl-4 pr-2 transition-colors'>
      <Checkbox
        id={checkboxId}
        label=''
        checked={checked}
        onChange={onToggle}
        data-track-category={CALL_AUDIT_TRACK}
        data-track-name='Toggle_Recording'
      />
      <label
        htmlFor={checkboxId}
        className='grid min-w-0 flex-1 cursor-pointer grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-0.5 py-2.5 text-sm text-muted-foreground'
      >
        <span className='flex min-w-0 items-center gap-2'>
          <FileMusicNote className='size-4 shrink-0' aria-hidden />
          <TruncatedTooltip content={recording.fileName}>
            <span className='truncate font-medium text-foreground'>{recording.fileName}</span>
          </TruncatedTooltip>
        </span>
        <span className='text-right'>{auditedText(recording.auditCount)}</span>
        <span className='col-span-2 truncate'>
          {formatFileSize(recording.sizeBytes)}, uploaded by {uploadedBy}, {formatDate(createdAt)},{' '}
          {formatTimeAmPm(createdAt)}
        </span>
      </label>
      <Button
        type='button'
        variant='ghost'
        size='iconSm'
        onClick={onDelete}
        aria-label={`Delete ${recording.fileName}`}
        title='Delete'
        data-track-category={CALL_AUDIT_TRACK}
        data-track-name='Delete_Recording'
      >
        <DeleteDustbin01 aria-hidden />
      </Button>
    </li>
  );
};

interface UploadedRecordingListProps {
  recordings: DeskRecording[];
  picker: Pick<UploadedRecordings, 'isPicked' | 'toggle' | 'pickAll' | 'remove'>;
}

/** The desk's recordings. Those that no audit took yet are checked to begin with. */
export const UploadedRecordingList = ({
  recordings,
  picker: { isPicked, toggle, pickAll, remove },
}: UploadedRecordingListProps): ReactElement => {
  const { isMobile } = usePlatform();
  const usersById = useUsersById();
  /** The recording asked about; it stays while the dialog closes. */
  const [asked, setAsked] = useState<{ open: boolean; recording: DeskRecording | null }>({
    open: false,
    recording: null,
  });
  const pickedCount = recordings.filter(isPicked).length;
  const allPicked = pickedCount === recordings.length;
  const closeDialog = (): void => setAsked(current => ({ ...current, open: false }));

  return (
    <>
      <div className='overflow-hidden rounded-lg border border-border'>
        <div className='border-b border-border bg-muted/40 px-4 py-2.5'>
          <Checkbox
            label={`${pickedCount} of ${pluralize(recordings.length, 'recording')} selected`}
            checked={allPicked}
            indeterminate={pickedCount > 0 && !allPicked}
            onChange={() => pickAll(!allPicked)}
            data-track-category={CALL_AUDIT_TRACK}
            data-track-name='Toggle_All_Recordings'
          />
        </div>
        <ul className={cn('divide-y divide-border', !isMobile && '*:hover:bg-accent/50')}>
          {recordings.map(recording => (
            <RecordingRow
              key={recording.id}
              recording={recording}
              uploadedBy={getUserDisplayName(usersById.get(recording.uploadedBy))}
              checked={isPicked(recording)}
              onToggle={() => toggle(recording.id)}
              onDelete={() => setAsked({ open: true, recording })}
            />
          ))}
        </ul>
      </div>
      <ConfirmDialog
        open={asked.open}
        onOpenChange={open => {
          if (!open) closeDialog();
        }}
        title='Delete this recording?'
        description={`${asked.recording?.fileName ?? 'It'} is deleted for everyone who manages this desk. The results of its audits stay, but it can no longer be played or audited again.`}
        confirmLabel='Delete'
        danger
        loading={remove.isPending}
        onConfirm={() => {
          if (asked.recording) remove.mutate(asked.recording, { onSettled: closeDialog });
        }}
        trackCategory={CALL_AUDIT_TRACK}
      />
    </>
  );
};
