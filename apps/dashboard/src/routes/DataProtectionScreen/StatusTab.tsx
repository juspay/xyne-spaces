import type { ReactElement } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Button } from '../../components/ui/Button/Button';
import { getDlpStatus } from '../../services/dlpService';
import {
  MODE_TEXT,
  SCAN_STATUS_ORDER,
  formatAge,
  scanStatusLabel,
} from './DataProtectionScreen.utils';

export function StatusTab(): ReactElement {
  const { data, isLoading, isError, refetch, isFetching } = useQuery({
    queryKey: ['dlp', 'status'],
    queryFn: getDlpStatus,
  });

  if (isLoading) {
    return <p className='text-sm text-muted-foreground'>Loading…</p>;
  }
  if (isError || !data) {
    return (
      <div className='flex items-center gap-3'>
        <p className='text-sm text-muted-foreground'>The status could not be loaded.</p>
        <Button variant='outline' size='sm' onClick={(): void => void refetch()}>
          Try again
        </Button>
      </div>
    );
  }

  const mode = MODE_TEXT[data.mode];
  const statuses = [
    ...SCAN_STATUS_ORDER,
    ...Object.keys(data.counts).filter(status => !SCAN_STATUS_ORDER.includes(status)),
  ];
  const pending = data.counts['PENDING'] ?? 0;

  return (
    <div className='flex flex-col gap-6'>
      <section className='rounded-lg border border-border p-4'>
        <div className='flex items-center justify-between gap-3'>
          <h2 className='text-sm font-medium text-foreground'>Mode: {mode.label}</h2>
          <Button
            variant='outline'
            size='sm'
            loading={isFetching}
            onClick={(): void => void refetch()}
          >
            Refresh
          </Button>
        </div>
        <p className='mt-1 text-sm text-muted-foreground'>{mode.meaning}</p>
        <p className='mt-1 text-sm text-muted-foreground'>
          The mode is set by Xyne for your workspace. Contact Xyne support to change it.
        </p>
      </section>

      <section className='rounded-lg border border-border p-4'>
        <h2 className='text-sm font-medium text-foreground'>Scan progress</h2>
        <p className='mt-1 text-sm text-muted-foreground'>
          {pending > 0
            ? `The oldest text waiting to be scanned has waited ${formatAge(data.oldestPendingSeconds)}.`
            : 'Nothing is waiting to be scanned.'}
        </p>
        {/* 10 minutes: two runs of the check. Below that it is simply between runs. */}
        {data.sweepLagSeconds > 600 && (
          <p className='mt-1 text-sm text-muted-foreground'>
            The check for text that was never scanned is {formatAge(data.sweepLagSeconds)} behind.
            Text older than that has all been checked.
          </p>
        )}
        <dl className='mt-3 grid grid-cols-1 gap-x-8 gap-y-2 sm:grid-cols-2'>
          {statuses.map(status => (
            <div key={status} className='flex items-center justify-between gap-3 text-sm'>
              <dt className='text-muted-foreground'>{scanStatusLabel(status)}</dt>
              <dd className='tabular-nums text-foreground'>
                {(data.counts[status] ?? 0).toLocaleString()}
              </dd>
            </div>
          ))}
        </dl>
      </section>
    </div>
  );
}
