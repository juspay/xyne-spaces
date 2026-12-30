import type { ReactElement } from 'react';
import { ChevronDown, PlayBig } from '@xyne/icons';
import { usePlatform } from '@/hooks/usePlatform';
import type { AuditMoment, CheckedRule } from '@/services/clients/callAuditApi';
import { cn } from '@/utils/classNames';
import { clock, type Tone } from './auditResults.utils';
import { CALL_AUDIT_TRACK } from './callAudit.utils';
import { FindingIcon } from './FindingText';

/** What opens and closes a section or a rule. The arrow at its end takes the place of the browser's own. */
const SUMMARY =
  'flex cursor-pointer list-none items-center gap-2 px-4 py-2.5 text-sm outline-hidden transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring [&::-webkit-details-marker]:hidden';
const ARROW =
  'size-4 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none';

const SPEAKERS = { agent: 'Agent', customer: 'Customer' } as const;

/** Plays the recording from here. None when it can't be played. */
type PlayFrom = ((seconds: number) => void) | null;

/** Where a rule was broken: when, and who said what, or that it was only heard. */
const Moment = ({
  moment: { startSeconds, speaker, quote },
  onPlay,
}: {
  moment: AuditMoment;
  onPlay: PlayFrom;
}): ReactElement => {
  const { isMobile } = usePlatform();
  const time = clock(startSeconds);
  const row = 'flex w-full items-start gap-2.5 rounded-md px-2 py-1.5 text-left text-sm';
  const content = (
    <>
      <span
        className={cn(
          'flex h-5 shrink-0 items-center gap-1 rounded-full bg-muted px-2 text-xs font-medium tabular-nums text-foreground',
          onPlay && 'pl-1.5',
        )}
      >
        {onPlay && <PlayBig className='size-2.5' variant='Solid' aria-hidden />}
        {time}
      </span>
      <span className='min-w-0 text-muted-foreground'>
        {quote ? (
          <>
            {speaker && `${SPEAKERS[speaker]}: `}
            <span className='text-foreground'>{quote}</span>
          </>
        ) : (
          `Heard in the ${speaker ? `${speaker}'s voice` : 'recording'}`
        )}
      </span>
    </>
  );
  if (!onPlay) return <p className={row}>{content}</p>;
  return (
    <button
      type='button'
      onClick={() => onPlay(startSeconds)}
      title={`Play from ${time}`}
      className={cn(
        row,
        'cursor-pointer outline-hidden transition-colors focus-visible:ring-2 focus-visible:ring-ring',
        !isMobile && 'hover:bg-accent',
      )}
      data-track-category={CALL_AUDIT_TRACK}
      data-track-name='Play_Moment'
    >
      {content}
    </button>
  );
};

/** A rule, how likely it was broken, and where. What the rule says is one click away. */
const Rule = ({ rule, onPlay }: { rule: CheckedRule; onPlay: PlayFrom }): ReactElement => {
  const { isMobile } = usePlatform();
  return (
    <li>
      <details className='group/rule'>
        <summary
          className={cn(SUMMARY, !isMobile && 'hover:bg-accent/50')}
          title='What the rule says'
          data-track-category={CALL_AUDIT_TRACK}
          data-track-name='Toggle_Rule_Text'
        >
          <h4 className={cn('min-w-0 flex-1', rule.result === 'broken' && 'font-medium')}>
            {rule.name}
          </h4>
          {rule.probability !== null && (
            <span className='shrink-0 text-xs tabular-nums text-muted-foreground'>
              {Math.round(rule.probability * 100)}% likely
            </span>
          )}
          <ChevronDown className={cn(ARROW, 'group-open/rule:rotate-180')} aria-hidden />
        </summary>
        <p className='whitespace-pre-wrap px-4 pb-3 text-sm text-muted-foreground'>
          {rule.content}
        </p>
      </details>
      {rule.moments.length > 0 && (
        <ul className='-mt-1 flex flex-col px-2 pb-2'>
          {rule.moments.map(moment => (
            <li key={moment.startSeconds}>
              <Moment moment={moment} onPlay={onPlay} />
            </li>
          ))}
        </ul>
      )}
    </li>
  );
};

interface CheckedRulesProps {
  title: string;
  tone: Tone;
  /** What to make of it. */
  note?: string;
  rules: CheckedRule[];
  isOpen: boolean;
  onPlay: PlayFrom;
}

/** The rules of a call with one result. */
export const CheckedRules = ({
  title,
  tone,
  note,
  rules,
  isOpen,
  onPlay,
}: CheckedRulesProps): ReactElement => (
  <details open={isOpen} className='group/rules overflow-hidden rounded-lg border border-border'>
    <summary
      className={cn(SUMMARY, 'flex-wrap gap-y-1 bg-muted/40')}
      data-track-category={CALL_AUDIT_TRACK}
      data-track-name='Toggle_Rules'
    >
      <FindingIcon tone={tone} />
      <h3 className='font-medium text-foreground'>{title}</h3>
      <span className='tabular-nums text-muted-foreground'>{rules.length}</span>
      {note && (
        <span className='text-xs text-muted-foreground max-lg:order-last max-lg:w-full lg:ml-auto'>
          {note}
        </span>
      )}
      <ChevronDown
        className={cn(ARROW, 'group-open/rules:rotate-180', note ? 'max-lg:ml-auto' : 'ml-auto')}
        aria-hidden
      />
    </summary>
    <ul className='divide-y divide-border border-t border-border'>
      {rules.map(rule => (
        <Rule key={rule.id} rule={rule} onPlay={onPlay} />
      ))}
    </ul>
  </details>
);
