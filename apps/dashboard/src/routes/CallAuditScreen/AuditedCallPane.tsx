import { useEffect, useRef, useState, type ReactElement, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft } from '@xyne/icons';
import { Button } from '@/components/ui/Button';
import { Skeleton } from '@/components/ui/Skeleton';
import { useStopWhenCovered } from '@/hooks/usePageCoverage';
import {
  CALL_AUDIT_QUERY_KEYS,
  getAuditedCall,
  type AuditedCallSummary,
  type CheckedRule,
} from '@/services/clients/callAuditApi';
import { callFinding } from './auditResults.utils';
import { AuditedCallTitle } from './AuditedCallTitle';
import { CALL_AUDIT_TRACK } from './callAudit.utils';
import { CheckedRuleCard } from './CheckedRuleCard';
import { FindingText } from './FindingText';
import { LoadError } from './LoadError';
import { useCallRecording } from './useCallRecording';

const Section = ({ title, children }: { title: string; children: ReactNode }): ReactElement => (
  <section className='flex flex-col gap-3'>
    <h3 className='text-sm font-semibold text-foreground'>{title}</h3>
    {children}
  </section>
);

/** Rules with nothing to play. The text of each is one click away. */
const RuleNames = ({ rules }: { rules: CheckedRule[] }): ReactElement => (
  <ul className='divide-y divide-border rounded-lg border border-border'>
    {rules.map(rule => (
      <li key={rule.id}>
        <details className='group px-4 py-2.5 text-sm'>
          <summary
            className='cursor-pointer text-foreground'
            data-track-category={CALL_AUDIT_TRACK}
            data-track-name='Toggle_Rule_Text'
          >
            {rule.name}
          </summary>
          <p className='mt-1.5 whitespace-pre-wrap text-muted-foreground'>{rule.content}</p>
        </details>
      </li>
    ))}
  </ul>
);

interface AuditedCallPaneProps {
  auditId: string;
  call: AuditedCallSummary;
  onClose: () => void;
}

/** One call of an audit: its recording, and what was found for each rule. */
export const AuditedCallPane = ({ auditId, call, onClose }: AuditedCallPaneProps): ReactElement => {
  const closeRef = useRef<HTMLButtonElement>(null);
  const audioRef = useRef<HTMLAudioElement>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [canPlay, setCanPlay] = useState(true);
  const { data, isError, refetch } = useQuery({
    queryKey: CALL_AUDIT_QUERY_KEYS.auditedCall(auditId, call),
    queryFn: () => getAuditedCall(auditId, call.id),
  });
  const recording = useCallRecording(data);
  useStopWhenCovered(isPlaying, () => audioRef.current?.pause());

  // On a small screen the call covers the list, and takes the focus from it. Elsewhere the button is
  // not there, and the focus stays in the list.
  useEffect(() => closeRef.current?.focus(), []);

  const playFrom = (seconds: number): void => {
    const audio = audioRef.current;
    if (!audio) return;
    audio.currentTime = seconds;
    // A recording that can't be played is told by its error event.
    audio.play().catch(() => undefined);
  };

  const canPlayFrom = recording.state === 'ready' && canPlay;
  const rulesWith = (result: CheckedRule['result']): CheckedRule[] =>
    data?.rules.filter(rule => rule.result === result) ?? [];

  /** Why nothing plays, with a way to try again. */
  const renderProblem = (problem: string, onRetry: () => void): ReactElement => (
    <p role='alert' className='text-sm text-muted-foreground'>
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
  );

  const renderRecording = (): ReactElement => {
    if (recording.state === 'none') {
      return <p className='text-sm text-muted-foreground'>This call has no recording any more.</p>;
    }
    if (recording.state === 'deleted') {
      return (
        <p className='text-sm text-muted-foreground'>
          This recording was deleted, so it can no longer be played. What was found in it is still
          here.
        </p>
      );
    }
    if (recording.state === 'loading') {
      return (
        <div role='status' aria-label='Loading the recording'>
          <Skeleton className='h-10 w-full' />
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
      <audio
        ref={audioRef}
        controls
        preload='metadata'
        src={recording.url}
        className='h-10 w-full in-data-[theme=midnight]:scheme-dark'
        aria-label='Recording of the call'
        onPlay={() => setIsPlaying(true)}
        onPause={() => setIsPlaying(false)}
        onError={() => setCanPlay(false)}
      >
        <track kind='captions' />
      </audio>
    );
  };

  const renderFindings = (): ReactElement => {
    if (call.status === 'failed') {
      return (
        <div className='flex flex-col gap-1 rounded-lg border border-border p-4 text-sm'>
          <p className='font-medium text-foreground'>This call could not be checked</p>
          <p className='text-muted-foreground'>{call.error ?? 'Run the audit again to retry.'}</p>
        </div>
      );
    }
    if (call.status !== 'done') {
      return (
        <div role='status' className='flex flex-col gap-1'>
          <FindingText finding={callFinding(call)} />
          <p className='text-sm text-muted-foreground'>What is found shows here by itself.</p>
        </div>
      );
    }

    const broken = rulesWith('broken');
    const unchecked = rulesWith('unchecked');
    const kept = rulesWith('not_broken');
    return (
      <>
        {broken.length > 0 ? (
          <Section title={`Broken rules (${broken.length})`}>
            <p className='-mt-2 text-sm text-muted-foreground'>
              Found by AI, so listen before you act on it.
            </p>
            <ul className='flex flex-col gap-3'>
              {broken.map(rule => (
                <CheckedRuleCard key={rule.id} rule={rule} onPlay={canPlayFrom ? playFrom : null} />
              ))}
            </ul>
          </Section>
        ) : (
          <FindingText finding={{ tone: 'clean', text: 'No broken rules found' }} />
        )}
        {unchecked.length > 0 && (
          <Section title={`Without an answer (${unchecked.length})`}>
            <p className='-mt-2 text-sm text-muted-foreground'>
              The audit could not tell whether{' '}
              {unchecked.length === 1 ? 'this rule was' : 'these rules were'} broken.
            </p>
            <RuleNames rules={unchecked} />
          </Section>
        )}
        {kept.length > 0 && (
          <Section title={`Not broken (${kept.length})`}>
            <RuleNames rules={kept} />
          </Section>
        )}
      </>
    );
  };

  const renderDetails = (): ReactElement => {
    if (data) {
      return (
        <>
          <div className='sticky top-0 z-10 border-b border-border bg-background px-4 py-3 md:px-6'>
            {renderRecording()}
          </div>
          <div className='flex max-w-[760px] flex-col gap-6 px-4 py-5 md:px-6'>
            {renderFindings()}
          </div>
        </>
      );
    }
    if (isError) {
      return (
        <div className='px-4 py-12 text-center'>
          <LoadError what='call' onRetry={() => void refetch()} />
        </div>
      );
    }
    return (
      <div
        className='flex flex-col gap-4 px-4 py-3 md:px-6'
        role='status'
        aria-label='Loading the call'
      >
        <Skeleton className='h-10 w-full' />
        <Skeleton className='h-32 w-full max-w-[760px]' />
        <Skeleton className='h-32 w-full max-w-[760px]' />
      </div>
    );
  };

  return (
    <div className='flex flex-col'>
      <div className='flex items-center gap-3 px-4 pt-4 md:px-6'>
        <Button
          ref={closeRef}
          type='button'
          variant='ghost'
          size='iconSm'
          className='md:hidden'
          onClick={onClose}
          aria-label='Back to the calls'
          data-track-category={CALL_AUDIT_TRACK}
          data-track-name='Close_Audited_Call'
        >
          <ArrowLeft aria-hidden />
        </Button>
        <h2 className='min-w-0 flex-1'>
          <AuditedCallTitle call={call} />
        </h2>
      </div>
      {renderDetails()}
    </div>
  );
};
