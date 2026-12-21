import { useMemo, useRef, useState, type ReactElement } from 'react';
import { useQueries, useQueryClient } from '@tanstack/react-query';
import { toast } from '@/utils/toast';
import { Loader2 } from 'lucide-react';
import {
  CheckTickSingle,
  MultipleCrossCancelDefault,
  PlusDefault,
  SearchDefault,
  ThreeDotsMenuHorizontal,
} from '@xyne/icons';
import { Skeleton } from '@xyne/ui/components/skeleton';
import { useAuth } from '@/hooks/useAuth';
import { matchesUserQuery } from '@/utils/userDisplayName';
import { clawAgentDetailKey, useClawAgentShares } from '@/hooks/useClawAgentDetail';
import { useClawCloneRequests } from '@/hooks/useClawCloneRequests';
import {
  addClawAgentShare,
  getClawUser,
  removeClawAgentShare,
  transferClawAgentOwnership,
  updateClawAgent,
} from '@/services/claw/clawAuthAgentsService';
import { ConfirmDialog } from '@/components/ClawAgents/ConfirmDialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { clawErrorText } from '@/services/claw/clawRequest';
import type { Agent, AgentShareRole, ClawUser } from '@/services/claw/clawAuthAgentTypes';
import { Pill } from '../../../shared/primitives/Pill';
import { BehaviourSelect } from '../behaviour/BehaviourRows';
import {
  DetailCard,
  DetailEmpty,
  DetailLockedNote,
  DetailRow,
  DetailSection,
  DetailValue,
  ReadOnlyBadge,
} from '../../../shared/primitives/DetailPrimitives';
import type { AgentDetailActions } from '../useAgentDetailActions';
import { AddMemberDialog } from './AddMemberDialog';
import { PersonRow } from './PersonRow';
import { isShareRole, ROLE_OPTIONS, roleLabel } from './roles';
import { Button } from '@/components/ui/Button';

const VISIBILITY_OPTIONS = [
  { value: 'global', label: 'Global (Anyone in the workspace)' },
  { value: 'personal', label: 'Personal (Only people you add)' },
];

const INVOKE_OPTIONS = [
  { value: 'everyone', label: 'Everyone who can see it' },
  { value: 'whitelist', label: 'Only these people' },
];

// Mirrors the backend's config.privacy contract; "everyone" is the absent key.
function readWhitelist(config: Record<string, unknown>): string[] | null {
  const raw = config['privacy'] as { mode?: unknown; whitelist?: unknown } | undefined;
  if (raw?.mode !== 'whitelist') return null;
  return Array.isArray(raw.whitelist)
    ? raw.whitelist.filter((id): id is string => typeof id === 'string' && id.length > 0)
    : [];
}

export function AgentPeopleTabV2({
  agent,
  actions,
}: {
  agent: Agent;
  actions: AgentDetailActions;
}): ReactElement {
  const { user } = useAuth();
  const queryClient = useQueryClient();

  const shares = useClawAgentShares(agent.slug);
  const cloneRequests = useClawCloneRequests(agent.id, agent.slug);

  const [addOpen, setAddOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [busyUserId, setBusyUserId] = useState<string | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  const [defaultRole, setDefaultRole] = useState<AgentShareRole>('VIEWER');

  const { isAdmin, isOwner } = actions;
  const canShare = isOwner || isAdmin;
  const canEdit = actions.permissions?.canEdit ?? false;
  const [transferTarget, setTransferTarget] = useState<{ userId: string; name: string } | null>(
    null,
  );
  const [transferring, setTransferring] = useState(false);
  const [invokeAddOpen, setInvokeAddOpen] = useState(false);
  const [savingPrivacy, setSavingPrivacy] = useState(false);
  const [knownUsers, setKnownUsers] = useState<Record<string, string>>({});
  const whitelist = readWhitelist(agent.config);

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    const entries = (shares.data ?? []).map(share => ({
      key: share.id,
      userId: share.userId,
      name: share.user.name || share.user.email,
      detail: share.user.email,
      role: share.role,
      owner: false,
    }));

    if (agent.ownerUserId) {
      entries.unshift({
        key: `owner-${agent.ownerUserId}`,
        userId: agent.ownerUserId,
        name: agent.owner?.name || agent.owner?.email || 'Owner',
        detail: agent.owner?.email ?? 'Agent creator',
        role: 'OWNER',
        owner: true,
      });
    }

    return q
      ? entries.filter(entry => matchesUserQuery({ name: entry.name, email: entry.detail }, query))
      : entries;
  }, [shares.data, agent.ownerUserId, agent.owner, query]);

  const existingUserIds = useMemo(
    () =>
      new Set([
        ...(agent.ownerUserId ? [agent.ownerUserId] : []),
        ...(shares.data ?? []).map(share => share.userId),
      ]),
    [agent.ownerUserId, shares.data],
  );

  const refreshShares = (): void => {
    void queryClient.invalidateQueries({ queryKey: ['claw-agent-shares', agent.slug, user?.id] });
  };

  const setRole = async (targetUserId: string, role: AgentShareRole): Promise<void> => {
    if (!user?.id || busyUserId) return;
    setBusyUserId(targetUserId);
    try {
      // The shares endpoint upserts, so a role change is the same call as an add.
      await addClawAgentShare(agent.slug, user.id, targetUserId, role);
      refreshShares();
      toast.success('Role updated');
    } catch (err) {
      toast.error(clawErrorText(err, 'Could not change that role'));
    } finally {
      setBusyUserId(null);
    }
  };

  const addMember = async (target: ClawUser, role: AgentShareRole): Promise<void> => {
    if (!user?.id || busyUserId) return;
    setBusyUserId(target.id);
    try {
      await addClawAgentShare(agent.slug, user.id, target.id, role);
      refreshShares();
      toast.success(`${target.name || target.email} added`);
    } catch (err) {
      toast.error(clawErrorText(err, 'Could not add that person'));
    } finally {
      setBusyUserId(null);
    }
  };

  const removeMember = async (targetUserId: string, name: string): Promise<void> => {
    if (!user?.id || busyUserId) return;
    setBusyUserId(targetUserId);
    try {
      await removeClawAgentShare(agent.slug, user.id, targetUserId);
      refreshShares();
      toast.success(`${name} removed`);
    } catch (err) {
      toast.error(clawErrorText(err, 'Could not remove that person'));
    } finally {
      setBusyUserId(null);
    }
  };

  const transferOwnership = async (): Promise<void> => {
    if (!user?.id || !transferTarget || transferring) return;
    setTransferring(true);
    try {
      await transferClawAgentOwnership(agent.slug, user.id, transferTarget.userId);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: clawAgentDetailKey(agent.slug) }),
        queryClient.invalidateQueries({ queryKey: ['claw-auth-agents'] }),
        queryClient.invalidateQueries({ queryKey: ['claw-agent-shares', agent.slug] }),
      ]);
      toast.success(`${transferTarget.name} is now the owner`);
      setTransferTarget(null);
    } catch (err) {
      toast.error(clawErrorText(err, 'Could not transfer ownership'));
    } finally {
      setTransferring(false);
    }
  };

  // null clears config.privacy (back to "everyone"). Optimistic, rolled back on failure.
  const savePrivacy = async (next: string[] | null): Promise<boolean> => {
    if (savingPrivacy) return false;
    setSavingPrivacy(true);
    const { privacy: _drop, ...rest } = agent.config;
    const config = next ? { ...rest, privacy: { mode: 'whitelist', whitelist: next } } : rest;
    queryClient.setQueryData(clawAgentDetailKey(agent.slug), { ...agent, config });
    try {
      const updated = await updateClawAgent(agent.slug, { config });
      queryClient.setQueryData(clawAgentDetailKey(agent.slug), updated);
      return true;
    } catch (err) {
      queryClient.setQueryData(clawAgentDetailKey(agent.slug), agent);
      toast.error(clawErrorText(err, 'Could not save who can use this agent'));
      return false;
    } finally {
      setSavingPrivacy(false);
    }
  };

  const localName = (id: string): string | undefined =>
    knownUsers[id] ||
    (id === agent.ownerUserId ? agent.owner?.name || agent.owner?.email : undefined) ||
    shares.data?.find(share => share.userId === id)?.user.name;
  const unnamedIds = (whitelist ?? []).filter(id => !localName(id));
  const lookedUp = useQueries({
    queries: unnamedIds.map(id => ({
      queryKey: ['claw-user', id],
      queryFn: (): Promise<ClawUser> => getClawUser(id, user?.id ?? ''),
      enabled: Boolean(user?.id),
      staleTime: 10 * 60 * 1000,
    })),
  });
  const whitelistName = (id: string): string => {
    const found = lookedUp[unnamedIds.indexOf(id)]?.data;
    return localName(id) || found?.name || found?.email || 'Unknown person';
  };

  const addInvoker = async (target: ClawUser): Promise<void> => {
    if (!whitelist || whitelist.includes(target.id)) return;
    setKnownUsers(known => ({ ...known, [target.id]: target.name || target.email }));
    await savePrivacy([...whitelist, target.id]);
  };

  const removeInvoker = async (id: string): Promise<void> => {
    if (!whitelist) return;
    const name = whitelistName(id);
    if (!(await savePrivacy(whitelist.filter(entry => entry !== id)))) return;
    toast(`${name} removed`, {
      action: {
        label: 'Undo',
        onClick: () => {
          const current = readWhitelist(
            queryClient.getQueryData<Agent>(clawAgentDetailKey(agent.slug))?.config ?? {},
          );
          if (current && !current.includes(id)) void savePrivacy([...current, id]);
        },
      },
    });
  };

  const toggleSearch = (): void => {
    setSearchOpen(open => {
      if (open) {
        setQuery('');
        return false;
      }
      setTimeout(() => searchRef.current?.focus(), 0);
      return true;
    });
  };

  const pending = cloneRequests.data ?? [];
  const resolving = cloneRequests.approve.isPending || cloneRequests.reject.isPending;

  return (
    <div className='flex w-full flex-col gap-8'>
      <DetailSection
        label='Access'
        info='Who can find and run this agent'
        {...(isAdmin ? {} : { trailing: <ReadOnlyBadge />, trailingAlign: 'end' as const })}
      >
        <DetailCard>
          {!isAdmin && (
            <DetailLockedNote>
              Only an admin can change who this agent is visible to.
            </DetailLockedNote>
          )}

          <DetailRow title='Visibility' hint='Who can find and run this agent'>
            <BehaviourSelect
              value={agent.scope === 'global' ? 'global' : 'personal'}
              options={VISIBILITY_OPTIONS}
              editable={isAdmin}
              disabled={actions.busy.moderating !== null}
              label='Agent visibility'
              trackName='Agent detail v2: set visibility'
              onChange={next => {
                const wantsGlobal = next === 'global';
                if (wantsGlobal === (agent.scope === 'global')) return;
                void actions.moderate(wantsGlobal ? 'promote' : 'demote');
              }}
            />
          </DetailRow>

          <DetailRow title='Default role' hint='What new people get when added'>
            <BehaviourSelect
              value={defaultRole}
              options={ROLE_OPTIONS}
              editable={canShare}
              disabled={busyUserId !== null}
              label='Default role for new people'
              trackName='Agent detail v2: set default role'
              onChange={next => {
                if (isShareRole(next)) setDefaultRole(next);
              }}
            />
          </DetailRow>

          <DetailRow
            title='Who can use this agent'
            hint='Separate from roles. Owners and admins are not exempt: only the people listed can run it.'
            last={!whitelist}
          >
            <BehaviourSelect
              value={whitelist ? 'whitelist' : 'everyone'}
              options={INVOKE_OPTIONS}
              editable={canEdit}
              disabled={savingPrivacy}
              label='Who can use this agent'
              trackName='Agent detail v2: set who can use'
              onChange={next =>
                void savePrivacy(
                  next === 'whitelist' ? (agent.ownerUserId ? [agent.ownerUserId] : []) : null,
                )
              }
            />
          </DetailRow>

          {whitelist && (
            <div className='border-t border-border'>
              {whitelist.length === 0 && (
                <p className='p-4 text-sm leading-5 text-warning'>Nobody can run this agent.</p>
              )}
              {whitelist.map(id => (
                <PersonRow
                  key={id}
                  userId={id}
                  name={whitelistName(id)}
                  detail='Can run this agent'
                  trailing={
                    canEdit && (
                      <Button
                        type='button'
                        variant='ghost'
                        size='iconSm'
                        onClick={() => void removeInvoker(id)}
                        disabled={savingPrivacy}
                        aria-label={`Remove ${whitelistName(id)} from who can use this agent`}
                        title='Remove'
                        data-track-category='Claw Agents'
                        data-track-name='Agent detail v2: remove invoker'
                        className='size-7'
                      >
                        <MultipleCrossCancelDefault className='size-4' aria-hidden />
                      </Button>
                    )
                  }
                />
              ))}
              {canEdit && (
                <div className='p-3'>
                  <Button
                    size='sm'
                    variant='ghost'
                    type='button'
                    onClick={() => setInvokeAddOpen(true)}
                    disabled={savingPrivacy}
                    data-track-category='Claw Agents'
                    data-track-name='Agent detail v2: open add invoker'
                    className='flex items-center gap-1.5'
                  >
                    <PlusDefault className='size-4' aria-hidden />
                    Add person
                  </Button>
                </div>
              )}
            </div>
          )}
        </DetailCard>
      </DetailSection>

      <DetailSection
        label='Members'
        trailing={
          <span className='flex items-center gap-1'>
            <Button
              type='button'
              variant='ghost'
              size='iconSm'
              onClick={toggleSearch}
              aria-label={searchOpen ? 'Hide search' : 'Search members'}
              aria-expanded={searchOpen}
              data-track-category='Claw Agents'
              data-track-name='Agent detail v2: toggle member search'
              className='size-7'
            >
              <SearchDefault className='size-4' aria-hidden />
            </Button>
            {canShare && (
              <Button
                type='button'
                variant='ghost'
                size='iconSm'
                onClick={() => setAddOpen(true)}
                aria-label='Add people'
                data-track-category='Claw Agents'
                data-track-name='Agent detail v2: open add member'
                className='size-7'
              >
                <PlusDefault className='size-4' aria-hidden />
              </Button>
            )}
          </span>
        }
        trailingAlign='end'
      >
        <DetailCard>
          {searchOpen && (
            <div className='border-b border-border p-3'>
              <input
                ref={searchRef}
                value={query}
                onChange={e => setQuery(e.target.value)}
                placeholder='Filter members'
                aria-label='Filter members'
                data-track-category='Claw Agents'
                data-track-name='Agent detail v2: filter members'
                className='h-9 w-full rounded-[10px] border border-border bg-background px-3 text-sm text-foreground placeholder:text-muted-foreground focus:outline-hidden focus:ring-1 focus:ring-ring'
              />
            </div>
          )}

          {shares.isLoading ? (
            <div className='flex w-full flex-col'>
              {[0, 1, 2].map(row => (
                <div
                  key={row}
                  className='flex items-center gap-3 border-b border-border p-4 last:border-b-0'
                >
                  <Skeleton className='size-10 shrink-0 rounded-full' />
                  <div className='flex min-w-0 flex-1 flex-col gap-1.5'>
                    <Skeleton className='h-3.5 w-32' />
                    <Skeleton className='h-3 w-48' />
                  </div>
                </div>
              ))}
            </div>
          ) : rows.length === 0 ? (
            <DetailEmpty>
              {query.trim() ? 'No members matched that search.' : 'No one has access yet.'}
            </DetailEmpty>
          ) : (
            rows.map(row => (
              <PersonRow
                key={row.key}
                userId={row.userId}
                name={row.name}
                detail={row.detail}
                trailing={
                  row.owner ? (
                    <Pill tone='neutral'>Agent Creator</Pill>
                  ) : (
                    <>
                      {busyUserId === row.userId && (
                        <Loader2
                          className='size-3.5 animate-spin text-muted-foreground'
                          aria-hidden
                        />
                      )}
                      {canShare ? (
                        <BehaviourSelect
                          value={row.role}
                          options={ROLE_OPTIONS}
                          editable
                          disabled={busyUserId !== null}
                          label={`Role for ${row.name}`}
                          trackName='Agent detail v2: set member role'
                          onChange={next => {
                            if (isShareRole(next)) void setRole(row.userId, next);
                          }}
                        />
                      ) : (
                        <DetailValue>{roleLabel(row.role)}</DetailValue>
                      )}
                      {canShare && (
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <Button
                              type='button'
                              variant='ghost'
                              size='iconSm'
                              disabled={busyUserId !== null}
                              aria-label={`More actions for ${row.name}`}
                              data-track-category='Claw Agents'
                              data-track-name='Agent detail v2: open member menu'
                              className='size-7'
                            >
                              <ThreeDotsMenuHorizontal className='size-4' aria-hidden />
                            </Button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align='end'>
                            <DropdownMenuItem
                              onSelect={() =>
                                setTransferTarget({ userId: row.userId, name: row.name })
                              }
                              data-track-category='Claw Agents'
                              data-track-name='Agent detail v2: make owner'
                            >
                              Make owner
                            </DropdownMenuItem>
                          </DropdownMenuContent>
                        </DropdownMenu>
                      )}
                      {canShare && (
                        <Button
                          type='button'
                          variant='ghost'
                          size='iconSm'
                          onClick={() => void removeMember(row.userId, row.name)}
                          disabled={busyUserId !== null}
                          aria-label={`Remove ${row.name}`}
                          title={`Remove ${row.name}`}
                          data-track-category='Claw Agents'
                          data-track-name='Agent detail v2: remove member'
                          className='size-7'
                        >
                          <MultipleCrossCancelDefault className='size-4' aria-hidden />
                        </Button>
                      )}
                    </>
                  )
                }
              />
            ))
          )}
        </DetailCard>
      </DetailSection>

      {canShare && (
        <DetailSection label='Pending Requests' info='People asking for a copy of this agent'>
          <DetailCard>
            {cloneRequests.isLoading ? (
              <DetailEmpty>Loading requests…</DetailEmpty>
            ) : pending.length === 0 ? (
              <DetailEmpty>No pending requests.</DetailEmpty>
            ) : (
              pending.map(request => (
                <PersonRow
                  key={request.id}
                  userId={request.requesterId}
                  name={request.requesterName || request.requesterEmail || request.requesterId}
                  detail={request.requesterEmail ?? 'Requested a copy of this agent'}
                  trailing={
                    <>
                      <Button
                        type='button'
                        variant='ghost'
                        size='iconSm'
                        onClick={() => cloneRequests.approve.mutate(request)}
                        disabled={resolving}
                        aria-label='Approve request'
                        title='Approve request'
                        data-track-category='Claw Agents'
                        data-track-name='Agent detail v2: approve clone request'
                        className='size-7'
                      >
                        <CheckTickSingle className='size-4' aria-hidden />
                      </Button>
                      <Button
                        type='button'
                        variant='ghost'
                        size='iconSm'
                        onClick={() => cloneRequests.reject.mutate(request)}
                        disabled={resolving}
                        aria-label='Reject request'
                        title='Reject request'
                        data-track-category='Claw Agents'
                        data-track-name='Agent detail v2: reject clone request'
                        className='size-7'
                      >
                        <MultipleCrossCancelDefault className='size-4' aria-hidden />
                      </Button>
                    </>
                  }
                />
              ))
            )}
          </DetailCard>
        </DetailSection>
      )}

      <AddMemberDialog
        open={addOpen}
        onOpenChange={setAddOpen}
        existingUserIds={existingUserIds}
        defaultRole={defaultRole}
        saving={busyUserId !== null}
        onAdd={(target, role) => void addMember(target, role)}
      />

      <AddMemberDialog
        open={invokeAddOpen}
        onOpenChange={setInvokeAddOpen}
        existingUserIds={new Set(whitelist ?? [])}
        defaultRole='VIEWER'
        saving={savingPrivacy}
        hideRole
        title='Add people who can use this agent'
        description='Only the people listed will be able to run it.'
        onAdd={target => void addInvoker(target)}
      />

      <ConfirmDialog
        open={transferTarget !== null}
        onOpenChange={open => {
          if (!open && !transferring) setTransferTarget(null);
        }}
        title='Make owner'
        description={`${transferTarget?.name ?? ''} becomes the owner. ${
          isOwner
            ? 'You become'
            : `${agent.owner?.name || agent.owner?.email || 'The current owner'} becomes`
        } an editor. This takes effect now.`}
        confirmLabel='Make owner'
        loading={transferring}
        onConfirm={() => void transferOwnership()}
      />
    </div>
  );
}
