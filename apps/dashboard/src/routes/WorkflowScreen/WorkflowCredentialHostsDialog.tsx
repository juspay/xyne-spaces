import { useEffect, useState, type KeyboardEvent, type ReactElement } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { isAxiosError } from 'axios';
import { Globe, Plus, X } from 'lucide-react';
import { Button } from '../../components/ui/Button';
import { Dialog } from '../../components/ui/Dialog';
import { apiInstance } from '../../services/clients/apiClient';

// Where a credential's secret may be sent (/workflows-v2/sharing/credentials/:id/hosts, backend
// api/workflows-v2/sharing.controller.ts). A workflow's request to any other host is refused by the
// encryption service, which holds the list sealed with the secret. Reading needs the credential to
// be visible; changing needs credential:manage, and the dialog is read-only without it. Removing
// hosts keeps the stored secret; adding one asks for the secret again (`secretFields`): a stored
// secret is never sent to a host it was not saved with.

type SecretField = { key: string; label: string };
type Hosts = { hosts: string[]; canChange: boolean; secretFields: SecretField[] };

/** The most hosts a credential may name (the server's limit). */
const MAX_HOSTS = 20;
/** A name such as api.example.com, or *.example.com; the server checks it again. */
const HOST = /^(\*\.)?(?!-)[a-z0-9-]{1,63}(?<!-)(\.(?!-)[a-z0-9-]{1,63}(?<!-))+$/;

const errorMessage = (error: unknown, fallback: string): string =>
  isAxiosError<{ error?: string }>(error) && error.response?.data?.error
    ? error.response.data.error
    : fallback;

/** What someone typed, as a host: a pasted URL is cut down to its host. */
const hostOf = (typed: string): string => {
  const text = typed.trim().toLowerCase();
  if (/^[a-z]+:\/\//.test(text)) {
    try {
      return new URL(text).hostname;
    } catch {
      return text;
    }
  }
  return text.replace(/\/.*$/, '');
};

export type CredentialHostsDialogProps = { name: string; onClose: () => void };

const WorkflowCredentialHostsDialog = ({
  name,
  onClose,
}: CredentialHostsDialogProps): ReactElement => {
  const path = `/workflows-v2/sharing/credentials/${encodeURIComponent(name)}/hosts`;
  const queryKey = ['workflow-credential-hosts', name];
  const queryClient = useQueryClient();
  const stored = useQuery({
    queryKey,
    queryFn: async (): Promise<Hosts> => (await apiInstance.get<Hosts>(path)).data,
  });
  const [hosts, setHosts] = useState<string[]>([]);
  const [typed, setTyped] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [secrets, setSecrets] = useState<Record<string, string>>({});
  useEffect(() => {
    if (stored.data) setHosts(stored.data.hosts);
  }, [stored.data]);

  const secretFields = stored.data?.secretFields ?? [];
  const added = hosts.filter(host => !(stored.data?.hosts ?? []).includes(host));
  const needsSecret = added.length > 0 && secretFields.length > 0;
  const secretsEntered = secretFields.every(({ key }) => (secrets[key] ?? '').trim() !== '');

  const save = useMutation({
    mutationFn: async (next: string[]): Promise<string[]> =>
      (
        await apiInstance.put<{ hosts: string[] }>(path, {
          hosts: next,
          ...(needsSecret ? { secrets } : {}),
        })
      ).data.hosts,
    onSuccess: saved => {
      queryClient.setQueryData<Hosts>(queryKey, previous =>
        previous ? { ...previous, hosts: saved } : previous,
      );
      onClose();
    },
    onError: failure => setError(errorMessage(failure, 'Couldn’t save the hosts')),
  });

  const canChange = stored.data?.canChange ?? false;
  const changed = JSON.stringify(hosts) !== JSON.stringify(stored.data?.hosts ?? []);

  const add = (): void => {
    const host = hostOf(typed);
    if (!host) return;
    if (!HOST.test(host)) {
      setError(`“${host}” is not a host. Use a name such as api.example.com, or *.example.com.`);
      return;
    }
    if (hosts.length >= MAX_HOSTS && !hosts.includes(host)) {
      setError(`A credential can name at most ${MAX_HOSTS} hosts.`);
      return;
    }
    setError(null);
    setHosts(current => (current.includes(host) ? current : [...current, host]));
    setTyped('');
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === 'Enter') {
      event.preventDefault();
      add();
    }
  };

  return (
    <Dialog
      open
      onOpenChange={open => {
        if (!open) onClose();
      }}
      title={`Hosts for ${name}`}
      description='Where this credential may be sent'
      testId='workflow-credential-hosts-dialog'
      className='max-w-[480px] overflow-hidden rounded-2xl'
    >
      <div className='flex w-full flex-col'>
        <header className='flex items-start justify-between gap-3 px-6 pt-5 pb-3'>
          <div className='min-w-0'>
            <h2 className='truncate text-base font-semibold text-foreground'>Hosts for “{name}”</h2>
            <p className='mt-0.5 text-xs text-muted-foreground'>
              {canChange || stored.isPending
                ? 'A workflow can send this credential only to these hosts'
                : 'Only an owner, editor or admin can change where this credential may be sent'}
            </p>
          </div>
          <button
            type='button'
            onClick={onClose}
            aria-label='Close'
            className='-mr-2 grid size-8 shrink-0 place-items-center rounded-md text-muted-foreground transition hover:bg-accent hover:text-foreground'
            data-track-category='Workflows'
            data-track-name='WORKFLOW_CREDENTIAL_HOSTS_CLOSE'
          >
            <X className='size-4' />
          </button>
        </header>

        <div className='flex flex-col gap-4 px-6 pb-5'>
          {canChange ? (
            <div className='flex gap-2'>
              <input
                value={typed}
                onChange={event => setTyped(event.target.value)}
                onKeyDown={onKeyDown}
                placeholder='api.example.com or *.example.com'
                aria-label='Add a host'
                data-track-category='Workflows'
                data-track-name='WORKFLOW_CREDENTIAL_HOSTS_INPUT'
                className='h-9 min-w-0 flex-1 rounded-lg border border-border bg-background px-3 text-sm outline-hidden focus:border-ring'
              />
              <Button
                type='button'
                variant='outline'
                onClick={add}
                disabled={!typed.trim()}
                data-track-category='Workflows'
                data-track-name='WORKFLOW_CREDENTIAL_HOSTS_ADD'
              >
                <Plus className='size-4' />
                Add
              </Button>
            </div>
          ) : null}

          {stored.isPending ? (
            <p className='text-sm text-muted-foreground'>Loading…</p>
          ) : stored.isError ? (
            <p className='text-sm text-destructive'>
              {errorMessage(stored.error, 'Couldn’t load the hosts')}
            </p>
          ) : hosts.length === 0 ? (
            <p className='rounded-lg border border-dashed border-border px-3 py-4 text-center text-sm text-muted-foreground'>
              No hosts: workflows can’t send this credential anywhere.
            </p>
          ) : (
            <ul className='flex flex-col divide-y divide-border rounded-lg border border-border'>
              {hosts.map(host => (
                <li key={host} className='flex items-center gap-2 px-3 py-2 text-sm'>
                  <Globe className='size-4 shrink-0 text-muted-foreground' strokeWidth={1.75} />
                  <span className='min-w-0 flex-1 truncate font-mono text-[13px]'>{host}</span>
                  {canChange ? (
                    <button
                      type='button'
                      onClick={() => setHosts(current => current.filter(h => h !== host))}
                      aria-label={`Remove ${host}`}
                      className='grid size-7 place-items-center rounded-md text-muted-foreground transition hover:bg-accent hover:text-foreground'
                      data-track-category='Workflows'
                      data-track-name='WORKFLOW_CREDENTIAL_HOSTS_REMOVE'
                    >
                      <X className='size-3.5' />
                    </button>
                  ) : null}
                </li>
              ))}
            </ul>
          )}

          {canChange && needsSecret ? (
            <div className='flex flex-col gap-2 rounded-lg border border-border p-3'>
              <p className='text-xs text-muted-foreground'>
                Adding a host needs the secret again. The saved secret is only ever sent to the
                hosts it was saved with.
              </p>
              {secretFields.map(field => (
                <label key={field.key} className='flex flex-col gap-1 text-sm'>
                  <span className='font-medium text-foreground'>{field.label}</span>
                  <input
                    type='password'
                    autoComplete='new-password'
                    value={secrets[field.key] ?? ''}
                    maxLength={10_000}
                    onChange={event => {
                      const value = event.target.value;
                      setSecrets(current => ({ ...current, [field.key]: value }));
                      setError(null);
                    }}
                    data-track-category='Workflows'
                    data-track-name='WORKFLOW_CREDENTIAL_HOSTS_SECRET'
                    className='h-9 min-w-0 rounded-lg border border-border bg-background px-3 text-sm outline-hidden focus:border-ring'
                  />
                </label>
              ))}
            </div>
          ) : null}

          {error ? <p className='text-sm text-destructive'>{error}</p> : null}

          {canChange ? (
            <div className='flex justify-end gap-2'>
              <Button
                type='button'
                variant='outline'
                onClick={onClose}
                data-track-category='Workflows'
                data-track-name='WORKFLOW_CREDENTIAL_HOSTS_CANCEL'
              >
                Cancel
              </Button>
              <Button
                type='button'
                onClick={() => save.mutate(hosts)}
                disabled={!changed || save.isPending || (needsSecret && !secretsEntered)}
                data-track-category='Workflows'
                data-track-name='WORKFLOW_CREDENTIAL_HOSTS_SAVE'
              >
                {save.isPending ? 'Saving…' : 'Save'}
              </Button>
            </div>
          ) : null}
        </div>
      </div>
    </Dialog>
  );
};

export default WorkflowCredentialHostsDialog;
