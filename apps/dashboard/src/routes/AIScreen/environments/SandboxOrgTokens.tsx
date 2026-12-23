import { useState, type ReactElement } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { formatDistanceToNow } from 'date-fns';
import { Copy, KeyRound } from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import Input from '@/components/ui/Input';
import { useDebouncedValue } from '@/hooks/useDebouncedValue';
import {
  canTypeOrgTokens,
  checkSandboxOrgs,
  copySandboxOrgTokenForGateway,
  isPasskeyCancelled,
  listSandboxOrgTokens,
  namesGitOrg,
  NEW_GIT_ORG_TEXT,
  NO_ORG_TOKEN_KEY_TEXT,
  orgTokenText,
  personLabel,
  replaceSandboxOrgToken,
  sandboxAdminActionErrorText,
  sandboxOrgLabel,
  sandboxOrgTokenProblem,
  typedAddressRefusals,
  typedRepoUrls,
  type CheckedSandboxOrgs,
  type SandboxOrgState,
  type SandboxOrgToken,
  type SandboxOrgTokenList,
} from '@/services/claw/sandboxEnvironmentRequestsService';
import { cn } from '@/utils/classNames';
import {
  sandboxAddressRefusalsKey,
  sandboxEnvironmentRequestsPrefix,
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

/** The form's check of its repositories (useSandboxOrgs). */
export interface SandboxOrgsCheck {
  /** The git orgs of the addresses as checked; none until they are. */
  orgs: SandboxOrgState[];
  /** Why this address can't be used, or undefined. */
  refusalOf: (url: string) => string | undefined;
  /** What a new environment's builder does not do for this address (it leaves it off the disk), or undefined. */
  warningOf: (url: string) => string | undefined;
  /** What a new environment's builder does not do for the whole list (it puts no repository on the disk), or undefined. */
  diskWarning: string | undefined;
  /** The last check, when it was of exactly the addresses typed now; null else. What a request is sent with. */
  checked: CheckedSandboxOrgs | null;
  /** An address names a git org, and the addresses typed now were not checked: Send needs a check first. */
  needsCheck: boolean;
  /** "Check repositories", from its click: asks for the passkey for the org's list of git tokens. */
  check: () => void;
  isPending: boolean;
  error: unknown;
}

/** Element id of the form's "Check repositories" button, to focus when a check is needed. */
export const CHECK_REPOSITORIES_ID = 'env-request-check-repositories';

/**
 * The git orgs of the addresses typed into the form, whether the viewer's organization has a token for each, and which
 * addresses can't be used: asked when the person presses "Check repositories", with their passkey for the org's list
 * of git tokens, never while they type. An address that names no git org needs no list: why it can't be used is asked
 * as it is typed, with no passkey. `forEdit`: the addresses are added to an existing profile.
 */
export function useSandboxOrgs(userId: string, urls: string[], forEdit = false): SandboxOrgsCheck {
  const repos = typedRepoUrls(urls);
  const typed = repos.join('\n');
  const [last, setLast] = useState<CheckedSandboxOrgs | null>(null);
  const run = useMutation({
    mutationFn: (addresses: string[]) => checkSandboxOrgs(userId, addresses, forEdit),
    onSuccess: setLast,
  });
  const noOrg = useDebouncedValue(repos.filter(url => !namesGitOrg([url])).join('\n'), TYPING_MS);
  const typedRefusals = useQuery({
    queryKey: sandboxAddressRefusalsKey(noOrg, forEdit),
    queryFn: () => typedAddressRefusals(userId, noOrg.split('\n'), forEdit),
    enabled: Boolean(userId && noOrg),
    placeholderData: previous => previous,
  });
  const refusedAsTyped = noOrg ? (typedRefusals.data ?? []) : [];
  const checked = last && last.repos.join('\n') === typed ? last : null;
  // an error is of the addresses it was for
  const failed = run.isError && (run.variables ?? []).join('\n') === typed;
  return {
    orgs: checked?.orgs ?? [],
    refusalOf: url =>
      (checked?.refused ?? refusedAsTyped).find(refused => refused.url === url.trim())?.problem,
    warningOf: url => checked?.offDisk.find(off => off.url === url.trim())?.warning,
    diskWarning: checked?.emptyDisk ?? undefined,
    checked,
    needsCheck: !checked && namesGitOrg(repos),
    check: () => run.mutate(repos),
    isPending: run.isPending,
    error: failed ? run.error : null,
  };
}

/** Part of the request form: "Check repositories", then the token of each git org that has none. */
export function OrgTokenFields({
  gitOrgs,
  tokens,
  onChange,
}: {
  gitOrgs: SandboxOrgsCheck;
  tokens: Readonly<Record<string, string>>;
  onChange: (org: string, value: string) => void;
}): ReactElement | null {
  const { orgs, error, needsCheck, checked, isPending } = gitOrgs;
  if (!needsCheck && !checked && !error && !isPending) return null;
  const checkButton = (
    <Button
      id={CHECK_REPOSITORIES_ID}
      variant='outline'
      size='sm'
      disabled={isPending}
      onClick={gitOrgs.check}
      data-track-category={TRACK}
      data-track-name='Environment request: check repositories'
    >
      {isPending ? 'Checking…' : checked ? 'Check again' : 'Check repositories'}
    </Button>
  );
  const checkError = Boolean(error) && (
    <p role='alert' className='text-xs text-destructive'>
      {isPasskeyCancelled(error)
        ? 'Passkey prompt cancelled, so the repositories were not checked. Nothing was changed.'
        : sandboxAdminActionErrorText(error, 'Could not see which git orgs have a token')}
    </p>
  );
  if (!checked) {
    return (
      <div className='flex flex-col gap-2 rounded-lg border border-border p-3 text-sm'>
        <span className='flex items-center gap-2 font-medium'>
          <KeyRound className='size-4' aria-hidden />
          Git tokens
        </span>
        <p className='text-xs text-muted-foreground'>
          Check which git orgs of these repositories need a token. It asks for your passkey, as
          seeing which git orgs your organization has a token for does.
        </p>
        {checkError}
        <div>{checkButton}</div>
      </div>
    );
  }
  // a check again of the same addresses that failed: the last check still holds, and so do the tokens typed for it
  if (orgs.length === 0 && !error) return null;
  const missing = orgs.filter(({ state }) => state === 'missing');
  const withToken = orgs.filter(({ state }) => state === 'has-token').map(({ org }) => org);
  const unknown = orgs.some(({ state }) => state === 'unknown');
  return (
    <div className='flex flex-col gap-3 rounded-lg border border-border p-3'>
      <span className='flex items-center gap-2 text-sm font-medium'>
        <KeyRound className='size-4' aria-hidden />
        Git tokens
      </span>
      {checkError}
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
      <div>{checkButton}</div>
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

function OrgTokenRow({
  token,
  userId,
  onReplaced,
}: {
  token: SandboxOrgToken;
  userId: string;
  /** A new token for it was sent for review. */
  onReplaced: (org: string) => void;
}): ReactElement {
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
      onReplaced(org);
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
            {sandboxOrgLabel(org) === 'GitHub org' ? 'GitHub' : 'Bitbucket'}. Sending it asks for
            your passkey, to see that your organization has a token for {org}.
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

/**
 * Org admins only: which git orgs their org has a token for, who approved it, and how to replace it or copy it. The list
 * is read when the admin asks for it, with their passkey, each time: never on its own.
 */
export function SandboxOrgTokensPanel({ userId }: { userId: string }): ReactElement {
  const [list, setList] = useState<SandboxOrgTokenList | null>(null);
  const load = useMutation({
    mutationFn: () => listSandboxOrgTokens(userId),
    onSuccess: setList,
  });
  const replaced = (org: string): void =>
    setList(
      current =>
        current && {
          ...current,
          orgs: current.orgs.map(token =>
            token.org === org ? { ...token, replacementWaiting: true } : token,
          ),
        },
    );
  const loadButton = (
    <Button
      variant='outline'
      size='sm'
      disabled={load.isPending || !userId}
      onClick={() => load.mutate()}
      data-track-category={TRACK}
      data-track-name={list ? 'Reload git tokens' : 'Show git tokens'}
    >
      {load.isPending ? 'Loading…' : list ? 'Load again' : 'Show git tokens'}
    </Button>
  );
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
      {!list && (
        <div className='flex flex-col gap-2 px-4 py-3 text-sm'>
          <p className='text-xs text-muted-foreground'>
            Confirm with your passkey to see which git orgs your organization has a token for.
          </p>
          <div>{loadButton}</div>
        </div>
      )}
      {load.isError && (
        <p role='alert' className='px-4 pb-3 text-xs text-destructive'>
          {isPasskeyCancelled(load.error)
            ? 'Passkey prompt cancelled, so the git tokens were not loaded. Nothing was changed.'
            : sandboxAdminActionErrorText(load.error, 'Could not load the git tokens')}
        </p>
      )}
      {list && (
        <>
          {!canTypeOrgTokens && (
            <p className='border-b border-border px-4 py-3 text-xs text-destructive'>
              {NO_ORG_TOKEN_KEY_TEXT}
            </p>
          )}
          {list.orgs.length > 0 && (
            <ul className='divide-y divide-border'>
              {list.orgs.map(token => (
                <OrgTokenRow key={token.org} token={token} userId={userId} onReplaced={replaced} />
              ))}
            </ul>
          )}
          {list.orgs.length === 0 && (
            <p className='px-4 py-3 text-sm text-muted-foreground'>
              No token yet. A request for an environment asks for one when its git org has none.
            </p>
          )}
          {list.setUpByHand.length > 0 && (
            <p className='border-t border-border px-4 py-3 text-xs text-muted-foreground'>
              Set up on the gateway by hand, and replaced there:{' '}
              <span className='font-mono'>{list.setUpByHand.join(', ')}</span>
            </p>
          )}
          <div className='border-t border-border px-4 py-3'>{loadButton}</div>
        </>
      )}
    </section>
  );
}
