import type { ReactElement } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { formatDistanceToNow } from 'date-fns';
import { Download, Plus } from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/Badge';
import { Button, buttonVariants } from '@/components/ui/Button';
import { useClawUserId } from '@/hooks/useIsAgentAdmin';
import { clawErrorText } from '@/services/claw/clawRequest';
import {
  getSandboxEnvironmentOptions,
  listSandboxEnvironmentRequests,
  personLabel,
  downloadSandboxEnvironmentFiles,
  sandboxAdminActionErrorText,
  type SandboxEnvironmentRequest,
} from '@/services/claw/sandboxEnvironmentRequestsService';
import {
  sandboxEnvironmentOptionsKey,
  sandboxEnvironmentRequestsKey,
} from '../library/admin/hooks/adminQueryKeys';
import { CopyForGatewayButton, SandboxOrgTokensPanel } from './SandboxOrgTokens';
import { sandboxRequestNewUrl } from './sandboxPaths';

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
  // asks for the admin's passkey, then saves the tar file
  const download = useMutation({
    mutationFn: () => downloadSandboxEnvironmentFiles(userId, request),
    onError: error =>
      toast.error(sandboxAdminActionErrorText(error, 'Could not download the files')),
  });
  return (
    <li className='flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3'>
      <div className='min-w-0 flex-1'>
        <div className='flex items-center gap-2'>
          <span className='truncate font-mono text-[13px] font-medium'>{request.name}</span>
          {request.kind === 'org-token' && <Badge variant='outline'>New git token</Badge>}
          {request.kind === 'profile-edit' && <Badge variant='outline'>Change</Badge>}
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
            hand. Fingerprint of the files{' '}
            <span className='font-mono'>{request.filesFingerprint?.slice(0, 12)}</span>.
          </p>
        )}
        {request.status === 'approved' &&
          Object.keys(request.orgTokens).map(org => (
            <div key={org} className='mt-1 flex flex-wrap items-center gap-2 text-xs'>
              <span>
                Gateway setup needed for <span className='font-mono'>{org}</span>, once: copy its
                token file and add it to the git gateway. It is never part of the files download.
              </span>
              <CopyForGatewayButton userId={userId} org={org} />
            </div>
          ))}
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
        <Button
          variant='outline'
          size='sm'
          disabled={download.isPending}
          onClick={() => download.mutate()}
          data-track-category={TRACK}
          data-track-name='Download environment files'
        >
          <Download className='size-4' />
          Download files ({request.files?.length ?? 0})
        </Button>
      )}
    </li>
  );
}

/**
 * Org admins only, in the Admin Panel's Sandbox tab: ask for a new environment, and see what
 * happened to every request of their org (waiting, approved with its files, rejected with the reason).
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
    <>
      <section className='mt-5 rounded-xl border border-border'>
        <header className='flex flex-wrap items-center gap-3 border-b border-border px-4 py-3'>
          <div className='min-w-0 flex-1'>
            <h2 className='text-sm font-semibold'>Environment requests</h2>
            <p className='mt-0.5 text-xs text-muted-foreground'>
              A new environment is requested here, and another admin of your organization approves
              it in Requests. Approval generates its deploy files and lists it for your
              organization&apos;s runs.
            </p>
          </div>
          <Button
            size='sm'
            onClick={() => void navigate(sandboxRequestNewUrl(workspaceId))}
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
      <SandboxOrgTokensPanel userId={userId} />
    </>
  );
}
