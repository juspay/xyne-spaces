import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { TriangleAlert } from 'lucide-react';
import {
  notionMigrationApi,
  type NotionImportJob,
  type NotionSection,
  type NotionSectionChoice,
} from '../api/notionMigrationApi';
import { NotionOrganisePage } from '../components/NotionOrganisePage/NotionOrganisePage';
import Badge from '../components/ui/Badge';
import Button from '../components/ui/Button';
import Input from '../components/ui/Input';
import { cn } from '../utils/classNames';
import { openLink } from '../utils/openLink';

const POLL_MS = 2000;
const MINE_QUERY_KEY = ['notion-migration', 'mine'];
const CONSENT_WAIT_MS = 10 * 60 * 1000;
const TOKEN_PATTERN = /^(ntn_|secret_).{4,}/;

const STATUS: Record<
  NotionImportJob['status'],
  { label: string; variant: 'success' | 'secondary' | 'destructive' | 'outline' }
> = {
  collecting: { label: 'In progress', variant: 'secondary' },
  awaiting_review: { label: 'Needs review', variant: 'outline' },
  ingesting: { label: 'In progress', variant: 'secondary' },
  completed: { label: 'Completed', variant: 'success' },
  failed: { label: 'Failed', variant: 'destructive' },
  cancelled: { label: 'Discarded', variant: 'secondary' },
};

const TOKEN_STEPS: Array<{ text: string; note: string }> = [
  { text: 'Settings → Connections → Develop → New connection', note: ' · API token, read-only' },
  { text: 'Enable “Read user information including emails”', note: ' · sets page owners' },
  {
    text: 'Content access → add pages to migrate',
    note: ' · sub-pages included; Enterprise: use Content search for private pages',
  },
  { text: 'Share the token (starts with ntn_) securely', note: '' },
];

const errorMessage = (e: unknown, fallback: string): string =>
  (e as { response?: { data?: { message?: string } } }).response?.data?.message ??
  (e instanceof Error ? e.message : fallback);

const formatDate = (ms: number): string => {
  const d = new Date(ms);
  return `${d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })} · ${d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}`;
};

const shortName = (email: string): string => email.split('@')[0] ?? email;

const isRunning = (job: NotionImportJob): boolean =>
  job.status === 'collecting' || job.status === 'ingesting';

// ---------------------------------------------------------------------------------------------
// Access review (a token import waits here before anything is created)
// ---------------------------------------------------------------------------------------------
const CHOICE_LABEL: Record<NotionSectionChoice, string> = {
  'private-owner': 'Private to its owner',
  public: 'Public in channel',
  'private-me': 'Private to me',
  skip: 'Skip',
};

/** Least access by default: private to the page's Notion owner when they have a Spaces account. */
const defaultChoice = (s: NotionSection): NotionSectionChoice =>
  s.spacesOwner ? 'private-owner' : 'private-me';

const defaultChoices = (sections: NotionSection[]): Record<string, NotionSectionChoice> =>
  Object.fromEntries(sections.map(s => [s.key, defaultChoice(s)]));

function ReviewPanel({ job }: { job: NotionImportJob }): React.JSX.Element {
  const queryClient = useQueryClient();
  const sections = job.sections ?? [];
  const [choices, setChoices] = useState<Record<string, NotionSectionChoice>>(() =>
    defaultChoices(sections),
  );
  const [channel, setChannel] = useState(job.channel ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const publicCount = Object.values(choices).filter(c => c === 'public').length;

  const approve = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      await notionMigrationApi.approve(job.id, {
        channel: channel.trim() || undefined,
        sections: choices,
      });
      await queryClient.invalidateQueries({ queryKey: MINE_QUERY_KEY });
    } catch (e) {
      setError(errorMessage(e, 'Approval failed'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className='flex flex-col gap-3 px-[14px] py-3 pl-[46px]'>
      <p className='text-[13px] text-muted-foreground'>
        Choose who can see each top-level page. Everything under a page follows it.
      </p>
      <div className='flex flex-wrap gap-2 text-xs'>
        <button
          className='rounded-md border border-border px-2 py-1 hover:bg-accent'
          onClick={() => setChoices(Object.fromEntries(sections.map(s => [s.key, 'public'])))}
          data-track-category='NOTION_MIGRATION'
          data-track-name='REVIEW_ALL_PUBLIC'
        >
          Make all public
        </button>
        <button
          className='rounded-md border border-border px-2 py-1 hover:bg-accent'
          onClick={() => setChoices(defaultChoices(sections))}
          data-track-category='NOTION_MIGRATION'
          data-track-name='REVIEW_ALL_PRIVATE'
        >
          Make all private to owner
        </button>
      </div>
      <div className='overflow-hidden rounded-[10px] border border-border text-[13px]'>
        <div className='grid grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_180px] gap-3 bg-muted/50 px-[14px] py-2 text-xs font-medium text-muted-foreground'>
          <span>Page</span>
          <span>Owner</span>
          <span>Access</span>
        </div>
        {sections.map(s => (
          <div
            key={s.key}
            className='grid grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_180px] items-center gap-3 border-t border-border px-[14px] py-2'
          >
            <span className='min-w-0'>
              <span className='block truncate font-medium'>{s.title}</span>
              <span className='block text-xs text-muted-foreground'>
                {s.pages} page{s.pages === 1 ? '' : 's'}
                {s.databases ? ` · ${s.databases} database${s.databases === 1 ? '' : 's'}` : ''}
              </span>
            </span>
            <span className='min-w-0 truncate text-muted-foreground'>
              {s.spacesOwner
                ? s.spacesOwner.email
                : `${s.notionOwner?.name ?? 'Unknown'} · no Spaces account`}
            </span>
            <select
              className='w-full rounded-md border border-border bg-background px-2 py-1 text-[13px]'
              data-track-category='NOTION_MIGRATION'
              data-track-name='REVIEW_SECTION_ACCESS'
              value={choices[s.key]}
              onChange={e =>
                setChoices({ ...choices, [s.key]: e.target.value as NotionSectionChoice })
              }
            >
              {(Object.keys(CHOICE_LABEL) as NotionSectionChoice[])
                .filter(c => c !== 'private-owner' || s.spacesOwner)
                // Someone else's page can't be taken as "private to me".
                .filter(
                  c => c !== 'private-me' || !s.spacesOwner || s.spacesOwner.id === job.userId,
                )
                .map(c => (
                  <option key={c} value={c}>
                    {CHOICE_LABEL[c]}
                  </option>
                ))}
            </select>
          </div>
        ))}
      </div>
      {publicCount > 0 && (
        <div className='flex flex-col gap-2'>
          <label htmlFor={`notion-review-channel-${job.id}`} className='text-[13px] font-medium'>
            Channel for the {publicCount} public page{publicCount === 1 ? '' : 's'}
          </label>
          <Input
            id={`notion-review-channel-${job.id}`}
            placeholder='general'
            value={channel}
            onChange={e => setChannel(e.target.value.replace(/^#/, ''))}
          />
        </div>
      )}
      {error && <p className='text-[13px] text-destructive'>{error}</p>}
      <div>
        <Button
          disabled={busy}
          loading={busy}
          trackId='notion_migration_approve'
          onClick={() => void approve()}
          data-track-category='NOTION_MIGRATION'
          data-track-name='APPROVE_IMPORT'
        >
          Approve and import
        </Button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Workspace import (integration token)
// ---------------------------------------------------------------------------------------------
function WorkspaceImportCard({ onStarted }: { onStarted: () => Promise<void> }): React.JSX.Element {
  const [token, setToken] = useState('');
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [stepsOpen, setStepsOpen] = useState(false);

  const start = async (): Promise<void> => {
    setError(null);
    setStarting(true);
    try {
      await notionMigrationApi.startWithToken(token.trim());
      setToken('');
      await onStarted();
    } catch (e) {
      setError(errorMessage(e, 'Could not start the import'));
    } finally {
      setStarting(false);
    }
  };

  return (
    <section className='flex flex-col gap-4 rounded-xl border border-border bg-card p-5'>
      <div className='text-sm font-semibold'>Workspace import</div>

      <div className='flex flex-col gap-2'>
        <label htmlFor='notion-token' className='text-[13px] font-medium'>
          Integration token
        </label>
        <div className='flex flex-wrap gap-2'>
          <div className='min-w-0 flex-[1_1_280px]'>
            <Input
              id='notion-token'
              type='password'
              placeholder='ntn_…'
              value={token}
              onChange={e => setToken(e.target.value)}
              className='font-mono'
            />
          </div>
          <Button
            disabled={starting || !TOKEN_PATTERN.test(token.trim())}
            loading={starting}
            trackId='notion_migration_start'
            onClick={() => void start()}
            data-track-category='NOTION_MIGRATION'
            data-track-name='START_WITH_TOKEN'
          >
            Start import
          </Button>
        </div>
        {error && <div className='text-xs text-destructive'>{error}</div>}
        <div className='text-xs text-muted-foreground'>
          You’ll review page access before anything is created. Token is used once, never stored.
        </div>
      </div>

      <div className='flex flex-col gap-2.5 border-t border-border pt-3'>
        <button
          className='flex w-fit select-none items-center gap-1.5 text-[13px] font-medium'
          onClick={() => setStepsOpen(open => !open)}
          aria-expanded={stepsOpen}
          data-track-category='NOTION_MIGRATION'
          data-track-name='TOGGLE_TOKEN_STEPS'
        >
          <span className='inline-block w-3 text-muted-foreground'>{stepsOpen ? '▾' : '▸'}</span>
          How to get a token
        </button>
        {stepsOpen && (
          <div className='flex flex-col gap-0.5 text-[13px]'>
            <div className='pb-1.5 pl-[18px] text-xs text-muted-foreground'>
              Send to the Notion workspace owner
            </div>
            {TOKEN_STEPS.map((s, i) => (
              <div
                key={s.text}
                className='grid grid-cols-[18px_minmax(0,1fr)] items-baseline gap-2.5 py-1.5 pl-[18px]'
              >
                <span className='font-mono text-xs text-muted-foreground'>{i + 1}</span>
                <span>
                  {s.text}
                  <span className='text-muted-foreground'>{s.note}</span>
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------------------------
// History
// ---------------------------------------------------------------------------------------------
const HISTORY_COLS = 'grid-cols-[20px_minmax(0,1fr)_100px_64px_64px_150px]';
const PAGE_COLS = 'grid-cols-[20px_minmax(0,1.4fr)_minmax(0,1fr)_minmax(0,1.2fr)]';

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
  const status =
    job.kind === 'member' && job.status === 'awaiting_review'
      ? { label: 'Organise', variant: 'outline' as const }
      : STATUS[job.status];
  const name = `${job.kind === 'member' ? 'My Notion' : 'Workspace import'}${job.notionWorkspace ? ` · ${job.notionWorkspace}` : ''}`;
  const summary = job.summary;
  const failed = summary?.failed ?? [];
  const notes = [
    summary?.comments ? `${summary.comments} comment${summary.comments === 1 ? '' : 's'}` : '',
    summary?.joined ? `${summary.joined} already in Spaces` : '',
    summary?.skipped ? `${summary.skipped} skipped` : '',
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
            <span className='text-xs text-destructive'>{failed.length} failed</span>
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
          {job.status === 'awaiting_review' &&
            (job.kind === 'member' ? (
              <div className='flex flex-col gap-2 px-[14px] py-3 pl-[46px]'>
                <div className='flex flex-wrap items-center justify-between gap-3'>
                  <span className='min-w-0 flex-[1_1_240px] text-[13px] text-muted-foreground'>
                    Pages read from Notion. Choose where they go before anything is created.
                  </span>
                  <div className='flex shrink-0 items-center gap-2'>
                    <Button
                      variant='outline'
                      size='sm'
                      disabled={discarding}
                      loading={discarding}
                      onClick={() => void discard()}
                      data-track-category='NOTION_MIGRATION'
                      data-track-name='DISCARD_IMPORT'
                    >
                      Discard
                    </Button>
                    <Button
                      size='sm'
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
            ) : (
              <ReviewPanel job={job} />
            ))}

          {summary && summary.canvases.length > 0 && (
            <>
              <div
                className={cn(
                  'grid gap-3 px-[14px] py-2 pl-[46px] text-xs font-medium text-muted-foreground',
                  PAGE_COLS,
                )}
              >
                <span />
                <span>Page</span>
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
                  <span className='text-[hsl(142_60%_40%)]'>✓</span>
                  <Link to={c.url} className='truncate hover:underline'>
                    {c.title}
                  </Link>
                  <span className='truncate text-muted-foreground'>{c.ownerEmail ?? '—'}</span>
                  <span className='truncate text-muted-foreground'>
                    {(c.sharedWith ?? []).map(shortName).join(', ') || '—'}
                  </span>
                </div>
              ))}
            </>
          )}
          {notes.length > 0 && (
            <div className='border-t border-border/60 px-[14px] py-2 pl-[46px] text-xs text-muted-foreground'>
              {notes.join(' · ')}
            </div>
          )}
          {failed.length > 0 && (
            <details className='border-t border-border/60 px-[14px] py-2 pl-[46px] text-xs'>
              <summary className='cursor-pointer text-destructive'>
                {failed.length} could not be imported from Notion
              </summary>
              <ul className='mt-1 list-disc space-y-1 pl-5 text-muted-foreground'>
                {failed.map((f, i) => (
                  <li key={`${f.what}-${f.title}-${i}`} className='break-words'>
                    <span className='font-medium text-foreground'>{f.title}</span> ({f.what}):{' '}
                    {f.reason}
                    {f.kept && ' — the existing canvas was kept as it was'}
                  </li>
                ))}
              </ul>
            </details>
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
  const [connecting, setConnecting] = useState(false);
  const [error, setError] = useState<string | null>(searchParams.get('error'));
  // Set while the user is on Notion's consent screen in another tab / the system browser.
  const [waitingForNotion, setWaitingForNotion] = useState<{ since: number; url: string } | null>(
    null,
  );
  // Expanded history rows; the newest import starts open.
  const [openRows, setOpenRows] = useState<Record<string, boolean>>({});
  // The import being organised (full-page Organise view), if any.
  const [organisingId, setOrganisingId] = useState<string | null>(null);

  const connect = async (): Promise<void> => {
    setError(null);
    setConnecting(true);
    try {
      const url = await notionMigrationApi.connectUrl();
      // Never navigate the app itself to Notion: on desktop this opens the system browser, on the
      // web a new tab. The consent finishes there; this page picks the new import up by polling.
      openLink(url, null, { force: 'external' });
      setWaitingForNotion({ since: Date.now(), url });
    } catch (e) {
      setError(errorMessage(e, 'Could not start the Notion connection'));
    } finally {
      setConnecting(false);
    }
  };

  const { data, isLoading } = useQuery({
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
      j.kind === 'member' &&
      j.status === 'awaiting_review',
  );
  const newestId = jobs[0]?.id;
  const isOpen = (id: string): boolean => openRows[id] ?? id === newestId;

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

            <section className='flex flex-col gap-3 rounded-xl border border-border bg-card px-5 py-4'>
              <div className='flex flex-wrap items-center justify-between gap-4'>
                <div className='flex min-w-0 flex-[1_1_320px] flex-col gap-1'>
                  <div className='text-sm font-semibold'>Import my Notion</div>
                  <div className='text-[13px] text-muted-foreground'>
                    Choose <b className='font-medium text-foreground'>Select all</b> when Notion
                    asks. Before anything is created, you choose where the pages you created go.
                  </div>
                </div>
                <Button
                  disabled={connecting}
                  loading={connecting}
                  trackId='notion_migration_connect'
                  onClick={() => void connect()}
                  data-track-category='NOTION_MIGRATION'
                  data-track-name='CONNECT_MEMBER'
                >
                  Connect Notion
                </Button>
              </div>
              {waitingForNotion && (
                <div className='text-xs text-muted-foreground'>
                  Finish in the Notion window that just opened, then come back — this page updates
                  by itself. Didn’t open?{' '}
                  <button
                    className='underline'
                    onClick={() => openLink(waitingForNotion.url, null, { force: 'external' })}
                    data-track-category='NOTION_MIGRATION'
                    data-track-name='REOPEN_CONSENT'
                  >
                    Open Notion again
                  </button>
                </div>
              )}
            </section>

            {!isLoading && (
              <WorkspaceImportCard
                onStarted={() => queryClient.invalidateQueries({ queryKey: MINE_QUERY_KEY })}
              />
            )}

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
