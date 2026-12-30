import { type ReactElement, type ReactNode, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { format, formatDistanceToNow } from 'date-fns';
import { toast } from 'sonner';
import { ChevronBigLeft, DeleteDustbin01, Refresh, Share01, Tools } from '@xyne/icons';
import { cn } from '@/utils/classNames';
import { Skeleton } from '@/components/ui/Skeleton';
import { Button } from '@/components/ui/Button/Button';
import { useAuth } from '@/hooks/useAuth';
import {
  canEditMcpDefinition,
  createMcpConnection,
  deleteMcpConnection,
  deleteMcpServer,
  MCP_EDIT_SAVED_NOTICE,
  mcpConnectorMeta,
  mcpRequiresCredentials,
  requestMcpPublish,
  startMcpOAuth,
} from '@/services/claw/clawMcpService';
import { useClawMcp, useMcpHealth } from '@/hooks/useClawMcp';
import { queryClient } from '@/services/clients/queryClient';
import {
  approveClawDevice,
  clawAdminActionErrorText,
  isClawDeviceNotApproved,
  signedInPasskeyUser,
} from '@/services/claw/clawDevice';
import { McpConnectionDelegations } from './McpConnectionDelegations';
import { useClawUserId } from '@/hooks/useIsAgentAdmin';
import { useClawAdminAccessQuery } from '@/hooks/useClawAdminAccess';
import Tooltip from '@/components/ui/Tooltip';
import { ConfirmDialog } from '@/components/ClawAgents/ConfirmDialog';
import { ClawSealedText } from '@/components/ClawDeviceApproval/ClawDeviceApproval';
import { openOAuthConsent } from '../../shared/pickers/mcp/openOAuthConsent';
import { McpConnectDialog } from './McpConnectDialog';
import { McpDefinitionDialog } from './McpDefinitionDialog';
import { Pill } from '../../shared/primitives/Pill';
import { CopyButton } from '../../shared/primitives/CopyButton';
import { McpLogo } from '../../shared/pickers/mcp/McpLogo';
import { scopeHint, scopeLabel, unapprovedEntry } from '../../shared/pickers/mcp/mcpCatalog';
import { useMcpCatalog } from '../../shared/pickers/mcp/useMcpCatalog';
import { useMcpCredentialFields } from '../../shared/pickers/mcp/useMcpCredentialFields';

const NOTE =
  'Only connect tools you trust. Connectors are created by third-party developers and may change over time.';

function Field({
  label,
  children,
  action,
  single = false,
}: {
  label: string;
  children: ReactNode;
  action?: ReactNode;
  /** Single-line field — fixed 54px box, so neighbours line up exactly. */
  single?: boolean;
}): ReactElement {
  return (
    <div className='flex min-w-0 flex-1 flex-col gap-3'>
      <span className='text-sm font-medium leading-[1.2] tracking-[-0.1px] text-foreground'>
        {label}
      </span>
      <div
        className={cn(
          'flex w-full gap-2 rounded-2xl border border-border bg-card',
          single ? 'h-10 items-center px-3' : 'items-start p-4',
        )}
      >
        <div className='min-w-0 flex-1'>{children}</div>
        {action}
      </div>
    </div>
  );
}

const ClawMcpDetailV2 = (): ReactElement => {
  const navigate = useNavigate();
  const { type, workspaceId } = useParams<{ type?: string; workspaceId?: string }>();
  const libraryPath = workspaceId ? `/${workspaceId}/ai/library` : '/ai/library';

  const {
    entries,
    connectedServerIds,
    orgCoveredServerIds,
    connectionsByServerId,
    loading,
    isError,
    refetch,
  } = useMcpCatalog();
  const { fieldsFor, ensureFieldsFor } = useMcpCredentialFields();
  const { user } = useAuth();
  const clawUserId = useClawUserId();
  const [connecting, setConnecting] = useState(false);
  const [connectError, setConnectError] = useState<string | null>(null);
  const [credentialsOpen, setCredentialsOpen] = useState(false);
  const [definitionOpen, setDefinitionOpen] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [publishing, setPublishing] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const { isOrgAdmin } = useClawAdminAccessQuery(user?.id);
  const mcp = useClawMcp();
  const unapproved = mcp.data?.servers.find(candidate => candidate.type === type);
  const entry =
    entries.find(candidate => candidate.slug === type) ??
    (unapproved ? unapprovedEntry(unapproved) : undefined);
  const server = entry?.server;

  // `httpConfigTemplate` is what a client needs to reach this connector — the
  // url plus whatever headers it expects.
  const config = server?.httpConfigTemplate ?? server?.launchConfigTemplate ?? null;
  const configJson = config ? JSON.stringify(config, null, 2) : null;
  const connected = server ? connectedServerIds.has(server.id) : false;
  const orgCovered = server ? orgCoveredServerIds.has(server.id) : false;
  const credentialFields = fieldsFor(server);
  const connection = server ? connectionsByServerId.get(server.id) : undefined;
  // Only connectors with fields have anything to re-enter; an OAuth connector
  // is re-authorised by connecting again, not by editing a form.
  const canEditCredentials = credentialFields.length > 0;
  const signsIn =
    !!server && (server.oauth || server.type === 'google' || server.type === 'microsoft');
  const meta = server ? mcpConnectorMeta(server) : {};
  // Custom connectors only: a pending or rejected one runs for no one, so there is nothing to
  // connect or check yet.
  const notApproved = !!meta.publishStatus && meta.publishStatus !== 'approved';
  const health = useMcpHealth(connected && !notApproved ? connection?.id : undefined, {
    serverType: server?.type,
  });
  // The live check is signed by this browser's device; an unapproved browser is approved from
  // the Re-check click (the passkey prompt needs one), then checked again.
  const healthNeedsApproval = health.isError && isClawDeviceNotApproved(health.error);
  const recheckHealth = async (): Promise<void> => {
    if (healthNeedsApproval) {
      const failed = await approveClawDevice(signedInPasskeyUser());
      if (failed) {
        toast.error("Couldn't approve this browser, so the connection wasn't checked.");
        return;
      }
    }
    void health.refetch();
  };
  const canEditDefinition = server ? canEditMcpDefinition(server, clawUserId, isOrgAdmin) : false;

  const isPersonal = entry?.scope === 'personal';
  const canRequestPublish =
    isPersonal &&
    !!clawUserId &&
    meta.ownerUserId === clawUserId &&
    meta.publishStatus !== 'pending';

  const handleRequestPublish = async (): Promise<void> => {
    if (!server || !user?.id) return;
    setPublishing(true);
    try {
      await requestMcpPublish(user.id, server.id);
      setNotice('Sent to an org admin for review.');
      refetch();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not request publish.');
    } finally {
      setPublishing(false);
    }
  };

  const handleDelete = async (): Promise<void> => {
    if (!server || !user?.id) return;
    setDeleting(true);
    try {
      await deleteMcpServer(user.id, server.id);
      refetch();
      void navigate(`${libraryPath}?tab=mcp`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not delete this connector.');
      setDeleting(false);
      setDeleteOpen(false);
    }
  };

  const handleDisconnect = async (): Promise<void> => {
    if (!connection || !user?.id) return;
    setConnectError(null);
    setConnecting(true);
    try {
      await deleteMcpConnection(user.id, connection.id);
      refetch();
    } catch (err) {
      setConnectError(err instanceof Error ? err.message : 'Could not disconnect. Try again.');
    } finally {
      setConnecting(false);
    }
  };

  /**
   * Same branch order claw's own MCP page uses: OAuth connectors redirect to
   * consent, and anything else with no
   * credential form is created outright. Credential-form connectors are not
   * handled here — see the note rendered beside the button.
   */
  const handleConnect = async (): Promise<void> => {
    if (!server || !user?.id) return;
    setConnectError(null);

    // Credential connectors collect their fields first; everything else can
    // connect straight away. Re-resolved here rather than trusting the render
    // pass, so a click before the registry lands still opens the form.
    if (mcpRequiresCredentials(server, await ensureFieldsFor(server))) {
      setCredentialsOpen(true);
      return;
    }

    setConnecting(true);
    try {
      if (signsIn) {
        openOAuthConsent(await startMcpOAuth(user.id, server.type));
        return;
      } else {
        await createMcpConnection(user.id, server);
        refetch();
      }
    } catch (err) {
      setConnectError(clawAdminActionErrorText(err, 'Could not connect. Try again.'));
    } finally {
      setConnecting(false);
    }
  };

  return (
    <div className='h-full overflow-y-auto no-scrollbar' data-component='ClawMcpDetailV2'>
      <div className='mx-auto flex w-full max-w-[800px] flex-col gap-6 px-6 pb-6'>
        <div className='bg-background sticky top-0 z-10 flex flex-col gap-6 pb-3 pt-6'>
          <button
            type='button'
            onClick={() => void navigate(`${libraryPath}?tab=mcp`)}
            data-track-category='Claw Agents'
            data-track-name='MCP detail v2: back'
            className='flex h-7 w-fit shrink-0 items-center rounded-[10px] pr-2 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground'
          >
            <span className='flex h-7 w-[22px] shrink-0 items-center justify-center'>
              <ChevronBigLeft className='size-4' aria-hidden />
            </span>
            <span className='text-base font-semibold leading-6 tracking-[-0.32px] text-foreground'>
              MCP
            </span>
          </button>
        </div>

        {loading || (!entry && mcp.isLoading) ? (
          <div className='flex w-full flex-col gap-4'>
            <Skeleton className='size-10 rounded-xl' />
            <Skeleton className='h-6 w-52' />
            <Skeleton className='h-4 w-80' />
            <Skeleton className='h-32 w-full rounded-2xl' />
          </div>
        ) : isError || !entry ? (
          <p className='py-16 text-center text-sm text-muted-foreground'>
            Couldn&apos;t load this connector.
          </p>
        ) : (
          <>
            <div className='flex w-full items-start gap-3'>
              <McpLogo type={entry.iconType} name={entry.label} size='md' />

              <div className='flex min-w-0 flex-1 flex-col gap-0.5 overflow-hidden'>
                <div className='flex min-w-0 items-center gap-2'>
                  <span className='truncate text-sm font-semibold leading-[22px] text-foreground'>
                    {entry.label}
                  </span>
                  <Tooltip
                    content={
                      isPersonal && meta.publishStatus === 'pending'
                        ? 'Waiting for an admin to approve it for the workspace.'
                        : scopeHint(entry.scope)
                    }
                    side='top'
                  >
                    <span className='flex'>
                      {isPersonal && meta.publishStatus === 'pending' ? (
                        <Pill tone='warning'>Pending review</Pill>
                      ) : isPersonal && meta.publishStatus === 'rejected' ? (
                        <Pill tone='danger'>Rejected</Pill>
                      ) : (
                        <Pill tone={entry.scope === 'global' ? 'success' : 'neutral'}>
                          {scopeLabel(entry.scope)}
                        </Pill>
                      )}
                    </span>
                  </Tooltip>
                  {server && (
                    <Tooltip
                      content={
                        connected
                          ? 'Runs with the key you connected.'
                          : orgCovered
                            ? 'Runs with a key your organisation shares. Connect your own to use it instead.'
                            : 'Needs a key before this connector can do anything.'
                      }
                      side='top'
                    >
                      <span className='flex'>
                        <Pill tone={connected || orgCovered ? 'success' : 'neutral'}>
                          {connected
                            ? 'Connected'
                            : orgCovered
                              ? 'Available via org'
                              : 'Not connected'}
                        </Pill>
                      </span>
                    </Tooltip>
                  )}
                  {server?.enabled === false && <Pill tone='neutral'>Inactive</Pill>}
                </div>

                <p className='text-xs leading-[22px] text-foreground/80 opacity-70'>
                  {entry.description || 'No description added'}
                </p>
              </div>

              {server && (
                <div className='flex shrink-0 flex-col items-end gap-1'>
                  <div className='flex items-center gap-2'>
                    {canEditDefinition && (
                      <Button
                        size='sm'
                        variant='ghost'
                        onClick={(): void => setDefinitionOpen(true)}
                        data-track-category='Claw MCP'
                        data-track-name='EditMcpDefinition'
                      >
                        Edit definition
                      </Button>
                    )}
                    {canRequestPublish && (
                      <Button
                        size='sm'
                        variant='outline'
                        onClick={(): void => void handleRequestPublish()}
                        disabled={publishing}
                        data-track-category='Claw MCP'
                        data-track-name='RequestMcpPublish'
                      >
                        <Share01 className='size-3.5' aria-hidden />
                        {publishing
                          ? 'Sending…'
                          : meta.publishStatus === 'rejected'
                            ? 'Request again'
                            : 'Request publish'}
                      </Button>
                    )}
                    {connected && canEditCredentials && (
                      <Button
                        size='sm'
                        variant='outline'
                        onClick={(): void => setCredentialsOpen(true)}
                        disabled={connecting}
                        data-track-category='Claw MCP'
                        data-track-name='EditMcpCredentials'
                      >
                        Edit credentials
                      </Button>
                    )}
                    {connected ? (
                      <Button
                        size='sm'
                        variant='outline'
                        onClick={(): void => void handleDisconnect()}
                        disabled={connecting || !connection}
                        data-track-category='Claw MCP'
                        data-track-name='DisconnectMcp'
                      >
                        {connecting ? 'Disconnecting…' : 'Disconnect'}
                      </Button>
                    ) : (
                      <Button
                        size='sm'
                        onClick={(): void => void handleConnect()}
                        disabled={connecting || server.enabled === false || notApproved}
                        data-track-category='Claw MCP'
                        data-track-name='ConnectMcp'
                      >
                        {connecting ? 'Connecting…' : orgCovered ? 'Use your own key' : 'Connect'}
                      </Button>
                    )}
                  </div>
                  {notApproved && !connected && (
                    <span className='max-w-[260px] text-right text-[11px] leading-4 text-muted-foreground'>
                      {meta.publishStatus === 'rejected'
                        ? 'An admin declined this connector, so it can’t be connected.'
                        : 'You can connect it once an admin approves it.'}
                    </span>
                  )}
                  {connectError && (
                    <span className='max-w-[260px] text-right text-[11px] leading-4 text-destructive'>
                      {connectError}
                    </span>
                  )}
                  {notice && (
                    <span className='max-w-[260px] text-right text-[11px] leading-4 text-muted-foreground'>
                      {notice}
                    </span>
                  )}
                </div>
              )}
            </div>

            {isPersonal && meta.publishStatus === 'rejected' && (
              <div className='w-full text-xs leading-4 text-muted-foreground'>
                An admin declined this request
                {meta.publishReviewNote ? ': ' : '.'}
                <ClawSealedText value={meta.publishReviewNote}>
                  {meta.publishReviewNote}
                </ClawSealedText>
              </div>
            )}

            {connected && connection && !notApproved && (
              <div className='flex w-full flex-wrap items-center gap-2 text-xs text-muted-foreground'>
                {health.isFetching ? (
                  <span>Connected, checking…</span>
                ) : healthNeedsApproval ? (
                  <span>Approve this browser to check this connection.</span>
                ) : health.isError ? (
                  <span className='text-destructive'>Couldn&apos;t check this connection.</span>
                ) : health.data ? (
                  <span className={health.data.healthy ? undefined : 'text-destructive'}>
                    {health.data.healthy
                      ? `Healthy · ${health.data.latencyMs} ms`
                      : `Needs attention: ${health.data.message}`}
                    {' · checked '}
                    {formatDistanceToNow(health.dataUpdatedAt, { addSuffix: true })}
                  </span>
                ) : null}
                <Button
                  size='sm'
                  variant='ghost'
                  onClick={(): void => void recheckHealth()}
                  disabled={health.isFetching}
                  data-track-category='Claw MCP'
                  data-track-name='RecheckMcpHealth'
                >
                  <Refresh className='size-3.5' aria-hidden />
                  {healthNeedsApproval ? 'Approve and check' : 'Re-check'}
                </Button>
                {health.data?.healthy === false && canEditCredentials && (
                  <Button
                    size='sm'
                    variant='outline'
                    onClick={(): void => setCredentialsOpen(true)}
                    data-track-category='Claw MCP'
                    data-track-name='FixMcpCredentials'
                  >
                    Update credentials
                  </Button>
                )}
                {health.data?.healthy === false && signsIn && (
                  <Button
                    size='sm'
                    variant='outline'
                    onClick={(): void => void handleConnect()}
                    disabled={connecting}
                    data-track-category='Claw MCP'
                    data-track-name='ReconnectMcp'
                  >
                    Reconnect
                  </Button>
                )}
              </div>
            )}

            {connected && server && <McpConnectionDelegations serverType={server.type} />}

            {server && (
              <div className='flex w-full items-start gap-3'>
                <Field
                  single
                  label='End Point'
                  {...(server.url
                    ? {
                        action: (
                          <CopyButton
                            value={server.url}
                            label='Copy endpoint'
                            trackName='MCP detail v2: copy endpoint'
                          />
                        ),
                      }
                    : {})}
                >
                  {server.url ? (
                    <p className='truncate text-sm font-normal leading-5 text-foreground/80'>
                      {server.url}
                    </p>
                  ) : (
                    // stdio connectors are launched as a process, so there's no URL.
                    <p className='truncate text-sm font-normal leading-5 text-muted-foreground'>
                      Launched locally — no endpoint
                    </p>
                  )}
                </Field>

                <Field single label='Transport'>
                  <p className='truncate text-sm font-normal leading-5 text-muted-foreground'>
                    {server.transport || 'stdio'}
                  </p>
                </Field>
              </div>
            )}

            {configJson && (
              <Field
                label='Configuration'
                action={
                  <CopyButton
                    value={configJson}
                    label='Copy configuration'
                    trackName='MCP detail v2: copy configuration'
                  />
                }
              >
                <pre className='w-full overflow-x-auto whitespace-pre-wrap wrap-break-word font-mono text-xs leading-5 text-foreground/80'>
                  {configJson}
                </pre>
              </Field>
            )}

            {entry.tools.length > 0 && (
              <div className='flex w-full flex-col gap-2'>
                <div className='flex items-center gap-1.5'>
                  <Tools className='size-[11px] shrink-0 text-muted-foreground' aria-hidden />
                  <span className='text-xs font-medium uppercase tracking-[0.06em] text-muted-foreground'>
                    Tools ({entry.tools.length})
                    {connection &&
                      ` · Connected ${format(new Date(connection.createdAt), 'd MMM yyyy')}`}
                  </span>
                </div>
                <div className='flex flex-wrap gap-1.5'>
                  {entry.tools.map(tool => (
                    <span
                      key={tool.slug}
                      title={tool.description || tool.name}
                      className='flex items-center gap-1.5 rounded-full border border-border bg-muted/40 px-2.5 py-1 text-[12px] leading-4 text-muted-foreground'
                    >
                      {tool.riskLevel !== 'read' && (
                        <span className='size-1.5 shrink-0 rounded-full bg-destructive' />
                      )}
                      {tool.name}
                    </span>
                  ))}
                </div>
                {entry.tools.some(tool => tool.riskLevel !== 'read') && (
                  <p className='text-[11px] leading-4 text-muted-foreground'>
                    A red dot marks tools that can change data.
                  </p>
                )}
              </div>
            )}

            <p className='w-full text-xs font-normal leading-4 tracking-[-0.24px] text-muted-foreground'>
              Note: {NOTE}
            </p>

            {server && canEditDefinition && (
              <div className='flex w-full items-center justify-between gap-4 rounded-2xl border border-destructive/30 p-4'>
                <div className='flex min-w-0 flex-col gap-0.5'>
                  <span className='text-sm font-medium text-foreground'>Delete connector</span>
                  <span className='text-xs leading-4 text-muted-foreground'>
                    Removes it for everyone who uses it.
                  </span>
                </div>
                <Button
                  size='sm'
                  variant='destructive'
                  onClick={(): void => setDeleteOpen(true)}
                  data-track-category='Claw MCP'
                  data-track-name='DeleteMcpConnector'
                >
                  <DeleteDustbin01 className='size-3.5' aria-hidden />
                  Delete
                </Button>
              </div>
            )}
          </>
        )}
      </div>

      <ConfirmDialog
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        title={`Delete ${entry?.label ?? 'connector'}?`}
        description={
          entry && entry.usageCount > 0
            ? `${entry.usageCount} ${entry.usageCount === 1 ? 'agent uses' : 'agents use'} this connector and will lose its tools. This cannot be undone.`
            : 'Agents that use this connector will lose its tools. This cannot be undone.'
        }
        confirmLabel='Delete'
        danger
        loading={deleting}
        onConfirm={(): void => void handleDelete()}
        trackCategory='Claw MCP'
      />

      {server && user?.id && (
        <McpConnectDialog
          server={server}
          iconType={entry?.iconType ?? server.type}
          label={entry?.label ?? server.name}
          {...(entry?.description ? { description: entry.description } : {})}
          userId={user.id}
          open={credentialsOpen}
          onOpenChange={setCredentialsOpen}
          onConnected={(): void => {
            refetch();
            void queryClient.invalidateQueries({ queryKey: ['claw-mcp-health'] });
          }}
        />
      )}

      {server && user?.id && canEditDefinition && (
        <McpDefinitionDialog
          server={server}
          label={entry?.label ?? server.name}
          userId={user.id}
          open={definitionOpen}
          onOpenChange={setDefinitionOpen}
          onSaved={(queuedForReview): void => {
            setNotice(queuedForReview ? MCP_EDIT_SAVED_NOTICE : 'Definition updated.');
            refetch();
          }}
        />
      )}
    </div>
  );
};

export default ClawMcpDetailV2;
