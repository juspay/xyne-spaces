import type { ReactElement } from 'react';
import { RadioGroupItem, RadioGroupRoot } from '@/components/ui/RadioGroup';
import { usePlatform } from '@/hooks/usePlatform';
import { cn } from '@/utils/classNames';
import { CALL_AUDIT_TRACK } from './callAudit.utils';
import type { AuditSource } from './useDeskAudit';

const SOURCES: { value: AuditSource; title: string; description: string }[] = [
  { value: 'calls', title: 'Desk calls', description: 'Calls your agents took on a desk' },
  {
    value: 'uploads',
    title: 'Upload recordings',
    description: 'Call recordings you have as files',
  },
];

interface AuditSourcePickerProps {
  value: AuditSource;
  onChange: (source: AuditSource) => void;
}

/** Where the calls to audit come from. It is picked first: the rest of the form depends on it. */
export const AuditSourcePicker = ({ value, onChange }: AuditSourcePickerProps): ReactElement => {
  const { isMobile } = usePlatform();

  return (
    <RadioGroupRoot
      value={value}
      onValueChange={picked => onChange(picked as AuditSource)}
      aria-label='What to audit'
      className='grid-cols-1 gap-2 md:grid-cols-2 md:gap-4'
    >
      {SOURCES.map(source => {
        const id = `call-audit-source-${source.value}`;
        const isPicked = source.value === value;
        return (
          <label
            key={source.value}
            htmlFor={id}
            className={cn(
              'flex cursor-pointer gap-2.5 rounded-[10px] border-[1.5px] px-3 py-2.5 transition-colors',
              isPicked ? 'border-primary bg-primary/5' : 'border-border',
              !isPicked && !isMobile && 'hover:border-primary/50',
            )}
          >
            <RadioGroupItem
              id={id}
              value={source.value}
              className='mt-0.5 border-foreground/25 shadow-none'
              data-track-category={CALL_AUDIT_TRACK}
              data-track-name='Pick_Audit_Source'
              data-track-label={source.value}
            />
            <span className='flex min-w-0 flex-col gap-0.5'>
              <span className='text-sm font-semibold text-foreground'>{source.title}</span>
              <span className='text-xs text-muted-foreground'>{source.description}</span>
            </span>
          </label>
        );
      })}
    </RadioGroupRoot>
  );
};
