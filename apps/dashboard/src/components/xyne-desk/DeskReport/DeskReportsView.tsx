import React from 'react';
import { ChevronRight, RefreshCw } from 'lucide-react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import type { Channel } from '@xyne/shared';
import ChannelIcon from '../../Chat/ChannelIcon/ChannelIcon';
import { apiInstance } from '../../../services/clients/apiClient';
import { formatRelativeTime } from '../../../utils/dateUtils';
import { DeskReportPanel } from './DeskReportPanel';

interface DeskReportDesk {
  channelId: string;
  enabled: boolean;
  lastReportAt: string | null;
  generating: boolean;
}

interface DeskReportsViewProps {
  desks: readonly Channel[];
  /** `/:workspaceId/support/reports` */
  basePath: string;
  /** Shown before the title: reopens the desk sidebar when it is closed. */
  sidebarToggle: React.ReactNode;
}

const nameOf = (channel: Channel): string => channel.name?.trim() || 'Untitled desk';

const statusOf = (desk: DeskReportDesk): string => {
  if (desk.generating) return 'Generating…';
  if (desk.lastReportAt) return `Last report ${formatRelativeTime(new Date(desk.lastReportAt))}`;
  return desk.enabled ? 'No reports yet' : 'Desk Report is not enabled';
};

/** `?desk=` opens that desk's report; without it, every desk whose reports the user may read. */
export const DeskReportsView: React.FC<DeskReportsViewProps> = props => {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const channel = props.desks.find(desk => desk.id === searchParams.get('desk'));
  if (!channel) return <DeskReportList {...props} />;
  return (
    <DeskReportPanel
      key={channel.id}
      open
      embedded
      onBack={() => void navigate(props.basePath)}
      channelId={channel.id}
      channelName={nameOf(channel)}
    />
  );
};

const DeskReportList: React.FC<DeskReportsViewProps> = ({ desks, basePath, sidebarToggle }) => {
  const navigate = useNavigate();
  const { data, isLoading, isError } = useQuery({
    queryKey: ['desk-report-desks', basePath],
    queryFn: async () =>
      (await apiInstance.get<{ desks: DeskReportDesk[] }>('/desk-report/desks')).data.desks,
    refetchOnMount: 'always',
    refetchInterval: query =>
      query.state.data?.some(desk => desk.generating) === true ? 10_000 : false,
  });

  const channelById = new Map(desks.map(channel => [channel.id, channel]));
  const rows = (data ?? []).flatMap(desk => {
    const channel = channelById.get(desk.channelId);
    return channel ? [{ ...desk, channel }] : [];
  });

  // Newest report first, then desks still waiting for one, and those with it turned off last.
  rows.sort(
    (a, b) =>
      Number(b.enabled) - Number(a.enabled) ||
      (b.lastReportAt ?? '').localeCompare(a.lastReportAt ?? '') ||
      nameOf(a.channel).localeCompare(nameOf(b.channel)),
  );

  return (
    <div className='flex h-full flex-col bg-background' data-testid='desk-reports'>
      <div className='flex h-14 shrink-0 items-center gap-2 border-b border-border px-4'>
        {sidebarToggle}
        <h1 className='text-base font-semibold tracking-[-0.32px] text-foreground'>Desk Reports</h1>
      </div>
      <div className='flex-1 overflow-y-auto px-6 py-8'>
        {rows.length === 0 ? (
          <p className='pt-16 text-center text-sm text-muted-foreground'>
            {isLoading
              ? 'Loading desk reports…'
              : isError
                ? 'Failed to load desk reports'
                : 'Reports appear here for desks you own or administer, or have been given access to.'}
          </p>
        ) : (
          <div className='mx-auto max-w-3xl divide-y divide-border overflow-hidden rounded-xl border border-border'>
            {rows.map(row => (
              <button
                key={row.channelId}
                type='button'
                onClick={() => void navigate(`${basePath}?desk=${row.channelId}`)}
                className='flex w-full items-center gap-3 px-4 py-3.5 text-left transition-colors hover:bg-muted/50'
                data-track-category='DeskReport'
                data-track-name='SelectDesk'
                data-track-metadata={JSON.stringify({ channelId: row.channelId })}
              >
                <ChannelIcon channel={row.channel} glyphClassName='text-muted-foreground' />
                <span className='min-w-0 flex-1 truncate text-sm font-medium text-foreground'>
                  {nameOf(row.channel)}
                </span>
                <span className='flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground'>
                  {row.generating && <RefreshCw size={12} className='animate-spin' />}
                  {statusOf(row)}
                </span>
                <ChevronRight size={16} className='shrink-0 text-muted-foreground' />
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
