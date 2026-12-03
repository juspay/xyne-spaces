import { useMemo, useState, type ReactElement } from 'react';
import { Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { AlertCircle, CheckTickCircle, ChevronDown, MultipleCrossCancelDefault } from '@xyne/icons';
import { ConfirmDialog } from '@/components/ClawAgents/ConfirmDialog';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/Select';
import { useAuth } from '@/hooks/useAuth';
import { useClawAgentMcpConnections } from '@/hooks/useClawAgentMcpConnections';
import { useClawMcp } from '@/hooks/useClawMcp';
import { checkAgentMcpHealth } from '@/services/claw/clawMcpService';
import { cn } from '@/utils/classNames';
import { clawErrorText } from '@/services/claw/clawRequest';
import type { AgentMcpConnectionMeta, HealthResult } from '@/services/claw/clawMcpTypes';
import type { Agent } from '@/services/claw/clawAuthAgentTypes';
import type { ToolboxSelection } from '@/services/claw/clawToolsTypes';
import { BrowseBuiltinToolsDialog } from '../../../shared/pickers/builtin/BrowseBuiltinToolsDialog';
import {
  disableEntry as disableBuiltinEntry,
  isEntryEnabled as isBuiltinEnabled,
  selectedTools as selectedBuiltinTools,
} from '../../../shared/pickers/builtin/builtinCatalog';
import { useBuiltinCatalog } from '../../../shared/pickers/builtin/useBuiltinCatalog';
import { BrowseMcpsDialog } from '../../../shared/pickers/mcp/BrowseMcpsDialog';
import {
  disableEntry as disableMcpEntry,
  humanizeToolName,
  isEntryEnabled as isMcpEnabled,
  selectedTools as selectedMcpTools,
  unlistedDirectKeys,
} from '../../../shared/pickers/mcp/mcpCatalog';
import { McpConnectForm } from '../../../shared/pickers/mcp/McpConnectForm';
import { McpLogo } from '../../../shared/pickers/mcp/McpLogo';
import { useMcpCatalog } from '../../../shared/pickers/mcp/useMcpCatalog';
import { useMcpCredentialFields } from '../../../shared/pickers/mcp/useMcpCredentialFields';
import { BrowseSubagentsDialog } from '../../../shared/pickers/subagent/BrowseSubagentsDialog';
import {
  disableSubagent,
  isSubagentSelected,
} from '../../../shared/pickers/subagent/subagentCatalog';
import { useSubagentCatalog } from '../../../shared/pickers/subagent/useSubagentCatalog';
import {
  DetailCard,
  DetailEmpty,
  DetailLockedNote,
  DetailSection,
  ReadOnlyBadge,
} from '../../../shared/primitives/DetailPrimitives';
import { DetailListCard, type DetailListItem } from '../../../shared/primitives/DetailListCard';
import {
  useAgentToolSelection,
  type ManageSectionId,
  type ToolSelection,
} from './useAgentToolSelection';
import { useCallableAgents } from '../../../shared/pickers/callableAgent/useCallableAgents';
import { BrowseCallableAgentsDialog } from '../../../shared/pickers/callableAgent/BrowseCallableAgentsDialog';
import { DelegationStatusBadge } from './DelegationStatusBadge';

const LOCK_NOTE = 'Only the owner, a contributor, or an admin can change this agent’s tools.';

const UNLISTED_KEY = 'unlisted-direct-tools';

const CHIP_BUTTON =
  'flex h-6 shrink-0 items-center gap-1 rounded-md bg-muted px-1.5 text-sm leading-5 text-muted-foreground transition-colors hover:bg-muted/70 hover:text-foreground disabled:opacity-60';

/** Mirrors the backend's SLUG_RE for agent connection instances. */
const INSTANCE_SLUG = /^[a-z0-9][a-z0-9-]{0,31}$/;

const slugFromName = (name: string): string =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32);

function toolCountLabel(count: number): string {
  return `${count} ${count === 1 ? 'tool' : 'tools'}`;
}

function ManageButton({ label, onClick }: { label: string; onClick: () => void }): ReactElement {
  return (
    <button
      type='button'
      onClick={onClick}
      aria-label={label}
      data-track-category='Claw Agents'
      data-track-name='Agent detail v2: manage tools'
      className='flex h-6 shrink-0 items-center rounded-md bg-muted px-1.5 text-sm leading-5 text-muted-foreground transition-colors hover:bg-muted/70 hover:text-foreground'
    >
      Manage
    </button>
  );
}

/** Explicit-click probe only; the result stays inline until the next click. */
function ConnectionTestAction({
  agentSlug,
  connection,
}: {
  agentSlug: string;
  connection: AgentMcpConnectionMeta;
}): ReactElement {
  const { user } = useAuth();
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<HealthResult | null>(null);

  const run = async (): Promise<void> => {
    if (busy || !user?.id) return;
    setBusy(true);
    try {
      setResult(
        await checkAgentMcpHealth(agentSlug, user.id, connection.mcpServerType, connection.slug),
      );
    } catch (err) {
      const message = clawErrorText(err, 'Could not run the connection test');
      setResult({ healthy: false, message, latencyMs: 0 });
      toast.error(message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      {result && (
        <span
          role='status'
          className={`flex min-w-0 max-w-64 items-center gap-1 text-xs leading-4 ${result.healthy ? 'text-muted-foreground' : 'text-destructive'}`}
        >
          {result.healthy ? (
            <CheckTickCircle className='size-3.5 shrink-0' aria-hidden />
          ) : (
            <AlertCircle className='size-3.5 shrink-0' aria-hidden />
          )}
          <span className='truncate' title={result.message}>
            {result.healthy ? 'Connected' : result.message || 'Connection failed'}
            {result.latencyMs > 0 && ` · ${result.latencyMs} ms`}
          </span>
        </span>
      )}
      <button
        type='button'
        onClick={() => void run()}
        disabled={busy}
        aria-label={`Test ${connection.displayName} connection`}
        data-track-category='Claw Agents'
        data-track-name='Agent detail v2: test MCP connection'
        className={CHIP_BUTTON}
      >
        {busy && <Loader2 className='size-3 animate-spin' aria-hidden />}
        Test
      </button>
    </>
  );
}

interface ConnectionDraft {
  serverType: string;
  displayName: string;
  instanceSlug: string;
  /** Once typed by hand, the id stops following the name. */
  slugTouched: boolean;
}

const FIELD_INPUT =
  'h-8 w-full rounded-lg border border-border bg-card px-2.5 text-sm text-foreground placeholder:text-muted-foreground focus:outline-hidden focus:ring-1 focus:ring-ring';

/**
 * The agent's own MCP credentials (claw v3's agent MCP tab). Runs resolve
 * agent → user → global, and one server can hold several named instances.
 * Only mounted for editors: every route behind it is owner/contributor/admin.
 */
function AgentConnections({ agentSlug }: { agentSlug: string }): ReactElement {
  const pinned = useClawAgentMcpConnections(agentSlug);
  const mcp = useClawMcp();
  const { fieldsFor } = useMcpCredentialFields();
  const [draft, setDraft] = useState<ConnectionDraft | null>(null);
  const [draftError, setDraftError] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const [removing, setRemoving] = useState<AgentMcpConnectionMeta | null>(null);

  const connections = useMemo(() => pinned.data ?? [], [pinned.data]);
  const servers = useMemo(() => mcp.data?.servers ?? [], [mcp.data?.servers]);
  const serverByType = useMemo(() => new Map(servers.map(s => [s.type, s])), [servers]);
  // As in v3: an OAuth connector signs each person in, so there is nothing to pin.
  const pinnable = useMemo(
    () =>
      servers
        .filter(s => s.enabled !== false && (!s.oauth || fieldsFor(s).length > 0))
        .sort((a, b) => a.name.localeCompare(b.name)),
    [servers, fieldsFor],
  );
  const groups = useMemo(() => {
    const byType = new Map<string, AgentMcpConnectionMeta[]>();
    for (const c of connections)
      byType.set(c.mcpServerType, [...(byType.get(c.mcpServerType) ?? []), c]);
    return [...byType];
  }, [connections]);

  const saveError = pinned.save.error
    ? clawErrorText(pinned.save.error, 'Could not save this connection')
    : null;
  const draftServer = draft ? serverByType.get(draft.serverType) : undefined;

  /** The first instance of a server defaults to `default` + its name, like v3; another needs its own. */
  const startDraft = (serverType: string): void => {
    const first = !connections.some(c => c.mcpServerType === serverType);
    const name = first ? (serverByType.get(serverType)?.name ?? '') : '';
    pinned.save.reset();
    setDraftError(null);
    setEditingId(null);
    setDraft({
      serverType,
      displayName: name,
      instanceSlug: first && serverType ? 'default' : '',
      slugTouched: false,
    });
  };

  const submitDraft = (credentials: Record<string, string>): void => {
    if (!draft) return;
    const { serverType, instanceSlug } = draft;
    if (!INSTANCE_SLUG.test(instanceSlug)) {
      setDraftError('The id takes 1–32 lowercase letters, digits or hyphens.');
      return;
    }
    if (connections.some(c => c.mcpServerType === serverType && c.slug === instanceSlug)) {
      setDraftError(`This agent already has a “${instanceSlug}” connection for this server.`);
      return;
    }
    setDraftError(null);
    const displayName = draft.displayName.trim();
    pinned.save.mutate(
      {
        mcpServerType: serverType,
        instanceSlug,
        credentials,
        ...(displayName ? { displayName } : {}),
      },
      {
        onSuccess: () => {
          setExpanded(prev => new Set(prev).add(serverType));
          setDraft(null);
          toast.success('Connection added');
        },
      },
    );
  };

  const toggle = (serverType: string): void =>
    setExpanded(prev => {
      const next = new Set(prev);
      if (!next.delete(serverType)) next.add(serverType);
      return next;
    });

  const confirmRemove = (): void => {
    if (!removing) return;
    pinned.remove.mutate(removing, {
      onSuccess: () => {
        toast.success(`${removing.displayName} removed`);
        setRemoving(null);
      },
      onError: err => toast.error(clawErrorText(err, 'Could not remove this connection')),
    });
  };

  return (
    <DetailSection
      label='Connections'
      info='Credentials saved on this agent. Its runs use them ahead of each person’s own, so add only keys you would share with everyone who can run it.'
      {...(!draft && {
        trailing: (
          <button
            type='button'
            onClick={() => startDraft('')}
            data-track-category='Claw Agents'
            data-track-name='Agent detail v2: add agent MCP connection'
            className={CHIP_BUTTON}
          >
            Add
          </button>
        ),
        trailingAlign: 'end' as const,
      })}
    >
      <DetailCard>
        {draft && (
          <div className='flex flex-col gap-3 border-b border-border p-4'>
            <div className='flex items-center gap-2'>
              <Select value={draft.serverType} onValueChange={startDraft}>
                <SelectTrigger
                  aria-label='Server to connect'
                  data-track-category='Claw Agents'
                  data-track-name='Agent detail v2: pick connection server'
                  className='h-8 flex-1'
                >
                  <SelectValue placeholder='Choose a server' />
                </SelectTrigger>
                <SelectContent>
                  {pinnable.map(server => (
                    <SelectItem key={server.type} value={server.type}>
                      {server.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {!draftServer && (
                <button
                  type='button'
                  onClick={() => setDraft(null)}
                  data-track-category='Claw Agents'
                  data-track-name='Agent detail v2: cancel agent MCP connection'
                  className={CHIP_BUTTON}
                >
                  Cancel
                </button>
              )}
            </div>
            {draftServer && (
              <>
                <div className='grid grid-cols-2 gap-2'>
                  <label className='flex flex-col gap-1 text-xs text-muted-foreground'>
                    Name
                    <input
                      value={draft.displayName}
                      onChange={event => {
                        const displayName = event.target.value;
                        setDraft(
                          d =>
                            d && {
                              ...d,
                              displayName,
                              ...(!d.slugTouched && { instanceSlug: slugFromName(displayName) }),
                            },
                        );
                      }}
                      placeholder={`${draftServer.name} prod`}
                      data-track-category='Claw Agents'
                      data-track-name='Agent detail v2: connection name input'
                      className={FIELD_INPUT}
                    />
                  </label>
                  <label className='flex flex-col gap-1 text-xs text-muted-foreground'>
                    Id
                    <input
                      value={draft.instanceSlug}
                      onChange={event => {
                        const instanceSlug = event.target.value;
                        setDraft(d => d && { ...d, instanceSlug, slugTouched: true });
                      }}
                      placeholder='prod'
                      data-track-category='Claw Agents'
                      data-track-name='Agent detail v2: connection id input'
                      className={cn(FIELD_INPUT, 'font-mono')}
                    />
                  </label>
                </div>
                {fieldsFor(draftServer).length === 0 && (
                  <p className='text-xs leading-4 text-muted-foreground'>
                    {draftServer.name} needs no credentials. Connecting pins it to this agent.
                  </p>
                )}
                <McpConnectForm
                  key={draft.serverType}
                  fields={fieldsFor(draftServer)}
                  isPending={pinned.save.isPending}
                  error={draftError ?? saveError}
                  onCancel={() => setDraft(null)}
                  onSubmit={submitDraft}
                />
              </>
            )}
          </div>
        )}

        {pinned.isPending ? (
          <DetailEmpty>Loading connections…</DetailEmpty>
        ) : pinned.isError ? (
          <p className='p-4 text-sm leading-5 text-destructive'>
            Could not load this agent’s connections.
          </p>
        ) : groups.length === 0 ? (
          !draft && <DetailEmpty>None saved. Runs use each person’s own connections.</DetailEmpty>
        ) : (
          groups.map(([serverType, instances]) => {
            const server = serverByType.get(serverType);
            const name = server?.name ?? instances[0]?.mcpServerName ?? serverType;
            const fields = server ? fieldsFor(server) : [];
            const open = expanded.has(serverType);
            return (
              <div key={serverType} className='border-b border-border last:border-b-0'>
                <button
                  type='button'
                  onClick={() => toggle(serverType)}
                  aria-expanded={open}
                  data-track-category='Claw Agents'
                  data-track-name='Agent detail v2: expand agent MCP connections'
                  className='flex w-full items-center gap-3 p-4 text-left'
                >
                  <McpLogo type={serverType} name={name} size='md' />
                  <span className='flex min-w-0 flex-1 flex-col gap-0.5'>
                    <span className='truncate text-sm font-medium leading-[22px] text-foreground'>
                      {name}
                    </span>
                    <span className='truncate text-sm leading-5 text-foreground/60'>
                      {instances.map(c => c.displayName).join(', ')}
                    </span>
                  </span>
                  <span className='shrink-0 text-xs leading-4 text-muted-foreground'>
                    {instances.length} {instances.length === 1 ? 'instance' : 'instances'}
                  </span>
                  <ChevronDown
                    className={cn(
                      'size-4 shrink-0 text-muted-foreground transition-transform',
                      open && 'rotate-180',
                    )}
                    aria-hidden
                  />
                </button>
                {open && (
                  <div className='flex flex-col gap-2 px-4 pb-4'>
                    {instances.map(connection => (
                      <div
                        key={connection.id}
                        className='flex flex-col gap-3 rounded-xl bg-muted/40 px-3 py-2'
                      >
                        <div className='flex min-w-0 items-center gap-2'>
                          <span className='truncate text-sm font-medium leading-5 text-foreground'>
                            {connection.displayName}
                          </span>
                          <span className='shrink-0 font-mono text-xs text-muted-foreground'>
                            {connection.slug}
                          </span>
                          <span className='ml-auto flex min-w-0 items-center gap-1.5'>
                            <ConnectionTestAction agentSlug={agentSlug} connection={connection} />
                            {fields.length > 0 && editingId !== connection.id && (
                              <button
                                type='button'
                                onClick={() => {
                                  pinned.save.reset();
                                  setDraft(null);
                                  setEditingId(connection.id);
                                }}
                                aria-label={`Edit ${connection.displayName} credentials`}
                                data-track-category='Claw Agents'
                                data-track-name='Agent detail v2: edit agent MCP connection'
                                className={CHIP_BUTTON}
                              >
                                Edit
                              </button>
                            )}
                            <button
                              type='button'
                              onClick={() => setRemoving(connection)}
                              aria-label={`Remove ${connection.displayName}`}
                              title={`Remove ${connection.displayName}`}
                              data-track-category='Claw Agents'
                              data-track-name='Agent detail v2: remove agent MCP connection'
                              className='flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground'
                            >
                              <MultipleCrossCancelDefault className='size-4' aria-hidden />
                            </button>
                          </span>
                        </div>
                        {editingId === connection.id && (
                          <McpConnectForm
                            fields={fields}
                            isPending={pinned.save.isPending}
                            error={saveError}
                            submitLabel='Save'
                            onCancel={() => setEditingId(null)}
                            onSubmit={credentials =>
                              pinned.save.mutate(
                                {
                                  mcpServerType: serverType,
                                  instanceSlug: connection.slug,
                                  credentials,
                                },
                                {
                                  onSuccess: () => {
                                    setEditingId(null);
                                    toast.success('Credentials updated');
                                  },
                                },
                              )
                            }
                          />
                        )}
                      </div>
                    ))}
                    {server && !draft && (
                      <button
                        type='button'
                        onClick={() => startDraft(serverType)}
                        data-track-category='Claw Agents'
                        data-track-name='Agent detail v2: add another agent MCP instance'
                        className={cn(CHIP_BUTTON, 'self-start')}
                      >
                        Add another
                      </button>
                    )}
                  </div>
                )}
              </div>
            );
          })
        )}
      </DetailCard>

      <ConfirmDialog
        open={removing !== null}
        onOpenChange={next => {
          if (!next) setRemoving(null);
        }}
        title={`Remove ${removing?.displayName ?? 'connection'}?`}
        description='This agent’s runs stop using these credentials and fall back to each person’s own connection.'
        confirmLabel='Remove'
        danger
        loading={pinned.remove.isPending}
        onConfirm={confirmRemove}
      />
    </DetailSection>
  );
}

export function AgentToolsTabV2({
  agent,
  canEdit,
}: {
  agent: Agent;
  canEdit: boolean;
}): ReactElement {
  const tools = useAgentToolSelection(agent);
  const subagents = useSubagentCatalog();
  const mcp = useMcpCatalog();
  const builtin = useBuiltinCatalog();

  const { saved } = tools;
  const [agentsPickerOpen, setAgentsPickerOpen] = useState(false);
  const callable = useCallableAgents({
    agentSlug: agent.slug,
    agentOwnerUserId: agent.ownerUserId,
    selected: saved.callableAgents,
    onSelectedChange: callableAgents =>
      tools.commit({ ...saved, callableAgents }, 'Agents updated'),
  });

  // The shared pickers only know the four toolbox lists. Re-attach the callable
  // agents so a subagent/MCP/built-in edit never writes them out of the config.
  const withCallableAgents = (next: Required<ToolboxSelection>): ToolSelection => ({
    ...next,
    callableAgents: saved.callableAgents,
  });

  const subagentItems = useMemo<DetailListItem[]>(
    () =>
      subagents.entries
        .filter(entry => isSubagentSelected(saved, entry))
        .map(entry => ({
          key: entry.name,
          iconType: entry.serverType,
          name: entry.name,
          description: entry.description,
        })),
    [subagents.entries, saved],
  );

  // Saved keys no server publishes any more; v3 lists these in its selection tray.
  const unlisted = useMemo(
    () => (mcp.entries.length > 0 ? unlistedDirectKeys(mcp.entries, saved) : []),
    [mcp.entries, saved],
  );

  const mcpItems = useMemo<DetailListItem[]>(
    () => [
      ...mcp.entries
        .filter(entry => isMcpEnabled(saved, entry))
        .map(entry => {
          const picked = selectedMcpTools(saved, entry);
          return {
            key: entry.slug,
            iconType: entry.iconType,
            name: entry.label,
            description:
              entry.description || picked.map(tool => humanizeToolName(tool.name)).join(', '),
            meta: toolCountLabel(picked.length),
          };
        }),
      ...(unlisted.length > 0
        ? [
            {
              key: UNLISTED_KEY,
              iconType: '',
              name: 'Unlisted tools',
              description: `No server publishes these now: ${unlisted.map(humanizeToolName).join(', ')}`,
              meta: toolCountLabel(unlisted.length),
            },
          ]
        : []),
    ],
    [mcp.entries, saved, unlisted],
  );

  const builtinItems = useMemo<DetailListItem[]>(
    () =>
      builtin.entries
        .filter(entry => isBuiltinEnabled(saved, entry))
        .map(entry => {
          const picked = selectedBuiltinTools(saved, entry);
          return {
            key: entry.source,
            iconType: '',
            name: entry.label,
            description: picked.map(tool => humanizeToolName(tool.name)).join(', '),
            meta: toolCountLabel(picked.length),
          };
        }),
    [builtin.entries, saved],
  );

  const callableItems = useMemo<DetailListItem[]>(
    () =>
      callable.catalog
        .filter(entry => entry.status !== null)
        .map(entry => ({
          key: entry.slug,
          iconType: '',
          name: entry.name,
          description: entry.description || `@${entry.slug}`,
          badge: (
            <DelegationStatusBadge status={entry.status ?? 'missing'} ownerName={entry.ownerName} />
          ),
        })),
    [callable.catalog],
  );

  const note = canEdit ? null : <DetailLockedNote>{LOCK_NOTE}</DetailLockedNote>;

  // No saved selection means different things per tier (resolveAgentToolsConfig
  // in xyne-claw-shared): a standard agent runs with only the built-in file
  // tools, an orchestrator with every tool the user has connected. The empty
  // lists below would otherwise read as "no tools" for both.
  const palette = (agent.config?.['tools'] as { openPalette?: unknown } | undefined)?.openPalette;
  const nothingSelected =
    [saved.subagents, saved.direct, saved.custom, saved.gateway, saved.callableAgents].every(
      list => list.length === 0,
    ) &&
    palette !== 'read' &&
    palette !== 'all';
  const isOrchestrator = agent.delegationTier === 'orchestrator';

  /** Manage opens the same browse dialog the create flow uses; read-only says why. */
  const trailingFor = (label: string, section: ManageSectionId): ReactElement =>
    canEdit ? (
      <ManageButton label={`Manage ${label}`} onClick={() => tools.openManage(section)} />
    ) : (
      <ReadOnlyBadge />
    );

  return (
    <div className='flex w-full flex-col gap-8'>
      {nothingSelected && (
        <p className='rounded-lg border border-border bg-muted/40 px-4 py-2.5 text-xs leading-5 text-muted-foreground'>
          {isOrchestrator ? (
            <>
              <span className='font-medium text-foreground'>Nothing selected — all tools.</span> As
              an orchestrator this agent gets every tool the signed-in user has connected; its
              most-used tools stay active and the rest load on demand. Add tools here to restrict it
              to them.
            </>
          ) : (
            <>
              <span className='font-medium text-foreground'>
                Nothing selected — file tools only.
              </span>{' '}
              This agent runs with just the built-in file tools (read, write, grep, find, ls) and
              per-run defaults such as Spaces tools in a Spaces thread. Add tools here to give it
              more.
            </>
          )}
        </p>
      )}
      <DetailSection
        label='Subagents'
        info='Specialists this agent can delegate a whole task to'
        trailing={trailingFor('subagents', 'subagents')}
        trailingAlign='end'
      >
        <DetailListCard
          items={subagentItems}
          loading={subagents.loading}
          emptyLabel='No subagents added yet.'
          canEdit={canEdit}
          note={note}
          removeLabel={item => `Remove ${item.name}`}
          onRemove={item => {
            const entry = subagents.entries.find(candidate => candidate.name === item.key);
            if (!entry) return;
            tools.commit(withCallableAgents(disableSubagent(saved, entry)), `${item.name} removed`);
          }}
        />
      </DetailSection>

      <DetailSection
        label='Agents'
        info='Other agents this agent can hand a task to, once their owner approves'
        trailing={
          canEdit ? (
            <ManageButton label='Manage agents' onClick={() => setAgentsPickerOpen(true)} />
          ) : (
            <ReadOnlyBadge />
          )
        }
        trailingAlign='end'
      >
        <DetailListCard
          items={callableItems}
          loading={callable.loading}
          emptyLabel='No agents added yet.'
          canEdit={canEdit}
          note={note}
          removeLabel={item => `Remove ${item.name}`}
          onRemove={item => callable.remove(item.key)}
        />
      </DetailSection>

      <DetailSection
        label='MCP Tools'
        info='Tools this agent calls directly on connected integrations'
        trailing={trailingFor('MCP tools', 'mcp')}
        trailingAlign='end'
      >
        <DetailListCard
          items={mcpItems}
          loading={mcp.loading}
          emptyLabel='No MCP tools added yet.'
          canEdit={canEdit}
          note={note}
          removeLabel={item => `Remove ${item.name}`}
          onRemove={item => {
            if (item.key === UNLISTED_KEY) {
              const direct = saved.direct.filter(key => !unlisted.includes(key));
              tools.commit({ ...saved, direct }, 'Unlisted tools removed');
              return;
            }
            const entry = mcp.entries.find(candidate => candidate.slug === item.key);
            if (!entry) return;
            tools.commit(
              withCallableAgents(disableMcpEntry(mcp.entries, saved, entry)),
              `${item.name} removed`,
            );
          }}
        />
      </DetailSection>

      {canEdit && <AgentConnections agentSlug={agent.slug} />}

      <DetailSection
        label='Built-In tools'
        info='Tools that ship with the platform, no connection needed'
        trailing={trailingFor('built-in tools', 'builtin')}
        trailingAlign='end'
      >
        <DetailListCard
          items={builtinItems}
          loading={builtin.loading}
          emptyLabel='No built-in tools added yet.'
          canEdit={canEdit}
          note={note}
          removeLabel={item => `Remove ${item.name}`}
          onRemove={item => {
            const entry = builtin.entries.find(candidate => candidate.source === item.key);
            if (!entry) return;
            tools.commit(
              withCallableAgents(disableBuiltinEntry(saved, entry)),
              `${item.name} removed`,
            );
          }}
        />
      </DetailSection>

      {tools.saving && (
        <span className='flex items-center gap-2 text-xs font-normal leading-4 text-muted-foreground'>
          <Loader2 className='size-3.5 animate-spin' aria-hidden />
          Saving…
        </span>
      )}

      <BrowseSubagentsDialog
        open={tools.manage === 'subagents'}
        onOpenChange={open => {
          if (!open) tools.closeManage();
        }}
        catalog={subagents.entries}
        loading={subagents.loading}
        isError={subagents.isError}
        onRetry={subagents.refetch}
        selection={saved}
        onSelectionChange={next => tools.commit(withCallableAgents(next), 'Tools updated')}
        suggested={[]}
      />

      <BrowseCallableAgentsDialog
        open={agentsPickerOpen}
        onOpenChange={setAgentsPickerOpen}
        catalog={callable.catalog}
        loading={callable.loading}
        isError={callable.isError}
        onRetry={callable.refetch}
        busySlug={callable.busySlug}
        onAdd={callable.add}
        onRemove={callable.remove}
      />

      <BrowseMcpsDialog
        open={tools.manage === 'mcp'}
        onOpenChange={open => {
          if (!open) tools.closeManage();
        }}
        catalog={mcp.entries}
        connectedServerIds={mcp.connectedServerIds}
        orgCoveredServerIds={mcp.orgCoveredServerIds}
        loading={mcp.loading}
        isError={mcp.isError}
        onRetry={mcp.refetch}
        selection={saved}
        onSelectionChange={next => tools.commit(withCallableAgents(next), 'Tools updated')}
        suggested={[]}
      />

      <BrowseBuiltinToolsDialog
        open={tools.manage === 'builtin'}
        onOpenChange={open => {
          if (!open) tools.closeManage();
        }}
        catalog={builtin.entries}
        loading={builtin.loading}
        isError={builtin.isError}
        onRetry={builtin.refetch}
        selection={saved}
        onSelectionChange={next => tools.commit(withCallableAgents(next), 'Tools updated')}
        suggested={[]}
      />
    </div>
  );
}
