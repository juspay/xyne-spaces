import type { ReactElement, ReactNode } from 'react';
import { format } from 'date-fns';
import { FieldLabel } from '@/components/ui/Field/Field';
import { RadioGroupItem, RadioGroupRoot } from '@/components/ui/RadioGroup';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/Select';
import { CALL_AUDIT_TRACK, CALLS_PER_AGENT } from './callAudit.utils';
import { DatesPicker } from './DatesPicker';
import type { CallsBy, DeskAudit } from './useDeskAudit';

interface ChoiceProps {
  value: CallsBy;
  label: string;
  children: ReactNode;
}

const Choice = ({ value, label, children }: ChoiceProps): ReactElement => {
  const id = `call-audit-by-${value}`;
  return (
    <div className='flex min-w-0 flex-col gap-1.5'>
      <div className='flex items-center gap-1.5'>
        <RadioGroupItem
          id={id}
          value={value}
          className='size-3.5'
          data-track-category={CALL_AUDIT_TRACK}
          data-track-name='Pick_Which_Calls'
          data-track-label={value}
        />
        <FieldLabel htmlFor={id} className='cursor-pointer'>
          {label}
        </FieldLabel>
      </div>
      {children}
    </div>
  );
};

/**
 * Which of the picked agents' calls to audit: the latest ones of each, or all those of some days. Only
 * the one that is picked shows a value, and a value picked in the other one switches to it.
 */
export const CallsPicker = ({
  callsBy,
  callsPerAgent,
  dates,
  setPicks,
}: Pick<DeskAudit, 'callsBy' | 'callsPerAgent' | 'dates' | 'setPicks'>): ReactElement => (
  <RadioGroupRoot
    value={callsBy}
    onValueChange={by => setPicks({ by })}
    aria-label='Which calls'
    className='grid-cols-1 gap-4 md:grid-cols-2'
  >
    <Choice value='latest' label='Latest calls per agent'>
      <Select
        value={callsBy === 'latest' ? callsPerAgent : ''}
        onValueChange={perAgent => setPicks({ by: 'latest', perAgent })}
      >
        <SelectTrigger
          className='w-full'
          aria-label='Latest calls per agent'
          data-track-category={CALL_AUDIT_TRACK}
          data-track-name='Open_Calls_Per_Agent'
        >
          <SelectValue placeholder='Pick a number' />
        </SelectTrigger>
        <SelectContent>
          {CALLS_PER_AGENT.map(count => (
            <SelectItem key={count} value={count}>
              {count} calls
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </Choice>
    <Choice value='date' label='Calls by date'>
      <DatesPicker
        dates={callsBy === 'date' ? dates : null}
        onChange={({ startDate, endDate }) =>
          setPicks({
            by: 'date',
            from: format(startDate, 'yyyy-MM-dd'),
            to: format(endDate, 'yyyy-MM-dd'),
          })
        }
      />
    </Choice>
  </RadioGroupRoot>
);
