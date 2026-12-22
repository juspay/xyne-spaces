import { useState, type ReactElement } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { formatDistanceToNow } from 'date-fns';
import { Copy, KeyRound } from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import Input from '@/components/ui/Input';
import { useDebouncedValue } from '@/hooks/useDebouncedValue';
import { clawErrorText } from '@/services/claw/clawRequest';
import {
  canTypeOrgTokens,
  copySandboxOrgTokenForGateway,
  getSandboxOrgs,
  listSandboxOrgTokens,
  NEW_GIT_ORG_TEXT,
  NO_ORG_TOKEN_KEY_TEXT,
  orgTokenText,
  personLabel,
  replaceSandboxOrgToken,
  sandboxAdminActionErrorText,
  sandboxOrgLabel,
  sandboxOrgTokenProblem,
  type SandboxOrgState,
  type SandboxOrgToken,
} from '@/services/claw/sandboxEnvironmentRequestsService';
import { cn } from '@/utils/classNames';
import {
  sandboxEnvironmentRequestsPrefix,
  sandboxOrgsKey,
  sandboxOrgTokensKey,
} from '../library/admin/hooks/adminQueryKeys';

const TRACK = 'Environments';
/** Long enough that an address being typed is not asked about at every key. */
const TYPING_MS = 600;

export const orgTokenFieldId = (org: string): string => `env-request-org-token-${org}`;

/** A password field for one org's token: what is typed stays in this page until it is encrypted. */
function TokenInput({
  id,
  org,
  value,
  onChange,
}: {
  id: string;
  org: string;
  value: string;
  onChange: (value: string) => void;
}): ReactElement {
  return (
    <Input
      id={id}
      type='password'
      value={value}
      onChange={event => onChange(event.target.value)}
      aria-label={`Git token for ${org}`}
      placeholder={
        sandboxOrgLabel(org) === 'GitHub org' ? 'github_pat_…' : 'Project HTTP access token'
      }
      autoComplete='off'
      spellCheck={false}
      className='font-mono text-[13px]'
      data-track-category={TRACK}
      data-track-name='Git org token'
    />
  );
}

/**
 * The git orgs of the addresses typed into the form, whether the viewer's organization has a token for each, and which addresses can't be used.
 * `forEdit`: the addresses are added to an existing profile.
 */
export function useSandboxOrgs(
  userId: string,
  urls: string[],
  forEdit = false,
): {
  orgs: SandboxOrgState[];
  /** Why this address can't be used, or undefined. */
  refusalOf: (url: string) => string | undefined;
  /** What a new environment's builder does not do for this address (it leaves it off the disk), or undefined. */
  warningOf: (url: string) => string | undefined;
  isPending: boolean;
  error: unknown;
  retry: () => void;
} {
  const typed = useDebouncedValue(
    urls
      .map(url => url.trim())
      .filter(Boolean)
      .join('\n'),
    TYPING_MS,
  );
  const query = useQuery({
    queryKey: sandboxOrgsKey(typed, forEdit),
    queryFn: () => getSandboxOrgs(userId, typed.split('\n'), forEdit),
    enabled: Boolean(userId && typed),
    // the answer also has an id for one request; a request asks for its own when it is sent
    select: ({ orgs, refused, offDisk }) => ({ orgs, refused, offDisk }),
    placeholderData: previous => previous,
  });
  return {
    orgs: typed ? (query.data?.orgs ?? []) : [],
    refusalOf: url => query.data?.refused.find(refused => refused.url === url.trim())?.problem,
    warningOf: url => query.data?.offDisk.find(off => off.url === url.trim())?.warning,
    isPending: Boolean(typed) && query.isPending,
    error: query.error,
    retry: () => void query.refetch(),
  };
}

/** Part of the request form: the token of each git org that has none. */
export function OrgTokenFields({
  orgs,
  error,
  retry,
  tokens,
  onChange,
}: {
  orgs: SandboxOrgState[];
  error: unknown;
  retry: () => void;
  tokens: Readonly<Record<string, string>>;
  onChange: (org: string, value: string) => void;
}): ReactElement | null {
  if (error) {
    return (
      <div className='flex items-center gap-3 text-sm'>
        <span role='alert' className='text-destructive'>
          {clawErrorText(error, 'Could not see which git orgs have a token')}
        </span>
        <Button
          variant='outline'
          size='sm'
          onClick={retry}
          data-track-category={TRACK}
          data-track-name='Environment request: retry git orgs'
        >
          Try again
        </Button>
      </div>
    );
  }
  if (orgs.length === 0) return null;
  const missing = orgs.filter(({ state }) => state === 'missing');
  const withToken = orgs.filter(({ state }) => state === 'has-token').map(({ org }) => org);
  const unknown = orgs.some(({ state }) => state === 'unknown');
  return (
    <div className='flex flex-col gap-3 rounded-lg border border-border p-3'>
      <span className='flex items-center gap-2 text-sm font-medium'>
        <KeyRound className='size-4' aria-hidden />
        Git tokens
      </span>
      {withToken.length > 0 && (
        <p className='text-xs text-muted-foreground'>
          Your organization has a token, nothing to do:{' '}
          <span className='font-mono'>{withToken.join(', ')}</span>
        </p>
      )}
      {unknown && (
        <p className='text-xs text-muted-foreground'>
          Which git orgs have a token cannot be said until the platform&apos;s cluster values are
          filled in. It is checked again at approval.
        </p>
      )}
      {missing.length > 0 && (
        <p
          className={cn('text-xs', canTypeOrgTokens ? 'text-muted-foreground' : 'text-destructive')}
        >
          {canTypeOrgTokens
            ? orgTokenText(missing.map(({ org }) => org))
            : `Your organization has no token yet for ${missing.map(({ org }) => org).join(', ')}. ${NO_ORG_TOKEN_KEY_TEXT}`}
        </p>
      )}
      {missing.length > 0 && <p className='text-xs text-foreground'>{NEW_GIT_ORG_TEXT}</p>}
      {(canTypeOrgTokens ? missing : []).map(({ org }) => (
        <label key={org} className='flex flex-col gap-1.5 text-sm'>
          <span className='font-medium'>
            Token for {sandboxOrgLabel(org)} <span className='font-mono'>{org}</span>
            <span className='ml-0.5 text-destructive' aria-hidden>
              *
            </span>
          </span>
          <TokenInput
            id={orgTokenFieldId(org)}
            org={org}
            value={tokens[org] ?? ''}
            onChange={value => onChange(org, value)}
          />
        </label>
      ))}
    </div>
  );
}

/** "Copy for gateway": one org's token as the gateway's file. Never part of an environment's files. */
export function CopyForGatewayButton({
  userId,
  org,
}: {
  userId: string;
  org: string;
}): ReactElement {
  const copy = useMutation({
    mutationFn: () => copySandboxOrgTokenForGateway(userId, org),
    onSuccess: () =>
      toast.success(
        'Saved the token file. Add it to the git gateway under exactly its name, restart the gateway, then delete the download.',
      ),
    onError: error => toast.error(sandboxAdminActionErrorText(error, 'Could not copy the token')),
  });
  return (
    <Button
      variant='outline'
      size='sm'
      disabled={copy.isPending}
      onClick={() => copy.mutate()}
      title={`Saves the encrypted token of ${org}, which only the git gateway can open`}
      aria-label={`Copy the token of ${org} for the gateway`}
      data-track-category={TRACK}
      data-track-name='Copy git org token for gateway'
    >
      <Copy className='size-4' />
      Copy for gateway
    </Button>
  );
}

function OrgTokenRow({ token, userId }: { token: SandboxOrgToken; userId: string }): ReactElement {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const { org } = token;
  const close = (): void => {
    setOpen(false);
    setValue('');
    setProblem(null);
  };
  const replace = useMutation({
    mutationFn: () => replaceSandboxOrgToken(userId, org, value),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: sandboxEnvironmentRequestsPrefix() });
      toast.success(`The new token for ${org} was sent for review`);
      close();
    },
    onError: error => setProblem(sandboxAdminActionErrorText(error, 'Could not send the token')),
  });
  const send = (): void => {
    const found = sandboxOrgTokenProblem(org, value);
    setProblem(found);
    if (!found) replace.mutate();
  };
  return (
    <li className='flex flex-col gap-3 px-4 py-3'>
      <div className='flex flex-wrap items-center gap-x-3 gap-y-1'>
        <div className='min-w-0 flex-1'>
          <div className='flex items-center gap-2'>
            <span className='truncate font-mono text-[13px] font-medium'>{org}</span>
            <Badge variant='outline'>version {token.version}</Badge>
            {token.replacementWaiting && <Badge variant='secondary'>New token waiting</Badge>}
          </div>
          <p className='mt-0.5 text-xs text-muted-foreground'>
            Typed by {personLabel(token.requestedBy)} · approved by {personLabel(token.approvedBy)}{' '}
            {formatDistanceToNow(new Date(token.approvedAt), { addSuffix: true })}
          </p>
        </div>
        <CopyForGatewayButton userId={userId} org={org} />
        <Button
          variant='outline'
          size='sm'
          disabled={open || token.replacementWaiting || !canTypeOrgTokens}
          onClick={() => setOpen(true)}
          aria-label={`Replace the token of ${org}`}
          data-track-category={TRACK}
          data-track-name='Replace git org token'
        >
          Replace
        </Button>
      </div>
      {open && (
        <div className='flex flex-col gap-2 rounded-lg border border-border bg-muted/50 p-3'>
          <p className='text-xs text-muted-foreground'>{orgTokenText([org])}</p>
          <p className='text-xs text-foreground'>
            Another admin of your organization approves the new token. The old one stays in use
            until then: once the new one is copied to the gateway, revoke the old one at{' '}
            {sandboxOrgLabel(org) === 'GitHub org' ? 'GitHub' : 'Bitbucket'}.
          </p>
          <TokenInput id={`org-token-replace-${org}`} org={org} value={value} onChange={setValue} />
          {problem && (
            <p role='alert' className='text-xs text-destructive'>
              {problem}
            </p>
          )}
          <div className='flex gap-2'>
            <Button
              size='sm'
              disabled={replace.isPending}
              onClick={send}
              data-track-category={TRACK}
              data-track-name='Send new git org token for review'
            >
              {replace.isPending ? 'Sending…' : 'Send for review'}
            </Button>
            <Button
              variant='outline'
              size='sm'
              disabled={replace.isPending}
              onClick={close}
              data-track-category={TRACK}
              data-track-name='Cancel new git org token'
            >
              Cancel
            </Button>
          </div>
        </div>
      )}
    </li>
  );
}

/** Org admins only: which git orgs their org has a token for, who approved it, and how to replace it or copy it. */
export function SandboxOrgTokensPanel({ userId }: { userId: string }): ReactElement {
  const tokens = useQuery({
    queryKey: sandboxOrgTokensKey(),
    queryFn: () => listSandboxOrgTokens(userId),
    enabled: Boolean(userId),
  });
  return (
    <section className='mt-5 rounded-xl border border-border'>
      <header className='border-b border-border px-4 py-3'>
        <h2 className='text-sm font-semibold'>Git tokens</h2>
        <p className='mt-0.5 text-xs text-muted-foreground'>
          Your organization&apos;s own tokens, one per GitHub org or Bitbucket project. The git
          gateway uses them for your organization&apos;s sandboxes only. A token is never shown
          here, and no sandbox ever has one.
        </p>
      </header>
      {tokens.isPending && (
        <p className='px-4 py-3 text-sm text-muted-foreground'>Loading the git tokens…</p>
      )}
      {tokens.isError && (
        <div className='flex items-center gap-3 px-4 py-3 text-sm'>
          <span role='alert' className='text-destructive'>
            {clawErrorText(tokens.error, 'Could not load the git tokens')}
          </span>
          <Button
            variant='outline'
            size='sm'
            onClick={() => void tokens.refetch()}
            data-track-category={TRACK}
            data-track-name='Retry loading git tokens'
          >
            Try again
          </Button>
        </div>
      )}
      {tokens.data && (
        <>
          {!canTypeOrgTokens && (
            <p className='border-b border-border px-4 py-3 text-xs text-destructive'>
              {NO_ORG_TOKEN_KEY_TEXT}
            </p>
          )}
          {tokens.data.orgs.length > 0 && (
            <ul className='divide-y divide-border'>
              {tokens.data.orgs.map(token => (
                <OrgTokenRow key={token.org} token={token} userId={userId} />
              ))}
            </ul>
          )}
          {tokens.data.orgs.length === 0 && (
            <p className='px-4 py-3 text-sm text-muted-foreground'>
              No token yet. A request for an environment asks for one when its git org has none.
            </p>
          )}
          {tokens.data.setUpByHand.length > 0 && (
            <p className='border-t border-border px-4 py-3 text-xs text-muted-foreground'>
              Set up on the gateway by hand, and replaced there:{' '}
              <span className='font-mono'>{tokens.data.setUpByHand.join(', ')}</span>
            </p>
          )}
        </>
      )}
    </section>
  );
}
