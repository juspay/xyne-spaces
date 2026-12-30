import type { ReactElement } from 'react';
import { Field } from '@/components/ui/Field/Field';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/Select';
import { CALL_AUDIT_TRACK } from './callAudit.utils';

interface SelectFieldProps {
  id: string;
  label: string;
  value: string;
  options: { value: string; label: string }[];
  onChange: (value: string) => void;
  placeholder?: string;
  error?: string | undefined;
  trackName: string;
}

/** A labelled select of the audit form. */
export const SelectField = ({
  id,
  label,
  value,
  options,
  onChange,
  placeholder,
  error,
  trackName,
}: SelectFieldProps): ReactElement => (
  <Field label={label} htmlFor={id} error={error} className='gap-1.5'>
    <Select value={value} onValueChange={onChange} disabled={options.length === 0}>
      <SelectTrigger
        id={id}
        className='w-full min-w-0 [&>span]:truncate'
        aria-invalid={!!error || undefined}
        data-track-category={CALL_AUDIT_TRACK}
        data-track-name={trackName}
      >
        <SelectValue placeholder={placeholder} />
      </SelectTrigger>
      <SelectContent>
        {options.map(option => (
          <SelectItem key={option.value} value={option.value}>
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  </Field>
);
