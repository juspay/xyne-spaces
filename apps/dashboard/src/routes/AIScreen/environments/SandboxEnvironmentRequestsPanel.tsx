import { useRef, type ChangeEvent, type ReactElement } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { differenceInCalendarDays, format, formatDistanceToNow } from 'date-fns';
import { Download, FileCheck, Plus, RefreshCw } from 'lucide-react';
import { Badge } from '@/components/ui/Badge';
import { Button, buttonVariants } from '@/components/ui/Button';
import { useClawUserId } from '@/hooks/useIsClawAdmin';
import { clawErrorText } from '@/services/claw/clawRequest';
import {
  environmentFilesIn,
  getSandboxEnvironmentOptions,
  listSandboxEnvironmentRequests,
  personLabel,
  renewSandboxEnvironmentBuildNote,
  sandboxEnvironmentFilesUrl,
  verifySandboxEnvironmentFiles,
  type SandboxEnvironmentFileVerdict,
  type SandboxEnvironmentRequest,
} from '@/services/claw/sandboxEnvironmentRequestsService';
import {
  sandboxEnvironmentOptionsKey,
  sandboxEnvironmentRequestsKey,
  sandboxEnvironmentRequestsPrefix,
} from '../library/admin/hooks/adminQueryKeys';

const TRACK = 'Environments';

const STATUS_BADGE: Record<
  SandboxEnvironmentRequest['status'],
  { label: string; variant: 'secondary' | 'success' | 'outline' }
> = {
  pending: { label: 'Waiting for review', variant: 'secondary' },
  approved: { label: 'Approved', variant: 'success' },
  rejected: { label: 'Rejected', variant: 'outline' },
};

const ago = (value: string): string => {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : formatDistanceToNow(date, { addSuffix: true });
};

const VERDICT_TEXT: Record<Exclude<SandboxEnvironmentFileVerdict['status'], 'same'>, string> = {
  changed: 'was changed after approval',
  missing: 'is not in the folder you picked',
  unknown: 'is not one of the approved files',
};

/** Days before its end from which a build note is shown as a warning. */
const BUILD_NOTE_WARN_DAYS = 14;

const BUILDER_FILE = (name: string): string => `Job.${name}-golden-builder.yaml`;

function BuildNoteLine({
  expiresAt,
  name,
}: {
  expiresAt: string | null;
  name: string;
}): ReactElement {
  if (!expiresAt) {
    return (
      <p className='mt-1 text-xs text-muted-foreground'>
        The builder file has no build note: it was approved before builders fetched through the git
        gateway.
      </p>
    );
  }
  const end = new Date(expiresAt);
  const daysLeft = differenceInCalendarDays(end, new Date());
  const when = `${format(end, 'd MMM yyyy')} (${formatDistanceToNow(end, { addSuffix: true })})`;
  if (daysLeft < 0) {
    return (
      <p role='alert' className='mt-1 text-xs text-destructive'>
        The builder&apos;s git access ended on {when}: the next rebuild cannot fetch code. Renew the
        build note, then replace <span className='font-mono'>{BUILDER_FILE(name)}</span> in the
        deploy repo.
      </p>
    );
  }
  return (
    <p
      className={`mt-1 text-xs ${daysLeft <= BUILD_NOTE_WARN_DAYS ? 'text-destructive' : 'text-muted-foreground'}`}
    >
      The builder may fetch this environment&apos;s repositories, read-only, until {when}.
    </p>
  );
}

async function sha256Hex(file: File): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

function RequestRow({
  request,
  reviewPath,
  userId,
}: {
  request: SandboxEnvironmentRequest;
  reviewPath: string;
  userId: string;
}): ReactElement {
  const badge = STATUS_BADGE[request.status];
  const picker = useRef<HTMLInputElement>(null);
  const queryClient = useQueryClient();
  const renew = useMutation({
    mutationFn: () => renewSandboxEnvironmentBuildNote(userId, request.id),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: sandboxEnvironmentRequestsPrefix() });
    },
  });
  // The files are read here and only their checksums are sent: the answer says which ones differ.
  const check = useMutation({
    mutationFn: async (picked: File[]) => {
      const files = await environmentFilesIn(
        picked,
        request.name,
        (request.files ?? []).map(file => file.path),
      );
      if (files.length === 0) {
        throw new Error(
          `No file of ${request.name} is in that folder. Pick the folder of the deploy repo that its files were added to.`,
        );
      }
      return verifySandboxEnvironmentFiles(
        userId,
        request.id,
        await Promise.all(
          files.map(async file => ({ path: file.name, sha256: await sha256Hex(file) })),
        ),
      );
    },
  });
  const onPicked = (event: ChangeEvent<HTMLInputElement>): void => {
    const files = Array.from(event.target.files ?? []);
    // so that picking the same folder again runs the check again
    event.target.value = '';
    if (files.length > 0) check.mutate(files);
  };
  const differing = (check.data?.files ?? []).flatMap(file =>
    file.status === 'same' ? [] : [{ file: file.file, text: VERDICT_TEXT[file.status] }],
  );
  return (
    <li className='flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3'>
      <div className='min-w-0 flex-1'>
        <div className='flex items-center gap-2'>
          <span className='truncate font-mono text-[13px] font-medium'>{request.name}</span>
          <Badge variant={badge.variant}>{badge.label}</Badge>
        </div>
        <p className='mt-0.5 text-xs text-muted-foreground'>
          Asked by {personLabel(request.requestedBy)} {ago(request.createdAt)}
          {request.status !== 'pending' && request.reviewedBy && (
            <>
              {' · '}
              {request.status === 'approved' ? 'approved' : 'rejected'} by{' '}
              {personLabel(request.reviewedBy)}
            </>
          )}
        </p>
        {request.status === 'rejected' && request.reviewNote && (
          <p className='mt-1 text-xs text-foreground'>Reason: {request.reviewNote}</p>
        )}
        {request.status === 'approved' && (
          <p className='mt-1 text-xs text-muted-foreground'>
            Listed for runs now. It starts sandboxes once these files are applied to the cluster by
            hand. Fingerprint{' '}
            <span className='font-mono'>{request.filesFingerprint?.slice(0, 12)}</span>.
          </p>
        )}
        {request.status === 'approved' && (
          <BuildNoteLine expiresAt={request.buildNoteExpiresAt} name={request.name} />
        )}
        {renew.isPending && (
          <p className='mt-1 text-xs text-muted-foreground'>Renewing the build note…</p>
        )}
        {renew.isError && (
          <p role='alert' className='mt-1 text-xs text-destructive'>
            {clawErrorText(renew.error, 'Could not renew the build note')}
          </p>
        )}
        {renew.data && (
          <p role='status' className='mt-1 text-xs text-foreground'>
            Renewed. Download the files again and replace{' '}
            <span className='font-mono'>{BUILDER_FILE(request.name)}</span> in the deploy repo;
            every other file is unchanged. The old note keeps working until it ends.
          </p>
        )}
        {check.isPending && (
          <p className='mt-1 text-xs text-muted-foreground'>Checking the files…</p>
        )}
        {check.isError && (
          <p role='alert' className='mt-1 text-xs text-destructive'>
            {clawErrorText(check.error, 'Could not check the files')}
          </p>
        )}
        {check.data?.ok && (
          <p role='status' className='mt-1 text-xs text-foreground'>
            All {check.data.files.length} files of this environment are the approved ones,
            unchanged.
          </p>
        )}
        {check.data && !check.data.ok && (
          <div role='alert' className='mt-1 text-xs text-destructive'>
            These are not the approved files. Do not apply them; download the files again.
            <ul className='mt-0.5 list-disc pl-5'>
              {differing.map(entry => (
                <li key={entry.file}>
                  <span className='font-mono'>{entry.file}</span> {entry.text}
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
      {request.status === 'pending' && (
        <Link
          to={reviewPath}
          className={buttonVariants({ variant: 'outline', size: 'sm' })}
          data-track-category={TRACK}
          data-track-name='Review request'
        >
          Review
        </Link>
      )}
      {request.status === 'approved' && (
        <a
          href={sandboxEnvironmentFilesUrl(request.id)}
          download={`${request.name}-sandbox-environment.tar`}
          className={buttonVariants({ variant: 'outline', size: 'sm' })}
          data-track-category={TRACK}
          data-track-name='Download environment files'
        >
          <Download className='size-4' />
          Download files ({request.files?.length ?? 0})
        </a>
      )}
      {request.status === 'approved' && (
        <>
          <input
            ref={picker}
            type='file'
            multiple
            hidden
            {...({ webkitdirectory: '', directory: '' } as Record<string, string>)}
            aria-label={`Pick the deploy repo folder that holds the files of ${request.name}`}
            onChange={onPicked}
          />
          <Button
            variant='outline'
            size='sm'
            title='Pick the deploy repo’s folder of cluster files to see whether this environment’s files in it are still the approved ones'
            onClick={() => picker.current?.click()}
            data-track-category={TRACK}
            data-track-name='Check environment files'
          >
            <FileCheck className='size-4' />
            Check files
          </Button>
          {request.buildNoteExpiresAt && (
            <Button
              variant='outline'
              size='sm'
              disabled={renew.isPending}
              title='Sign a new build note for this environment’s builder: the same repositories, read-only, for the platform’s number of days'
              onClick={() => renew.mutate()}
              data-track-category={TRACK}
              data-track-name='Renew build note'
            >
              <RefreshCw className='size-4' />
              Renew build note
            </Button>
          )}
        </>
      )}
    </li>
  );
}

/**
 * Claw admins only: ask for a new environment, and see what happened to every
 * request (waiting, approved with its files, rejected with the reason).
 */
export function SandboxEnvironmentRequestsPanel(): ReactElement | null {
  const { workspaceId } = useParams<{ workspaceId?: string }>();
  const navigate = useNavigate();
  const userId = useClawUserId();
  const base = `${workspaceId ? `/${workspaceId}` : ''}/ai`;
  const requests = useQuery({
    queryKey: sandboxEnvironmentRequestsKey('all'),
    queryFn: () => listSandboxEnvironmentRequests(userId ?? ''),
    enabled: Boolean(userId),
  });
  const options = useQuery({
    queryKey: sandboxEnvironmentOptionsKey(),
    queryFn: () => getSandboxEnvironmentOptions(userId ?? ''),
    enabled: Boolean(userId),
  });
  if (!userId) return null;

  return (
    <section className='mt-5 rounded-xl border border-border'>
      <header className='flex flex-wrap items-center gap-3 border-b border-border px-4 py-3'>
        <div className='min-w-0 flex-1'>
          <h2 className='text-sm font-semibold'>Environment requests</h2>
          <p className='mt-0.5 text-xs text-muted-foreground'>
            A new environment is requested here and approved in Requests. Approval generates its
            deploy files and lists it for runs.
          </p>
        </div>
        <Button
          size='sm'
          onClick={() => void navigate(`${base}/environments/request/new`)}
          data-track-category={TRACK}
          data-track-name='Request environment'
        >
          <Plus className='size-4' />
          Request environment
        </Button>
      </header>

      {options.data && !options.data.canGenerate && (
        <details className='border-b border-border px-4 py-3 text-xs text-muted-foreground'>
          <summary className='cursor-pointer text-foreground'>
            Requests cannot be approved on this deployment yet: platform values are missing
          </summary>
          <ul className='mt-2 list-disc pl-5'>
            {[...options.data.listProblems, ...options.data.clusterProblems].map(problem => (
              <li key={problem} className='font-mono'>
                {problem}
              </li>
            ))}
          </ul>
        </details>
      )}

      {requests.isPending && (
        <p className='px-4 py-3 text-sm text-muted-foreground'>Loading requests…</p>
      )}
      {requests.isError && (
        <div className='flex items-center gap-3 px-4 py-3 text-sm'>
          <span className='text-destructive'>
            {clawErrorText(requests.error, 'Could not load the environment requests')}
          </span>
          <Button
            variant='outline'
            size='sm'
            onClick={() => void requests.refetch()}
            data-track-category={TRACK}
            data-track-name='Retry loading environment requests'
          >
            Try again
          </Button>
        </div>
      )}
      {requests.data?.length === 0 && (
        <p className='px-4 py-3 text-sm text-muted-foreground'>
          No requests yet. Request an environment to get its deploy files generated for you.
        </p>
      )}
      {requests.data && requests.data.length > 0 && (
        <ul className='divide-y divide-border'>
          {requests.data.map(request => (
            <RequestRow
              key={request.id}
              request={request}
              reviewPath={`${base}/admin?tab=requests`}
              userId={userId}
            />
          ))}
        </ul>
      )}
    </section>
  );
}
