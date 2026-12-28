import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactElement } from 'react';
import * as Select from '@radix-ui/react-select';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { UserType, type User } from '@xyne/shared';
import type { ShareSlotProps } from '@xyne/workflow-ui';
import { isAxiosError } from 'axios';
import { Check, ChevronDown, Globe, Lock, Search, UserPlus, X } from 'lucide-react';
import Avatar from '../../components/ui/Avatar/Avatar';
import { Button } from '../../components/ui/Button';
import { Dialog } from '../../components/ui/Dialog';
import { useCurrentWorkspace } from '../../hooks/useCurrentWorkspace';
import { useActiveUserSearch, useSelf } from '../../hooks/useUsers';
import { apiInstance } from '../../services/clients/apiClient';

// The `shareResource` slot of @xyne/workflow-ui: who holds a role on a workflow or folder, and
// whether everyone in the workspace may view it. workflow-ui decides when to open it (only with the
// share action) and refreshes its lists when it closes; this owns the people, the roles and the
// calls (/workflows-v2/sharing, backend api/workflows-v2/sharing.controller.ts).
//
// Credentials have no share slot in workflow-ui: WorkflowCredentialShareColumn opens this from the
// credential list for anyone who can see the credential, so the dialog reads `canShare` and is
// read-only without it.
//
// Layout follows xyne-search's XyneShareDialog and Google Drive's share dialog: one search row
// (pick a person to add them straight away, with the role chosen beside it), "People with access",
// then "General access".

type Role = 'owner' | 'editor' | 'viewer';
type ShareRole = Exclude<Role, 'owner'>;

type Grant = {
  userId: string;
  role: Role;
  email: string;
  name: string;
  picture: string | null;
};

type Sharing = { grants: Grant[]; isPublic: boolean; canShare: boolean };

type SharedResourceType = ShareSlotProps['resourceType'] | 'credential';

export type ShareDialogProps = Omit<ShareSlotProps, 'resourceType'> & {
  resourceType: SharedResourceType;
};

/** What differs by resource: its route segment and the words the dialog uses for it. */
type ResourceCopy = {
  wire: 'workflows' | 'folders' | 'credentials';
  noun: string;
  untitled: string;
  roleHint: Record<ShareRole, string>;
  /** What "everyone in the workspace" may do with it. */
  publicHint: string;
};

const RESOURCE_COPY: Record<SharedResourceType, ResourceCopy> = {
  workflow: {
    wire: 'workflows',
    noun: 'workflow',
    untitled: 'Untitled workflow',
    roleHint: { viewer: 'Can see it and its runs', editor: 'Can edit, run and share' },
    publicHint: 'Anyone in the workspace can view this workflow and its runs',
  },
  folder: {
    wire: 'folders',
    noun: 'folder',
    untitled: 'Folder',
    roleHint: { viewer: 'Can see it and its runs', editor: 'Can edit, run and share' },
    publicHint: 'Anyone in the workspace can view this folder',
  },
  credential: {
    wire: 'credentials',
    noun: 'credential',
    untitled: 'Credential',
    roleHint: { viewer: 'Can use it in workflows', editor: 'Can use, edit and share' },
    publicHint: 'Anyone in the workspace can use this credential in workflows',
  },
};

type Change =
  | { kind: 'grant'; email: string; role: ShareRole }
  | { kind: 'revoke'; userId: string }
  | { kind: 'public'; isPublic: boolean };

const ROLE_LABEL: Record<Role, string> = { owner: 'Owner', editor: 'Editor', viewer: 'Viewer' };
const SHARE_ROLES: ShareRole[] = ['viewer', 'editor'];
const REMOVE = '__remove__';
const RESTRICTED = 'restricted';
const WORKSPACE = 'workspace';
const SUGGESTION_LIMIT = 8;

const FAILURE: Record<Change['kind'], string> = {
  grant: 'Couldn’t share with that person',
  revoke: 'Couldn’t remove their access',
  public: 'Couldn’t change general access',
};

const MENU_CONTENT_CLASS_NAME =
  'z-70 overflow-hidden rounded-xl border border-border bg-popover p-1 shadow-lg';
const MENU_ITEM_CLASS_NAME =
  'relative flex cursor-pointer select-none items-start gap-2.5 rounded-lg py-2 pl-8 pr-3 text-sm outline-hidden data-highlighted:bg-accent';

const errorMessage = (error: unknown, fallback: string): string =>
  isAxiosError<{ error?: string }>(error) && error.response?.data?.error
    ? error.response.data.error
    : fallback;

// What the list looks like once a change is stored; a new person only shows after the re-read,
// since the server resolves their name and picture.
const applyChange = (sharing: Sharing, change: Change): Sharing => {
  switch (change.kind) {
    case 'public':
      return { ...sharing, isPublic: change.isPublic };
    case 'revoke':
      return { ...sharing, grants: sharing.grants.filter(grant => grant.userId !== change.userId) };
    case 'grant':
      return {
        ...sharing,
        grants: sharing.grants.map(grant =>
          grant.email === change.email && grant.role !== 'owner'
            ? { ...grant, role: change.role }
            : grant,
        ),
      };
  }
};

const ROLE_ORDER: Record<Role, number> = { owner: 0, editor: 1, viewer: 2 };

// ─── Role menu: Viewer / Editor, plus "Remove access" for someone already in the list ────────────
type RoleMenuProps = {
  value: ShareRole;
  hints: Record<ShareRole, string>;
  onChange: (value: ShareRole | typeof REMOVE) => void;
  allowRemove?: boolean;
  disabled?: boolean;
  ariaLabel: string;
  trackName: string;
  className?: string;
};

const RoleMenu = ({
  value,
  hints,
  onChange,
  allowRemove = false,
  disabled = false,
  ariaLabel,
  trackName,
  className = '',
}: RoleMenuProps): ReactElement => (
  <Select.Root
    value={value}
    onValueChange={next => onChange(next as ShareRole | typeof REMOVE)}
    disabled={disabled}
  >
    <Select.Trigger
      className={`inline-flex h-8 shrink-0 items-center gap-1 rounded-md px-2.5 text-sm text-foreground outline-hidden transition hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50 data-[state=open]:bg-accent ${className}`}
      aria-label={ariaLabel}
      data-track-category='Workflows'
      data-track-name={trackName}
    >
      <Select.Value>{ROLE_LABEL[value]}</Select.Value>
      <Select.Icon>
        <ChevronDown className='size-3.5 opacity-60' />
      </Select.Icon>
    </Select.Trigger>
    <Select.Portal>
      <Select.Content
        position='popper'
        sideOffset={4}
        align='end'
        className={`${MENU_CONTENT_CLASS_NAME} min-w-[220px]`}
      >
        <Select.Viewport>
          {SHARE_ROLES.map(role => (
            <Select.Item key={role} value={role} className={MENU_ITEM_CLASS_NAME}>
              <Select.ItemIndicator className='absolute left-2.5 top-2.5'>
                <Check className='size-3.5' />
              </Select.ItemIndicator>
              <span className='flex flex-col'>
                <Select.ItemText>{ROLE_LABEL[role]}</Select.ItemText>
                <span className='text-xs text-muted-foreground'>{hints[role]}</span>
              </span>
            </Select.Item>
          ))}
          {allowRemove ? (
            <>
              <div className='my-1 h-px bg-border' role='separator' aria-hidden='true' />
              <Select.Item
                value={REMOVE}
                className='relative flex cursor-pointer select-none items-center rounded-lg py-2 pl-8 pr-3 text-sm text-destructive outline-hidden data-highlighted:bg-destructive/10'
              >
                <Select.ItemText>Remove access</Select.ItemText>
              </Select.Item>
            </>
          ) : null}
        </Select.Viewport>
      </Select.Content>
    </Select.Portal>
  </Select.Root>
);

// ─── One person: avatar, name, email ─────────────────────────────────────────────────────────────
const Person = ({
  userId,
  name,
  email,
  suffix,
}: {
  userId: string;
  name: string;
  email: string;
  suffix?: string;
}): ReactElement => (
  <div className='flex min-w-0 flex-1 items-center gap-3'>
    <Avatar userId={userId} size='md' rounded showActiveStatus={false} />
    <div className='min-w-0 flex-1'>
      <p className='truncate text-sm font-medium text-foreground'>
        {name}
        {suffix ? <span className='font-normal text-muted-foreground'> {suffix}</span> : null}
      </p>
      <p className='truncate text-xs text-muted-foreground'>{email}</p>
    </div>
  </div>
);

// ─── The dialog ──────────────────────────────────────────────────────────────────────────────────
const WorkflowShareDialog = ({
  resourceType,
  resourceId,
  resourceName,
  onClose,
}: ShareDialogProps): ReactElement => {
  const copy = RESOURCE_COPY[resourceType];
  const path = `/workflows-v2/sharing/${copy.wire}/${encodeURIComponent(resourceId)}`;
  const noun = copy.noun;
  const queryKey = ['workflow-sharing', resourceType, resourceId];

  const queryClient = useQueryClient();
  const self = useSelf();
  const workspace = useCurrentWorkspace();
  const workspaceLabel = workspace?.name
    ? `Everyone in ${workspace.name}`
    : 'Everyone in the workspace';

  const [query, setQuery] = useState('');
  const [suggestionsOpen, setSuggestionsOpen] = useState(false);
  const [highlighted, setHighlighted] = useState(0);
  const [newRole, setNewRole] = useState<ShareRole>('viewer');
  const [error, setError] = useState<string | null>(null);
  const searchRef = useRef<HTMLDivElement | null>(null);

  const sharing = useQuery({
    queryKey,
    queryFn: async (): Promise<Sharing> => (await apiInstance.get<Sharing>(path)).data,
  });

  const mutation = useMutation({
    mutationFn: async (change: Change): Promise<void> => {
      if (change.kind === 'grant') {
        await apiInstance.post(`${path}/grants`, { email: change.email, role: change.role });
      } else if (change.kind === 'revoke') {
        await apiInstance.delete(`${path}/grants/${encodeURIComponent(change.userId)}`);
      } else {
        await apiInstance.put(`${path}/public`, { isPublic: change.isPublic });
      }
    },
    onMutate: async (change): Promise<{ previous: Sharing | undefined }> => {
      setError(null);
      await queryClient.cancelQueries({ queryKey });
      const previous = queryClient.getQueryData<Sharing>(queryKey);
      if (previous) {
        queryClient.setQueryData<Sharing>(queryKey, applyChange(previous, change));
      }
      return { previous };
    },
    onError: (failure, change, context) => {
      if (context?.previous) {
        queryClient.setQueryData(queryKey, context.previous);
      }
      setError(errorMessage(failure, FAILURE[change.kind]));
    },
    // What is shown is what is stored: re-read after every change, whether it worked or not.
    onSettled: () => queryClient.invalidateQueries({ queryKey }),
  });

  const busy = mutation.isPending;
  // Until the server says so, nothing can be changed: the read-only view is the safe default.
  const canShare = sharing.data?.canShare ?? false;
  const grants = useMemo(
    () =>
      [...(sharing.data?.grants ?? [])].sort(
        (a, b) =>
          ROLE_ORDER[a.role] - ROLE_ORDER[b.role] ||
          Number(b.userId === self?.id) - Number(a.userId === self?.id) ||
          a.name.localeCompare(b.name),
      ),
    [sharing.data, self?.id],
  );
  const isPublic = sharing.data?.isPublic ?? false;
  const title = resourceName ?? copy.untitled;

  // People only: app and agent bots cannot be given a role (the backend refuses them too).
  const matches = useActiveUserSearch(query.trim(), SUGGESTION_LIMIT + grants.length);
  const granted = useMemo(() => new Set(grants.map(grant => grant.userId)), [grants]);
  const suggestions = useMemo(
    () =>
      query.trim().length === 0
        ? []
        : matches
            .filter((user: User) => user.userType === UserType.USER && !!user.email)
            .slice(0, SUGGESTION_LIMIT),
    [matches, query],
  );
  const showSuggestions = suggestionsOpen && query.trim().length > 0;

  // Closing the suggestion list on a click anywhere else.
  useEffect(() => {
    const onPointerDown = (event: MouseEvent): void => {
      if (searchRef.current && !searchRef.current.contains(event.target as Node)) {
        setSuggestionsOpen(false);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    return (): void => document.removeEventListener('mousedown', onPointerDown);
  }, []);

  const add = (user: User): void => {
    if (!canShare || busy || granted.has(user.id) || !user.email) {
      return;
    }
    mutation.mutate({ kind: 'grant', email: user.email, role: newRole });
    setQuery('');
    setSuggestionsOpen(false);
  };

  const onSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (!showSuggestions || suggestions.length === 0) {
      return;
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setHighlighted(index => (index + 1) % suggestions.length);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setHighlighted(index => (index - 1 + suggestions.length) % suggestions.length);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      const user = suggestions[highlighted];
      if (user) {
        add(user);
      }
    } else if (event.key === 'Escape') {
      // Close the list, not the dialog.
      event.stopPropagation();
      setSuggestionsOpen(false);
    }
  };

  return (
    <Dialog
      open
      onOpenChange={open => {
        if (!open) {
          onClose();
        }
      }}
      title={`Share ${title}`}
      description={`Manage who can access this ${noun}`}
      testId='workflow-share-dialog'
      className='max-w-[520px] overflow-hidden rounded-2xl'
    >
      <div className='flex max-h-[min(85vh,640px)] w-full flex-col'>
        {/* Header */}
        <header className='flex items-start justify-between gap-3 px-6 pt-5 pb-3'>
          <div className='min-w-0'>
            <h2 className='truncate text-base font-semibold text-foreground'>Share “{title}”</h2>
            <p className='mt-0.5 text-xs text-muted-foreground'>
              {canShare || sharing.isPending
                ? `Manage who can see and change this ${noun}`
                : `Only an owner, editor or admin can change who has access to this ${noun}`}
            </p>
          </div>
          <button
            type='button'
            onClick={onClose}
            aria-label='Close'
            className='-mr-2 grid size-8 shrink-0 place-items-center rounded-md text-muted-foreground transition hover:bg-accent hover:text-foreground'
            data-track-category='Workflows'
            data-track-name='WORKFLOW_SHARE_CLOSE'
          >
            <X className='size-4' />
          </button>
        </header>

        <div className='flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-6 pb-5'>
          {/* Add people: pick someone to add them with the role beside the box */}
          {canShare ? (
            <div ref={searchRef} className='relative'>
              <div className='flex h-11 items-center rounded-lg border border-input bg-background transition focus-within:border-ring focus-within:ring-2 focus-within:ring-ring/30'>
                <Search className='ml-3 size-4 shrink-0 text-muted-foreground' aria-hidden='true' />
                <input
                  type='text'
                  data-track-category='Workflows'
                  data-track-name='WORKFLOW_SHARE_SEARCH'
                  value={query}
                  onChange={event => {
                    setQuery(event.target.value);
                    setHighlighted(0);
                    setSuggestionsOpen(true);
                  }}
                  onFocus={() => setSuggestionsOpen(true)}
                  onKeyDown={onSearchKeyDown}
                  placeholder='Add people by name or email'
                  aria-label='Add people by name or email'
                  aria-expanded={showSuggestions}
                  aria-controls='workflow-share-suggestions'
                  role='combobox'
                  autoFocus
                  className='h-full min-w-0 flex-1 bg-transparent px-2.5 text-sm text-foreground outline-hidden placeholder:text-muted-foreground/80'
                />
                <div className='mr-1.5 h-5 w-px bg-border' aria-hidden='true' />
                <RoleMenu
                  value={newRole}
                  hints={copy.roleHint}
                  onChange={next => {
                    if (next !== REMOVE) {
                      setNewRole(next);
                    }
                  }}
                  disabled={busy}
                  ariaLabel='Role for people you add'
                  trackName='WORKFLOW_SHARE_PICK_ROLE'
                  className='mr-1.5'
                />
              </div>

              {showSuggestions ? (
                <ul
                  id='workflow-share-suggestions'
                  role='listbox'
                  className='absolute inset-x-0 top-full z-10 mt-1 max-h-64 overflow-y-auto rounded-xl border border-border bg-popover py-1 shadow-lg'
                >
                  {suggestions.length === 0 ? (
                    <li className='px-3 py-2 text-sm text-muted-foreground'>
                      No one in this workspace matches “{query.trim()}”
                    </li>
                  ) : (
                    suggestions.map((user, index) => {
                      const already = granted.has(user.id);
                      return (
                        <li key={user.id} role='option' aria-selected={index === highlighted}>
                          <button
                            type='button'
                            disabled={already || busy}
                            onMouseEnter={() => setHighlighted(index)}
                            onClick={() => add(user)}
                            className={`flex w-full items-center gap-3 px-3 py-2 text-left transition ${
                              index === highlighted && !already ? 'bg-accent' : ''
                            } ${already ? 'cursor-default opacity-60' : ''}`}
                            data-track-category='Workflows'
                            data-track-name='WORKFLOW_SHARE_ADD'
                          >
                            <Person
                              userId={user.id}
                              name={user.name || user.email || ''}
                              email={
                                already ? `${user.email ?? ''} · has access` : (user.email ?? '')
                              }
                            />
                            {already ? (
                              <Check
                                className='size-4 shrink-0 text-muted-foreground'
                                aria-hidden='true'
                              />
                            ) : (
                              <UserPlus
                                className='size-4 shrink-0 text-muted-foreground'
                                aria-hidden='true'
                              />
                            )}
                          </button>
                        </li>
                      );
                    })
                  )}
                </ul>
              ) : null}
            </div>
          ) : null}

          {error ? (
            <div
              role='alert'
              className='flex items-start justify-between gap-2 rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive'
            >
              <span>{error}</span>
              <button
                type='button'
                onClick={() => setError(null)}
                aria-label='Dismiss'
                className='shrink-0 opacity-70 hover:opacity-100'
                data-track-category='Workflows'
                data-track-name='WORKFLOW_SHARE_DISMISS_ERROR'
              >
                <X className='size-3.5' />
              </button>
            </div>
          ) : null}

          {/* People with access */}
          <section>
            <h3 className='mb-1 flex items-baseline gap-1.5 text-sm font-medium text-foreground'>
              People with access
              {grants.length > 0 ? (
                <span className='text-xs font-normal text-muted-foreground'>{grants.length}</span>
              ) : null}
            </h3>
            <div className='-mx-2 max-h-60 overflow-y-auto'>
              {sharing.isPending ? (
                <div className='flex flex-col gap-1 px-2 py-1'>
                  {[0, 1].map(row => (
                    <div key={row} className='flex items-center gap-3 py-1.5'>
                      <div className='size-8 animate-pulse rounded-full bg-muted' />
                      <div className='flex flex-1 flex-col gap-1.5'>
                        <div className='h-3 w-32 animate-pulse rounded bg-muted' />
                        <div className='h-2.5 w-44 animate-pulse rounded bg-muted' />
                      </div>
                    </div>
                  ))}
                </div>
              ) : sharing.isError ? (
                <p className='px-2 py-2 text-sm text-destructive'>
                  {errorMessage(sharing.error, 'Couldn’t load who has access')}
                </p>
              ) : (
                grants.map(grant => (
                  <div
                    key={grant.userId}
                    className='flex items-center gap-3 rounded-lg px-2 py-1.5 transition hover:bg-accent/50'
                  >
                    <Person
                      userId={grant.userId}
                      name={grant.name}
                      email={grant.email}
                      {...(grant.userId === self?.id ? { suffix: '(you)' } : {})}
                    />
                    {grant.role === 'owner' || !canShare ? (
                      <span className='px-2.5 text-sm text-muted-foreground'>
                        {ROLE_LABEL[grant.role]}
                      </span>
                    ) : (
                      <RoleMenu
                        value={grant.role}
                        hints={copy.roleHint}
                        allowRemove
                        disabled={busy}
                        ariaLabel={`Access for ${grant.name}`}
                        trackName='WORKFLOW_SHARE_CHANGE_ROLE'
                        onChange={next =>
                          mutation.mutate(
                            next === REMOVE
                              ? { kind: 'revoke', userId: grant.userId }
                              : { kind: 'grant', email: grant.email, role: next },
                          )
                        }
                      />
                    )}
                  </div>
                ))
              )}
            </div>
          </section>

          {/* General access */}
          <section>
            <h3 className='mb-1 text-sm font-medium text-foreground'>General access</h3>
            <div className='-mx-2 flex items-center gap-3 rounded-lg px-2 py-1.5'>
              <span
                className={`grid size-8 shrink-0 place-items-center rounded-full border ${
                  isPublic
                    ? 'border-border bg-accent text-foreground'
                    : 'border-border bg-muted text-muted-foreground'
                }`}
              >
                {isPublic ? <Globe className='size-3.5' /> : <Lock className='size-3.5' />}
              </span>
              <div className='min-w-0 flex-1'>
                <Select.Root
                  value={isPublic ? WORKSPACE : RESTRICTED}
                  onValueChange={next =>
                    mutation.mutate({ kind: 'public', isPublic: next === WORKSPACE })
                  }
                  disabled={busy || !canShare}
                >
                  <Select.Trigger
                    className='-ml-2 inline-flex max-w-full items-center gap-1 rounded-md px-2 py-0.5 text-sm font-medium text-foreground outline-hidden transition hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 data-[state=open]:bg-accent'
                    aria-label='General access'
                    data-track-category='Workflows'
                    data-track-name='WORKFLOW_SHARE_GENERAL_ACCESS'
                  >
                    <span className='truncate'>
                      <Select.Value>{isPublic ? workspaceLabel : 'Restricted'}</Select.Value>
                    </span>
                    <Select.Icon>
                      <ChevronDown className='size-3.5 shrink-0 opacity-60' />
                    </Select.Icon>
                  </Select.Trigger>
                  <Select.Portal>
                    <Select.Content
                      position='popper'
                      sideOffset={4}
                      align='start'
                      className={`${MENU_CONTENT_CLASS_NAME} min-w-[300px]`}
                    >
                      <Select.Viewport>
                        <Select.Item value={RESTRICTED} className={MENU_ITEM_CLASS_NAME}>
                          <Select.ItemIndicator className='absolute left-2.5 top-2.5'>
                            <Check className='size-3.5' />
                          </Select.ItemIndicator>
                          <span className='flex flex-col'>
                            <Select.ItemText>Restricted</Select.ItemText>
                            <span className='text-xs text-muted-foreground'>
                              Only people with access can open it
                            </span>
                          </span>
                        </Select.Item>
                        <Select.Item value={WORKSPACE} className={MENU_ITEM_CLASS_NAME}>
                          <Select.ItemIndicator className='absolute left-2.5 top-2.5'>
                            <Check className='size-3.5' />
                          </Select.ItemIndicator>
                          <span className='flex flex-col'>
                            <Select.ItemText>{workspaceLabel}</Select.ItemText>
                            <span className='text-xs text-muted-foreground'>{copy.publicHint}</span>
                          </span>
                        </Select.Item>
                      </Select.Viewport>
                    </Select.Content>
                  </Select.Portal>
                </Select.Root>
                <p className='mt-0.5 text-xs text-muted-foreground'>
                  {isPublic ? copy.publicHint : `Only people with access can open this ${noun}`}
                </p>
              </div>
              {isPublic ? (
                <span className='px-2.5 text-sm text-muted-foreground'>Viewer</span>
              ) : null}
            </div>
          </section>
        </div>

        {/* Footer */}
        <footer className='flex items-center justify-between gap-3 border-t border-border px-6 py-3'>
          <span className='text-xs text-muted-foreground' aria-live='polite'>
            {busy ? 'Saving…' : ''}
          </span>
          <Button
            size='default'
            onClick={onClose}
            className='px-5'
            data-track-category='Workflows'
            data-track-name='WORKFLOW_SHARE_DONE'
          >
            Done
          </Button>
        </footer>
      </div>
    </Dialog>
  );
};

export default WorkflowShareDialog;
