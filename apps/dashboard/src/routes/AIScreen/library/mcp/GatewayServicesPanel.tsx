import { type ReactElement, type ReactNode, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { formatDistanceToNow } from 'date-fns';
import { AlertTriangle, DeleteDustbin01, PencilEdit, PlusDefault } from '@xyne/icons';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { Skeleton } from '@/components/ui/Skeleton';
import { Textarea } from '@/components/ui/Textarea';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/Select';
import { ConfirmDialog } from '@/components/ClawAgents/ConfirmDialog';
import { EmptyState } from '@/components/Board/EmptyState/EmptyState';
import { useAuth } from '@/hooks/useAuth';
import { useClawAdminAccessQuery } from '@/hooks/useClawAdminAccess';
import {
  deregisterGatewayService,
  getGatewayService,
  isGatewayUnconfigured,
  listGatewayServices,
  listMyGatewayRequests,
  submitGatewayRegistration,
} from '@/services/claw/clawMcpService';
import { clawErrorText } from '@/services/claw/clawRequest';
import type { GatewayRegistration, GatewayService, GatewayTool } from '@/services/claw/clawMcpTypes';
import { V2Dialog } from '../shared/primitives/V2Dialog';

const SERVICES_KEY = ['claw-gateway-services'];
const REQUESTS_KEY = ['claw-gateway-my-requests'];
const METHODS = ['POST', 'GET', 'PUT', 'PATCH', 'DELETE'];
const TRACK = 'Claw Agents';

interface ToolRow {
  name: string;
  description: string;
  method: string;
  path: string;
  requiresApproval: boolean;
  isWriteTool: boolean;
  inputSchema: string;
  outputSchema: string;
}

interface Draft {
  serviceName: string;
  backendId: string;
  backendUrl: string;
  tokenEndpointUrl: string;
  xAuthHeaderName: string;
  tools: ToolRow[];
}

const emptyTool = (): ToolRow => ({
  name: '',
  description: '',
  method: 'POST',
  path: '',
  requiresApproval: false,
  isWriteTool: false,
  inputSchema: '{\n  "type": "object",\n  "properties": {}\n}',
  outputSchema: '',
});

const emptyDraft = (): Draft => ({
  serviceName: '',
  backendId: '',
  backendUrl: '',
  tokenEndpointUrl: '/mcp-gateway/token',
  xAuthHeaderName: 'X-Backend-Auth',
  tools: [emptyTool()],
});

const pretty = (value: unknown): string =>
  value && typeof value === 'object' ? JSON.stringify(value, null, 2) : '';

const toRow = (tool: GatewayTool): ToolRow => ({
  name: tool.name,
  description: tool.description ?? '',
  method: tool.method ?? 'POST',
  path: tool.path ?? '',
  requiresApproval: tool.requiresApproval === true,
  isWriteTool: tool.isWriteTool === true,
  inputSchema: pretty(tool.inputSchema),
  outputSchema: pretty(tool.outputSchema),
});

const parseSchema = (text: string, label: string): Record<string, unknown> | undefined => {
  if (!text.trim()) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error(`${label} is not valid JSON`);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`${label} must be a JSON object`);
  }
  return parsed as Record<string, unknown>;
};

const toRegistration = (draft: Draft): GatewayRegistration => {
  const required: [string, string][] = [
    [draft.serviceName, 'Service name'],
    [draft.backendId, 'Backend ID'],
    [draft.backendUrl, 'Backend URL'],
    [draft.tokenEndpointUrl, 'Token endpoint'],
  ];
  for (const [value, label] of required) {
    if (!value.trim()) throw new Error(`${label} is required`);
  }
  // Same rules approval enforces, so a request that could never be approved isn't submitted.
  if (!/^https?:\/\/[^/\s]+/i.test(draft.backendUrl.trim())) {
    throw new Error('Backend URL must start with http:// or https://');
  }
  if (!draft.tokenEndpointUrl.trim().startsWith('/')) {
    throw new Error('Token endpoint must be a path on the backend, starting with /');
  }
  const tools = draft.tools.map((tool, i) => {
    const name = tool.name.trim();
    if (!name) throw new Error(`Tool ${i + 1} needs a name`);
    const inputSchema = parseSchema(tool.inputSchema, `${name} input schema`);
    const outputSchema = parseSchema(tool.outputSchema, `${name} output schema`);
    return {
      name,
      description: tool.description.trim(),
      method: tool.method,
      ...(tool.path.trim() ? { path: tool.path.trim() } : {}),
      requiresApproval: tool.requiresApproval,
      isWriteTool: tool.isWriteTool,
      ...(inputSchema ? { inputSchema } : {}),
      ...(outputSchema ? { outputSchema } : {}),
    };
  });
  return {
    serviceName: draft.serviceName.trim(),
    backendId: draft.backendId.trim(),
    backendUrl: draft.backendUrl.trim(),
    tokenEndpointUrl: draft.tokenEndpointUrl.trim(),
    ...(draft.xAuthHeaderName.trim() ? { xAuthHeaderName: draft.xAuthHeaderName.trim() } : {}),
    tools,
  };
};

const toolsLabel = (count: number): string => `${count} ${count === 1 ? 'tool' : 'tools'}`;

const STATUS_VARIANT = { pending: 'secondary', approved: 'success', rejected: 'destructive' } as const;

const Field = ({ label, hint, children }: { label: string; hint?: string; children: ReactNode }): ReactElement => (
  <label className='flex min-w-0 flex-col gap-1'>
    <span className='text-xs font-medium text-foreground'>{label}</span>
    {children}
    {hint && <span className='text-xs text-muted-foreground'>{hint}</span>}
  </label>
);

export const GatewayServicesPanel = ({ query }: { query: string }): ReactElement => {
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const { isAdmin } = useClawAdminAccessQuery(user?.id);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [editing, setEditing] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [removing, setRemoving] = useState<GatewayService | null>(null);

  const services = useQuery({ queryKey: SERVICES_KEY, queryFn: listGatewayServices, retry: false });
  const requests = useQuery({ queryKey: REQUESTS_KEY, queryFn: listMyGatewayRequests, retry: false });
  const unconfigured = isGatewayUnconfigured(services.error);

  const mine = useMemo(
    () =>
      new Set(
        (requests.data ?? [])
          .filter(r => r.status === 'approved')
          .map(r => `${r.serviceName}:${r.backendId}`),
      ),
    [requests.data],
  );

  const q = query.trim().toLowerCase();
  const visible = (services.data ?? []).filter(s =>
    `${s.serviceName} ${s.backendId} ${s.backendUrl}`.toLowerCase().includes(q),
  );

  const submit = useMutation({
    mutationFn: submitGatewayRegistration,
    onSuccess: () => {
      toast.success('Sent for admin approval');
      setDraft(null);
      void queryClient.invalidateQueries({ queryKey: REQUESTS_KEY });
    },
    onError: error => setFormError(clawErrorText(error, 'Could not submit the registration')),
  });

  const remove = useMutation({
    mutationFn: deregisterGatewayService,
    onSuccess: () => {
      toast.success('Service removed');
      void queryClient.invalidateQueries({ queryKey: SERVICES_KEY });
    },
    onError: error => toast.error(clawErrorText(error, 'Could not remove the service')),
    onSettled: () => setRemoving(null),
  });

  const openNew = (): void => {
    setEditing(false);
    setFormError(null);
    setDraft(emptyDraft());
  };

  const openEdit = async (service: GatewayService): Promise<void> => {
    try {
      const detail = await getGatewayService(service.serviceName, service.backendId);
      setEditing(true);
      setFormError(null);
      setDraft({
        serviceName: detail.serviceName,
        backendId: detail.backendId,
        backendUrl: detail.backendUrl,
        tokenEndpointUrl: detail.tokenEndpointUrl ?? '',
        xAuthHeaderName: detail.xAuthHeaderName ?? '',
        tools: detail.tools.length > 0 ? detail.tools.map(toRow) : [emptyTool()],
      });
    } catch (error) {
      toast.error(clawErrorText(error, 'Could not load the service'));
    }
  };

  const patch = (next: Partial<Draft>): void => setDraft(d => (d ? { ...d, ...next } : d));
  const patchTool = (index: number, next: Partial<ToolRow>): void =>
    setDraft(d =>
      d ? { ...d, tools: d.tools.map((t, i) => (i === index ? { ...t, ...next } : t)) } : d,
    );

  const onSubmit = (): void => {
    if (!draft) return;
    try {
      setFormError(null);
      submit.mutate(toRegistration(draft));
    } catch (error) {
      setFormError(error instanceof Error ? error.message : 'Check the form');
    }
  };

  const retry = (): void => {
    void services.refetch();
    void requests.refetch();
  };

  if (services.isPending) return <Skeleton className='h-24 w-full' />;

  if (unconfigured) {
    return (
      <EmptyState
        icon='🔌'
        title='Gateway services are not enabled here'
        description='This workspace has no MCP Gateway configured, so backend services cannot be registered yet. Ask an admin to set it up.'
      />
    );
  }

  if (services.isError) {
    return (
      <div className='flex flex-col items-center gap-3 py-16 text-center'>
        <p className='text-sm text-muted-foreground'>Couldn’t load gateway services.</p>
        <Button
          type='button'
          variant='outline'
          size='sm'
          onClick={retry}
          data-track-category={TRACK}
          data-track-name='Retry gateway services'
        >
          Retry
        </Button>
      </div>
    );
  }

  const pastRequests = requests.data ?? [];

  return (
    <div className='flex flex-col gap-8'>
      <section className='flex flex-col gap-3'>
        <div className='flex items-center justify-between gap-3'>
          <p className='text-sm text-muted-foreground'>
            Backend services whose endpoints agents can call as tools. New services go live once an
            admin approves them.
          </p>
          <Button
            type='button'
            size='sm'
            className='shrink-0'
            onClick={openNew}
            data-track-category={TRACK}
            data-track-name='Register gateway service'
          >
            <PlusDefault className='size-4' />
            Register service
          </Button>
        </div>

        {services.data.length === 0 ? (
          <EmptyState
            icon='🔌'
            title='No gateway services yet'
            description='Register a backend service and describe its endpoints. After an admin approves it, agents can use those endpoints as tools.'
          />
        ) : visible.length === 0 ? (
          <p className='py-8 text-center text-sm text-muted-foreground'>No matching services.</p>
        ) : (
          <ul className='flex flex-col gap-2'>
            {visible.map(service => {
              const own = mine.has(`${service.serviceName}:${service.backendId}`);
              return (
                <li
                  key={`${service.serviceName}:${service.backendId}`}
                  className='flex items-center gap-3 rounded-xl border border-border px-4 py-3'
                >
                  <div className='flex min-w-0 flex-1 flex-col gap-1'>
                    <div className='flex min-w-0 items-center gap-2'>
                      <span className='truncate text-sm font-medium text-foreground'>
                        {service.serviceName}
                      </span>
                      <Badge variant='success'>Live</Badge>
                      <Badge variant='outline'>{toolsLabel(service.toolCount)}</Badge>
                      {own && <Badge variant='secondary'>Yours</Badge>}
                    </div>
                    <p className='truncate text-xs text-muted-foreground'>
                      {service.backendId} · {service.backendUrl}
                    </p>
                  </div>
                  {(own || isAdmin) && (
                    <Button
                      type='button'
                      variant='ghost'
                      size='icon'
                      aria-label={`Edit ${service.serviceName}`}
                      onClick={() => void openEdit(service)}
                      className='size-7 text-muted-foreground hover:text-foreground'
                      data-track-category={TRACK}
                      data-track-name='Edit gateway service'
                    >
                      <PencilEdit className='size-4' />
                    </Button>
                  )}
                  {isAdmin && (
                    <Button
                      type='button'
                      variant='ghost'
                      size='icon'
                      aria-label={`Remove ${service.serviceName}`}
                      onClick={() => setRemoving(service)}
                      className='size-7 text-muted-foreground hover:bg-destructive/10 hover:text-destructive'
                      data-track-category={TRACK}
                      data-track-name='Remove gateway service'
                    >
                      <DeleteDustbin01 className='size-4' />
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {pastRequests.length > 0 && (
        <section className='flex flex-col gap-3'>
          <h2 className='text-xs font-semibold uppercase tracking-[0.48px] text-muted-foreground'>
            My requests
          </h2>
          <ul className='flex flex-col gap-2'>
            {pastRequests.map(request => (
              <li
                key={request.id}
                className='flex items-center gap-3 rounded-xl border border-border px-4 py-3'
              >
                <div className='flex min-w-0 flex-1 flex-col gap-1'>
                  <div className='flex min-w-0 items-center gap-2'>
                    <span className='truncate text-sm font-medium text-foreground'>
                      {request.serviceName}
                    </span>
                    <Badge variant={STATUS_VARIANT[request.status]} className='capitalize'>
                      {request.status}
                    </Badge>
                  </div>
                  <p className='truncate text-xs text-muted-foreground'>
                    {toolsLabel(request.toolCount)} · sent{' '}
                    {formatDistanceToNow(new Date(request.createdAt), { addSuffix: true })}
                    {request.reviewedAt &&
                      ` · reviewed ${formatDistanceToNow(new Date(request.reviewedAt), { addSuffix: true })}`}
                  </p>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}

      <V2Dialog
        open={draft !== null}
        onOpenChange={open => {
          if (!open) setDraft(null);
        }}
        title={editing ? 'Edit gateway service' : 'Register gateway service'}
        description='Describe the backend service and the endpoints agents may call.'
        testId='gateway-service-dialog'
        width='wide'
        footer={
          <>
            <Button
              type='button'
              variant='outline'
              onClick={() => setDraft(null)}
              data-track-category={TRACK}
              data-track-name='Cancel gateway service'
            >
              Cancel
            </Button>
            <Button
              type='button'
              onClick={onSubmit}
              disabled={submit.isPending}
              data-track-category={TRACK}
              data-track-name='Submit gateway service'
            >
              {submit.isPending ? 'Sending…' : 'Send for approval'}
            </Button>
          </>
        }
      >
        {draft && (
          <>
            <p className='text-xs text-muted-foreground'>
              {editing
                ? 'Saving sends your changes for admin approval; the live service stays as it is until then.'
                : 'Nothing goes live until an admin approves this request.'}
            </p>
            <div className='grid grid-cols-1 gap-3 sm:grid-cols-2'>
              <Field label='Service name'>
                <Input
                  value={draft.serviceName}
                  disabled={editing}
                  placeholder='billing'
                  onChange={e => patch({ serviceName: e.target.value })}
                />
              </Field>
              <Field label='Backend ID'>
                <Input
                  value={draft.backendId}
                  disabled={editing}
                  placeholder='billing-primary'
                  onChange={e => patch({ backendId: e.target.value })}
                />
              </Field>
              <Field label='Backend URL'>
                <Input
                  value={draft.backendUrl}
                  placeholder='https://billing.example.com'
                  onChange={e => patch({ backendUrl: e.target.value })}
                />
              </Field>
              <Field label='Token endpoint' hint='Path on the backend, starting with /'>
                <Input
                  value={draft.tokenEndpointUrl}
                  onChange={e => patch({ tokenEndpointUrl: e.target.value })}
                />
              </Field>
              <Field label='Auth header' hint='Header the gateway sends the service token in'>
                <Input
                  value={draft.xAuthHeaderName}
                  onChange={e => patch({ xAuthHeaderName: e.target.value })}
                />
              </Field>
            </div>

            <div className='flex items-center justify-between'>
              <h3 className='text-sm font-semibold text-foreground'>Tools</h3>
              <Button
                type='button'
                variant='outline'
                size='sm'
                onClick={() => patch({ tools: [...draft.tools, emptyTool()] })}
                data-track-category={TRACK}
                data-track-name='Add gateway tool'
              >
                <PlusDefault className='size-4' />
                Add tool
              </Button>
            </div>
            {draft.tools.map((tool, index) => (
              <div
                // eslint-disable-next-line react/no-array-index-key -- rows have no stable id
                key={index}
                className='flex flex-col gap-3 rounded-xl border border-border p-3'
              >
                <div className='grid grid-cols-1 gap-3 sm:grid-cols-2'>
                  <Field label='Name'>
                    <Input
                      value={tool.name}
                      placeholder='get_invoice'
                      onChange={e => patchTool(index, { name: e.target.value })}
                    />
                  </Field>
                  <Field label='Method'>
                    <Select value={tool.method} onValueChange={v => patchTool(index, { method: v })}>
                      <SelectTrigger className='w-full'>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {METHODS.map(m => (
                          <SelectItem key={m} value={m}>
                            {m}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </Field>
                  <Field label='Path'>
                    <Input
                      value={tool.path}
                      placeholder='/api/invoices'
                      onChange={e => patchTool(index, { path: e.target.value })}
                    />
                  </Field>
                  <Field label='Description'>
                    <Input
                      value={tool.description}
                      placeholder='What this tool does'
                      onChange={e => patchTool(index, { description: e.target.value })}
                    />
                  </Field>
                </div>
                <div className='flex flex-wrap gap-4 text-sm text-foreground'>
                  <label className='flex items-center gap-2'>
                    <input
                      type='checkbox'
                      data-track-category={TRACK}
                      data-track-name='Toggle gateway write tool'
                      checked={tool.isWriteTool}
                      onChange={e => patchTool(index, { isWriteTool: e.target.checked })}
                    />
                    Changes data (write tool)
                  </label>
                  <label className='flex items-center gap-2'>
                    <input
                      type='checkbox'
                      data-track-category={TRACK}
                      data-track-name='Toggle gateway ask first'
                      checked={tool.requiresApproval}
                      onChange={e => patchTool(index, { requiresApproval: e.target.checked })}
                    />
                    Ask the user before each call
                  </label>
                </div>
                <div className='grid grid-cols-1 gap-3 sm:grid-cols-2'>
                  <Field label='Input schema (JSON)'>
                    <Textarea
                      rows={5}
                      className='font-mono text-xs'
                      value={tool.inputSchema}
                      onChange={e => patchTool(index, { inputSchema: e.target.value })}
                    />
                  </Field>
                  <Field label='Output schema (JSON, optional)'>
                    <Textarea
                      rows={5}
                      className='font-mono text-xs'
                      value={tool.outputSchema}
                      onChange={e => patchTool(index, { outputSchema: e.target.value })}
                    />
                  </Field>
                </div>
                {draft.tools.length > 1 && (
                  <Button
                    type='button'
                    variant='ghost'
                    size='sm'
                    className='self-end text-muted-foreground hover:text-destructive'
                    onClick={() => patch({ tools: draft.tools.filter((_, i) => i !== index) })}
                    data-track-category={TRACK}
                    data-track-name='Remove gateway tool'
                  >
                    Remove tool
                  </Button>
                )}
              </div>
            ))}

            {formError && (
              <p role='alert' className='flex items-center gap-1.5 text-xs font-medium text-destructive'>
                <AlertTriangle className='size-4 shrink-0' aria-hidden />
                {formError}
              </p>
            )}
          </>
        )}
      </V2Dialog>

      <ConfirmDialog
        open={removing !== null}
        onOpenChange={open => {
          if (!open) setRemoving(null);
        }}
        title={`Remove ${removing?.serviceName ?? 'service'}?`}
        description='Every backend of this service is removed and agents lose its tools.'
        confirmLabel='Remove'
        danger
        loading={remove.isPending}
        onConfirm={() => removing && remove.mutate(removing.serviceName)}
      />
    </div>
  );
};
