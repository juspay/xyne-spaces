import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { TriangleAlert } from 'lucide-react';
import { notionMigrationApi, type NotionImportJob } from '../api/notionMigrationApi';
import { NotionOrganisePage } from '../components/NotionOrganisePage/NotionOrganisePage';
import { Badge } from '@xyne/ui/components/badge';
import Button from '../components/ui/Button';
import Input from '../components/ui/Input';
import Tooltip from '../components/ui/Tooltip/Tooltip';
import TruncatedTooltip from '../components/ui/Tooltip/TruncatedTooltip';
import { cn } from '../utils/classNames';
import { openLink } from '../utils/openLink';

const POLL_MS = 2000;
const MINE_QUERY_KEY = ['notion-migration', 'mine'];
const CONSENT_WAIT_MS = 10 * 60 * 1000;
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{20,}$/;

const STATUS: Record<
  NotionImportJob['status'],
  { label: string; variant: 'success' | 'secondary' | 'destructive' | 'outline' }
> = {
  collecting: { label: 'In progress', variant: 'secondary' },
  awaiting_review: { label: 'Organise', variant: 'outline' },
  ingesting: { label: 'In progress', variant: 'secondary' },
  completed: { label: 'Completed', variant: 'success' },
  failed: { label: 'Failed', variant: 'destructive' },
  cancelled: { label: 'Discarded', variant: 'secondary' },
};

/** Getting a personal access token, then connecting Notion with it. */
const TOKEN_STEPS: Array<{ text: string; note: string }> = [
  {
    text: 'Create a Notion personal access token (PAT): open notion.so/developers/tokens',
    note: ' · signed in with your own account',
  },
  { text: 'Click New token and turn on Notion API access', note: '' },
  { text: 'Pick this workspace and an expiry, then Create token', note: ' · 7 days is enough' },
  {
    text: 'Copy the PAT, paste it below and click Continue to Notion',
    note: ' · it reads every page you can see',
  },
  { text: 'In the Notion window: sign in, Select all pages, then Allow', note: '' },
  {
    text: 'Back here, open Organise pages in History: put your pages in Canvases or a channel, then Import',
    note: ' · nothing is created until you click Import',
  },
];

const errorMessage = (e: unknown, fallback: string): string =>
  (e as { response?: { data?: { message?: string } } }).response?.data?.message ??
  (e instanceof Error ? e.message : fallback);

const formatDate = (ms: number): string => {
  const d = new Date(ms);
  return `${d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })} · ${d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}`;
};

const shortName = (email: string): string => email.split('@')[0] ?? email;

const ROLE_LABEL: Record<string, string> = {
  OWNER: 'Owner',
  EDITOR: 'Editor',
  COMMENTER: 'Commenter',
  VIEWER: 'Viewer',
};
const ROLE_ORDER = ['OWNER', 'EDITOR', 'COMMENTER', 'VIEWER'];

/** Who can open a canvas: a short summary in the row, everyone and their role on hover. */
function AccessCell({
  people,
  emails,
}: {
  people: Array<{ email: string; role: string }> | undefined;
  emails: string[] | undefined;
}): React.JSX.Element {
  // Imports before roles were recorded have only the emails.
  const list = people ?? (emails ?? []).map(email => ({ email, role: '' }));
  if (list.length === 0) return <span className='text-muted-foreground'>—</span>;
  const sorted = [...list].sort(
    (a, b) =>
      ROLE_ORDER.indexOf(a.role) - ROLE_ORDER.indexOf(b.role) || a.email.localeCompare(b.email),
  );
  const first = sorted[0]!;
  return (
    <Tooltip
      side='top'
      align='end'
      content={
        <div className='flex max-w-[320px] flex-col gap-1 py-0.5 text-xs'>
          <div className='font-medium'>
            {list.length} {list.length === 1 ? 'person has' : 'people have'} access
          </div>
          {sorted.map(p => (
            <div key={p.email} className='flex items-baseline justify-between gap-3'>
              <span className='truncate'>{p.email}</span>
              {p.role && (
                <span className='shrink-0 opacity-70'>{ROLE_LABEL[p.role] ?? p.role}</span>
              )}
            </div>
          ))}
        </div>
      }
    >
      <span className='flex min-w-0 cursor-default items-baseline gap-1 text-muted-foreground'>
        <span className='truncate'>{shortName(first.email)}</span>
        {sorted.length > 1 && (
          <span className='shrink-0 rounded-full bg-muted px-1.5 text-[11px] tabular-nums'>
            +{sorted.length - 1}
          </span>
        )}
      </span>
    </Tooltip>
  );
}

const isRunning = (job: NotionImportJob): boolean =>
  job.status === 'collecting' || job.status === 'ingesting';

// ---------------------------------------------------------------------------------------------
// OAuth + personal access token: paste the token, then go through Notion's consent
// ---------------------------------------------------------------------------------------------
function CombinedImportCard({
  onContinue,
}: {
  onContinue: (token: string) => Promise<void>;
}): React.JSX.Element {
  const [token, setToken] = useState('');
  const [stepsOpen, setStepsOpen] = useState(false);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const start = async (): Promise<void> => {
    setError(null);
    setStarting(true);
    try {
      await onContinue(token.trim());
      setToken('');
    } catch (e) {
      setError(errorMessage(e, 'Could not start the import'));
    } finally {
      setStarting(false);
    }
  };

  return (
    <section className='flex flex-col gap-4 rounded-xl border border-border bg-card p-5'>
      <div className='flex flex-col gap-2'>
        <Button
          variant='ghost'
          size='inline'
          className='text-[13px] flex w-fit select-none items-center gap-1.5'
          onClick={() => setStepsOpen(open => !open)}
          aria-expanded={stepsOpen}
          data-track-category='NOTION_MIGRATION'
          data-track-name='TOGGLE_STEPS'
        >
          <span className='inline-block w-3 text-muted-foreground'>{stepsOpen ? '▾' : '▸'}</span>
          Steps
        </Button>
        {stepsOpen && (
          <ol className='m-0 flex list-none flex-col gap-0.5 p-0 text-[13px]'>
            {TOKEN_STEPS.map((step, i) => (
              <li
                key={step.text}
                className='grid grid-cols-[18px_minmax(0,1fr)] items-baseline gap-2.5 py-1'
              >
                <span className='font-mono text-xs text-muted-foreground'>{i + 1}</span>
                <span>
                  {step.text}
                  <span className='text-muted-foreground'>{step.note}</span>
                </span>
              </li>
            ))}
          </ol>
        )}
      </div>

      <div className='flex flex-col gap-2'>
        <label htmlFor='notion-combined-token' className='text-[13px] font-medium'>
          Personal access token
        </label>
        <div className='flex flex-wrap gap-2'>
          <div className='min-w-0 flex-[1_1_280px]'>
            <Input
              size='lg'
              id='notion-combined-token'
              type='password'
              placeholder='Paste your personal access token (PAT)'
              value={token}
              onChange={e => setToken(e.target.value)}
              className='font-mono'
            />
          </div>
          <Button
            size='lg'
            disabled={starting || !TOKEN_PATTERN.test(token.trim())}
            loading={starting}
            trackId='notion_migration_combined_continue'
            onClick={() => void start()}
            data-track-category='NOTION_MIGRATION'
            data-track-name='START_COMBINED'
          >
            Continue to Notion
          </Button>
        </div>
        {error && <div className='text-xs text-destructive'>{error}</div>}
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------------------------
// History
// ---------------------------------------------------------------------------------------------
const HISTORY_COLS = 'grid-cols-[20px_minmax(0,1fr)_170px_64px_64px_150px]';
const PAGE_COLS =
  'grid-cols-[minmax(0,1.5fr)_minmax(0,0.9fr)_minmax(0,1.2fr)_minmax(0,1.1fr)_minmax(0,1fr)]';

/** What an import did to one canvas, in words. */
const RESULT_LABEL = {
  created: 'Created',
  updated: 'Updated',
  unchanged: 'No changes',
  joined: 'Access added',
} as const;

function HistoryRow({
  job,
  open,
  onToggle,
  onOrganise,
}: {
  job: NotionImportJob;
  open: boolean;
  onToggle: () => void;
  onOrganise: () => void;
}): React.JSX.Element {
  const queryClient = useQueryClient();
  const [discarding, setDiscarding] = useState(false);
  const [discardError, setDiscardError] = useState<string | null>(null);
  const discard = async (): Promise<void> => {
    setDiscarding(true);
    setDiscardError(null);
    try {
      await notionMigrationApi.cancel(job.id);
      await queryClient.invalidateQueries({ queryKey: MINE_QUERY_KEY });
    } catch (e) {
      setDiscardError(errorMessage(e, 'Could not discard this import'));
    } finally {
      setDiscarding(false);
    }
  };
  const status = STATUS[job.status];
  const name = `Notion${job.notionWorkspace ? ` · ${job.notionWorkspace}` : ''}`;
  const summary = job.summary;
  const failed = summary?.failed ?? [];
  const canvases = summary?.canvases ?? [];
  const count = (pred: (c: (typeof canvases)[number]) => boolean): number =>
    canvases.filter(pred).length;
  const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;
  const movedCount = count(c => Boolean(c.moved));
  const unchangedCount = count(c => c.status === 'unchanged');
  const notes = [
    // How N things read from Notion became these canvases: a database's rows live inside its canvas.
    summary?.pagesRead
      ? `${summary.pagesRead} read from Notion → ${canvases.length} canvas${canvases.length === 1 ? '' : 'es'}${summary.rowsInTables ? ` (${plural(summary.rowsInTables, 'database row')} are inside their table)` : ''}`
      : '',
    movedCount ? `${movedCount} moved` : '',
    unchangedCount ? `${unchangedCount} already in Spaces, no changes` : '',
    summary?.comments ? `${summary.comments} comment${summary.comments === 1 ? '' : 's'}` : '',
    summary?.skipped ? `${summary.skipped} kept as they were` : '',
    summary?.accessRemoved?.length ? `access removed: ${summary.accessRemoved.join(', ')}` : '',
    summary?.unresolvedUsers.length
      ? `no Spaces account: ${summary.unresolvedUsers.map(u => u.email ?? u.name).join(', ')}`
      : '',
  ].filter(Boolean);

  return (
    <>
      <button
        onClick={onToggle}
        aria-expanded={open}
        className={cn(
          'grid w-full items-center gap-3 border-t border-border px-[14px] py-[11px] text-left hover:bg-accent',
          HISTORY_COLS,
        )}
        data-track-category='NOTION_MIGRATION'
        data-track-name='TOGGLE_HISTORY_ROW'
      >
        <span className='text-[11px] text-muted-foreground'>{open ? '▾' : '▸'}</span>
        <span className='truncate font-medium'>{name}</span>
        <span className='flex items-center gap-1.5'>
          <Badge variant={status.variant}>{status.label}</Badge>
          {failed.length > 0 && (
            <span className='whitespace-nowrap text-xs text-destructive'>
              {failed.length} failed
            </span>
          )}
        </span>
        <span className='text-right tabular-nums'>{summary?.created ?? '—'}</span>
        <span className='text-right tabular-nums'>{summary?.updated ?? '—'}</span>
        <span className='text-right tabular-nums text-muted-foreground'>
          {formatDate(job.startedAt)}
        </span>
      </button>

      {open && (
        <div className='border-t border-border bg-background'>
          {failed.length > 0 && (
            <div className='flex flex-col gap-1 border-b border-border/60 px-[14px] py-2.5 pl-[46px] text-xs'>
              <div className='flex items-center gap-1.5 font-medium text-destructive'>
                <TriangleAlert className='size-3.5 shrink-0' />
                {failed.length} could not be imported from Notion
              </div>
              <ul className='m-0 list-disc space-y-1 pl-5 text-muted-foreground'>
                {failed.map((f, i) => (
                  <li key={`${f.what}-${f.title}-${i}`} className='break-words'>
                    <span className='font-medium text-foreground'>{f.title}</span> ({f.what}):{' '}
                    {f.reason}
                    {f.kept && ' — the existing canvas was kept as it was'}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {isRunning(job) && (
            <div className='truncate px-[14px] py-2.5 pl-[46px] text-xs text-muted-foreground'>
              {job.log[job.log.length - 1] ?? 'Starting…'}
            </div>
          )}
          {job.error && (
            <div className='flex items-start gap-2 px-[14px] py-2.5 pl-[46px] text-[13px] text-destructive'>
              <TriangleAlert className='mt-0.5 size-4 shrink-0' />
              <span className='break-words'>{job.error}</span>
            </div>
          )}
          {job.status === 'awaiting_review' && (
            <div className='flex flex-col gap-2 px-[14px] py-3 pl-[46px]'>
              <div className='flex flex-wrap items-center justify-between gap-3'>
                <span className='min-w-0 flex-[1_1_240px] text-[13px] text-muted-foreground'>
                  Pages read from Notion. Choose where they go before anything is created.
                </span>
                <div className='flex shrink-0 items-center gap-2'>
                  <Button
                    variant='outline'
                    size='default'
                    disabled={discarding}
                    loading={discarding}
                    onClick={() => void discard()}
                    data-track-category='NOTION_MIGRATION'
                    data-track-name='DISCARD_IMPORT'
                  >
                    Discard
                  </Button>
                  <Button
                    size='default'
                    disabled={discarding}
                    onClick={onOrganise}
                    data-track-category='NOTION_MIGRATION'
                    data-track-name='OPEN_ORGANISE'
                  >
                    Organise pages
                  </Button>
                </div>
              </div>
              {discardError && <span className='text-xs text-destructive'>{discardError}</span>}
            </div>
          )}

          {summary && summary.canvases.length > 0 && (
            <>
              <div
                className={cn(
                  'grid gap-3 px-[14px] py-2 pl-[46px] text-xs font-medium text-muted-foreground',
                  PAGE_COLS,
                )}
              >
                <span>Page</span>
                <span>What happened</span>
                <span>Where</span>
                <span>Owner</span>
                <span>Access</span>
              </div>
              {summary.canvases.map(c => (
                <div
                  key={c.url}
                  className={cn(
                    'grid items-center gap-3 border-t border-border/60 px-[14px] py-[7px] pl-[46px]',
                    PAGE_COLS,
                  )}
                >
                  <span className='flex min-w-0 items-baseline gap-1.5'>
                    <TruncatedTooltip content={c.title}>
                      <Link to={c.url} className='truncate hover:underline'>
                        {c.title}
                      </Link>
                    </TruncatedTooltip>
                    {c.rows !== undefined && (
                      <span className='shrink-0 text-xs text-muted-foreground'>
                        table · {plural(c.rows, 'row')}
                      </span>
                    )}
                  </span>
                  <span
                    className={cn(
                      'truncate',
                      c.status === 'created' || c.moved
                        ? 'text-foreground'
                        : 'text-muted-foreground',
                    )}
                  >
                    {RESULT_LABEL[c.status]}
                    {c.moved && ' · moved'}
                  </span>
                  {/* Clipped values show in full on hover. */}
                  <TruncatedTooltip content={c.where ?? '—'}>
                    <span className='truncate text-muted-foreground'>{c.where ?? '—'}</span>
                  </TruncatedTooltip>
                  <TruncatedTooltip content={c.ownerEmail ?? '—'}>
                    <span className='truncate text-muted-foreground'>{c.ownerEmail ?? '—'}</span>
                  </TruncatedTooltip>
                  <AccessCell people={c.people} emails={c.sharedWith} />
                </div>
              ))}
            </>
          )}
          {notes.length > 0 && (
            <div className='border-t border-border/60 px-[14px] py-2 pl-[46px] text-xs text-muted-foreground'>
              {notes.join(' · ')}
            </div>
          )}
          {summary && summary.warnings.length > 0 && (
            <details className='border-t border-border/60 px-[14px] py-2 pl-[46px] text-xs'>
              <summary className='cursor-pointer text-amber-600'>
                {summary.warnings.length} warning{summary.warnings.length === 1 ? '' : 's'}
              </summary>
              <ul className='mt-1 list-disc space-y-1 pl-5 text-muted-foreground'>
                {summary.warnings.map(w => (
                  <li key={w} className='break-words'>
                    {w}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </div>
      )}
    </>
  );
}

// ---------------------------------------------------------------------------------------------
// Page
// ---------------------------------------------------------------------------------------------
const NotionMigration = (): React.JSX.Element => {
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const [error, setError] = useState<string | null>(searchParams.get('error'));
  // Set while the user is on Notion's consent screen in another tab / the system browser.
  const [waitingForNotion, setWaitingForNotion] = useState<{ since: number; url: string } | null>(
    null,
  );
  // Expanded history rows; the newest import starts open.
  const [openRows, setOpenRows] = useState<Record<string, boolean>>({});
  // The import being organised (full-page Organise view), if any.
  const [organisingId, setOrganisingId] = useState<string | null>(null);

  // The token is checked and held first; then Notion's consent opens in another window.
  const connectCombined = async (token: string): Promise<void> => {
    setError(null);
    const url = await notionMigrationApi.combinedUrl(token);
    openLink(url, null, { force: 'external' });
    setWaitingForNotion({ since: Date.now(), url });
  };

  // Shown under the card while the consent is open in another window.
  const waitingNote = waitingForNotion && (
    <div className='text-xs text-muted-foreground'>
      Finish in the Notion window that just opened, then come back — this page updates by itself.
      Didn’t open?{' '}
      <button
        className='underline'
        onClick={() => openLink(waitingForNotion.url, null, { force: 'external' })}
        data-track-category='NOTION_MIGRATION'
        data-track-name='REOPEN_CONSENT'
      >
        Open Notion again
      </button>
    </div>
  );

  const { data } = useQuery({
    queryKey: MINE_QUERY_KEY,
    queryFn: notionMigrationApi.listMine,
    refetchInterval: query =>
      waitingForNotion || query.state.data?.jobs.some(isRunning) ? POLL_MS : false,
  });
  const jobs = data?.jobs ?? [];

  // Stop waiting once the import shows up (the user clicked Allow), or after 10 minutes.
  const notionJobArrived =
    waitingForNotion !== null && jobs.some(j => j.startedAt >= waitingForNotion.since - 5000);
  useEffect((): (() => void) | undefined => {
    if (!waitingForNotion) return undefined;
    if (notionJobArrived) {
      setWaitingForNotion(null);
      return undefined;
    }
    const timer = setTimeout(
      () => setWaitingForNotion(null),
      Math.max(0, waitingForNotion.since + CONSENT_WAIT_MS - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [waitingForNotion, notionJobArrived]);

  // ?organise=<jobId> (from the toast or the Activity item) opens that import's Organise view.
  const organiseParam = searchParams.get('organise');
  const organising = jobs.find(
    j =>
      (j.id === organisingId || (organisingId === null && j.id === organiseParam)) &&
      j.status === 'awaiting_review',
  );
  const newestId = jobs[0]?.id;
  // The newest import starts open, and so does any import with pages that couldn't be imported.
  const hasFailures = (id: string): boolean =>
    (jobs.find(j => j.id === id)?.summary?.failed?.length ?? 0) > 0;
  const isOpen = (id: string): boolean => openRows[id] ?? (id === newestId || hasFailures(id));

  return (
    <div className='flex h-full w-full flex-col'>
      <div className='min-h-0 flex-1 overflow-y-auto'>
        {organising ? (
          <NotionOrganisePage
            job={organising}
            onClose={() => {
              setOrganisingId(null);
              if (searchParams.has('organise')) {
                setSearchParams(
                  params => {
                    params.delete('organise');
                    return params;
                  },
                  { replace: true },
                );
              }
            }}
            onStarted={() => queryClient.invalidateQueries({ queryKey: MINE_QUERY_KEY })}
          />
        ) : (
          <main className='mx-auto box-border flex max-w-[880px] flex-col gap-8 px-6 pb-16 pt-8'>
            <div className='flex flex-col gap-1'>
              <h2 className='m-0 text-lg font-semibold'>Notion</h2>
              <p className='m-0 text-[13px] text-muted-foreground'>
                Import pages and databases as canvases. Read-only — nothing changes in Notion.
              </p>
            </div>

            {error && (
              <div className='flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-3.5 py-2.5 text-[13px] text-destructive'>
                <TriangleAlert className='mt-0.5 size-4 shrink-0' />
                <span className='break-words'>{error}</span>
              </div>
            )}

            <div className='flex flex-col gap-2'>
              <CombinedImportCard onContinue={connectCombined} />
              {waitingNote}
            </div>

            {jobs.length > 0 && (
              <section className='flex flex-col gap-3'>
                <div className='text-sm font-semibold'>History</div>
                <div className='overflow-hidden rounded-xl border border-border bg-card text-[13px]'>
                  <div
                    className={cn(
                      'grid gap-3 bg-muted/50 px-[14px] py-[9px] text-xs font-medium text-muted-foreground',
                      HISTORY_COLS,
                    )}
                  >
                    <span />
                    <span>Import</span>
                    <span>Status</span>
                    <span className='text-right'>Created</span>
                    <span className='text-right'>Updated</span>
                    <span className='text-right'>Date</span>
                  </div>
                  {jobs.map(job => (
                    <HistoryRow
                      key={job.id}
                      job={job}
                      open={isOpen(job.id)}
                      onToggle={() => setOpenRows(rows => ({ ...rows, [job.id]: !isOpen(job.id) }))}
                      onOrganise={() => setOrganisingId(job.id)}
                    />
                  ))}
                </div>
              </section>
            )}
          </main>
        )}
      </div>
    </div>
  );
};

export default NotionMigration;
