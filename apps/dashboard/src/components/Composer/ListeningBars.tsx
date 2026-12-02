import type { ReactElement } from 'react';

const BARS = [
  'h-[9px] [animation-delay:0ms]',
  'h-4 [animation-delay:120ms]',
  'h-3 [animation-delay:60ms]',
  'h-4 [animation-delay:180ms]',
  'h-[9px] [animation-delay:90ms]',
];

export function ListeningBars(): ReactElement {
  return (
    <>
      <div className='flex h-4 items-end gap-[3px]'>
        {BARS.map(bar => (
          <div key={bar} className={`voice-wave-bar bg-muted-foreground! ${bar}`} />
        ))}
      </div>
      <span className='text-sm text-muted-foreground'>Listening…</span>
    </>
  );
}
