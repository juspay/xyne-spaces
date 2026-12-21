import { useState, forwardRef } from 'react';
import { ArrowRight } from 'lucide-react';
import { Button } from '@/components/ui/Button';

interface RefineInputProps {
  onSubmit: (instruction: string) => void;
  disabled?: boolean;
  placeholder?: string;
}

export const RefineInput = forwardRef<HTMLInputElement, RefineInputProps>(
  (
    { onSubmit, disabled = false, placeholder = 'Refine: make it shorter, add context...' },
    ref,
  ) => {
    const [value, setValue] = useState('');

    const handleSubmit = () => {
      const trimmed = value.trim();
      if (!trimmed || disabled) return;
      onSubmit(trimmed);
      setValue('');
    };

    return (
      <div className='relative'>
        <input
          ref={ref}
          type='text'
          value={value}
          onChange={e => setValue(e.target.value)}
          onKeyDown={e => {
            if (e.key === 'Enter') {
              e.preventDefault();
              handleSubmit();
            }
          }}
          disabled={disabled}
          placeholder={placeholder}
          className='w-full text-sm border border-border rounded-lg bg-muted/30 pl-3 pr-9 py-2 outline-hidden placeholder:text-muted-foreground/60 disabled:opacity-50'
          data-track-category='AIDraft'
          data-track-name='RefineInput'
        />
        <Button
          variant='ghost'
          size='iconSm'
          type='button'
          onClick={handleSubmit}
          disabled={disabled || !value.trim()}
          className='absolute right-1 top-1/2 size-6'
          aria-label='Send refinement'
          data-track-category='AIDraft'
          data-track-name='SubmitRefinement'
          data-ph-capture-attribute-track-id='refine_draft'
        >
          <ArrowRight className='size-3.5' size={14} />
        </Button>
      </div>
    );
  },
);
RefineInput.displayName = 'RefineInput';
