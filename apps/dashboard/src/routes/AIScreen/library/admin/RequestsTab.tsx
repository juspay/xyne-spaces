import { useCallback, useMemo, useState, type ReactElement, type ReactNode } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { formatDistanceToNow } from 'date-fns';
import {
  Bot,
  CheckTickCircle,
  Eye02On,
  FilterFunnel,
  LayerTwo,
  MultipleCrossCancelCircle,
  PluginAddonDefault,
} from '@xyne/icons';
import { cn } from '@/utils/classNames';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import Tooltip from '@/components/ui/Tooltip';
import { Skeleton } from '@/components/ui/Skeleton';
import { clawErrorText } from '@/services/claw/clawRequest';
import { clawAdminActionErrorText } from '@/services/claw/clawDevice';
import { useClawAdminAccessQuery } from '@/hooks/useClawAdminAccess';
import {
  approveAgentRequest,
  approveServerPublish,
  listMcpPublishRequests,
  listPendingRequests,
  rejectAgentRequest,
  rejectServerPublish,
  resolveSkillUpdateRequest,
} from '@/services/claw/clawAdminService';
import { getClawAgentDetail } from '@/services/claw/clawAuthAgentsService';
import { getSkillForReview } from '@/services/claw/clawSkillsService';
import { PromptDiff } from '@/components/flowUI/nodes/agent/UpdateAgentCard';
import { connectorDefinition as connectorTemplates } from '../../../../../../../packages/xyne-claw-shared/src/mcp/connector-address';
import { visibleText } from '../../../../../../../packages/xyne-claw-shared/src/flow/job-approval';
import { hasAnyMarker } from '../../../../../../../packages/xyne-claw-shared/src/text-refs';
import { ClawSealedText } from '@/components/ClawDeviceApproval/ClawDeviceApproval';
import type {
  AdminOrgScope,
  AgentRequestItem,
  McpPublishRequest,
} from '@/services/claw/clawAdminTypes';
import { OrgBadge } from './components/AdminTable';
import { FilterSelect } from './components/FilterSelect';
import { TabMessage } from './components/TabMessage';
import { RegistrationFlowDialog } from './components/RegistrationFlowDialog';
import {
  adminAgentsPrefix,
  mcpPublishKey,
  pendingRequestsKey,
  pendingRequestsPrefix,
} from './hooks/adminQueryKeys';
import { clawAgentDetailKey } from '@/hooks/useClawAgentDetail';
import { orgLabel } from './orgLabel';
import { PersonPill } from '../shared/primitives/PersonPill';
import { AdminToolbarPortal } from './components/AdminToolbarSlot';
import { AdminSearchField } from './components/AdminSearchField';
import { HighlightMatch } from './components/HighlightMatch';
import type { AgentRegistration } from './hooks/useAgentRegistration';

type RequestKindTag = 'agent' | 'skill' | 'mcp';

const KIND_OPTIONS = [
  { value: '', label: 'All types', icon: <FilterFunnel className='size-4' aria-hidden /> },
  { value: 'agent', label: 'Agent', icon: <Bot className='size-4' aria-hidden /> },
  { value: 'skill', label: 'Skill', icon: <LayerTwo className='size-4' aria-hidden /> },
  {
    value: 'mcp',
    label: 'MCP connector',
    icon: <PluginAddonDefault className='size-4' aria-hidden />,
  },
];

interface UnifiedRequest {
  key: string;
  kind: RequestKindTag;
  title: string;
  requesterId?: string | null;
  requesterName: string;
  occurredAt?: string | null;
  extra?: string | null;
  orgName?: string | null;
  detail?: ReactNode;
  isDraft?: boolean;
  approveLabel: string;
  approveDisabled?: boolean;
  /** What the approver confirms with their passkey, shown before it's asked for. */
  approveDetail?: ReactNode;
  onApprove: () => void;
  onReject: (note?: string) => void;
  onView?: (() => void) | undefined;
  rejectPlaceholder: string;
  sortAt: number;
}

const relativeTime = (value: string): string => {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return formatDistanceToNow(date, { addSuffix: true });
};

const timestamp = (value: string | null | undefined): number => {
  const parsed = value ? new Date(value).getTime() : Number.NaN;
  return Number.isNaN(parsed) ? Number.MAX_SAFE_INTEGER : parsed;
};

const agentRequestTitle = (request: AgentRequestItem): string =>
  request.targetType === 'skill'
    ? (request.skillName ?? request.skillSlug ?? 'Skill')
    : (request.agentName ?? 'Agent');

interface ProposedAgent {
  description?: string;
  systemPrompt?: string;
  tools?: string[];
  mcps?: string[];
  summary?: string;
}

interface DetailEntry {
  label: string;
  value: string;
  scrollable?: boolean;
}

const asText = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() ? value : undefined;

const asTextList = (value: unknown): string[] | undefined => {
  if (!Array.isArray(value)) return undefined;
  const items = value.filter((v): v is string => typeof v === 'string' && v.trim().length > 0);
  return items.length > 0 ? items : undefined;
};

const parseProposedAgent = (raw: string | null | undefined): ProposedAgent | null => {
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const record = parsed as Record<string, unknown>;
  return {
    ...(asText(record['description'])
      ? { description: asText(record['description']) as string }
      : {}),
    ...(asText(record['systemPrompt'])
      ? { systemPrompt: asText(record['systemPrompt']) as string }
      : {}),
    ...(asTextList(record['tools']) ? { tools: asTextList(record['tools']) as string[] } : {}),
    ...(asTextList(record['mcps']) ? { mcps: asTextList(record['mcps']) as string[] } : {}),
    ...(asText(record['summary']) ? { summary: asText(record['summary']) as string } : {}),
  };
};

const configToolNames = (config: Record<string, unknown>): string[] => {
  const groups = config['tools'];
  if (!groups || typeof groups !== 'object') return [];
  return Object.values(groups as Record<string, unknown>)
    .flatMap(group => (Array.isArray(group) ? (group as unknown[]) : []))
    .filter((name): name is string => typeof name === 'string' && name.length > 0);
};

const DetailShell = ({ children }: { children: ReactNode }): ReactElement => (
  <div className='mt-3 flex flex-col gap-3 rounded-lg border border-border bg-muted/50 p-3'>
    {children}
  </div>
);

const DetailPanel = ({
  entries,
  systemPrompt,
}: {
  entries: DetailEntry[];
  systemPrompt?: string | undefined;
}): ReactElement => (
  <DetailShell>
    {entries.map(entry => (
      <div key={entry.label} className='flex flex-col gap-0.5'>
        <span className='text-xs font-medium text-foreground'>{entry.label}</span>
        <span
          className={cn(
            'whitespace-pre-wrap wrap-break-word text-xs text-muted-foreground',
            entry.scrollable && 'max-h-24 overflow-y-auto',
          )}
        >
          {entry.value}
        </span>
      </div>
    ))}

    {systemPrompt && (
      <div className='flex flex-col gap-0.5'>
        <span className='text-xs font-medium text-foreground'>System prompt</span>
        <ClawSealedText value={systemPrompt}>
          <pre className='max-h-72 overflow-auto whitespace-pre-wrap wrap-break-word text-xs text-muted-foreground'>
            {systemPrompt}
          </pre>
        </ClawSealedText>
      </div>
    )}
  </DetailShell>
);

const ProposedAgentDetail = ({ proposed }: { proposed: ProposedAgent }): ReactElement => {
  const entries: DetailEntry[] = [];
  if (proposed.description) entries.push({ label: 'Description', value: proposed.description });
  if (proposed.tools?.length) {
    entries.push({ label: 'Tools', value: proposed.tools.join(', '), scrollable: true });
  }
  if (proposed.mcps?.length) {
    entries.push({ label: 'MCPs', value: proposed.mcps.join(', '), scrollable: true });
  }
  if (proposed.summary) entries.push({ label: 'Summary', value: proposed.summary });

  return (
    <DetailPanel
      entries={entries}
      {...(proposed.systemPrompt ? { systemPrompt: proposed.systemPrompt } : {})}
    />
  );
};

/** A skill_update proposal: its base and proposed versions, opened in this browser, as a diff. */
const SkillUpdateDetail = ({
  base,
  proposed,
}: {
  base: string | null | undefined;
  proposed: string;
}): ReactElement => (
  <DetailShell>
    {hasAnyMarker([proposed, base]) ? (
      <ClawSealedText value={[proposed, base]} />
    ) : base ? (
      <>
        <PromptDiff before={base} after={proposed} />
        <span className='text-xs text-muted-foreground'>
          The skill keeps its current version until an admin approves this update.
        </span>
      </>
    ) : (
      <pre className='max-h-72 overflow-auto whitespace-pre-wrap wrap-break-word text-xs text-muted-foreground'>
        {proposed}
      </pre>
    )}
  </DetailShell>
);

type SkillForReview = Awaited<ReturnType<typeof getSkillForReview>>;

const skillReviewKey = (slug: string): readonly unknown[] => ['claw', 'skill-review', slug];

/** A skill asked to go global, whole: approving covers the version shown here. */
const SkillReviewDetail = ({ slug }: { slug: string }): ReactElement => {
  const { data, isPending } = useQuery({
    queryKey: skillReviewKey(slug),
    queryFn: () => getSkillForReview(slug),
  });

  if (!data) {
    return (
      <DetailShell>
        {isPending ? (
          <Skeleton className='h-3 w-2/3' />
        ) : (
          <span className='text-xs text-muted-foreground'>Couldn’t load this skill.</span>
        )}
      </DetailShell>
    );
  }

  const { skill, files } = data;
  const texts = [
    { name: 'SKILL.md', content: skill.content },
    ...files.map(f => ({
      name: `${f.relativePath} · ${f.contentType ?? 'text'}, ${f.sizeBytes} bytes`,
      content: f.content,
    })),
  ];
  return (
    <DetailShell>
      <span className='text-xs text-muted-foreground'>
        {visibleText(`${skill.slug}${skill.owner ? ` · owned by ${skill.owner.email}` : ''}`)}
      </span>
      {skill.description && (
        <span className='whitespace-pre-wrap wrap-break-word text-xs text-muted-foreground'>
          {visibleText(skill.description)}
        </span>
      )}
      {texts.map(({ name, content }) => (
        <div key={name} className='flex flex-col gap-0.5'>
          <span className='text-xs font-medium text-foreground'>{visibleText(name)}</span>
          <ClawSealedText value={content}>
            <pre className='max-h-72 overflow-auto whitespace-pre-wrap wrap-break-word text-xs text-muted-foreground'>
              {visibleText(content.replace(/\r\n/g, '\n'))}
            </pre>
          </ClawSealedText>
        </div>
      ))}
    </DetailShell>
  );
};

const ExistingAgentDetail = ({ slug }: { slug: string }): ReactElement => {
  const { data, isPending, isError } = useQuery({
    queryKey: clawAgentDetailKey(slug),
    queryFn: () => getClawAgentDetail(slug),
    staleTime: 5 * 60 * 1000,
  });

  if (isPending) {
    return (
      <DetailShell>
        <Skeleton className='h-3 w-2/3' />
        <Skeleton className='h-3 w-1/2' />
      </DetailShell>
    );
  }

  if (isError || !data) {
    return (
      <DetailShell>
        <span className='text-xs text-muted-foreground'>Couldn’t load this agent.</span>
      </DetailShell>
    );
  }

  const tools = configToolNames(data.config);
  const entries: DetailEntry[] = [];
  if (data.description) entries.push({ label: 'Description', value: data.description });
  if (tools.length) entries.push({ label: 'Tools', value: tools.join(', '), scrollable: true });

  return (
    <DetailPanel
      entries={entries}
      {...(data.systemPrompt ? { systemPrompt: data.systemPrompt } : {})}
    />
  );
};

const connectorDefinition = (server: McpPublishRequest): string =>
  JSON.stringify(
    {
      type: server.type,
      transport: server.transport,
      credentialForm: server.credentialForm,
      launchConfigTemplate: server.launchConfigTemplate,
      httpConfigTemplate: server.httpConfigTemplate,
      healthcheckSpec: server.healthcheckSpec,
      writeToolPolicy: server.writeToolPolicy,
    },
    null,
    2,
  );

/** The URL and headers the admin's passkey approves, exactly as `approveServerPublish` signs them. */
const ConnectorApprovalDetail = ({ server }: { server: McpPublishRequest }): ReactElement => {
  const { url, headers } = connectorTemplates(server.httpConfigTemplate);
  return (
    <DetailPanel
      entries={[
        { label: 'URL', value: url },
        {
          label: 'Headers',
          value: headers.map(([name, value]) => `${name}: ${value}`).join('\n') || 'None',
        },
      ]}
    />
  );
};

const mcpOwnerId = (server: McpPublishRequest): string | null => {
  const owner = (server.connectorMeta ?? {})['ownerUserId'];
  if (typeof owner === 'string' && owner) return owner;
  return server.publishRequestedByUserId ?? null;
};

const mcpOwner = (server: McpPublishRequest): string => mcpOwnerId(server) ?? 'unknown';

const KIND_ICON: Record<RequestKindTag, ReactNode> = {
  agent: <Bot className='size-4' aria-hidden />,
  skill: <LayerTwo className='size-4' aria-hidden />,
  mcp: <PluginAddonDefault className='size-4' aria-hidden />,
};

const KIND_TOOLTIP: Record<RequestKindTag, string> = {
  agent: 'Agent request',
  skill: 'Skill request',
  mcp: 'MCP connector request',
};

const mcpRequestedAt = (server: McpPublishRequest): string | null => {
  const at = (server.connectorMeta ?? {})['publishRequestedAt'] ?? server.publishRequestedAt;
  return typeof at === 'string' ? at : null;
};

export function RequestsTab({
  userId,
  scope,
  orgId,
  orgNamesById,
  showOrgLabels,
  registration,
}: {
  userId: string;
  scope: AdminOrgScope;
  orgId: string | null;
  orgNamesById: Record<string, string>;
  showOrgLabels: boolean;
  registration: AgentRegistration;
}): ReactElement {
  const queryClient = useQueryClient();
  const location = useLocation();
  const navigate = useNavigate();
  const { workspaceId } = useParams<{ workspaceId?: string }>();
  const libraryPath = workspaceId ? `/${workspaceId}/ai/library` : '/ai/library';
  const [rejectingKey, setRejectingKey] = useState<string | null>(null);
  const [rejectNote, setRejectNote] = useState('');
  const [approvingKey, setApprovingKey] = useState<string | null>(null);
  const [kindFilter, setKindFilter] = useState('');
  const [query, setQuery] = useState('');
  const [openDetailKey, setOpenDetailKey] = useState<string | null>(null);

  const agentRequests = useQuery({
    queryKey: pendingRequestsKey(scope),
    queryFn: () => listPendingRequests(userId, scope),
    enabled: Boolean(userId),
  });
  // Connector reviews are an org admin's; an agent admin sees the rest.
  const { isOrgAdmin } = useClawAdminAccessQuery(userId || undefined);
  const mcpRequests = useQuery({
    queryKey: mcpPublishKey(),
    queryFn: () => listMcpPublishRequests(userId),
    enabled: Boolean(userId) && isOrgAdmin,
  });

  const refreshAgents = useCallback((): void => {
    void queryClient.invalidateQueries({ queryKey: pendingRequestsPrefix() });
    void queryClient.invalidateQueries({ queryKey: adminAgentsPrefix(userId) });
  }, [queryClient, userId]);
  const refreshMcp = useCallback((): void => {
    void queryClient.invalidateQueries({ queryKey: mcpPublishKey() });
  }, [queryClient]);

  const closeReject = (): void => {
    setRejectingKey(null);
    setRejectNote('');
  };

  const approveSkill = useMutation({
    mutationFn: async (request: AgentRequestItem) => {
      if (request.requestType === 'skill_update') {
        return resolveSkillUpdateRequest(userId, request.id, 'approve', request.proposedTextKey);
      }
      const shown = queryClient.getQueryData<SkillForReview>(
        skillReviewKey(request.skillSlug ?? ''),
      );
      if (!shown || hasAnyMarker(shown)) throw new Error('View the skill’s details first, then approve it');
      return approveAgentRequest(userId, request.id, {
        updatedAt: shown.skill.updatedAt,
        fileIds: shown.files.map(f => f.id),
      });
    },
    onSuccess: () => {
      toast.success('Skill approved');
      refreshAgents();
    },
    onError: (error, request) => {
      toast.error(clawErrorText(error, 'Approve failed'));
      // It may have changed since it was loaded: show it as it is now.
      void queryClient.invalidateQueries({ queryKey: skillReviewKey(request.skillSlug ?? '') });
    },
  });

  const approveAndSetup = useMutation({
    mutationFn: async ({ requestId, slug }: { requestId: string; slug: string }) => {
      await approveAgentRequest(userId, requestId);
      await registration.startForSlug(userId, slug);
    },
    onSuccess: () => {
      toast.success('Request approved');
      refreshAgents();
    },
    onError: error => toast.error(clawErrorText(error, 'Approval failed')),
  });

  const rejectAgent = useMutation({
    mutationFn: ({ request, note }: { request: AgentRequestItem; note?: string }) =>
      request.requestType === 'skill_update'
        ? resolveSkillUpdateRequest(userId, request.id, 'reject', request.proposedTextKey)
        : rejectAgentRequest(userId, request.id, note),
    onSuccess: () => {
      toast.success('Request rejected');
      closeReject();
      refreshAgents();
    },
    onError: error => toast.error(clawErrorText(error, 'Could not reject the request')),
  });

  const approveMcp = useMutation({
    mutationFn: (server: McpPublishRequest) => approveServerPublish(userId, server),
    onSuccess: () => {
      toast.success('Connector published');
      refreshMcp();
    },
    onError: error => {
      toast.error(clawAdminActionErrorText(error, 'Approve failed'));
      // It may have changed since the list was loaded: show it as it is now.
      refreshMcp();
    },
  });

  const rejectMcp = useMutation({
    mutationFn: ({ serverId, note }: { serverId: string; note?: string }) =>
      rejectServerPublish(userId, serverId, note),
    onSuccess: () => {
      toast.success('Publish request rejected');
      closeReject();
      refreshMcp();
    },
    onError: error => toast.error(clawErrorText(error, 'Could not reject the request')),
  });

  const busy =
    approveSkill.isPending ||
    approveAndSetup.isPending ||
    rejectAgent.isPending ||
    approveMcp.isPending ||
    rejectMcp.isPending;

  const { mutate: runApproveSkill } = approveSkill;
  const { mutate: runApproveAndSetup } = approveAndSetup;
  const { mutate: runRejectAgent } = rejectAgent;
  const { mutate: runApproveMcp } = approveMcp;
  const { mutate: runRejectMcp } = rejectMcp;

  const rows = useMemo<UnifiedRequest[]>(() => {
    const all: UnifiedRequest[] = [];

    for (const request of agentRequests.data ?? []) {
      if (orgId && request.orgId !== orgId) continue;
      const isSkill = request.targetType === 'skill';
      const slug = request.agentSlug ?? null;
      const isDraft = request.requestType === 'agent_create';
      const proposed = isDraft ? parseProposedAgent(request.proposedContent) : null;
      const requester = request.requesterName ?? request.requesterEmail ?? 'Unknown requester';
      all.push({
        key: `agent-${request.id}`,
        kind: isSkill ? 'skill' : 'agent',
        title: agentRequestTitle(request),
        requesterId: request.requesterId,
        requesterName: requester,
        occurredAt: request.createdAt,
        orgName: orgLabel(request.orgId, request.orgName, orgNamesById),
        approveLabel: isSkill ? 'Approve' : 'Approve & Setup',
        approveDisabled: !isSkill && !slug,
        onApprove: () =>
          isSkill
            ? runApproveSkill(request)
            : runApproveAndSetup({ requestId: request.id, slug: slug as string }),
        onReject: note => runRejectAgent({ request, ...(note ? { note } : {}) }),
        ...(request.requestType === 'skill_update' && request.proposedContent
          ? {
              detail: (
                <SkillUpdateDetail base={request.baseContent} proposed={request.proposedContent} />
              ),
            }
          : proposed
            ? { detail: <ProposedAgentDetail proposed={proposed} /> }
            : !isDraft && !isSkill && slug
              ? { detail: <ExistingAgentDetail slug={slug} /> }
              : isSkill && request.skillSlug
                ? { detail: <SkillReviewDetail slug={request.skillSlug} /> }
                : {}),
        isDraft,
        onView:
          !isSkill && !isDraft && slug
            ? (): void => {
                void navigate(`${libraryPath}/agent/${encodeURIComponent(slug)}?tab=persona`, {
                  state: { returnTo: `${location.pathname}${location.search}${location.hash}` },
                });
              }
            : undefined,
        rejectPlaceholder: 'Reason (optional)',
        sortAt: timestamp(request.createdAt),
      });
    }

    for (const server of mcpRequests.data ?? []) {
      const at = mcpRequestedAt(server);
      all.push({
        key: `mcp-${server.id}`,
        kind: 'mcp',
        title: server.name,
        requesterId: mcpOwnerId(server),
        requesterName: mcpOwner(server),
        occurredAt: at,
        extra: null,
        orgName: null,
        detail: (
          <pre className='mt-3 max-h-72 overflow-auto rounded-lg border border-border bg-muted/50 p-2 text-xs text-muted-foreground'>
            {connectorDefinition(server)}
          </pre>
        ),
        approveLabel: 'Approve',
        approveDetail: <ConnectorApprovalDetail server={server} />,
        onApprove: () => runApproveMcp(server),
        onReject: note => runRejectMcp({ serverId: server.id, ...(note ? { note } : {}) }),
        rejectPlaceholder: 'Reason for rejection (shown to the connector author)',
        sortAt: timestamp(at),
      });
    }

    return all.sort((a, b) => b.sortAt - a.sortAt);
  }, [
    agentRequests.data,
    mcpRequests.data,
    orgId,
    orgNamesById,
    libraryPath,
    location.hash,
    location.pathname,
    location.search,
    navigate,
    runApproveSkill,
    runApproveAndSetup,
    runRejectAgent,
    runApproveMcp,
    runRejectMcp,
  ]);

  const byKind = kindFilter ? rows.filter(row => row.kind === kindFilter) : rows;
  const needle = query.trim().toLowerCase();
  const visible = needle
    ? byKind.filter(row => `${row.title} ${row.requesterName}`.toLowerCase().includes(needle))
    : byKind;

  // `isLoading`: a disabled query (connector reviews for an agent admin) never loads.
  const isPending = agentRequests.isPending || mcpRequests.isLoading;
  const isError = agentRequests.isError && mcpRequests.isError;
  const partialError = !isError && (agentRequests.isError || mcpRequests.isError);

  const filterBar = (
    <AdminToolbarPortal>
      <AdminSearchField
        value={query}
        onChange={setQuery}
        placeholder='Search requests'
        ariaLabel='Search requests'
        trackName='Admin: search requests'
        className='w-full'
      />
      <div className='flex flex-wrap items-center justify-end gap-2'>
        <FilterSelect
          ariaLabel='Request type filter'
          icon={<FilterFunnel className='size-4 shrink-0 text-muted-foreground' aria-hidden />}
          value={kindFilter}
          onChange={setKindFilter}
          options={KIND_OPTIONS}
        />
      </div>
    </AdminToolbarPortal>
  );

  const content = isPending ? (
    <Skeleton className='h-24 w-full' />
  ) : isError ? (
    <TabMessage>Couldn’t load pending requests.</TabMessage>
  ) : visible.length === 0 ? (
    <TabMessage>No pending requests.</TabMessage>
  ) : (
    <ul className='flex flex-col gap-2'>
      {visible.map(row => (
        <li key={row.key} className='rounded-xl border border-border px-4 py-3'>
          <div className='flex flex-col gap-1'>
            <div className='flex min-w-0 items-start gap-2'>
              <Tooltip content={KIND_TOOLTIP[row.kind]} side='top'>
                <span className='flex size-5 shrink-0 items-center justify-center text-muted-foreground'>
                  {KIND_ICON[row.kind]}
                </span>
              </Tooltip>

              <div className='flex min-w-0 flex-1 flex-col gap-2'>
                <div className='flex min-w-0 items-center gap-2'>
                  {row.onView ? (
                    <button
                      type='button'
                      onClick={row.onView}
                      className='truncate text-left text-sm font-medium text-foreground hover:underline'
                      data-track-category='Claw Admin'
                      data-track-name='Open requested item'
                    >
                      <HighlightMatch text={row.title} query={query} />
                    </button>
                  ) : (
                    <span className='truncate text-sm font-medium text-foreground'>
                      <HighlightMatch text={row.title} query={query} />
                    </span>
                  )}
                  {row.isDraft && <Badge variant='secondary'>Draft</Badge>}
                  {showOrgLabels && row.orgName && <OrgBadge orgName={row.orgName} />}
                </div>

                <p className='flex min-w-0 flex-wrap items-center gap-1 text-xs text-muted-foreground'>
                  Requested by
                  <PersonPill userId={row.requesterId} name={row.requesterName} />
                  {row.occurredAt && (
                    <>
                      <span aria-hidden>·</span>
                      <Tooltip content={new Date(row.occurredAt).toLocaleString()} side='top'>
                        <span className='cursor-default'>{relativeTime(row.occurredAt)}</span>
                      </Tooltip>
                    </>
                  )}
                </p>

                {row.extra && <p className='text-xs text-muted-foreground'>{row.extra}</p>}
              </div>

              <div className='-my-1 flex shrink-0 items-center gap-1'>
                {row.detail ? (
                  <Tooltip content='View details' side='top'>
                    <Button
                      type='button'
                      variant='ghost'
                      size='icon'
                      aria-label='View details'
                      aria-expanded={openDetailKey === row.key}
                      onClick={() => setOpenDetailKey(prev => (prev === row.key ? null : row.key))}
                      className='size-7 text-muted-foreground hover:text-foreground'
                      data-track-category='Claw Admin'
                      data-track-name='View request details'
                    >
                      <Eye02On className='size-4' />
                    </Button>
                  </Tooltip>
                ) : (
                  <span className='size-7' aria-hidden />
                )}

                {!row.isDraft && (
                  <>
                    <Tooltip content={row.approveLabel} side='top'>
                      <Button
                        type='button'
                        variant='ghost'
                        size='icon'
                        aria-label={row.approveLabel}
                        aria-expanded={row.approveDetail ? approvingKey === row.key : undefined}
                        disabled={busy || row.approveDisabled}
                        onClick={() => {
                          if (!row.approveDetail) return row.onApprove();
                          setRejectingKey(null);
                          setApprovingKey(prev => (prev === row.key ? null : row.key));
                        }}
                        className='size-7 text-muted-foreground hover:text-status-success'
                        data-track-category='Claw Admin'
                        data-track-name={`Approve ${row.kind} request`}
                      >
                        <CheckTickCircle className='size-4' />
                      </Button>
                    </Tooltip>

                    <Tooltip content='Reject request' side='top'>
                      <Button
                        type='button'
                        variant='ghost'
                        size='icon'
                        aria-label='Reject request'
                        disabled={busy}
                        onClick={() => {
                          setRejectNote('');
                          setApprovingKey(null);
                          setRejectingKey(prev => (prev === row.key ? null : row.key));
                        }}
                        className='size-7 text-muted-foreground hover:bg-destructive/10 hover:text-destructive'
                        data-track-category='Claw Admin'
                        data-track-name={`Reject ${row.kind} request`}
                      >
                        <MultipleCrossCancelCircle className='size-4' />
                      </Button>
                    </Tooltip>
                  </>
                )}
              </div>
            </div>
          </div>

          {rejectingKey === row.key && (
            <div className='mt-3 flex flex-wrap items-center gap-2'>
              <Input
                value={rejectNote}
                onChange={event => setRejectNote(event.target.value)}
                placeholder={row.rejectPlaceholder}
                className='min-w-0 flex-1'
                aria-label='Rejection reason'
              />
              <Button
                type='button'
                variant='outline'
                size='sm'
                disabled={busy}
                onClick={() => row.onReject(rejectNote.trim() || undefined)}
                data-track-category='Claw Admin'
                data-track-name='Confirm reject request'
              >
                Confirm reject
              </Button>
            </div>
          )}

          {approvingKey === row.key && row.approveDetail && (
            <>
              {row.approveDetail}
              <Button
                type='button'
                variant='outline'
                size='sm'
                className='mt-2'
                disabled={busy}
                onClick={row.onApprove}
                data-track-category='Claw Admin'
                data-track-name='Confirm approve request'
              >
                Approve with passkey
              </Button>
            </>
          )}

          {openDetailKey === row.key && row.detail}
        </li>
      ))}
    </ul>
  );

  return (
    <div className='flex min-h-0 flex-1 flex-col gap-6 overflow-auto pb-6'>
      <RegistrationFlowDialog
        flow={registration.flow}
        onRun={() => void registration.runStep()}
        onPickPicture={registration.pickPicture}
        onSkipUpload={registration.dismiss}
        onDismiss={registration.dismiss}
        showUploadStep
      />

      {filterBar}

      {partialError && (
        <TabMessage>Some request types couldn’t be loaded. Showing what is available.</TabMessage>
      )}

      {content}
    </div>
  );
}
