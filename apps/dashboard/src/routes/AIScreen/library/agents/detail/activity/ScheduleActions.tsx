import type { ReactElement } from 'react';
import { Pause, Pencil, Play } from 'lucide-react';
import { runTaskText } from '@/services/claw/clawRunsTypes';
import {
  canEditJob,
  canPauseJob,
  canResumeJob,
  type EditableScheduledJob,
} from './scheduledJobEdit';
import { Button } from '@/components/ui/Button';

export function ScheduleActions({
  job,
  busy,
  onEdit,
  onPause,
  onResume,
}: {
  job: EditableScheduledJob;
  busy: boolean;
  onEdit: () => void;
  onPause: () => void;
  onResume: () => void;
}): ReactElement {
  const name = runTaskText(job.label || job.task);
  return (
    <span className='flex shrink-0 items-center gap-0.5'>
      {canEditJob(job) && (
        <Button
          type='button'
          variant='ghost'
          size='icon-sm'
          onClick={onEdit}
          disabled={busy}
          aria-label={`Edit ${name}`}
          title='Edit schedule'
          data-track-category='Claw Agents'
          data-track-name='Schedule: open edit'
          data-testid='schedule-edit'
        >
          <Pencil className='size-3.5' aria-hidden />
        </Button>
      )}
      {canPauseJob(job) && (
        <Button
          type='button'
          variant='ghost'
          size='icon-sm'
          onClick={onPause}
          disabled={busy}
          aria-label={`Pause ${name}`}
          title='Pause schedule'
          data-track-category='Claw Agents'
          data-track-name='Schedule: pause'
          data-testid='schedule-pause'
        >
          <Pause className='size-3.5' aria-hidden />
        </Button>
      )}
      {canResumeJob(job) && (
        <Button
          type='button'
          variant='ghost'
          size='icon-sm'
          onClick={onResume}
          disabled={busy}
          aria-label={`Resume ${name}`}
          title='Resume schedule'
          data-track-category='Claw Agents'
          data-track-name='Schedule: resume'
          data-testid='schedule-resume'
        >
          <Play className='size-3.5' aria-hidden />
        </Button>
      )}
    </span>
  );
}
