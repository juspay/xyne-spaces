import { useCallback, useMemo, useState, type ReactElement, type ReactNode } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Box } from 'lucide-react';
import { formatDistanceToNow } from 'date-fns';
import {
  Bot,
  CheckTickCircle,
  Eye02On,
  FilterFunnel,
  GitBranch,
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
import {
  approveAgentRequest,
  approveMcpEdit,
  approveServerPublish,
  approveWorkflowGlobalRequest,
  listMcpEditRequests,
  listMcpPublishRequests,
  listPendingRequests,
  listWorkflowGlobalRequests,
  rejectAgentRequest,
  rejectMcpEdit,
  rejectServerPublish,
  rejectWorkflowGlobalRequest,
} from '@/services/claw/clawAdminService';
import { listMcpServers } from '@/services/claw/clawMcpService';
import {
  approveSandboxEnvironmentRequest,
  listSandboxEnvironmentRequests,
  OWN_SANDBOX_REQUEST_TEXT,
  sandboxAdminActionErrorText,
  personLabel,
  rejectSandboxEnvironmentRequest,
  type SandboxEnvironmentRequestDetail,
} from '@/services/claw/sandboxEnvironmentRequestsService';
import { getClawAgentDetail, getClawUser } from '@/services/claw/clawAuthAgentsService';
import type {
  AdminOrgScope,
  AgentRequestItem,
  McpEditRequest,
  McpPublishRequest,
} from '@/services/claw/clawAdminTypes';
import { OrgBadge } from './components/AdminTable';
import { FilterSelect } from './components/FilterSelect';
import { TabMessage } from './components/TabMessage';
import { RegistrationFlowDialog } from './components/RegistrationFlowDialog';
import { SANDBOX_PROFILES_KEY } from '../../environments/useSandboxProfiles';
import { SandboxRequestDetail } from './components/SandboxRequestDetail';
import {
  adminAgentsPrefix,
  mcpEditKey,
  mcpPublishKey,
  pendingRequestsKey,
  pendingRequestsPrefix,
  sandboxEnvironmentRequestsKey,
  sandboxEnvironmentRequestsPrefix,
  workflowRequestsKey,
} from './hooks/adminQueryKeys';
import { clawAgentDetailKey } from '@/hooks/useClawAgentDetail';
import { orgLabel } from './orgLabel';
import {
  READ_BEFORE_APPROVING_TEXT,
  sandboxApproveStep,
  type ShownSandboxRequest,
} from './sandboxApproval';
import { PersonPill } from '../shared/primitives/PersonPill';
import { AdminToolbarPortal } from './components/AdminToolbarSlot';
import { AdminSearchField } from './components/AdminSearchField';
import { HighlightMatch } from './components/HighlightMatch';
import type { AgentRegistration } from './hooks/useAgentRegistration';

type RequestKindTag = 'agent' | 'skill' | 'mcp' | 'mcpEdit' | 'workflow' | 'sandbox';

const KIND_OPTIONS = [
  { value: '', label: 'All types', icon: <FilterFunnel className='size-4' aria-hidden /> },
  { value: 'agent', label: 'Agent', icon: <Bot className='size-4' aria-hidden /> },
  { value: 'skill', label: 'Skill', icon: <LayerTwo className='size-4' aria-hidden /> },
  {
    value: 'mcp',
    label: 'MCP connector',
    icon: <PluginAddonDefault className='size-4' aria-hidden />,
  },
  {
    value: 'mcpEdit',
    label: 'Connector edit',
    icon: <PluginAddonDefault className='size-4' aria-hidden />,
  },
  { value: 'workflow', label: 'Workflow', icon: <GitBranch className='size-4' aria-hidden /> },
  { value: 'sandbox', label: 'Sandbox environment', icon: <Box className='size-4' aria-hidden /> },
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
  /** Why Approve is off, or why it opened the row; shown in the row (a disabled button shows no tooltip). */
  approveNote?: string | null;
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
            'wrap-break-word text-xs text-muted-foreground',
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
        <pre className='max-h-72 overflow-auto whitespace-pre-wrap wrap-break-word text-xs text-muted-foreground'>
          {systemPrompt}
        </pre>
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

const mcpOwnerId = (server: McpPublishRequest): string | null => {
  const owner = (server.connectorMeta ?? {})['ownerUserId'];
  if (typeof owner === 'string' && owner) return owner;
  return server.publishRequestedByUserId ?? null;
};

const mcpOwner = (server: McpPublishRequest): string => mcpOwnerId(server) ?? 'unknown';

const EDIT_FIELDS: [string, string][] = [
  ['name', 'Name'],
  ['description', 'Description'],
  ['url', 'URL'],
  ['transport', 'Transport'],
  ['credentialForm', 'Credential form'],
  ['launchConfigTemplate', 'Launch config'],
  ['httpConfigTemplate', 'HTTP config'],
];

const asDisplay = (value: unknown): string =>
  value === null || value === undefined || value === ''
    ? '(none)'
    : typeof value === 'string'
      ? value
      : JSON.stringify(value, null, 2);

const McpEditDetail = ({
  request,
  live,
}: {
  request: McpEditRequest;
  live: Record<string, unknown> | undefined;
}): ReactElement => {
  const before = { ...live, ...request.mcpServer } as Record<string, unknown>;
  const changed = EDIT_FIELDS.filter(
    ([key]) =>
      key in request.proposedFields &&
      asDisplay(request.proposedFields[key]) !== asDisplay(before[key]),
  );
  return (
    <DetailShell>
      {changed.length === 0 && (
        <span className='text-xs text-muted-foreground'>No visible field changes.</span>
      )}
      {changed.map(([key, label]) => (
        <div key={key} className='flex flex-col gap-0.5'>
          <span className='text-xs font-medium text-foreground'>{label}</span>
          <pre className='max-h-40 overflow-auto whitespace-pre-wrap wrap-break-word text-xs text-muted-foreground'>
            {asDisplay(before[key])}
            {'\n→ '}
            <span className='text-foreground'>{asDisplay(request.proposedFields[key])}</span>
          </pre>
        </div>
      ))}
    </DetailShell>
  );
};

const KIND_ICON: Record<RequestKindTag, ReactNode> = {
  agent: <Bot className='size-4' aria-hidden />,
  skill: <LayerTwo className='size-4' aria-hidden />,
  mcp: <PluginAddonDefault className='size-4' aria-hidden />,
  mcpEdit: <PluginAddonDefault className='size-4' aria-hidden />,
  workflow: <GitBranch className='size-4' aria-hidden />,
  sandbox: <Box className='size-4' aria-hidden />,
};

const KIND_TOOLTIP: Record<RequestKindTag, string> = {
  agent: 'Agent request',
  skill: 'Skill request',
  mcp: 'MCP connector request',
  mcpEdit: 'Connector edit request',
  workflow: 'Workflow request',
  sandbox: 'Sandbox environment request',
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
  const [kindFilter, setKindFilter] = useState('');
  const [query, setQuery] = useState('');
  const [openDetailKey, setOpenDetailKey] = useState<string | null>(null);
  // The open sandbox request as it is drawn now (null while it is read), and the row Approve opened instead of approving.
  const [shownSandbox, setShownSandbox] = useState<ShownSandboxRequest>(null);
  const [openedByApprove, setOpenedByApprove] = useState<string | null>(null);

  const agentRequests = useQuery({
    queryKey: pendingRequestsKey(scope),
    queryFn: () => listPendingRequests(userId, scope),
    enabled: Boolean(userId),
  });
  const mcpRequests = useQuery({
    queryKey: mcpPublishKey(),
    queryFn: () => listMcpPublishRequests(userId),
    enabled: Boolean(userId),
  });
  const mcpEdits = useQuery({
    queryKey: mcpEditKey(),
    queryFn: () => listMcpEditRequests(userId),
    enabled: Boolean(userId),
  });
  // Edit requests carry only the proposer's claw id; resolve names the same way the People tab does.
  const proposerIds = [...new Set((mcpEdits.data ?? []).map(r => r.proposedByUserId))];
  const proposers = useQuery({
    queryKey: ['claw-users', proposerIds],
    queryFn: () => Promise.all(proposerIds.map(id => getClawUser(id, userId).catch(() => null))),
    enabled: Boolean(userId) && proposerIds.length > 0,
    staleTime: 10 * 60 * 1000,
  });
  // The edit-request payload omits url/description, so read "before" from the catalog.
  const catalog = useQuery({
    queryKey: ['claw-mcp-catalog'],
    queryFn: listMcpServers,
    enabled: (mcpEdits.data?.length ?? 0) > 0,
    staleTime: 60 * 1000,
  });
  const workflowRequests = useQuery({
    queryKey: workflowRequestsKey(scope),
    queryFn: () => listWorkflowGlobalRequests(userId, scope),
    enabled: Boolean(userId),
  });

  const sandboxRequests = useQuery({
    queryKey: sandboxEnvironmentRequestsKey('pending'),
    queryFn: () => listSandboxEnvironmentRequests(userId, 'pending'),
    enabled: Boolean(userId),
  });

  const refreshAgents = useCallback((): void => {
    void queryClient.invalidateQueries({ queryKey: pendingRequestsPrefix() });
    void queryClient.invalidateQueries({ queryKey: adminAgentsPrefix(userId) });
  }, [queryClient, userId]);
  const refreshMcp = useCallback((): void => {
    void queryClient.invalidateQueries({ queryKey: mcpPublishKey() });
  }, [queryClient]);
  const refreshMcpEdits = useCallback((): void => {
    void queryClient.invalidateQueries({ queryKey: mcpEditKey() });
  }, [queryClient]);
  const refreshWorkflows = useCallback((): void => {
    void queryClient.invalidateQueries({ queryKey: workflowRequestsKey(scope) });
  }, [queryClient, scope]);

  const closeReject = (): void => {
    setRejectingKey(null);
    setRejectNote('');
  };

  const approveSkill = useMutation({
    mutationFn: (requestId: string) => approveAgentRequest(userId, requestId),
    onSuccess: () => {
      toast.success('Skill approved');
      refreshAgents();
    },
    onError: error => toast.error(clawErrorText(error, 'Approve failed')),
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
    mutationFn: ({ requestId, note }: { requestId: string; note?: string }) =>
      rejectAgentRequest(userId, requestId, note),
    onSuccess: () => {
      toast.success('Request rejected');
      closeReject();
      refreshAgents();
    },
    onError: error => toast.error(clawErrorText(error, 'Could not reject the request')),
  });

  const approveMcp = useMutation({
    mutationFn: (serverId: string) => approveServerPublish(userId, serverId),
    onSuccess: () => {
      toast.success('Connector published');
      refreshMcp();
    },
    onError: error => toast.error(clawErrorText(error, 'Approve failed')),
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

  // Drop the row at once; put it back if the call fails.
  const dropEdit = async (requestId: string): Promise<McpEditRequest[] | undefined> => {
    await queryClient.cancelQueries({ queryKey: mcpEditKey() });
    const previous = queryClient.getQueryData<McpEditRequest[]>(mcpEditKey());
    queryClient.setQueryData<McpEditRequest[]>(mcpEditKey(), old =>
      old?.filter(r => r.id !== requestId),
    );
    return previous;
  };
  const restoreEdits = (previous: McpEditRequest[] | undefined): void => {
    queryClient.setQueryData(mcpEditKey(), previous);
  };

  const approveMcpEditRequest = useMutation({
    mutationFn: (requestId: string) => approveMcpEdit(userId, requestId),
    onMutate: dropEdit,
    onSuccess: () => {
      toast.success('Connector edit approved');
      void queryClient.invalidateQueries({ queryKey: ['claw-mcp-catalog'] });
    },
    onError: (error, _id, previous) => {
      restoreEdits(previous);
      toast.error(clawErrorText(error, 'Approve failed'));
    },
    onSettled: refreshMcpEdits,
  });

  const rejectMcpEditRequest = useMutation({
    mutationFn: ({ requestId, note }: { requestId: string; note?: string }) =>
      rejectMcpEdit(userId, requestId, note),
    onMutate: ({ requestId }) => {
      closeReject();
      return dropEdit(requestId);
    },
    onSuccess: () => toast.success('Edit rejected'),
    onError: (error, _vars, previous) => {
      restoreEdits(previous);
      toast.error(clawErrorText(error, 'Could not reject the edit'));
    },
    onSettled: refreshMcpEdits,
  });

  const approveWorkflow = useMutation({
    mutationFn: (requestId: string) => approveWorkflowGlobalRequest(userId, requestId),
    onSuccess: () => {
      toast.success('Workflow promoted to global');
      refreshWorkflows();
    },
    onError: error => toast.error(clawErrorText(error, 'Approve failed')),
  });

  const rejectWorkflow = useMutation({
    mutationFn: ({ requestId, note }: { requestId: string; note?: string }) =>
      rejectWorkflowGlobalRequest(userId, requestId, note),
    onSuccess: () => {
      toast.success('Request rejected');
      closeReject();
      refreshWorkflows();
    },
    onError: error => toast.error(clawErrorText(error, 'Could not reject the request')),
  });

  // claw-auth reads the settings from the saved request for both.
  const refreshSandbox = (): void =>
    void queryClient.invalidateQueries({ queryKey: sandboxEnvironmentRequestsPrefix() });
  const approveSandbox = useMutation({
    // as the open row has it drawn (SandboxRequestDetail's onShown): anything else is not approved
    mutationFn: (shown: SandboxEnvironmentRequestDetail) =>
      approveSandboxEnvironmentRequest(userId, shown),
    onSuccess: request => {
      const orgs = Object.keys(request.orgTokens).join(', ');
      toast.success(
        request.kind === 'org-token'
          ? `The new git token for ${orgs} is approved. Copy it for the gateway in the Sandbox tab, then revoke the old one.`
          : request.kind === 'profile-edit'
            ? `The change of "${request.name}" is approved.${orgs && ` Gateway setup needed for ${orgs}: copy its token for the gateway in the Sandbox tab.`}`
            : `"${request.name}" approved. Its deploy files are ready to download in the Sandbox tab.${orgs && ` Gateway setup needed for ${orgs}.`}`,
      );
      refreshSandbox();
      // the Environments page and the agent's sandbox picker list the profile too
      void queryClient.invalidateQueries({ queryKey: SANDBOX_PROFILES_KEY });
      void queryClient.invalidateQueries({ queryKey: ['claw-sandbox-repos'] });
    },
    // a passkey refusal or cancel in plain words; the open row is read again, in case it changed
    onError: error => {
      toast.error(sandboxAdminActionErrorText(error, 'Approve failed'));
      refreshSandbox();
    },
  });
  const rejectSandbox = useMutation({
    mutationFn: ({ requestId, note }: { requestId: string; note?: string }) =>
      rejectSandboxEnvironmentRequest(userId, requestId, note),
    onSuccess: () => {
      toast.success('Environment request rejected');
      closeReject();
      refreshSandbox();
    },
    onError: error => toast.error(clawErrorText(error, 'Could not reject the request')),
  });

  const busy =
    approveSkill.isPending ||
    approveAndSetup.isPending ||
    rejectAgent.isPending ||
    approveMcp.isPending ||
    rejectMcp.isPending ||
    approveMcpEditRequest.isPending ||
    rejectMcpEditRequest.isPending ||
    approveWorkflow.isPending ||
    rejectWorkflow.isPending ||
    approveSandbox.isPending ||
    rejectSandbox.isPending;

  const { mutate: runApproveSkill } = approveSkill;
  const { mutate: runApproveAndSetup } = approveAndSetup;
  const { mutate: runRejectAgent } = rejectAgent;
  const { mutate: runApproveMcp } = approveMcp;
  const { mutate: runRejectMcp } = rejectMcp;
  const { mutate: runApproveMcpEdit } = approveMcpEditRequest;
  const { mutate: runRejectMcpEdit } = rejectMcpEditRequest;
  const { mutate: runApproveWorkflow } = approveWorkflow;
  const { mutate: runRejectWorkflow } = rejectWorkflow;
  const { mutate: runApproveSandbox } = approveSandbox;
  const { mutate: runRejectSandbox } = rejectSandbox;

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
            ? runApproveSkill(request.id)
            : runApproveAndSetup({ requestId: request.id, slug: slug as string }),
        onReject: note => runRejectAgent({ requestId: request.id, ...(note ? { note } : {}) }),
        ...(proposed
          ? { detail: <ProposedAgentDetail proposed={proposed} /> }
          : !isDraft && !isSkill && slug
            ? { detail: <ExistingAgentDetail slug={slug} /> }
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
        onApprove: () => runApproveMcp(server.id),
        onReject: note => runRejectMcp({ serverId: server.id, ...(note ? { note } : {}) }),
        rejectPlaceholder: 'Reason for rejection (shown to the connector author)',
        sortAt: timestamp(at),
      });
    }

    for (const request of mcpEdits.data ?? []) {
      const live = catalog.data?.find(server => server.id === request.mcpServerId) as
        | Record<string, unknown>
        | undefined;
      all.push({
        key: `mcpEdit-${request.id}`,
        kind: 'mcpEdit',
        title: request.mcpServer.name,
        requesterId: request.proposedByUserId,
        requesterName:
          proposers.data?.find(u => u?.id === request.proposedByUserId)?.name ??
          'Unknown requester',
        occurredAt: request.createdAt,
        detail: <McpEditDetail request={request} live={live} />,
        approveLabel: 'Approve',
        onApprove: () => runApproveMcpEdit(request.id),
        onReject: note => runRejectMcpEdit({ requestId: request.id, ...(note ? { note } : {}) }),
        rejectPlaceholder: 'Reason for rejection (shown to the submitter)',
        sortAt: timestamp(request.createdAt),
      });
    }

    for (const request of workflowRequests.data ?? []) {
      if (orgId && request.orgId !== orgId) continue;
      const who =
        request.requestedByUser?.name ??
        request.requestedByUser?.email ??
        request.requestedByUserId;
      all.push({
        key: `workflow-${request.id}`,
        kind: 'workflow',
        title: request.workflow?.name ?? request.workflowId,
        requesterId: request.requestedByUserId,
        requesterName: who,
        occurredAt: request.createdAt,
        extra: request.workflow?.description ?? null,
        orgName: orgLabel(request.orgId, request.orgName, orgNamesById),
        approveLabel: 'Allow',
        onApprove: () => runApproveWorkflow(request.id),
        onReject: note => runRejectWorkflow({ requestId: request.id, ...(note ? { note } : {}) }),
        rejectPlaceholder: 'Reason (optional)',
        sortAt: timestamp(request.createdAt),
      });
    }

    for (const request of sandboxRequests.data ?? []) {
      const key = `sandbox-${request.id}`;
      const next = sandboxApproveStep(request, openDetailKey === key, shownSandbox);
      all.push({
        key,
        kind: 'sandbox',
        title: request.name,
        requesterId: request.requestedBy.id,
        requesterName: personLabel(request.requestedBy),
        occurredAt: request.createdAt,
        extra:
          request.kind === 'org-token'
            ? 'new git token'
            : request.kind === 'profile-edit'
              ? 'change of an existing profile'
              : `${request.fields.repos.length} ${request.fields.repos.length === 1 ? 'repository' : 'repositories'}`,
        orgName: null,
        detail: (
          <SandboxRequestDetail userId={userId} requestId={request.id} onShown={setShownSandbox} />
        ),
        approveLabel: next.step === 'open' ? 'Open to read before approving' : 'Approve',
        // no self-approval: another Claw admin approves; the person who asked may still reject (withdraw) it
        approveDisabled: next.step === 'not-theirs' || next.step === 'wait',
        approveNote:
          next.step === 'not-theirs'
            ? OWN_SANDBOX_REQUEST_TEXT
            : next.step !== 'open' && openedByApprove === key
              ? READ_BEFORE_APPROVING_TEXT
              : null,
        onApprove: () => {
          if (next.step === 'approve') runApproveSandbox(next.shown);
          if (next.step === 'open') {
            setOpenDetailKey(key);
            setOpenedByApprove(key);
          }
        },
        onReject: note => runRejectSandbox({ requestId: request.id, ...(note ? { note } : {}) }),
        rejectPlaceholder: 'Reason for rejection (shown to the person who asked)',
        sortAt: timestamp(request.createdAt),
      });
    }

    return all.sort((a, b) => b.sortAt - a.sortAt);
  }, [
    agentRequests.data,
    mcpRequests.data,
    mcpEdits.data,
    proposers.data,
    catalog.data,
    workflowRequests.data,
    sandboxRequests.data,
    openDetailKey,
    shownSandbox,
    openedByApprove,
    userId,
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
    runApproveMcpEdit,
    runRejectMcpEdit,
    runApproveWorkflow,
    runRejectWorkflow,
    runApproveSandbox,
    runRejectSandbox,
  ]);

  const byKind = kindFilter ? rows.filter(row => row.kind === kindFilter) : rows;
  const needle = query.trim().toLowerCase();
  const visible = needle
    ? byKind.filter(row => `${row.title} ${row.requesterName}`.toLowerCase().includes(needle))
    : byKind;

  const isPending =
    agentRequests.isPending ||
    mcpRequests.isPending ||
    mcpEdits.isPending ||
    workflowRequests.isPending ||
    sandboxRequests.isPending;
  const isError =
    agentRequests.isError &&
    mcpRequests.isError &&
    mcpEdits.isError &&
    workflowRequests.isError &&
    sandboxRequests.isError;
  const partialError =
    !isError &&
    (agentRequests.isError ||
      mcpRequests.isError ||
      mcpEdits.isError ||
      workflowRequests.isError ||
      sandboxRequests.isError);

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
                {row.approveNote && (
                  <p className='text-xs text-muted-foreground'>{row.approveNote}</p>
                )}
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
                      onClick={() => {
                        setOpenedByApprove(null);
                        setOpenDetailKey(prev => (prev === row.key ? null : row.key));
                      }}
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
                        disabled={busy || row.approveDisabled}
                        onClick={row.onApprove}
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
