import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { cn } from '../../../utils/classNames';
import type { FlowComponent } from '@xyne/shared';
import { useAuth } from '../../../hooks/useAuth';
import { Button, buttonVariants } from '../../ui/Button/Button';
import { useMcpCatalog } from '../../../routes/AIScreen/library/shared/pickers/mcp/useMcpCatalog';
import { useMcpCredentialFields } from '../../../routes/AIScreen/library/shared/pickers/mcp/useMcpCredentialFields';
import { McpLogo } from '../../../routes/AIScreen/library/shared/pickers/mcp/McpLogo';
import { McpConnectDialog } from '../../../routes/AIScreen/library/mcp/detail/McpConnectDialog';
import { openOAuthConsent } from '../../../routes/AIScreen/library/shared/pickers/mcp/openOAuthConsent';
import {
  createMcpConnection,
  mcpRequiresCredentials,
  startMcpOAuth,
} from '../../../services/claw/clawMcpService';
import { clawAdminActionErrorText } from '../../../services/claw/clawDevice';
import type { McpServer } from '../../../services/claw/clawMcpTypes';
import { CardShell } from './cardPrimitives';

/**
 * Connector suggestions inside a conversation, each row connectable in place.
 *
 * Display text comes from props (frozen when the card was posted), but the
 * server row used to CONNECT is resolved live from the catalog by `serverType`.
 * A card sitting in an old thread therefore still connects the right thing, and
 * shows the real current connected state rather than the one captured at post
 * time.
 */
interface McpSuggestItem {
  serverType: string;
  name: string;
  description?: string;
  connected?: boolean;
}

// global.css paints every anchor inside message content link-blue and
// underlined; these are buttons by intent, not links in prose.
const LINK_BUTTON = 'text-foreground! no-underline! hover:text-foreground!';

interface McpSuggestProps {
  title?: string;
  reason?: string;
  connectors?: McpSuggestItem[];
  browseAll?: boolean;
  totalCount?: number;
}

export const McpSuggestNode: React.FC<{ node: FlowComponent; children?: React.ReactNode }> = ({
  node,
}) => {
  const props = node.props as McpSuggestProps | undefined;
  const { user } = useAuth();
  const { entries, connectedServerIds, refetch } = useMcpCatalog();
  const { ensureFieldsFor } = useMcpCredentialFields();
  const [busyType, setBusyType] = useState<string | null>(null);
  const [failed, setFailed] = useState<{ serverType: string; text: string } | null>(null);
  const [credentialsFor, setCredentialsFor] = useState<McpServer | null>(null);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const connectedKey = [...params.keys()].find(key => key.endsWith('_connected'));
    if (!connectedKey || params.get(connectedKey) !== 'true') return;
    refetch();
  }, [refetch]);

  // Older cards may offer Spaces, which is always connected.
  const connectors = (props?.connectors ?? []).filter(c => !c.serverType.startsWith('xyne-spaces'));
  if (connectors.length === 0) return null;

  const serverFor = (serverType: string): McpServer | undefined =>
    entries.find(entry => entry.server?.type === serverType)?.server;

  const handleConnect = async (serverType: string): Promise<void> => {
    const server = serverFor(serverType);
    if (!server || !user?.id) return;
    setFailed(null);

    // Resolved from the registry, not the connector's DB columns: those are
    // unset in some environments and the form would be skipped entirely.
    if (mcpRequiresCredentials(server, await ensureFieldsFor(server))) {
      setCredentialsFor(server);
      return;
    }

    setBusyType(serverType);
    try {
      if (server.oauth || server.type === 'google' || server.type === 'microsoft') {
        openOAuthConsent(await startMcpOAuth(user.id, server.type));
        return;
      } else {
        await createMcpConnection(user.id, server.id);
        refetch();
      }
    } catch (err) {
      setFailed({
        serverType,
        text: clawAdminActionErrorText(err, 'Could not connect. Try again.'),
      });
    } finally {
      setBusyType(null);
    }
  };

  return (
    <CardShell style={node.style}>
      <div className='flex flex-col gap-4 rounded-b-[11px] border-b border-border bg-card/80 px-3 pb-4 pt-3'>
        <div className='flex h-6 items-center gap-2 pl-1'>
          <span className='min-w-0 truncate text-sm font-medium leading-5 tracking-[-0.5px] text-muted-foreground'>
            {props?.title ?? 'Connectors that could help'}
          </span>
          {props?.browseAll && (
            <span
              title='Shows connectors you have connected yourself. Your organization may already provide others.'
              className='shrink-0 rounded-full border border-border px-2 py-0.5 text-[11px] font-medium leading-4 text-muted-foreground'
            >
              Personal
            </span>
          )}
        </div>

        <div className='flex flex-col'>
          {connectors.map(item => {
            const server = serverFor(item.serverType);
            const isConnected = server
              ? connectedServerIds.has(server.id)
              : (item.connected ?? false);
            const entry = entries.find(e => e.server?.type === item.serverType);

            return (
              <div
                key={item.serverType}
                className='-mx-1 flex items-center gap-3 rounded-xl px-2 py-2.5 hover:bg-foreground/4'
              >
                <Link
                  to={`/ai/library/mcp/${encodeURIComponent(item.serverType)}`}
                  className={cn('flex min-w-0 flex-1 items-start gap-2', LINK_BUTTON)}
                  data-track-category='Claw MCP'
                  data-track-name='ViewMcpFromCard'
                >
                  <McpLogo type={entry?.iconType ?? item.serverType} name={item.name} size='sm' />
                  <div className='flex min-w-0 flex-1 flex-col'>
                    <span className='truncate text-sm font-medium leading-5 text-foreground'>
                      {item.name}
                    </span>
                    {item.description && (
                      <span className='truncate text-xs leading-5 text-muted-foreground'>
                        {item.description}
                      </span>
                    )}
                    {failed?.serverType === item.serverType && (
                      <span className='text-xs leading-5 text-destructive'>{failed.text}</span>
                    )}
                  </div>
                </Link>

                {isConnected ? (
                  <span className='flex shrink-0 items-center gap-1.5 rounded-lg px-2 py-1 text-xs font-medium leading-5 text-status-success'>
                    <span
                      className='size-[6px] shrink-0 rounded-full bg-status-success'
                      aria-hidden
                    />
                    Connected
                  </span>
                ) : (
                  <Button
                    size='sm'
                    variant='outline'
                    className='h-7 shrink-0 rounded-lg px-2.5 text-sm font-medium'
                    disabled={!server || busyType === item.serverType}
                    onClick={(): void => void handleConnect(item.serverType)}
                    data-track-category='Claw MCP'
                    data-track-name='ConnectSuggestedMcp'
                  >
                    {busyType === item.serverType ? 'Connecting…' : 'Connect'}
                  </Button>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {props?.browseAll && (
        <div className='flex items-center justify-between gap-3 px-4 py-3'>
          <span className='min-w-0 truncate text-xs leading-5 text-muted-foreground'>
            {props.totalCount !== undefined && props.totalCount > connectors.length
              ? `${props.totalCount} connectors available`
              : 'All connectors'}
          </span>
          <Link
            to='/ai/library?tab=mcp'
            className={cn(
              buttonVariants({ variant: 'ghost', size: 'sm' }),
              'h-7 shrink-0 rounded-[10px] px-2.5 text-sm font-medium',
              LINK_BUTTON,
            )}
            data-track-category='Claw MCP'
            data-track-name='BrowseMcpLibrary'
          >
            Browse MCPs
          </Link>
        </div>
      )}

      {credentialsFor && user?.id && (
        <McpConnectDialog
          server={credentialsFor}
          iconType={credentialsFor.type}
          label={credentialsFor.name}
          {...(credentialsFor.description ? { description: credentialsFor.description } : {})}
          userId={user.id}
          open={!!credentialsFor}
          onOpenChange={(open): void => {
            if (!open) setCredentialsFor(null);
          }}
          onConnected={refetch}
        />
      )}
    </CardShell>
  );
};
