import { useState, type ReactElement } from 'react';
import { CopyCopied, CopyDefault } from '@xyne/icons';
import { Button } from '@/components/ui/Button';

/** Copies `value` and confirms with a tick for two seconds. */
export function CopyButton({
  value,
  label,
  trackName,
}: {
  value: string;
  label: string;
  trackName: string;
}): ReactElement {
  const [copied, setCopied] = useState(false);

  const copy = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  };

  return (
    <Button
      variant='ghost'
      size='iconSm'
      type='button'
      onClick={() => void copy()}
      aria-label={label}
      title={label}
      data-track-category='Claw Agents'
      data-track-name={trackName}
      className='flex shrink-0 items-center justify-center size-7'
    >
      {copied ? (
        <CopyCopied className='size-4' aria-hidden />
      ) : (
        <CopyDefault className='size-4' aria-hidden />
      )}
    </Button>
  );
}
