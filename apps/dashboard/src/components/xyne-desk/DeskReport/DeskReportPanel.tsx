import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowLeft, X, Download, RefreshCw, FileText } from 'lucide-react';
import { toast } from 'sonner';
import { format, parseISO, startOfWeek, subDays } from 'date-fns';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { DeskInsightsShell } from '../DeskInsights/DeskInsightsPanel';
import { cn } from '../../../utils/classNames';
import { DatePicker } from '../../ui/DatePicker/DatePicker';
import { apiInstance, BASE_URL } from '../../../services/clients/apiClient';
import { useUsersById } from '../../../hooks/useUsers';
import { useSelectedAgent } from '../../../hooks/useSelectedAgent';
import { useEmailChannelPreference } from '../../../hooks/useEmailChannelPreference';
import { useAskAIAvailable } from '../../../contexts/AskAIAvailabilityContext';
import { xyneAIActor } from '../../../machines/xyneAIMachine';
import { XyneAIStar } from '../../icons/xyne-ai';
import { showDownloadCompleteToast } from '../../../utils/downloadToast';
import { globalClickTracker } from '../../../services/Analytics/globalClickTracker';
import { errorKindOf } from '../DeskSettings/deskSettingsTracking';
import {
  afterReturn,
  UnmountWhenCovered,
  usePageCoverage,
  watchShown,
} from '../../../hooks/usePageCoverage';

export interface DeskReportPanelProps {
  open: boolean;
  onClose?: () => void;
  /** Set where the panel is a page of its own: a back arrow instead of the close button. */
  onBack?: () => void;
  channelId: string;
  channelName?: string;
  /** Render inline inside the Insights panel instead of its own dialog. */
  embedded?: boolean;
}

interface LatestDeskReport {
  status: 'pending' | 'completed' | 'failed';
  url: string | null;
  generatedAt: string;
  rangeDays: number;
  agentSlug: string | null;
  error: string | null;
  // True while a regeneration is in flight — purely a banner, never hides
  // the previous completed report.
  generating: boolean;
  triggeredBy: string | null;
  triggeredByUserId: string | null;
}

interface LatestDeskReportResponse {
  success: boolean;
  data: LatestDeskReport | null;
  // Computed server-side (canManageDeskReport) — not re-derived here.
  canGenerate: boolean;
  reports: (Pick<LatestDeskReport, 'generatedAt' | 'triggeredBy' | 'triggeredByUserId'> & {
    id: string;
    createdAt: string;
  })[];
}

type DeskReportEntry = LatestDeskReportResponse['reports'][number];

const dayOf = (date: Date): string => format(date, 'yyyy-MM-dd');
/** A report belongs to the IST day it was made on, as the server filters. */
const reportDayOf = (at: Date): string =>
  at.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });

interface ReportPeriod {
  from: string;
  to: string;
  /** Set when picked from a tile; on a Monday, Today and This week are the same days. */
  label?: string;
}

const reportPeriods = (): Required<ReportPeriod>[] => {
  const today = parseISO(reportDayOf(new Date()));
  const yesterday = subDays(today, 1);
  const monday = startOfWeek(today, { weekStartsOn: 1 });
  return [
    { label: 'Today', from: dayOf(today), to: dayOf(today) },
    { label: 'Yesterday', from: dayOf(yesterday), to: dayOf(yesterday) },
    { label: 'This week', from: dayOf(monday), to: dayOf(today) },
    { label: 'Last week', from: dayOf(subDays(monday, 7)), to: dayOf(subDays(monday, 1)) },
  ];
};

const ReportFrame: React.FC<{ url: string | null }> = ({ url }) => (
  // Load via src: the /view route sends a strict CSP and inlines avatars server-side, so no client
  // fetch/inline is needed. Its scripts stop under full-page search, as leaving the page stopped them.
  <UnmountWhenCovered fallback={<div className='h-full w-full flex-1' />}>
    <iframe
      title='Desk report'
      src={url ? `${BASE_URL}${url}` : undefined}
      sandbox='allow-scripts'
      className='h-full w-full flex-1 border-0'
    />
  </UnmountWhenCovered>
);

/**
 * Sidebar panel for the scheduled desk report
 */
export const DeskReportPanel: React.FC<DeskReportPanelProps> = ({
  open,
  onClose,
  onBack,
  channelId,
  channelName,
  embedded,
}) => {
  const [report, setReport] = useState<LatestDeskReport | null>(null);
  const [canGenerate, setCanGenerate] = useState(false);
  const [range, setRange] = useState<ReportPeriod | null>(null);
  const [reportId, setReportId] = useState<string | null>(null);
  const [reports, setReports] = useState<LatestDeskReportResponse['reports']>([]);
  const usersById = useUsersById();
  const triggeredByLabel = (
    r: Pick<LatestDeskReport, 'triggeredBy' | 'triggeredByUserId'>,
  ): string =>
    (r.triggeredByUserId && usersById.get(r.triggeredByUserId)?.name) ||
    (r.triggeredBy === 'manual' ? 'Manual' : r.triggeredBy === 'cron' ? 'Scheduled' : '');
  const entryLabel = (r: Omit<DeskReportEntry, 'id' | 'createdAt'>): string =>
    [format(new Date(r.generatedAt), 'd MMM, h:mm a'), triggeredByLabel(r)]
      .filter(Boolean)
      .join(' · ');
  const [compareId, setCompareId] = useState('');
  const showPeriod = useCallback((next: ReportPeriod | null): void => {
    setRange(next);
    setReportId(null);
  }, []);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [openingAI, setOpeningAI] = useState(false);
  const askAIAvailable = useAskAIAvailable();
  const { setSelectedAgentSlug } = useSelectedAgent();
  const preference = useEmailChannelPreference(channelId);
  const enabled = preference?.deskReportEnabled !== false;
  const [loadError, setLoadError] = useState<string | null>(null);
  const latestRequest = useRef(0);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return (): void => {
      mounted.current = false;
    };
  }, []);

  // Full-panel spinner only on first load — later refreshes update in place.
  const fetchLatest = useCallback(
    async (opts?: { silent?: boolean }): Promise<void> => {
      if (!opts?.silent) setLoading(true);
      setLoadError(null);
      const request = ++latestRequest.current;
      try {
        const res = await apiInstance.get<LatestDeskReportResponse>(
          `/desk-report/${encodeURIComponent(channelId)}/latest`,
          {
            params: range
              ? { date: range.from, to: range.to, id: reportId ?? undefined }
              : undefined,
          },
        );
        if (request !== latestRequest.current) return;
        setReport(res.data.data);
        setCanGenerate(res.data.canGenerate);
        setReports(res.data.reports ?? []);
      } catch {
        if (!opts?.silent && request === latestRequest.current) {
          setLoadError('Failed to load the desk report.');
          setReport(null);
          setReports([]);
        }
      } finally {
        if (request === latestRequest.current) setLoading(false);
      }
    },
    [channelId, range, reportId],
  );

  // The last 30 days' reports, for the period tiles and to compare with. Again once a run ends.
  const { data: recent = [] } = useQuery({
    queryKey: ['desk-report-recent', channelId, report?.generating === true],
    enabled: open,
    staleTime: 0,
    placeholderData: keepPreviousData,
    queryFn: async () => {
      const today = reportDayOf(new Date());
      const res = await apiInstance.get<LatestDeskReportResponse>(
        `/desk-report/${encodeURIComponent(channelId)}/latest`,
        { params: { date: dayOf(subDays(parseISO(today), 30)), to: today } },
      );
      return res.data.reports;
    },
  });
  const comparable = recent.filter(r => r.generatedAt !== report?.generatedAt);
  const compared =
    report?.status === 'completed' ? comparable.find(r => r.id === compareId) : undefined;
  const comparedUrl = `/desk-report/${encodeURIComponent(channelId)}/view?id=${compareId}`;

  // Fetched as it opens, and again once the collapse back from full-page search is over, as
  // coming back to the page fetched it.
  const pageCoverage = usePageCoverage();
  useEffect(() => {
    if (!open) return;
    void fetchLatest();
    return afterReturn(pageCoverage, () => void fetchLatest({ silent: true }));
  }, [open, fetchLatest, pageCoverage]);

  // Poll quietly while generating so the banner clears on its own. Not under full-page search, out
  // of sight there, as leaving the page stopped it.
  useEffect(() => {
    if (!open || !report?.generating) return;
    const watch = watchShown(pageCoverage);
    const interval = setInterval((): void => {
      if (watch.shown()) void fetchLatest({ silent: true });
    }, 5000);
    return (): void => {
      clearInterval(interval);
      watch.stop();
    };
  }, [open, report?.generating, fetchLatest, pageCoverage]);

  const handleGenerateNow = useCallback(async () => {
    setSubmitting(true);
    const startedAt = Date.now();
    // Outcome of the GenerateNow click. The report itself is built in the
    // background; this records that the request was accepted (or refused).
    const reportDims = {
      channelId,
      ...(report?.rangeDays !== undefined && { rangeDays: report.rangeDays }),
      ...(report?.agentSlug && { agentSlug: report.agentSlug }),
    };
    try {
      const res = await apiInstance.post<{ success: boolean; error?: string }>(
        `/desk-report/${encodeURIComponent(channelId)}/generate`,
      );
      if (res.data.success) {
        globalClickTracker.trackManualEvent('DeskReport', 'DESK_REPORT_GENERATED', undefined, {
          ...reportDims,
          latencyMs: Date.now() - startedAt,
        });
        toast.success('Generating desk report…', {
          description:
            'This can take a few minutes — the current report stays visible until it’s ready.',
        });
      } else {
        globalClickTracker.trackManualEvent(
          'DeskReport',
          'DESK_REPORT_GENERATE_FAILED',
          undefined,
          { ...reportDims, latencyMs: Date.now() - startedAt, errorKind: 'refused' },
        );
        // e.g. already generating — a no-op to know about, not an error to retry.
        toast.info(res.data.error ?? 'Could not start desk report generation');
      }
      // The new run shows on the latest report, not on an older one.
      showPeriod(null);
      // Silent: keep the previous report visible, no loading state.
      await fetchLatest({ silent: true });
    } catch (err) {
      globalClickTracker.trackManualEvent('DeskReport', 'DESK_REPORT_GENERATE_FAILED', undefined, {
        ...reportDims,
        latencyMs: Date.now() - startedAt,
        errorKind: errorKindOf(err),
      });
      toast.error('Failed to start desk report generation');
    } finally {
      setSubmitting(false);
    }
  }, [channelId, fetchLatest, showPeriod, report?.rangeDays, report?.agentSlug]);

  const handleDownload = useCallback(async () => {
    if (!report?.url) return;
    setDownloading(true);
    try {
      const res = await apiInstance.get(report.url, {
        params: { download: 1 },
        responseType: 'blob',
      });
      const filename = `${channelName ?? 'desk'}-report.html`;
      const blobUrl = URL.createObjectURL(res.data as Blob);
      const a = document.createElement('a');
      a.href = blobUrl;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(blobUrl);
      showDownloadCompleteToast(filename);
    } catch {
      toast.error('Failed to download desk report');
    } finally {
      setDownloading(false);
    }
  }, [report?.url, channelName]);

  const reportFile = async (url: string, generatedAt: string): Promise<File> => {
    const res = await apiInstance.get<Blob>(url, { params: { download: 1 }, responseType: 'blob' });
    const at = format(new Date(generatedAt), 'yyyy-MM-dd-HHmm');
    return new File([res.data], `${channelName ?? 'desk'}-report-${at}.html`, {
      type: 'text/html',
    });
  };

  // Opens Ask AI on a new chat with the desk's report agent and the reports on show attached.
  const handleAskAI = async (): Promise<void> => {
    if (!report?.url) return;
    setOpeningAI(true);
    try {
      const files = await Promise.all([
        reportFile(report.url, report.generatedAt),
        ...(compared ? [reportFile(comparedUrl, compared.generatedAt)] : []),
      ]);
      if (!mounted.current) return;
      // Insights covers the page, so it makes way for Ask AI.
      onClose?.();
      setSelectedAgentSlug(
        preference?.deskReportAgentSlug || report.agentSlug || 'desk-report-generator',
      );
      xyneAIActor.send({
        type: 'OPEN',
        trackSource: 'desk_report',
        channelId,
        threadInfo: null,
        startFreshChat: true,
        initialFiles: files,
      });
    } catch {
      toast.error('Failed to open the report in Ask AI');
    } finally {
      setOpeningAI(false);
    }
  };

  return (
    <DeskInsightsShell
      embedded={embedded}
      open={open}
      onOpenChange={next => {
        if (!next) onClose?.();
      }}
      title='Desk Report'
      className={cn(
        'left-auto right-0 top-0 bottom-0 h-screen w-[85vw] max-h-none max-w-none translate-x-0 translate-y-0 rounded-l-[16px] rounded-r-none bg-transparent shadow-none',
        'data-[state=open]:zoom-in-100! data-[state=open]:slide-in-from-top-[0%]! data-[state=open]:slide-in-from-right-full!',
        'data-[state=closed]:zoom-out-100! data-[state=closed]:slide-out-to-top-[0%]! data-[state=closed]:slide-out-to-right-full!',
      )}
    >
      <div className='relative h-full w-full'>
        {onClose && (
          <button
            type='button'
            onClick={onClose}
            className='absolute right-6 top-4 z-20 flex h-8 w-8 items-center justify-center rounded-[10px] border border-desk-border bg-background text-muted-foreground shadow-xs transition-colors hover:bg-accent hover:text-foreground dark:border-border'
            aria-label='Close desk report'
            data-track-category='DeskReport'
            data-track-name='CloseButton'
          >
            <X size={16} />
          </button>
        )}
        <div
          className={cn(
            'isolate flex h-full w-full flex-col overflow-hidden bg-popover',
            onClose && 'rounded-l-[16px] border border-desk-border shadow-2xl dark:border-border',
          )}
        >
          <div className='flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-desk-border px-6 py-4 dark:border-border'>
            <div className='min-w-0 flex-1 basis-60'>
              <div className='flex items-center gap-2'>
                {onBack ? (
                  <button
                    type='button'
                    onClick={onBack}
                    className='-ml-1.5 rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground'
                    aria-label='All desk reports'
                    title='All desk reports'
                    data-track-category='DeskReport'
                    data-track-name='BackToDesks'
                  >
                    <ArrowLeft size={16} />
                  </button>
                ) : (
                  <FileText size={16} className='text-desk-muted' />
                )}
                <h2 className='truncate text-[15px] font-semibold text-foreground'>
                  Desk Report{channelName ? ` — ${channelName}` : ''}
                </h2>
              </div>
              {report && report.status === 'completed' && (
                <p className='mt-0.5 flex items-center gap-1.5 text-xs text-desk-muted'>
                  <span className='truncate'>
                    Generated {format(new Date(report.generatedAt), 'd MMM yyyy, h:mm a')} · last{' '}
                    {report.rangeDays === 1 ? '1 day' : `${report.rangeDays} days`}
                    {triggeredByLabel(report) && ` · ${triggeredByLabel(report)}`}
                  </span>
                  {report.generating && (
                    <span className='flex shrink-0 items-center gap-1 text-desk-accent'>
                      <RefreshCw size={11} className='animate-spin' />
                      Generating new report…
                    </span>
                  )}
                </p>
              )}
            </div>
            <div className={cn('flex flex-wrap items-center gap-2', onClose && 'pr-12')}>
              {reports.length > 1 && (
                <select
                  value={reportId ?? reports[0]?.id}
                  onChange={e => setReportId(e.target.value)}
                  aria-label='Report'
                  className='h-8 rounded-[8px] border border-border bg-background px-2 text-[13px] text-foreground'
                  data-track-category='DeskReport'
                  data-track-name='ReportOfDay'
                >
                  {reports.map(r => (
                    <option key={r.id} value={r.id}>
                      {entryLabel(r)}
                    </option>
                  ))}
                </select>
              )}
              <DatePicker
                selectedDate={range && range.from === range.to ? parseISO(range.from) : null}
                onSelect={d => showPeriod(d && { from: dayOf(d), to: dayOf(d) })}
                placeholder={range ? 'Pick a day' : 'Latest'}
                maxDate={parseISO(reportDayOf(new Date()))}
                inputClassName='h-8 rounded-[8px]'
              />
              {report?.status === 'completed' && report.url && (
                <button
                  type='button'
                  onClick={() => void handleDownload()}
                  disabled={downloading}
                  aria-label='Download report'
                  title='Download report'
                  className='flex size-8 items-center justify-center rounded-[8px] border border-border text-foreground hover:bg-accent disabled:opacity-60'
                  data-track-category='DeskReport'
                  data-track-name='DownloadReport'
                  data-track-metadata={JSON.stringify({
                    channelId,
                    rangeDays: report?.rangeDays ?? null,
                    reportStatus: report?.status ?? null,
                  })}
                >
                  <Download size={14} />
                </button>
              )}
              {report?.status === 'completed' && comparable.length > 0 && (
                <select
                  value={compared ? compareId : ''}
                  onChange={e => setCompareId(e.target.value)}
                  aria-label='Compare with'
                  className='h-8 max-w-48 rounded-[8px] border border-border bg-background px-2 text-[13px] text-foreground'
                  data-track-category='DeskReport'
                  data-track-name='CompareWith'
                >
                  <option value=''>{compared ? 'Stop comparing' : 'Compare with…'}</option>
                  {comparable.map(r => (
                    <option key={r.id} value={r.id}>
                      {entryLabel(r)}
                    </option>
                  ))}
                </select>
              )}
              {askAIAvailable && report?.status === 'completed' && report.url && (
                <button
                  type='button'
                  onClick={() => void handleAskAI()}
                  disabled={openingAI || loading}
                  title={compared ? 'Ask AI about both reports' : 'Ask AI about this report'}
                  className='flex h-8 items-center gap-1.5 rounded-[8px] border border-border px-3 text-sm font-medium text-foreground hover:bg-accent disabled:opacity-60'
                  data-track-category='DeskReport'
                  data-track-name='AskAI'
                  data-track-metadata={JSON.stringify({ channelId })}
                >
                  <XyneAIStar size={14} />
                  {openingAI ? 'Opening…' : 'Ask AI'}
                </button>
              )}
              {canGenerate && enabled && (
                <button
                  type='button'
                  onClick={() => void handleGenerateNow()}
                  disabled={submitting || report?.generating}
                  className='flex h-8 items-center gap-1.5 rounded-[8px] bg-desk-accent px-3 text-sm font-medium text-white disabled:opacity-60'
                  data-track-category='DeskReport'
                  data-track-name='GenerateNow'
                  data-ph-capture-attribute-track-id='desk_report_generate'
                >
                  <RefreshCw
                    size={14}
                    className={submitting || report?.generating ? 'animate-spin' : ''}
                  />
                  {submitting || report?.generating ? 'Generating…' : 'Generate now'}
                </button>
              )}
            </div>
          </div>

          {recent.length > 0 && (
            <div className='flex shrink-0 gap-2 overflow-x-auto border-b border-desk-border px-6 py-3 dark:border-border'>
              {reportPeriods().map(({ label, from, to }) => {
                const inPeriod = recent.filter(r => {
                  const day = reportDayOf(new Date(r.createdAt));
                  return day >= from && day <= to;
                });
                const active = range?.label === label;
                return (
                  <button
                    key={label}
                    type='button'
                    onClick={() => showPeriod(active ? null : { from, to, label })}
                    disabled={inPeriod.length === 0}
                    aria-pressed={active}
                    className={cn(
                      'min-w-32 flex-1 rounded-[8px] border border-border px-3 py-2 text-left transition-colors enabled:hover:bg-accent disabled:opacity-60',
                      active && 'border-desk-accent bg-accent',
                    )}
                    data-track-category='DeskReport'
                    data-track-name='SelectPeriod'
                    data-track-metadata={JSON.stringify({ channelId, period: label })}
                  >
                    <span className='block text-[13px] font-medium text-foreground'>{label}</span>
                    <span className='block text-xs text-desk-muted'>
                      {inPeriod.length === 0
                        ? 'No report'
                        : `${inPeriod.length} ${inPeriod.length === 1 ? 'report' : 'reports'}`}
                    </span>
                  </button>
                );
              })}
            </div>
          )}

          <div className='min-h-0 flex-1'>
            {loading ? (
              <div className='flex h-full items-center justify-center text-sm text-desk-muted'>
                Loading report…
              </div>
            ) : loadError ? (
              <div className='flex h-full flex-col items-center justify-center gap-2 text-center'>
                <p className='text-sm text-desk-muted'>{loadError}</p>
              </div>
            ) : !report ? (
              <div className='flex h-full flex-col items-center justify-center gap-3 text-center px-6'>
                <FileText size={28} />
                <p className='text-sm font-medium text-foreground'>
                  {range
                    ? 'No report for this date'
                    : enabled
                      ? 'No report generated yet for this desk'
                      : 'Desk Report is not enabled for this desk'}
                </p>
                <p className='max-w-sm text-xs text-desk-muted'>
                  {canGenerate
                    ? `Enable Desk Report in Desk Settings → Agent to schedule this automatically${enabled ? ', or generate one now' : ''}.`
                    : `Ask a desk owner or admin to enable Desk Report in Desk Settings${enabled ? ', or generate one' : ''}.`}
                </p>
              </div>
            ) : report.status === 'pending' ? (
              // No completed report yet — the only case that's a full spinner.
              <div className='flex h-full flex-col items-center justify-center gap-2 text-center'>
                <RefreshCw size={22} className='animate-spin text-desk-muted' />
                <p className='text-sm text-desk-muted'>Generating the desk report…</p>
              </div>
            ) : report.status === 'failed' ? (
              <div className='flex h-full flex-col items-center justify-center gap-2 text-center px-6'>
                <p className='text-sm font-medium text-foreground'>Report generation failed</p>
                {report.error && <p className='max-w-sm text-xs text-desk-muted'>{report.error}</p>}
              </div>
            ) : (
              // Keep the completed report visible even mid-regeneration or
              // after a failed retry — the banner/error strip carries that.
              <div className='flex h-full flex-col'>
                {report.error && (
                  <p className='shrink-0 border-b border-desk-border bg-destructive/5 px-6 py-2 text-xs text-destructive dark:border-border'>
                    Last regeneration attempt failed: {report.error}
                  </p>
                )}
                {compared ? (
                  <div className='flex min-h-0 flex-1 divide-x divide-border'>
                    {[
                      { ...report, id: 'shown' },
                      { ...compared, url: comparedUrl },
                    ].map(r => (
                      <div key={r.id} className='flex min-w-0 flex-1 flex-col'>
                        <p className='shrink-0 truncate border-b border-border px-4 py-2 text-xs font-medium text-foreground'>
                          {entryLabel(r)}
                        </p>
                        <ReportFrame url={r.url} />
                      </div>
                    ))}
                  </div>
                ) : (
                  <ReportFrame url={report.url} />
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    </DeskInsightsShell>
  );
};
