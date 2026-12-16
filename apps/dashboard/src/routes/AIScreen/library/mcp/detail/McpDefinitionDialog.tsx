import { type ReactElement, useEffect, useState } from 'react';
import { toast } from '@/utils/toast';
import { useQueryClient } from '@tanstack/react-query';
import { PlusDefault } from '@xyne/icons';
import { Button } from '@/components/ui/Button/Button';
import { Switch } from '@/components/ui/Switch';
import { useClawMcp } from '@/hooks/useClawMcp';
import {
  createMcpConnector,
  mcpEditNeedsReview,
  mcpTypeFromName,
  normalizeMcpUrl,
  updateMcpDefinition,
  type McpDefinitionPatch,
} from '@/services/claw/clawMcpService';
import { ClawApiError } from '@/services/claw/clawRequest';
import type { McpServer } from '@/services/claw/clawMcpTypes';
import { V2Dialog } from '../../shared/primitives/V2Dialog';

/**
 * Edits a connector's own definition — what the connector IS, as opposed to the
 * credentials one user connects with.
 *
 * Deliberately limited to name, description and endpoint. The remaining
 * definition fields (credential schema, launch/http config templates,
 * healthcheck, write-tool policy) decide how the gateway executes a connector —
 * `servers.ts` hard-blocks stdio launch templates for exactly that reason — so
 * they are not editable from here.
 *
 * With no `server` it creates a personal HTTP connector instead (stdio is code-only
 * server-side); the new connector starts private until its owner requests publish.
 *
 * Access mirrors the server rule: connector author or CLAW_ADMIN. For a global
 * connector the submit queues an admin review instead of applying, which the
 * footer note says up front so nobody expects an immediate change.
 */
interface McpDefinitionDialogProps {
  server?: McpServer | undefined;
  label?: string;
  userId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSaved?: (queuedForReview: boolean) => void;
  onCreated?: (server: McpServer) => void;
}

interface HeaderRow {
  name: string;
  secret: boolean;
}

const TYPE_KEY = /^[a-z0-9][a-z0-9-]*$/;
const HEADER_NAME = /^[A-Za-z0-9-]+$/;
const EMPTY_HEADERS: HeaderRow[] = [{ name: '', secret: true }];

const isHttpUrl = (value: string): boolean => {
  try {
    return ['http:', 'https:'].includes(new URL(value).protocol);
  } catch {
    return false;
  }
};

const INPUT_CLASS =
  'h-10 w-full rounded-lg border border-border bg-background px-3 text-sm text-foreground outline-hidden transition-colors placeholder:text-muted-foreground focus:border-primary';

export const McpDefinitionDialog = ({
  server,
  label = '',
  userId,
  open,
  onOpenChange,
  onSaved,
  onCreated,
}: McpDefinitionDialogProps): ReactElement => {
  const creating = !server;
  const needsReview = !!server && mcpEditNeedsReview(server);
  const queryClient = useQueryClient();
  const { data: mcp } = useClawMcp();
  const [patch, setPatch] = useState<McpDefinitionPatch>({ name: server?.name ?? '' });
  const [typeOverride, setTypeOverride] = useState<string | null>(null);
  const [headers, setHeaders] = useState<HeaderRow[]>(EMPTY_HEADERS);
  const [healthTool, setHealthTool] = useState('');
  const [writeTools, setWriteTools] = useState('');
  const [attempted, setAttempted] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setPatch({
        name: server?.name ?? '',
        description: server?.description ?? '',
        url: server?.url ?? '',
      });
      setTypeOverride(null);
      setHeaders(EMPTY_HEADERS);
      setHealthTool('');
      setWriteTools('');
      setAttempted(false);
      setError(null);
    }
  }, [open, server?.name, server?.description, server?.url]);

  const typeKey = typeOverride ?? mcpTypeFromName(patch.name);
  const normalizedUrl = normalizeMcpUrl(patch.url ?? '');
  const filledHeaders = headers.filter(row => row.name.trim());
  const headerNames = filledHeaders.map(row => row.name.trim().toLowerCase());
  const createErrors = {
    name: patch.name.trim() ? null : 'Enter a name.',
    url: isHttpUrl(normalizedUrl) ? null : 'Enter a valid http(s) URL.',
    type: !TYPE_KEY.test(typeKey)
      ? 'Use lowercase letters, numbers and dashes.'
      : mcp?.servers.some(candidate => candidate.type === typeKey)
        ? 'A connector with this key already exists.'
        : null,
    headers: filledHeaders.some(row => !HEADER_NAME.test(row.name.trim()))
      ? 'Header names can only use letters, numbers and dashes.'
      : new Set(headerNames).size < headerNames.length
        ? 'Each header can only be added once.'
        : null,
  };
  const createInvalid = Object.values(createErrors).some(Boolean);
  const shown = (key: keyof typeof createErrors): string | null =>
    creating && attempted ? createErrors[key] : null;

  const handleSubmit = async (): Promise<void> => {
    if (submitting) return;
    if (creating) {
      setAttempted(true);
      if (createInvalid) return;
    } else if (!patch.name.trim()) {
      return;
    }
    setError(null);
    setSubmitting(true);
    try {
      if (server) {
        await updateMcpDefinition(userId, server, patch);
        onSaved?.(needsReview);
      } else {
        const created = await createMcpConnector(userId, {
          name: patch.name.trim(),
          type: typeKey,
          url: normalizedUrl,
          ...(patch.description?.trim() ? { description: patch.description.trim() } : {}),
          headers: filledHeaders.map(row => ({ name: row.name.trim(), secret: row.secret })),
          ...(healthTool.trim() ? { healthTool: healthTool.trim() } : {}),
          writeTools: writeTools.split(/[\s,]+/).filter(Boolean),
        });
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: ['claw-mcp'] }),
          queryClient.invalidateQueries({ queryKey: ['claw-available-tools'] }),
        ]);
        onCreated?.(created);
      }
      onOpenChange(false);
    } catch (err) {
      // The server only upserts by type, so another user's key comes back as a 403.
      const message =
        creating && err instanceof ClawApiError && err.status === 403
          ? 'A connector with this key already exists.'
          : err instanceof Error
            ? err.message
            : creating
              ? 'Could not add the connector.'
              : 'Could not save the definition.';
      setError(message);
      toast.error(message);
    } finally {
      setSubmitting(false);
    }
  };

  const field = (
    key: keyof McpDefinitionPatch,
    fieldLabel: string,
    placeholder: string,
    fieldError: string | null = null,
    hint?: string,
  ): ReactElement => (
    <div className='flex flex-col gap-2'>
      <label htmlFor={`mcp-def-${key}`} className='text-sm font-medium leading-5 text-foreground'>
        {fieldLabel}
      </label>
      <input
        id={`mcp-def-${key}`}
        type='text'
        value={patch[key] ?? ''}
        placeholder={placeholder}
        onChange={(e): void => setPatch(prev => ({ ...prev, [key]: e.target.value }))}
        className={INPUT_CLASS}
        data-testid={`mcp-def-${key}`}
        data-track-category='Claw MCP'
        data-track-name='EditMcpDefinitionField'
      />
      {fieldError ? (
        <p className='text-xs leading-4 text-destructive'>{fieldError}</p>
      ) : hint ? (
        <p className='text-xs leading-4 text-muted-foreground'>{hint}</p>
      ) : null}
    </div>
  );

  return (
    <V2Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={creating ? 'Add connector' : `Edit ${label} definition`}
      description={
        creating
          ? 'Connect your own MCP server over HTTP. It stays private to you until you request publish.'
          : 'Changes what this connector is for everyone who uses it.'
      }
      testId='mcp-definition-dialog'
      footer={
        <>
          <Button
            variant='ghost'
            onClick={(): void => onOpenChange(false)}
            data-track-category='Claw MCP'
            data-track-name='CancelEditMcpDefinition'
          >
            Cancel
          </Button>
          <Button
            onClick={(): void => void handleSubmit()}
            disabled={submitting || (!creating && !patch.name.trim())}
            data-track-category='Claw MCP'
            data-track-name='SubmitEditMcpDefinition'
          >
            {creating
              ? submitting
                ? 'Adding…'
                : 'Add connector'
              : submitting
                ? 'Saving…'
                : needsReview
                  ? 'Submit for review'
                  : 'Save'}
          </Button>
        </>
      }
    >
      {needsReview && (
        <p className='rounded-lg border border-border bg-muted/40 px-3 py-2 text-xs leading-4 text-muted-foreground'>
          This is an org-wide connector, so your change goes to an admin review queue rather than
          applying straight away.
        </p>
      )}

      {field('name', 'Name', 'Grafana', shown('name'))}
      {field('description', 'Description', 'What this connector is for')}
      {field(
        'url',
        'Endpoint',
        'https://example.com/mcp',
        shown('url'),
        creating && normalizedUrl && normalizedUrl !== (patch.url ?? '').trim()
          ? `Will use ${normalizedUrl}`
          : undefined,
      )}

      {creating && (
        <>
          <div className='flex flex-col gap-2'>
            <label htmlFor='mcp-def-type' className='text-sm font-medium leading-5 text-foreground'>
              Key
            </label>
            <input
              id='mcp-def-type'
              type='text'
              value={typeKey}
              onChange={(e): void => setTypeOverride(e.target.value)}
              className={INPUT_CLASS}
              data-track-category='Claw MCP'
              data-track-name='EditMcpTypeKey'
            />
            <p
              className={
                shown('type')
                  ? 'text-xs leading-4 text-destructive'
                  : 'text-xs leading-4 text-muted-foreground'
              }
            >
              {shown('type') ?? 'Unique id for this connector. It cannot be changed later.'}
            </p>
          </div>

          <div className='flex flex-col gap-2'>
            <span className='text-sm font-medium leading-5 text-foreground'>Headers</span>
            <p className='text-xs leading-4 text-muted-foreground'>
              Sent with every request. You enter the values when you connect, so none are stored
              here.
            </p>
            {headers.map((row, i) => (
              <div key={i} className='flex items-center gap-3'>
                <input
                  type='text'
                  value={row.name}
                  placeholder='Authorization'
                  aria-label='Header name'
                  onChange={(e): void =>
                    setHeaders(prev =>
                      prev.map((r, j) => (j === i ? { ...r, name: e.target.value } : r)),
                    )
                  }
                  className={INPUT_CLASS}
                  data-track-category='Claw MCP'
                  data-track-name='EditMcpHeaderName'
                />
                <Switch
                  checked={row.secret}
                  onCheckedChange={(secret): void =>
                    setHeaders(prev => prev.map((r, j) => (j === i ? { ...r, secret } : r)))
                  }
                  label='Secret'
                  data-track-category='Claw MCP'
                  data-track-name='ToggleMcpHeaderSecret'
                />
                <Button
                  size='sm'
                  variant='ghost'
                  onClick={(): void => setHeaders(prev => prev.filter((_, j) => j !== i))}
                  data-track-category='Claw MCP'
                  data-track-name='RemoveMcpHeader'
                >
                  Remove
                </Button>
              </div>
            ))}
            {shown('headers') && (
              <p className='text-xs leading-4 text-destructive'>{shown('headers')}</p>
            )}
            <Button
              size='sm'
              variant='ghost'
              className='w-fit'
              onClick={(): void => setHeaders(prev => [...prev, { name: '', secret: true }])}
              data-track-category='Claw MCP'
              data-track-name='AddMcpHeader'
            >
              <PlusDefault className='size-4' aria-hidden />
              Add header
            </Button>
          </div>

          <details className='flex flex-col gap-3'>
            <summary
              className='w-fit cursor-pointer text-sm font-medium leading-5 text-muted-foreground'
              data-track-category='Claw MCP'
              data-track-name='ToggleMcpAdvanced'
            >
              Advanced
            </summary>
            <div className='mt-3 flex flex-col gap-4'>
              <div className='flex flex-col gap-2'>
                <label
                  htmlFor='mcp-def-health'
                  className='text-sm font-medium leading-5 text-foreground'
                >
                  Health-check tool
                </label>
                <input
                  id='mcp-def-health'
                  type='text'
                  value={healthTool}
                  placeholder='ping'
                  onChange={(e): void => setHealthTool(e.target.value)}
                  className={INPUT_CLASS}
                  data-track-category='Claw MCP'
                  data-track-name='EditMcpHealthTool'
                />
              </div>
              <div className='flex flex-col gap-2'>
                <label
                  htmlFor='mcp-def-write'
                  className='text-sm font-medium leading-5 text-foreground'
                >
                  Write tools
                </label>
                <input
                  id='mcp-def-write'
                  type='text'
                  value={writeTools}
                  placeholder='create_issue, delete_issue'
                  onChange={(e): void => setWriteTools(e.target.value)}
                  className={INPUT_CLASS}
                  data-track-category='Claw MCP'
                  data-track-name='EditMcpWriteTools'
                />
                <p className='text-xs leading-4 text-muted-foreground'>
                  Tool names, comma separated. Agents ask before running these.
                </p>
              </div>
            </div>
          </details>
        </>
      )}

      {error && <p className='text-sm leading-5 text-destructive'>{error}</p>}
    </V2Dialog>
  );
};
