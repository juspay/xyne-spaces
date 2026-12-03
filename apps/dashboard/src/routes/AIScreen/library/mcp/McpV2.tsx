import { ReactElement, useMemo } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import { searchByNameThenDescription } from '../shared/librarySearch';
import { McpServerIcon } from '@/components/ClawAgents/McpServerIcon';
import { useClawMcp, useMcpHealth } from '@/hooks/useClawMcp';
import Tooltip from '@/components/ui/Tooltip';
import { cn } from '@/utils/classNames';
import type { McpServer } from '@/services/claw/clawMcpTypes';
import { groupMcpsByCategory } from '@/services/claw/agentCategory';
import { LibraryCard } from '../shared/components/LibraryCard';
import { LibraryFilterMenu } from '../shared/components/LibraryFilterMenu';
import {
  LibrarySections,
  LibraryTabShell,
  type LibraryEmptyState,
} from '../shared/components/LibraryTabShell';
import { LibraryToolbarPortal } from '../shared/components/LibraryToolbarSlot';
import { useCategoryFilter } from '../shared/hooks/useCategoryFilter';
import { Badge } from '@/components/ui/Badge';
import { SegmentedToggle } from '@/components/ui/SegmentedToggle';
import { GatewayServicesPanel } from './GatewayServicesPanel';

const SLOW_MS = 2000;

const McpHealthDot = ({ connectionId }: { connectionId: string }): ReactElement | null => {
  const { data } = useMcpHealth(connectionId, { check: false });
  if (!data) return null;
  const label = !data.healthy
    ? 'Connection failing'
    : data.latencyMs > SLOW_MS
      ? 'Connection slow'
      : 'Connection healthy';
  return (
    <Tooltip side='top' content={label}>
      <span
        role='img'
        aria-label={label}
        className={cn(
          'size-1.5 shrink-0 rounded-full',
          !data.healthy
            ? 'bg-destructive'
            : data.latencyMs > SLOW_MS
              ? 'bg-warning'
              : 'bg-status-success',
        )}
      />
    </Tooltip>
  );
};

const McpV2 = ({ query }: { query: string }): ReactElement => {
  // In the URL so it survives reloads and the Library header can hide "Add connector".
  const [searchParams, setSearchParams] = useSearchParams();
  const view = searchParams.get('view') === 'gateway' ? 'gateway' : 'connectors';
  const setView = (next: 'connectors' | 'gateway'): void => {
    const params = new URLSearchParams(searchParams);
    if (next === 'gateway') params.set('view', 'gateway');
    else params.delete('view');
    setSearchParams(params, { replace: true });
  };
  const { workspaceId } = useParams<{ workspaceId?: string }>();
  const prefixWs = (path: string): string => (workspaceId ? `/${workspaceId}${path}` : path);
  const { data, isLoading, isError, refetch } = useClawMcp();
  const servers = useMemo(() => data?.servers ?? [], [data]);
  const connections = useMemo(() => data?.connections ?? [], [data]);

  const q = query.trim();
  const searched = useMemo(
    () =>
      searchByNameThenDescription(servers, q, server => ({
        name: server.name,
        description: server.description,
      })),
    [servers, q],
  );

  const { filtered, activeId, setActive, options } = useCategoryFilter({
    items: searched,
    groupBy: groupMcpsByCategory,
  });

  const connectionIdByServerId = useMemo(
    () => new Map(connections.map(c => [c.mcpServerId, c.id])),
    [connections],
  );
  const connectedServerIds = useMemo(
    () => new Set(connections.map(c => c.mcpServerId)),
    [connections],
  );

  const sections = useMemo(() => {
    const connected: McpServer[] = [];
    const available: McpServer[] = [];
    for (const server of filtered) {
      (connectedServerIds.has(server.id) ? connected : available).push(server);
    }
    return [
      { key: 'connected', label: 'Connected', servers: connected },
      { key: 'available', label: 'Available', servers: available },
    ].filter(section => section.servers.length > 0);
  }, [filtered, connectedServerIds]);

  const emptyState: LibraryEmptyState | undefined =
    servers.length === 0
      ? {
          icon: '🔌',
          title: 'No MCP servers yet',
          description: 'MCP servers you have access to will show up here.',
        }
      : sections.length === 0
        ? {
            icon: '🔍',
            title: 'No matching MCP servers',
            description: 'Try a different search or category.',
          }
        : undefined;

  const connectors = (
    <LibraryTabShell
      toolbar={
        <LibraryToolbarPortal>
          <LibraryFilterMenu
            title='Categories'
            options={options}
            activeId={activeId}
            onSelect={setActive}
            trackName='Filter MCP by category'
          />
        </LibraryToolbarPortal>
      }
      isLoading={isLoading}
      error={
        isError
          ? { message: "Couldn't load MCP servers.", onRetry: () => void refetch() }
          : undefined
      }
      emptyState={emptyState}
    >
      <LibrarySections
        sections={sections.map(section => ({
          key: section.key,
          label: section.label,
          items: section.servers.map(server => {
            return (
              <LibraryCard
                key={server.id}
                to={prefixWs(`/ai/library/mcp/${encodeURIComponent(server.type)}`)}
                testId='claw-mcp-card'
                dimmed={server.enabled === false}
                icon={<McpServerIcon server={server} size='sm' />}
                name={server.name}
                statusDot={
                  connectionIdByServerId.has(server.id) ? (
                    <McpHealthDot connectionId={connectionIdByServerId.get(server.id)!} />
                  ) : undefined
                }
                description={server.description ?? undefined}
                meta={
                  server.oauth ? (
                    <Badge variant='secondary' className='px-1.5 py-0 text-[10px] leading-tight'>
                      OAuth
                    </Badge>
                  ) : undefined
                }
              />
            );
          }),
        }))}
      />
    </LibraryTabShell>
  );

  return (
    <div className='flex flex-col gap-5'>
      <SegmentedToggle
        options={[
          { value: 'connectors', label: 'Connectors' },
          { value: 'gateway', label: 'Gateway services' },
        ]}
        value={view}
        onChange={setView}
        className='self-start'
        trackCategory='Claw Agents'
        trackPrefix='MCP view'
      />
      {view === 'gateway' ? <GatewayServicesPanel query={query} /> : connectors}
    </div>
  );
};

export default McpV2;
