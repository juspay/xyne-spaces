import { useMemo, useState, type ReactElement } from 'react';
import { Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { AlertCircle, CheckTickCircle } from '@xyne/icons';
import { useAuth } from '@/hooks/useAuth';
import { useClawAgentMcpConnections } from '@/hooks/useClawAgentMcpConnections';
import { checkAgentMcpHealth } from '@/services/claw/clawMcpService';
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
} from '../../../shared/pickers/mcp/mcpCatalog';
import { useMcpCatalog } from '../../../shared/pickers/mcp/useMcpCatalog';
import { BrowseSubagentsDialog } from '../../../shared/pickers/subagent/BrowseSubagentsDialog';
import {
  disableSubagent,
  isSubagentSelected,
} from '../../../shared/pickers/subagent/subagentCatalog';
import { useSubagentCatalog } from '../../../shared/pickers/subagent/useSubagentCatalog';
import {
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
        className='flex h-6 shrink-0 items-center gap-1 rounded-md bg-muted px-1.5 text-sm leading-5 text-muted-foreground transition-colors hover:bg-muted/70 hover:text-foreground disabled:opacity-60'
      >
        {busy && <Loader2 className='size-3 animate-spin' aria-hidden />}
        Test
      </button>
    </>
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
  // The health route is owner/contributor/admin only, so non-editors never fetch or see it.
  const pinned = useClawAgentMcpConnections(canEdit ? agent.slug : undefined);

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

  const mcpItems = useMemo<DetailListItem[]>(
    () =>
      mcp.entries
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
    [mcp.entries, saved],
  );

  const pinnedItems = useMemo<DetailListItem[]>(
    () =>
      (pinned.data ?? []).map(connection => ({
        key: connection.id,
        iconType: connection.mcpServerType,
        name: connection.displayName,
        description: `${connection.mcpServerName} · ${connection.slug}`,
        actions: <ConnectionTestAction agentSlug={agent.slug} connection={connection} />,
      })),
    [pinned.data, agent.slug],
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
            const entry = mcp.entries.find(candidate => candidate.slug === item.key);
            if (!entry) return;
            tools.commit(
              withCallableAgents(disableMcpEntry(mcp.entries, saved, entry)),
              `${item.name} removed`,
            );
          }}
        />
      </DetailSection>

      {canEdit && (pinned.isPending || pinned.isError || pinnedItems.length > 0) && (
        <DetailSection
          label='Pinned connections'
          info='Credentials saved on this agent. Test checks they still work.'
        >
          {pinned.isError ? (
            <p className='text-sm leading-5 text-destructive'>
              Could not load this agent’s connections.
            </p>
          ) : (
            <DetailListCard
              items={pinnedItems}
              loading={pinned.isPending}
              emptyLabel='No pinned connections.'
              canEdit={false}
              removeLabel={item => `Remove ${item.name}`}
              onRemove={() => undefined}
            />
          )}
        </DetailSection>
      )}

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
