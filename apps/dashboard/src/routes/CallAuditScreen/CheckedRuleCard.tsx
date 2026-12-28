import type { ReactElement } from 'react';
import { PlaySmall } from '@xyne/icons';
import { usePlatform } from '@/hooks/usePlatform';
import type { CheckedRule } from '@/services/clients/callAuditApi';
import { cn } from '@/utils/classNames';
import { clock, momentText } from './auditResults.utils';
import { CALL_AUDIT_TRACK } from './callAudit.utils';

interface CheckedRuleCardProps {
  rule: CheckedRule;
  /** Plays the recording from here. None when it can't be played. */
  onPlay: ((seconds: number) => void) | null;
}

/** A broken rule: what it says, how likely it was broken, and where. */
export const CheckedRuleCard = ({ rule, onPlay }: CheckedRuleCardProps): ReactElement => {
  const { isMobile } = usePlatform();
  return (
    <li className='flex flex-col gap-2 rounded-lg border border-border p-4'>
      <div className='flex items-baseline justify-between gap-4'>
        <h4 className='min-w-0 text-sm font-medium text-foreground'>{rule.name}</h4>
        {rule.probability !== null && (
          <span className='shrink-0 text-xs tabular-nums text-muted-foreground'>
            {Math.round(rule.probability * 100)}% likely
          </span>
        )}
      </div>
      <p className='whitespace-pre-wrap text-sm text-muted-foreground'>{rule.content}</p>
      <ul className='-mx-2 flex flex-col'>
        {rule.moments.map(moment => {
          const time = clock(moment.startSeconds);
          const words = (
            <>
              <span className='shrink-0 tabular-nums text-muted-foreground'>{time}</span>
              <span className={cn('min-w-0', !moment.quote && 'text-muted-foreground')}>
                {momentText(moment)}
              </span>
            </>
          );
          const row = 'flex w-full items-start gap-2 rounded-md px-2 py-1.5 text-left text-sm';
          return (
            <li key={moment.startSeconds}>
              {onPlay ? (
                <button
                  type='button'
                  onClick={() => onPlay(moment.startSeconds)}
                  title={`Play from ${time}`}
                  className={cn(
                    row,
                    'cursor-pointer text-foreground outline-hidden transition-colors',
                    'focus-visible:ring-2 focus-visible:ring-ring',
                    !isMobile && 'hover:bg-accent',
                  )}
                  data-track-category={CALL_AUDIT_TRACK}
                  data-track-name='Play_Moment'
                >
                  <PlaySmall className='mt-0.5 size-4 shrink-0' aria-hidden />
                  {words}
                </button>
              ) : (
                <p className={cn(row, 'text-foreground')}>{words}</p>
              )}
            </li>
          );
        })}
      </ul>
    </li>
  );
};
