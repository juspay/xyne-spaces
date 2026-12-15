import { type ReactElement, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { clawErrorText } from '@/services/claw/clawRequest';
import {
  getSandboxEnvironmentRequest,
  type SandboxEnvironmentFields,
  type SandboxEnvironmentPreview,
  type SandboxEnvironmentStep,
} from '@/services/claw/sandboxEnvironmentRequestsService';
import { sandboxEnvironmentRequestKey } from '../hooks/adminQueryKeys';

function Entry({ label, children }: { label: string; children: ReactNode }): ReactElement {
  return (
    <div className='flex flex-col gap-0.5'>
      <span className='text-xs font-medium text-foreground'>{label}</span>
      <span className='wrap-break-word text-xs text-muted-foreground'>{children}</span>
    </div>
  );
}

const code = 'whitespace-pre-wrap wrap-break-word font-mono text-xs text-muted-foreground';

/** Every field of a step, so the reviewer sees all of what runs at each start. */
function stepText(step: SandboxEnvironmentStep): string {
  const { type, ...rest } = step;
  const parts = Object.entries(rest)
    .filter(([, value]) => value !== '' && value !== undefined)
    .map(([field, value]) => {
      const text =
        typeof value === 'string'
          ? value
          : Array.isArray(value)
            ? value.join(' ')
            : JSON.stringify(value);
      return `${field}: ${text}`;
    });
  return [type, ...parts].join('\n     ');
}

function internetText(fields: SandboxEnvironmentFields): string {
  const parts = [
    ...(fields.internet.packageManagers ? ['package-manager sites'] : []),
    ...fields.internet.domains,
  ];
  return parts.length > 0 ? parts.join(', ') : 'Off';
}

function Settings({ fields }: { fields: SandboxEnvironmentFields }): ReactElement {
  const ports = Object.entries(fields.ports);
  return (
    <>
      <div className='grid grid-cols-1 gap-3 md:grid-cols-2'>
        <Entry label='Display name'>{fields.displayName}</Entry>
        <Entry label='Workspace'>
          <span className='font-mono'>{fields.workspaceId}</span>
        </Entry>
        {fields.description && <Entry label='Description'>{fields.description}</Entry>}
        <Entry label='Image, disk, size, warm count'>
          {fields.image} · {fields.diskSize} · {fields.resources} · {fields.warmCount} kept ready
        </Entry>
        <Entry label='Ports'>
          {ports.length > 0 ? ports.map(([name, port]) => `${name} ${port}`).join(', ') : 'None'}
        </Entry>
        <Entry label='Internet'>{internetText(fields)}</Entry>
      </div>
      <Entry label='Repositories (the only code on the disk and on a run’s list)'>
        {fields.repos.map(repo => (
          <span key={`${repo.url}@${repo.branch}`} className='block font-mono'>
            {repo.url} @ {repo.branch}
            {repo.folder ? ` → ${repo.folder}` : ''}
          </span>
        ))}
      </Entry>
      {fields.env.length > 0 && (
        <Entry label='Variables (plain, visible in the sandbox)'>
          {fields.env.map(variable => (
            <span key={variable.name} className='block font-mono'>
              {variable.name}={variable.value}
            </span>
          ))}
        </Entry>
      )}
      {fields.steps.length > 0 && (
        <div className='flex flex-col gap-0.5'>
          <span className='text-xs font-medium text-foreground'>
            Boot steps (run at every start)
          </span>
          <pre className={`max-h-48 overflow-auto ${code}`}>
            {fields.steps.map((step, index) => `${index + 1}. ${stepText(step)}`).join('\n')}
          </pre>
        </div>
      )}
      <div className='flex flex-col gap-0.5 rounded-lg border border-border bg-background p-2'>
        <span className='text-xs font-medium text-foreground'>
          Extra build commands · read these before approving
        </span>
        <span className='text-xs text-muted-foreground'>
          The only free text that runs in the builder. It runs after the clone, with no access to
          git.
        </span>
        <pre className={`mt-1 max-h-72 overflow-auto ${code}`}>
          {fields.extraBuildCommands?.trim() ? fields.extraBuildCommands : 'None.'}
        </pre>
      </div>
    </>
  );
}

function Files({ preview }: { preview: SandboxEnvironmentPreview }): ReactElement {
  if (!preview.ok) {
    return (
      <div role='alert' className='flex flex-col gap-1'>
        <span className='text-xs font-medium text-destructive'>
          This request cannot be approved as it stands
        </span>
        <ul className='list-disc pl-5 text-xs text-destructive'>
          {preview.problems.map(problem => (
            <li key={problem}>{problem}</li>
          ))}
        </ul>
      </div>
    );
  }
  return (
    <div className='flex flex-col gap-1'>
      <span className='text-xs font-medium text-foreground'>
        Files approval will generate ({preview.files.length}) · fingerprint{' '}
        <span className='font-mono'>{preview.fingerprint.slice(0, 12)}</span>
      </span>
      <span className='text-xs text-muted-foreground'>
        Shown to read; nothing is saved until you approve. Approval generates them again from the
        saved request.
      </span>
      {preview.files.map(file => (
        <details key={file.path} className='rounded-lg border border-border bg-background'>
          <summary className='cursor-pointer px-2 py-1.5 font-mono text-xs'>{file.path}</summary>
          <pre className={`max-h-96 overflow-auto border-t border-border p-2 ${code}`}>
            {file.content}
          </pre>
        </details>
      ))}
    </div>
  );
}

/** What a reviewer reads before approving a sandbox environment request. Loaded when the row is opened. */
export function SandboxRequestDetail({
  userId,
  requestId,
}: {
  userId: string;
  requestId: string;
}): ReactElement {
  const detail = useQuery({
    queryKey: sandboxEnvironmentRequestKey(requestId),
    queryFn: () => getSandboxEnvironmentRequest(userId, requestId),
    enabled: Boolean(userId),
  });
  return (
    <div className='mt-3 flex flex-col gap-3 rounded-lg border border-border bg-muted/50 p-3'>
      {detail.isPending && (
        <span className='text-xs text-muted-foreground'>Loading the request and its files…</span>
      )}
      {detail.isError && (
        <span role='alert' className='text-xs text-destructive'>
          {clawErrorText(detail.error, 'Could not load this request')}
        </span>
      )}
      {detail.data && (
        <>
          <Settings fields={detail.data.fields} />
          {detail.data.preview && <Files preview={detail.data.preview} />}
        </>
      )}
    </div>
  );
}
