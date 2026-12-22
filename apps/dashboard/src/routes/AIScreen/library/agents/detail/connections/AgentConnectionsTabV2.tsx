import { useId, useMemo, useState, type ReactElement } from 'react';
import { Loader2 } from 'lucide-react';
import { toast } from '@/utils/toast';
import {
  AlertCircle,
  CheckTickCircle,
  MultipleCrossCancelDefault,
  SearchDefault,
} from '@xyne/icons';
import { ConfirmDialog } from '@/components/ClawAgents/ConfirmDialog';
import { McpServerIcon } from '@/components/ClawAgents/McpServerIcon';
import { Dialog } from '@/components/ui/Dialog';
import { useAuth } from '@/hooks/useAuth';
import { useClawAgentMcpConnections } from '@/hooks/useClawAgentMcpConnections';
import { useClawMcp } from '@/hooks/useClawMcp';
import { checkAgentMcpHealth } from '@/services/claw/clawMcpService';
import { clawErrorText } from '@/services/claw/clawRequest';
import type { AgentMcpConnectionMeta, HealthResult, McpServer } from '@/services/claw/clawMcpTypes';
import { LibraryCard } from '../../../shared/components/LibraryCard';
import { LibrarySections, LibraryTabShell } from '../../../shared/components/LibraryTabShell';
import { McpConnectForm } from '../../../shared/pickers/mcp/McpConnectForm';
import { McpLogo } from '../../../shared/pickers/mcp/McpLogo';
import { useMcpCredentialFields } from '../../../shared/pickers/mcp/useMcpCredentialFields';
import { Pill } from '../../../shared/primitives/Pill';
import { Button } from '@/components/ui/Button';
import Input from '../../../../../../components/ui/Input/Input';

/** Mirrors the backend's SLUG_RE for agent connection instances. */
const INSTANCE_SLUG = /^[a-z0-9][a-z0-9-]{0,31}$/;

const slugFromName = (name: string): string =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32);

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
          className={`flex min-w-0 max-w-48 items-center gap-1 text-xs leading-4 ${result.healthy ? 'text-muted-foreground' : 'text-destructive'}`}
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
      <Button
        type='button'
        variant='secondary'
        size='sm'
        onClick={() => void run()}
        disabled={busy}
        aria-label={`Test ${connection.displayName} connection`}
        data-track-category='Claw Agents'
        data-track-name='Agent detail v2: test MCP connection'
        className='h-6'
      >
        {busy && <Loader2 className='size-3 animate-spin' aria-hidden />}
        Test
      </Button>
    </>
  );
}

interface InstanceDraft {
  displayName: string;
  instanceSlug: string;
  /** Once typed by hand, the id stops following the name. */
  slugTouched: boolean;
}

/**
 * One server's connections on this agent: add, test, edit credentials, remove. `server` is
 * missing when it was removed or disabled; its saved connections can still be tested or removed.
 */
function ServerConnectionsDialog({
  agentSlug,
  type,
  name,
  server,
  onClose,
}: {
  agentSlug: string;
  type: string;
  name: string;
  server: McpServer | undefined;
  onClose: () => void;
}): ReactElement {
  const pinned = useClawAgentMcpConnections(agentSlug);
  const { fieldsFor } = useMcpCredentialFields();
  const fields = fieldsFor(server);
  const instances = useMemo(
    () => (pinned.data ?? []).filter(c => c.mcpServerType === type),
    [pinned.data, type],
  );
  // The first connection opens straight on the form, named like v3 (`default` + server name).
  const fieldId = useId();
  const [draft, setDraft] = useState<InstanceDraft | null>(() =>
    instances.length === 0 && server
      ? { displayName: name, instanceSlug: 'default', slugTouched: false }
      : null,
  );
  const [draftError, setDraftError] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [removing, setRemoving] = useState<AgentMcpConnectionMeta | null>(null);
  const saveError = pinned.save.error
    ? clawErrorText(pinned.save.error, 'Could not save this connection')
    : null;

  const startDraft = (): void => {
    pinned.save.reset();
    setDraftError(null);
    setEditingId(null);
    setDraft({ displayName: '', instanceSlug: '', slugTouched: false });
  };

  const submitDraft = (credentials: Record<string, string>): void => {
    if (!draft) return;
    const { instanceSlug } = draft;
    if (!INSTANCE_SLUG.test(instanceSlug)) {
      setDraftError('The id takes 1–32 lowercase letters, digits or hyphens.');
      return;
    }
    if (instances.some(c => c.slug === instanceSlug)) {
      setDraftError(`This agent already has a “${instanceSlug}” connection for ${name}.`);
      return;
    }
    setDraftError(null);
    const displayName = draft.displayName.trim();
    pinned.save.mutate(
      {
        mcpServerType: type,
        instanceSlug,
        credentials,
        ...(displayName ? { displayName } : {}),
      },
      {
        onSuccess: () => {
          setDraft(null);
          toast.success('Connection added');
        },
      },
    );
  };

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
    <Dialog
      open
      onOpenChange={open => {
        if (!open) onClose();
      }}
      title={name}
      description={
        server
          ? 'Saved on this agent. Its runs use these ahead of each person’s own connection, so add only keys you would share with everyone who can run it.'
          : 'This server is no longer available. Its saved connections can still be tested or removed.'
      }
      className='max-w-xl'
    >
      <div className='flex flex-col gap-3'>
        {instances.map(connection => (
          <div key={connection.id} className='flex flex-col gap-3 rounded-xl bg-muted/40 px-3 py-2'>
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
                  <Button
                    type='button'
                    variant='secondary'
                    size='sm'
                    onClick={() => {
                      pinned.save.reset();
                      setDraft(null);
                      setEditingId(connection.id);
                    }}
                    aria-label={`Edit ${connection.displayName} credentials`}
                    data-track-category='Claw Agents'
                    data-track-name='Agent detail v2: edit agent MCP connection'
                    className='h-6'
                  >
                    Edit
                  </Button>
                )}
                <Button
                  variant='ghost'
                  size='iconSm'
                  type='button'
                  onClick={() => setRemoving(connection)}
                  aria-label={`Remove ${connection.displayName}`}
                  title={`Remove ${connection.displayName}`}
                  data-track-category='Claw Agents'
                  data-track-name='Agent detail v2: remove agent MCP connection'
                  className='flex shrink-0 items-center justify-center size-6'
                >
                  <MultipleCrossCancelDefault className='size-4' aria-hidden />
                </Button>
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
                    { mcpServerType: type, instanceSlug: connection.slug, credentials },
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

        {draft ? (
          <div className='flex flex-col gap-3'>
            <div className='grid grid-cols-2 gap-2'>
              <label
                htmlFor={`${fieldId}-name`}
                className='flex flex-col gap-1 text-xs text-muted-foreground'
              >
                Name
                <Input
                  id={`${fieldId}-name`}
                  className='text-foreground'
                  size='default'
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
                  placeholder={`${name} prod`}
                  data-track-category='Claw Agents'
                  data-track-name='Agent detail v2: connection name input'
                />
              </label>
              <label
                htmlFor={`${fieldId}-id`}
                className='flex flex-col gap-1 text-xs text-muted-foreground'
              >
                Id
                <Input
                  id={`${fieldId}-id`}
                  value={draft.instanceSlug}
                  onChange={event => {
                    const instanceSlug = event.target.value;
                    setDraft(d => d && { ...d, instanceSlug, slugTouched: true });
                  }}
                  placeholder='prod'
                  data-track-category='Claw Agents'
                  data-track-name='Agent detail v2: connection id input'
                  className='font-mono text-foreground'
                />
              </label>
            </div>
            {fields.length === 0 && (
              <p className='text-xs leading-4 text-muted-foreground'>
                {name} needs no credentials. Connecting pins it to this agent.
              </p>
            )}
            <McpConnectForm
              fields={fields}
              isPending={pinned.save.isPending}
              error={draftError ?? saveError}
              onCancel={() => (instances.length === 0 ? onClose() : setDraft(null))}
              onSubmit={submitDraft}
            />
          </div>
        ) : (
          server && (
            <Button
              type='button'
              variant='secondary'
              size='sm'
              onClick={startDraft}
              data-track-category='Claw Agents'
              data-track-name='Agent detail v2: add another agent MCP instance'
              className='h-6 self-start'
            >
              Add another
            </Button>
          )
        )}
      </div>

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
    </Dialog>
  );
}

/**
 * The agent's own MCP credentials (claw v3's agent MCP tab), laid out like the MCP page: every
 * server with its status on this agent. Runs resolve agent → user → global, and one server can
 * hold several named instances. Only shown to editors: every route behind it is
 * owner/contributor/admin.
 */
export function AgentConnectionsTabV2({ agentSlug }: { agentSlug: string }): ReactElement {
  const pinned = useClawAgentMcpConnections(agentSlug);
  const mcp = useClawMcp();
  const { fieldsFor } = useMcpCredentialFields();
  const [query, setQuery] = useState('');
  const [openType, setOpenType] = useState<string | null>(null);

  const servers = useMemo(
    () =>
      (mcp.data?.servers ?? [])
        .filter(s => s.enabled !== false)
        .sort((a, b) => a.name.localeCompare(b.name)),
    [mcp.data?.servers],
  );
  const byType = useMemo(() => {
    const map = new Map<string, AgentMcpConnectionMeta[]>();
    for (const c of pinned.data ?? [])
      map.set(c.mcpServerType, [...(map.get(c.mcpServerType) ?? []), c]);
    return map;
  }, [pinned.data]);

  const sections = useMemo(() => {
    const q = query.trim().toLowerCase();
    const groups = {
      connected: [] as McpServer[],
      available: [] as McpServer[],
      perPerson: [] as McpServer[],
    };
    for (const server of servers) {
      if (q && ![server.name, server.description ?? ''].some(v => v.toLowerCase().includes(q)))
        continue;
      // As in v3: an OAuth connector signs each person in, so there is nothing to pin.
      if (byType.has(server.type)) groups.connected.push(server);
      else if (!server.oauth || fieldsFor(server).length > 0) groups.available.push(server);
      else groups.perPerson.push(server);
    }
    return [
      { key: 'connected', label: 'Connected', servers: groups.connected },
      { key: 'available', label: 'Not connected', servers: groups.available },
      { key: 'per-person', label: 'Each person signs in', servers: groups.perPerson },
    ].filter(section => section.servers.length > 0);
  }, [servers, byType, fieldsFor, query]);

  // A connection whose server was removed or disabled still runs; keep it visible.
  const orphans = useMemo(
    () => [...byType].filter(([type]) => !servers.some(s => s.type === type)),
    [byType, servers],
  );
  const openServer = servers.find(s => s.type === openType);

  const card = (server: McpServer, section: string): ReactElement => {
    const instances = byType.get(server.type) ?? [];
    const perPerson = section === 'per-person';
    return (
      <LibraryCard
        key={server.id}
        icon={<McpServerIcon server={server} size='sm' />}
        name={server.name}
        badge={
          <Pill tone={instances.length > 0 ? 'success' : 'neutral'} size='sm'>
            {instances.length > 1
              ? `${instances.length} connections`
              : instances.length === 1
                ? 'Connected'
                : perPerson
                  ? 'Per person'
                  : 'Not connected'}
          </Pill>
        }
        description={
          instances.length > 0
            ? instances.map(c => c.displayName).join(', ')
            : perPerson
              ? 'Signs in each person with their own account, so nothing is saved on the agent.'
              : (server.description ?? undefined)
        }
        dimmed={perPerson}
        {...(!perPerson && {
          onClick: () => setOpenType(server.type),
          trackName: 'Agent detail v2: open agent MCP connection',
        })}
      />
    );
  };

  const searchBar = (
    <div className='relative'>
      <SearchDefault className='pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground' />
      <input
        value={query}
        onChange={event => setQuery(event.target.value)}
        placeholder='Search MCP servers'
        aria-label='Search MCP servers'
        data-track-category='Claw Agents'
        data-track-name='Agent detail v2: search agent MCP connections'
        className='h-10 w-full rounded-xl border border-border bg-background pl-9 pr-3 text-sm text-foreground placeholder:text-muted-foreground focus:outline-hidden focus:ring-1 focus:ring-ring'
      />
    </div>
  );
  const showOrphans = orphans.length > 0 && !query.trim();
  const opened = openType
    ? {
        type: openType,
        server: openServer,
        name: openServer?.name ?? byType.get(openType)?.[0]?.mcpServerName ?? openType,
      }
    : null;

  return (
    <div className='flex w-full flex-col gap-5'>
      <p className='text-sm leading-5 text-muted-foreground'>
        Credentials saved on this agent. Its runs use them ahead of each person’s own connection, so
        add only keys you would share with everyone who can run it.
      </p>
      <LibraryTabShell
        toolbar={searchBar}
        isLoading={pinned.isPending || mcp.isLoading}
        error={
          pinned.isError || mcp.isError
            ? {
                message: 'Could not load this agent’s connections.',
                onRetry: (): void => {
                  void pinned.refetch();
                  void mcp.refetch();
                },
              }
            : undefined
        }
        emptyState={
          sections.length === 0 && !showOrphans
            ? query.trim()
              ? {
                  icon: '🔍',
                  title: 'No matching MCP servers',
                  description: 'Try a different search.',
                }
              : {
                  icon: '🔌',
                  title: 'No MCP servers yet',
                  description: 'MCP servers you have access to will show up here.',
                }
            : undefined
        }
      >
        <LibrarySections
          sections={[
            ...sections.map(section => ({
              key: section.key,
              label: section.label,
              items: section.servers.map(server => card(server, section.key)),
            })),
            ...(showOrphans
              ? [
                  {
                    key: 'orphans',
                    label: 'Server no longer available',
                    items: orphans.map(([type, instances]) => (
                      <LibraryCard
                        key={type}
                        icon={
                          <McpLogo
                            type={type}
                            name={instances[0]?.mcpServerName ?? type}
                            size='sm'
                          />
                        }
                        name={instances[0]?.mcpServerName ?? type}
                        description={instances.map(c => c.displayName).join(', ')}
                        dimmed
                        onClick={() => setOpenType(type)}
                        trackName='Agent detail v2: open removed agent MCP connection'
                      />
                    )),
                  },
                ]
              : []),
          ]}
        />
      </LibraryTabShell>

      {opened && (
        <ServerConnectionsDialog
          key={opened.type}
          agentSlug={agentSlug}
          type={opened.type}
          name={opened.name}
          server={opened.server}
          onClose={() => setOpenType(null)}
        />
      )}
    </div>
  );
}
