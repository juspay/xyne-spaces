import type { ReactElement } from 'react';
import { Spinner } from '@xyne/icons';
import { cn } from '../../utils/classNames';
import type { ComposerProviderControl } from '../Composer/Composer.types';

export function ComposerProviderRow({
  provider,
}: {
  provider: ComposerProviderControl;
}): ReactElement {
  const locked = Boolean(provider.disabled || provider.saving);
  return (
    <div
      className='flex items-center gap-2 border-b border-border px-4 py-2'
      data-testid='composer-provider'
    >
      <span
        className='shrink-0 text-[13px] text-muted-foreground'
        title='Your next messages to this agent run here. Only you are affected.'
      >
        Provider
      </span>
      <div
        role='radiogroup'
        aria-label='Provider'
        className='flex min-w-0 flex-1 flex-wrap justify-end gap-1'
      >
        {provider.options.map(option => {
          const selected = option.value === provider.selected;
          return (
            <button
              key={option.value}
              type='button'
              role='radio'
              aria-checked={selected}
              disabled={locked}
              onClick={() => {
                if (!selected) provider.onSelect(option.value);
              }}
              className={cn(
                'h-7 max-w-[10rem] truncate rounded-full px-2.5 text-[13px] outline-hidden transition-[color,background-color] duration-150 ease-out',
                'focus-visible:ring-2 focus-visible:ring-foreground/30 disabled:pointer-events-none disabled:opacity-60',
                selected
                  ? 'bg-secondary text-foreground'
                  : 'text-muted-foreground [@media(hover:hover)]:hover:bg-secondary [@media(hover:hover)]:hover:text-foreground',
              )}
              data-track-category='Composer'
              data-track-name='pick-provider'
              data-track-metadata={JSON.stringify({ provider: option.value })}
            >
              {option.label}
            </button>
          );
        })}
      </div>
      {provider.saving && (
        <Spinner
          className='size-3.5 shrink-0 animate-spin text-muted-foreground'
          aria-label='Saving'
        />
      )}
    </div>
  );
}
