import { useRef, useState, type ReactElement, type ReactNode } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Skeleton } from '@/components/ui/Skeleton';
import {
  CALL_AUDIT_QUERY_KEYS,
  getAuditedCall,
  type AuditedCallDetails,
  type AuditedCallSummary,
  type CheckedRule,
} from '@/services/clients/callAuditApi';
import { callFinding } from './auditResults.utils';
import { AuditedCallTitle } from './AuditedCallTitle';
import { CALL_AUDIT_TRACK } from './callAudit.utils';
import { CallPlayer } from './CallPlayer';
import { CheckedRules } from './CheckedRules';
import { FindingText } from './FindingText';
import { LoadError } from './LoadError';
import { useCallRecording } from './useCallRecording';

/** Where the player or the rules would be, when there is something to say instead. */
const Notice = ({ title, children }: { title?: ReactNode; children: ReactNode }): ReactElement => (
  <div className='flex flex-col gap-1 rounded-lg border border-border px-4 py-3 text-sm text-muted-foreground'>
    {title && <p className='font-medium text-foreground'>{title}</p>}
    {children}
  </div>
);

interface CheckedCallProps {
  auditId: string;
  call: AuditedCallSummary;
}

/** One call of an audit: its recording, and what was found for each rule. */
export const CheckedCall = ({ auditId, call }: CheckedCallProps): ReactElement => {
  const audioRef = useRef<HTMLAudioElement>(null);
  const [canPlay, setCanPlay] = useState(true);
  const { data, isError, refetch } = useQuery({
    queryKey: CALL_AUDIT_QUERY_KEYS.auditedCall(auditId, call),
    queryFn: () => getAuditedCall(auditId, call.id),
    // The key has the call's status: the recording plays on when the call has been checked.
    placeholderData: keepPreviousData,
  });
  const recording = useCallRecording(data);

  const playFrom = (seconds: number): void => {
    const audio = audioRef.current;
    if (!audio) return;
    audio.currentTime = seconds;
    // A recording that can't be played is told by its error event.
    audio.play().catch(() => undefined);
  };

  const rulesWith = (result: CheckedRule['result']): CheckedRule[] =>
    data?.rules.filter(rule => rule.result === result) ?? [];
  const broken = rulesWith('broken');
  const unchecked = rulesWith('unchecked');
  const kept = rulesWith('not_broken');

  /** Why nothing plays, with a way to try again. */
  const renderProblem = (problem: string, onRetry: () => void): ReactElement => (
    <Notice>
      <p role='alert'>
        {problem}{' '}
        <button
          type='button'
          onClick={onRetry}
          className='cursor-pointer font-medium text-foreground underline underline-offset-2'
          data-track-category={CALL_AUDIT_TRACK}
          data-track-name='Retry_Recording'
        >
          Try again
        </button>
      </p>
    </Notice>
  );

  const renderRecording = (): ReactElement => {
    if (recording.state === 'none') {
      return (
        <Notice>
          <p>This call has no recording any more.</p>
        </Notice>
      );
    }
    if (recording.state === 'deleted') {
      return (
        <Notice>
          <p>
            This recording was deleted, so it can no longer be played. What was found in it is still
            here.
          </p>
        </Notice>
      );
    }
    if (recording.state === 'loading') {
      return (
        <div role='status' aria-label='Loading the recording'>
          <Skeleton className='h-[62px] w-full rounded-lg' />
        </div>
      );
    }
    if (recording.state === 'failed') {
      return renderProblem('The recording could not be loaded.', recording.retry);
    }
    if (!canPlay) {
      return renderProblem(
        recording.isUpload
          ? "The recording can't be played. This browser may not play this kind of file."
          : "The recording can't be played. The phone provider may no longer have it.",
        () => setCanPlay(true),
      );
    }
    return (
      <CallPlayer
        audioRef={audioRef}
        url={recording.url}
        marks={broken.flatMap(({ name, moments }) =>
          moments.map(({ startSeconds }) => ({ ruleName: name, seconds: startSeconds })),
        )}
        onPlayFrom={playFrom}
        onError={() => setCanPlay(false)}
      />
    );
  };

  const renderFindings = ({ status, error }: AuditedCallDetails): ReactElement => {
    if (status === 'failed') {
      return (
        <Notice title='This call could not be checked'>
          <p>{error ?? 'Run the audit again to retry.'}</p>
        </Notice>
      );
    }
    if (status !== 'done') {
      return (
        <div role='status'>
          <Notice title={<FindingText finding={callFinding({ ...call, status })} />}>
            <p>What is found shows here by itself.</p>
          </Notice>
        </div>
      );
    }

    const onPlay = recording.state === 'ready' && canPlay ? playFrom : null;
    return (
      <div className='flex flex-col gap-4'>
        {broken.length > 0 ? (
          <CheckedRules title='Broken rules' tone='broken' rules={broken} isOpen onPlay={onPlay} />
        ) : (
          <FindingText finding={{ tone: 'clean', text: 'No broken rules found' }} />
        )}
        {unchecked.length > 0 && (
          <CheckedRules
            title='Without an answer'
            tone='failed'
            note={`The audit could not tell whether ${
              unchecked.length === 1 ? 'this rule was' : 'these rules were'
            } broken.`}
            rules={unchecked}
            isOpen
            onPlay={onPlay}
          />
        )}
        {kept.length > 0 && (
          <CheckedRules
            title='Not broken'
            tone='clean'
            rules={kept}
            // Rules that need a look come first.
            isOpen={broken.length + unchecked.length === 0}
            onPlay={onPlay}
          />
        )}
      </div>
    );
  };

  const renderDetails = (): ReactElement => {
    if (data) {
      return (
        <>
          <div className='sticky top-0 z-10 -my-2 bg-background py-2'>{renderRecording()}</div>
          {renderFindings(data)}
        </>
      );
    }
    if (isError) {
      return (
        <div className='py-12 text-center'>
          <LoadError what='call' onRetry={() => void refetch()} />
        </div>
      );
    }
    return (
      <div className='flex flex-col gap-4' role='status' aria-label='Loading the call'>
        <Skeleton className='h-[62px] w-full rounded-lg' />
        <Skeleton className='h-40 w-full rounded-lg' />
      </div>
    );
  };

  return (
    <div className='flex flex-col gap-4'>
      <AuditedCallTitle call={call} />
      {renderDetails()}
    </div>
  );
};
