import type { ReactElement } from 'react';
import { Skeleton } from '@xyne/ui/components/skeleton';

/** First load only; a range change keeps the previous render, dimmed. */
export const AnalyticsSkeleton = (): ReactElement => (
  <div className='flex flex-col gap-5' aria-hidden='true'>
    <div className='grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6'>
      {Array.from({ length: 6 }).map((_, i) => (
        <Skeleton key={i} className='h-[92px] rounded-2xl' />
      ))}
    </div>
    <Skeleton className='h-[120px] rounded-2xl' />
    <div className='grid grid-cols-1 gap-5 lg:grid-cols-2'>
      <Skeleton className='h-[300px] rounded-2xl' />
      <Skeleton className='h-[300px] rounded-2xl' />
    </div>
  </div>
);
