import { useState, type ReactElement, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate, useParams } from 'react-router-dom';
import { Plus, Trash2, X } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/Button';
import { Checkbox } from '@/components/ui/Checkbox/Checkbox';
import Input from '@/components/ui/Input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/Select';
import { Switch } from '@/components/ui/Switch';
import Textarea from '@/components/ui/Textarea';
import { useClawUserId } from '@/hooks/useIsAgentAdmin';
import { clawErrorText } from '@/services/claw/clawRequest';
import {
  CHECK_REPOSITORIES_TEXT,
  getSandboxEnvironmentOptions,
  NEW_SANDBOX_REPO,
  PUSH_BRANCHES_HINT,
  SANDBOX_REPO_ACCESS_OPTIONS,
  sandboxAdminActionErrorText,
  sentPush,
  sandboxOrgTokenProblem,
  submitSandboxEnvironmentRequest,
  type SandboxEnvironmentFields,
  type SandboxEnvironmentLists,
  type SandboxEnvironmentStep,
  type SandboxRepoAccess,
} from '@/services/claw/sandboxEnvironmentRequestsService';
import { pushBranchReasons } from '@/services/claw/sandboxPushBranches';
import { cn } from '@/utils/classNames';
import {
  sandboxEnvironmentOptionsKey,
  sandboxEnvironmentRequestsPrefix,
} from '../library/admin/hooks/adminQueryKeys';
import {
  CHECK_REPOSITORIES_ID,
  orgTokenFieldId,
  OrgTokenFields,
  useSandboxOrgs,
  type SandboxOrgsCheck,
} from './SandboxOrgTokens';
import { adminSandboxTabUrl } from './sandboxPaths';
import { useSandboxWorkspaces, type SandboxWorkspace } from './useSandboxWorkspaces';

const TRACK = 'Environments';
/** Same rule as claw-auth's: every object of the environment takes its name from this one. */
const NAME_PATTERN = /^[a-z](?:[a-z0-9-]{0,38}[a-z0-9])?$/;
const MINUTE_MS = 60_000;
/** What a builder can download: claw-auth's build step skips the rest (sandbox-environment/generate.ts). */
const DISK_PACKAGES_TEXT =
  'While the disk is built, only npm packages can be downloaded, and only for the repositories on the disk. Ruby, Rust and Python packages, and those a yarn.lock takes from yarn’s own registry, are not put on the disk.';
/** With no pre-built disk, every install runs in the sandbox: it reaches what the network choice lets it reach. */
const NO_DISK_PACKAGES_TEXT =
  'With no pre-built disk, install steps run in each sandbox when it starts: with Package sites off they can download nothing.';

/** What the two answers to "Pre-build a disk" mean, under the box. Exported for its test. */
export const PREBUILD_DISK_HINT =
  'Ticked: a builder clones the public GitHub repositories onto a disk, installs their npm packages and runs the extra build commands, and every sandbox starts from a copy of that disk. Not ticked: no disk and no builder; each sandbox clones every repository when it starts, through the git gateway, and runs the boot steps, install steps too, there. This choice can’t be changed after approval: a different one is a new environment.';
/** Said when extra build commands are typed and no disk is pre-built: they run only in its builder. */
export const NO_DISK_BUILD_COMMANDS_TEXT =
  'Extra build commands run only in the builder of a pre-built disk. Tick Pre-build a disk, or clear them and run the command in a boot step.';

interface RepoRow {
  url: string;
  branch: string;
  folder: string;
  access: SandboxRepoAccess;
  /** Read and write only: the branches its sandboxes may push. Empty: claw/*. */
  push: string[];
}
interface PortRow {
  name: string;
  port: string;
}
interface EnvRow {
  name: string;
  value: string;
}

interface FormState {
  name: string;
  displayName: string;
  description: string;
  workspaceId: string;
  repos: RepoRow[];
  steps: SandboxEnvironmentStep[];
  ports: PortRow[];
  sessionMinutes: string;
  idleMinutes: string;
  extraBuildCommands: string;
  image: string;
  /** "Pre-build a disk": off at first. diskSize and extraBuildCommands are sent only when it is on. */
  prebuildDisk: boolean;
  diskSize: string;
  resources: string;
  warmCount: string;
  env: EnvRow[];
  network: SandboxEnvironmentFields['network'];
}

interface Problem {
  /** id of the field to put the cursor in. */
  field: string;
  message: string;
}

const EMPTY_STEP: Record<SandboxEnvironmentStep['type'], SandboxEnvironmentStep> = {
  run: { type: 'run', label: '', cmd: '' },
  devserver: { type: 'devserver', name: '', cmd: '', cwd: '' },
  services: { type: 'services', cmd: '' },
  install: { type: 'install', packages: [] },
};

const STEP_LABEL: Record<SandboxEnvironmentStep['type'], string> = {
  run: 'Run a command',
  devserver: 'Start a dev server',
  services: 'Start services',
  install: 'Install packages',
};

function initialState(lists: SandboxEnvironmentLists, workspaceId: string): FormState {
  return {
    name: '',
    displayName: '',
    description: '',
    workspaceId,
    repos: [NEW_SANDBOX_REPO],
    steps: [],
    ports: [],
    sessionMinutes: '',
    idleMinutes: '',
    extraBuildCommands: '',
    image: Object.keys(lists.images)[0] ?? '',
    prebuildDisk: false,
    diskSize: lists.diskSizes[0] ?? '',
    resources: Object.keys(lists.resourceSizes)[0] ?? '',
    warmCount: String(Math.min(Math.max(1, lists.warmCount.min), lists.warmCount.max)),
    env: [],
    // Least access first: its sandboxes reach no site until someone turns the package sites on.
    network: 'none',
  };
}

/**
 * The first thing that would stop a submit, so the form can point at it. claw-auth checks everything again. Exported
 * for its test.
 */
export function firstProblem(state: FormState, lists: SandboxEnvironmentLists): Problem | null {
  if (!NAME_PATTERN.test(state.name)) {
    return {
      field: 'env-request-name',
      message:
        'Profile id: lowercase letters, digits and dashes, starting with a letter, at most 40 characters.',
    };
  }
  if (!state.displayName.trim()) {
    return { field: 'env-request-display-name', message: 'Give the environment a profile name.' };
  }
  if (!state.workspaceId.trim()) {
    return {
      field: 'env-request-workspace',
      message: 'Choose the workspace whose runs may use the environment.',
    };
  }
  for (const [index, repo] of state.repos.entries()) {
    if (!repo.url.trim()) {
      return {
        field: `env-request-repo-url-${index}`,
        message: `Repository ${index + 1} needs its clone address.`,
      };
    }
    if (!repo.branch.trim()) {
      return {
        field: `env-request-repo-branch-${index}`,
        message: `Repository ${index + 1} needs a branch.`,
      };
    }
    const [reason] = pushBranchReasons(repo.access, repo.push, repo.branch);
    if (reason) {
      return {
        // a read only repository has no list to go to: its access does
        field:
          repo.access === 'rw'
            ? `env-request-repo-push-${index}`
            : `env-request-repo-access-${index}`,
        message: `Repository ${index + 1}, branches to push: ${reason}`,
      };
    }
  }
  for (const [index, step] of state.steps.entries()) {
    const missing =
      (step.type !== 'install' && !step.cmd.trim()) ||
      (step.type === 'run' && !step.label.trim()) ||
      (step.type === 'devserver' && (!step.name.trim() || !step.cwd.trim()));
    if (missing) {
      return {
        field: `env-request-step-${index}`,
        message: `Boot step ${index + 1} is not filled in. Complete it or remove it.`,
      };
    }
  }
  for (const [index, row] of state.ports.entries()) {
    const port = Number(row.port);
    if (!row.name.trim() || !Number.isInteger(port) || port < 1024 || port > 65535) {
      return {
        field: `env-request-port-${index}`,
        message: `Port ${index + 1} needs a name and a number from 1024 to 65535.`,
      };
    }
    if (state.ports.findIndex(other => other.name.trim() === row.name.trim()) !== index) {
      return {
        field: `env-request-port-${index}`,
        message: `Two ports are named "${row.name.trim()}". Give each port its own name.`,
      };
    }
  }
  if (!state.prebuildDisk && state.extraBuildCommands.trim()) {
    return { field: 'env-request-prebuild-disk', message: NO_DISK_BUILD_COMMANDS_TEXT };
  }
  const warm = Number(state.warmCount);
  if (!Number.isInteger(warm) || warm < lists.warmCount.min || warm > lists.warmCount.max) {
    return {
      field: 'env-request-warm-count',
      message: `Warm count must be from ${lists.warmCount.min} to ${lists.warmCount.max}.`,
    };
  }
  for (const [index, row] of state.env.entries()) {
    if (!row.name.trim()) {
      return {
        field: `env-request-env-${index}`,
        message: `Variable ${index + 1} needs a name, or remove it.`,
      };
    }
  }
  return null;
}

function minutes(value: string): number | undefined {
  const parsed = Number(value);
  return value.trim() && Number.isFinite(parsed) && parsed > 0
    ? Math.round(parsed * MINUTE_MS)
    : undefined;
}

/** The server names a field by its path; this says it the way the form does. "#" is the row's number. */
const FIELD_LABELS: Array<[path: RegExp, label: string]> = [
  [/^repos\.(\d+)\.push(?:\.\d+)?: /, 'Repository #, branches to push: '],
  [/^repos\.(\d+)(?:\.\w+)?: /, 'Repository #: '],
  [/^repos: /, 'Repositories: '],
  [/^steps\.(\d+)(?:\.\w+)*: /, 'Boot step #: '],
  [/^env\.(?=[A-Za-z_]\w*: )/, 'Variable '],
  [/^ports\.(?=\w+: )/, 'Port '],
  [/^extraBuildCommands: /, 'Extra build commands: '],
  [/^diskSize: /, 'Disk size: '],
  [/^prebuildDisk: /, 'Pre-build a disk: '],
  [/^warmCount: /, 'Warm count: '],
  [/^displayName: /, 'Profile name: '],
  [/^workspaceId: /, 'Workspace: '],
  [/^network: /, 'Network: '],
  [/^name: /, 'Profile id: '],
  [/^description: /, 'Description: '],
];

function problemText(problem: string): string {
  for (const [path, label] of FIELD_LABELS) {
    const found = path.exec(problem);
    if (found) {
      return label.replace('#', String(Number(found[1] ?? 0) + 1)) + problem.slice(found[0].length);
    }
  }
  return problem;
}

/** What is sent for the form as it stands. Exported for its test. */
export function toFields(state: FormState): SandboxEnvironmentFields {
  const session = minutes(state.sessionMinutes);
  const idle = minutes(state.idleMinutes);
  return {
    name: state.name,
    displayName: state.displayName.trim(),
    description: state.description.trim(),
    workspaceId: state.workspaceId.trim(),
    repos: state.repos.map(repo => ({
      url: repo.url.trim(),
      branch: repo.branch.trim(),
      ...(repo.folder.trim() ? { folder: repo.folder.trim() } : {}),
      access: repo.access,
      ...sentPush(repo.access, repo.push),
    })),
    steps: state.steps,
    ports: Object.fromEntries(state.ports.map(row => [row.name.trim(), Number(row.port)])),
    ...(session !== undefined ? { sessionTimeoutMs: session } : {}),
    ...(idle !== undefined ? { idleTimeoutMs: idle } : {}),
    // with no disk there is no builder to run them: firstProblem stops a form that has some
    ...(state.prebuildDisk && state.extraBuildCommands.trim()
      ? { extraBuildCommands: state.extraBuildCommands }
      : {}),
    image: state.image,
    // left out with no disk: claw-auth refuses a disk size for an environment that has none
    ...(state.prebuildDisk ? { prebuildDisk: true, diskSize: state.diskSize } : {}),
    resources: state.resources,
    warmCount: Number(state.warmCount),
    env: state.env.map(row => ({ name: row.name.trim(), value: row.value })),
    network: state.network,
  };
}

function Section({
  title,
  hint,
  children,
}: {
  title: string;
  hint?: string;
  children: ReactNode;
}): ReactElement {
  return (
    <section className='rounded-xl border border-border p-5'>
      <h3 className='text-sm font-semibold'>{title}</h3>
      {hint && <p className='mt-0.5 text-xs text-muted-foreground'>{hint}</p>}
      <div className='mt-4 flex flex-col gap-4'>{children}</div>
    </section>
  );
}

function Row({
  label,
  hint,
  wide,
  required,
  children,
}: {
  label: string;
  hint?: string;
  required?: boolean;
  wide?: boolean;
  children: ReactNode;
}): ReactElement {
  return (
    <label className={cn('flex flex-col gap-1.5 text-sm', wide && 'md:col-span-2')}>
      <span className='font-medium'>
        {label}
        {required && (
          <span className='ml-0.5 text-destructive' aria-hidden>
            *
          </span>
        )}
      </span>
      {children}
      {hint && <span className='text-xs text-muted-foreground'>{hint}</span>}
    </label>
  );
}

function Choice({
  id,
  value,
  options,
  onChange,
  placeholder,
}: {
  id: string;
  value: string;
  options: Array<{ value: string; label: string }>;
  onChange: (value: string) => void;
  /** Shown while nothing is chosen. */
  placeholder?: string;
}): ReactElement {
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger id={id}>
        <SelectValue placeholder={placeholder} />
      </SelectTrigger>
      <SelectContent>
        {options.map(option => (
          <SelectItem key={option.value} value={option.value}>
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function RemoveButton({ what, onClick }: { what: string; onClick: () => void }): ReactElement {
  return (
    <Button
      variant='ghost'
      size='icon'
      aria-label={`Remove ${what}`}
      onClick={onClick}
      data-track-category={TRACK}
      data-track-name={`Environment request: remove ${what}`}
    >
      <Trash2 className='size-4' />
    </Button>
  );
}

function AddButton({ what, onClick }: { what: string; onClick: () => void }): ReactElement {
  return (
    <Button
      variant='outline'
      size='sm'
      className='self-start'
      onClick={onClick}
      data-track-category={TRACK}
      data-track-name={`Environment request: add ${what}`}
    >
      <Plus className='size-4' />
      Add {what}
    </Button>
  );
}

const mono = 'font-mono text-[13px]';

/**
 * Why one repository's branches to push would be refused, each reason on its own line under that repository, as it is
 * typed; nothing when there is none. Send stops at the first one. The change form uses it too.
 */
export function PushBranchReasons({
  what,
  reasons,
  className,
}: {
  /** The repository, as the form names it. */
  what: string;
  reasons: string[];
  className?: string;
}): ReactElement | null {
  if (reasons.length === 0) return null;
  return (
    <ul role='alert' className={cn('flex flex-col gap-0.5 text-sm text-destructive', className)}>
      {reasons.map(reason => (
        <li key={reason}>
          {what}, branches to push: {reason}
        </li>
      ))}
    </ul>
  );
}

/**
 * A list of words kept exactly as typed. The shared tag input is made for tags and rewrites what it is given
 * ("python3.12" becomes "python3-12"), so package names and branch names cannot use it. The change form uses it too.
 */
export function WordList({
  id,
  label,
  value,
  onChange,
  placeholder,
}: {
  /** The id of the field words are typed in, for a problem to put the cursor there. */
  id?: string;
  label: string;
  value: string[];
  onChange: (next: string[]) => void;
  placeholder: string;
}): ReactElement {
  const [typed, setTyped] = useState('');
  const add = (text: string): void => {
    const words = text.split(/[\s,]+/).filter(Boolean);
    const next = [...new Set([...value, ...words])];
    if (next.length !== value.length) onChange(next);
    setTyped('');
  };
  return (
    <div className='flex w-full flex-wrap items-center gap-1.5 rounded-md border border-border bg-background px-2 py-1.5 focus-within:ring-1 focus-within:ring-ring'>
      {value.map(word => (
        <span
          key={word}
          className='flex items-center gap-1 rounded-md border border-border bg-muted px-2 py-0.5 font-mono text-sm text-foreground'
        >
          {word}
          <button
            type='button'
            onClick={() => onChange(value.filter(other => other !== word))}
            className='flex size-6 items-center justify-center rounded hover:bg-accent'
            aria-label={`Remove ${word}`}
            data-track-category={TRACK}
            data-track-name='Environment request: remove from list'
          >
            <X size={12} />
          </button>
        </span>
      ))}
      <input
        id={id}
        type='text'
        aria-label={label}
        value={typed}
        onChange={event => {
          if (/[\s,]$/.test(event.target.value)) add(event.target.value);
          else setTyped(event.target.value);
        }}
        onKeyDown={event => {
          if (event.key === 'Enter') {
            event.preventDefault();
            add(typed);
          } else if (event.key === 'Backspace' && typed === '' && value.length > 0) {
            onChange(value.slice(0, -1));
          }
        }}
        // a word typed without Enter still counts
        onBlur={() => add(typed)}
        placeholder={value.length === 0 ? placeholder : ''}
        className='min-w-20 flex-1 bg-transparent py-0.5 text-sm text-foreground placeholder:text-muted-foreground focus:outline-hidden'
        data-track-category={TRACK}
        data-track-name='Environment request: list input'
      />
    </div>
  );
}

function StepEditor({
  index,
  step,
  onChange,
  onRemove,
}: {
  index: number;
  step: SandboxEnvironmentStep;
  onChange: (step: SandboxEnvironmentStep) => void;
  onRemove: () => void;
}): ReactElement {
  const command = (
    value: string,
    set: (cmd: string) => void,
    placeholder: string,
  ): ReactElement => (
    <Textarea
      value={value}
      onChange={event => set(event.target.value)}
      placeholder={placeholder}
      spellCheck={false}
      rows={Math.min(8, Math.max(2, value.split('\n').length + 1))}
      className={cn('resize-y leading-5', mono)}
    />
  );
  return (
    <div className='flex flex-col gap-3 rounded-lg border border-border p-3'>
      <div className='flex items-center gap-2'>
        <span className='text-xs font-medium text-muted-foreground'>Step {index + 1}</span>
        <Select
          value={step.type}
          onValueChange={type => onChange(EMPTY_STEP[type as SandboxEnvironmentStep['type']])}
        >
          <SelectTrigger id={`env-request-step-${index}`} size='sm' className='w-48'>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {(Object.keys(STEP_LABEL) as SandboxEnvironmentStep['type'][]).map(type => (
              <SelectItem key={type} value={type}>
                {STEP_LABEL[type]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <span className='flex-1' />
        <RemoveButton what={`boot step ${index + 1}`} onClick={onRemove} />
      </div>
      <div className='grid grid-cols-1 gap-3 md:grid-cols-2'>
        {step.type === 'run' && (
          <>
            <Row label='Label' required>
              <Input
                value={step.label}
                onChange={event => onChange({ ...step, label: event.target.value })}
                placeholder='migrate'
              />
            </Row>
            <Row label='Folder' hint='Optional; where the command runs.'>
              <Input
                value={step.cwd ?? ''}
                onChange={event => {
                  const { cwd: _dropped, ...rest } = step;
                  onChange(event.target.value ? { ...rest, cwd: event.target.value } : rest);
                }}
                placeholder='/workspace/web'
                className={mono}
              />
            </Row>
            <Row wide label='Command' required>
              {command(step.cmd, cmd => onChange({ ...step, cmd }), 'npm run migrate')}
            </Row>
          </>
        )}
        {step.type === 'devserver' && (
          <>
            <Row label='Name' required>
              <Input
                value={step.name}
                onChange={event => onChange({ ...step, name: event.target.value })}
                placeholder='web'
              />
            </Row>
            <Row label='Folder' required>
              <Input
                value={step.cwd}
                onChange={event => onChange({ ...step, cwd: event.target.value })}
                placeholder='/workspace/web'
                className={mono}
              />
            </Row>
            <Row wide label='Command' required>
              {command(step.cmd, cmd => onChange({ ...step, cmd }), 'npm run dev')}
            </Row>
          </>
        )}
        {step.type === 'services' && (
          <Row wide label='Command' required>
            {command(step.cmd, cmd => onChange({ ...step, cmd }), 'docker compose up -d')}
          </Row>
        )}
        {step.type === 'install' && (
          <Row wide label='Packages'>
            <WordList
              label='Packages'
              value={step.packages}
              onChange={packages => onChange({ ...step, packages })}
              placeholder='Type a package, press Enter'
            />
          </Row>
        )}
      </div>
    </div>
  );
}

/**
 * Under the repositories: why one can't be used, and, for a pre-built disk only, what its builder leaves off the disk
 * and whether the disk holds none (only to read, never a refusal). With no disk, nothing is said of one. Exported for
 * its test.
 */
export function RepositoryNotes({
  urls,
  gitOrgs,
  prebuildDisk,
}: {
  urls: string[];
  gitOrgs: Pick<SandboxOrgsCheck, 'refusalOf' | 'warningOf' | 'diskWarning'>;
  prebuildDisk: boolean;
}): ReactElement {
  return (
    <>
      {urls.map((url, index) => {
        const refusal = gitOrgs.refusalOf(url);
        const warning = refusal || !prebuildDisk ? undefined : gitOrgs.warningOf(url);
        return refusal ? (
          // the same key as its row above: rows have no id of their own
          // eslint-disable-next-line react/no-array-index-key
          <p key={index} role='alert' className='text-sm text-destructive'>
            Repository {index + 1}: {refusal}
          </p>
        ) : warning ? (
          // only to read: it never stops the request
          // eslint-disable-next-line react/no-array-index-key
          <p
            key={index}
            role='status'
            className='rounded-lg border border-warning/50 bg-warning/5 p-2 text-sm text-foreground'
          >
            Repository {index + 1}: {warning}
          </p>
        ) : null;
      })}
      {prebuildDisk && gitOrgs.diskWarning && (
        // only to read: it never stops the request
        <p
          role='status'
          className='rounded-lg border border-warning/50 bg-warning/5 p-2 text-sm text-foreground'
        >
          {gitOrgs.diskWarning}
        </p>
      )}
    </>
  );
}

function RequestForm({
  lists,
  canGenerate,
  userId,
  workspaces,
  currentWorkspaceId,
  onDone,
}: {
  lists: SandboxEnvironmentLists;
  canGenerate: boolean;
  userId: string;
  /** The only workspaces the request can be for (useSandboxWorkspaces). */
  workspaces: SandboxWorkspace[];
  /** The workspace the page is opened in: chosen at first when it is on the list. */
  currentWorkspaceId: string;
  onDone: () => void;
}): ReactElement {
  const queryClient = useQueryClient();
  const [state, setState] = useState<FormState>(() =>
    initialState(
      lists,
      workspaces.some(workspace => workspace.id === currentWorkspaceId) ? currentWorkspaceId : '',
    ),
  );
  const [problems, setProblems] = useState<string[]>([]);
  // git org tokens as typed, by org: only here, and each is encrypted before it is sent
  const [tokens, setTokens] = useState<Record<string, string>>({});
  const gitOrgs = useSandboxOrgs(
    userId,
    state.repos.map(repo => repo.url),
  );
  const patch = (next: Partial<FormState>): void => setState(current => ({ ...current, ...next }));

  const submit = useMutation({
    mutationFn: () =>
      submitSandboxEnvironmentRequest(userId, toFields(state), tokens, gitOrgs.checked),
    onSuccess: request => {
      void queryClient.invalidateQueries({ queryKey: sandboxEnvironmentRequestsPrefix() });
      toast.success(`"${request.name}" was sent for review`);
      onDone();
    },
    // The form stays as typed; claw-auth's answer names each field that has to change.
    onError: error =>
      setProblems(
        // fetch throws a TypeError when no answer came back; its own text means nothing to a person
        (error instanceof TypeError
          ? 'No answer from the server. Check your connection and try again.'
          : sandboxAdminActionErrorText(error, 'Could not send the request')
        )
          .split('\n')
          .filter(Boolean)
          .map(problemText),
      ),
  });

  const send = (): void => {
    const problem = firstProblem(state, lists);
    if (problem) {
      setProblems([problem.message]);
      document.getElementById(problem.field)?.focus();
      return;
    }
    if (gitOrgs.needsCheck) {
      setProblems([CHECK_REPOSITORIES_TEXT]);
      document.getElementById(CHECK_REPOSITORIES_ID)?.focus();
      return;
    }
    for (const [index, repo] of state.repos.entries()) {
      const refusal = gitOrgs.refusalOf(repo.url);
      if (!refusal) continue;
      setProblems([`Repository ${index + 1}: ${refusal}`]);
      document.getElementById(`env-request-repo-url-${index}`)?.focus();
      return;
    }
    for (const { org, state: has } of gitOrgs.orgs) {
      const tokenProblem =
        has === 'missing' ? sandboxOrgTokenProblem(org, tokens[org] ?? '') : null;
      if (!tokenProblem) continue;
      setProblems([tokenProblem]);
      document.getElementById(orgTokenFieldId(org))?.focus();
      return;
    }
    setProblems([]);
    submit.mutate();
  };

  const setAt = <T,>(rows: T[], index: number, next: T): T[] =>
    rows.map((row, at) => (at === index ? next : row));
  const without = <T,>(rows: T[], index: number): T[] => rows.filter((_, at) => at !== index);

  return (
    <div className='flex h-full flex-col'>
      <div className='min-h-0 flex-1 overflow-y-auto scrollbar-gutter-stable'>
        <div className='max-w-ai-content mx-auto flex min-h-full flex-col gap-5 px-8 pb-8 pt-8'>
          <div>
            <h1 className='text-2xl font-semibold tracking-tight'>Request a sandbox environment</h1>
            <p className='mt-1.5 text-sm text-muted-foreground'>
              You fill in the settings and send them for review. When another admin of your
              organization approves, the deploy files are generated and the environment is listed
              for runs. A person still applies the files to the cluster by hand.
            </p>
            {!canGenerate && (
              <p className='mt-2 rounded-lg border border-border bg-muted/50 p-3 text-xs text-muted-foreground'>
                You can send a request now. It cannot be approved on this deployment until the
                platform&apos;s cluster values are filled in; the Sandbox tab lists which ones.
              </p>
            )}
          </div>

          <Section title='Basics'>
            <div className='grid grid-cols-1 gap-4 md:grid-cols-2'>
              <Row
                label='Profile id'
                required
                hint='Lowercase letters, digits and dashes. Every file and cluster object is named from it, and it cannot be changed later.'
              >
                <Input
                  id='env-request-name'
                  value={state.name}
                  onChange={event => patch({ name: event.target.value })}
                  placeholder='acme-web'
                  className={mono}
                />
              </Row>
              <Row label='Profile name' required>
                <Input
                  id='env-request-display-name'
                  value={state.displayName}
                  onChange={event => patch({ displayName: event.target.value })}
                  placeholder='Acme web'
                />
              </Row>
              <Row wide label='Description' hint='Shown to people and to agents that pick it.'>
                <Textarea
                  value={state.description}
                  onChange={event => patch({ description: event.target.value })}
                  rows={2}
                />
              </Row>
              <Row
                wide
                label='Workspace'
                required
                {...(workspaces.length > 0 && {
                  hint: 'The workspace whose runs may use this environment. Only the workspaces of your organization where you are an admin or owner are listed.',
                })}
              >
                {workspaces.length > 0 ? (
                  <Choice
                    id='env-request-workspace'
                    value={state.workspaceId}
                    onChange={workspaceId => patch({ workspaceId })}
                    options={workspaces.map(workspace => ({
                      value: workspace.id,
                      label: workspace.name,
                    }))}
                    placeholder='Choose a workspace'
                  />
                ) : (
                  <span id='env-request-workspace' className='text-sm text-destructive'>
                    There is no workspace to ask for: you are not an admin or owner of any workspace
                    of your organization. A request can only be sent for one you are.
                  </span>
                )}
              </Row>
            </div>
          </Section>

          <Section
            title='Repositories'
            hint='Only these are on the list a run is given. The first one is where a run starts. Public GitHub repositories are cloned onto the disk by the builder, with no login. Private ones and Bitbucket ones are not: each sandbox clones them when it starts, through the git gateway. All private or all public: the git gateway refuses a mix. Each one is read only: its sandboxes can fetch it, never push. Choose Read and write for one they should push their branches to.'
          >
            {state.repos.map((repo, index) => (
              <div
                // Rows have no id of their own; the list is only ever edited in place.
                // eslint-disable-next-line react/no-array-index-key
                key={index}
                className='grid grid-cols-1 items-end gap-3 md:grid-cols-[2fr_1fr_1fr_1fr_auto]'
              >
                <Row label={index === 0 ? 'Main repository' : `Repository ${index + 1}`} required>
                  <Input
                    id={`env-request-repo-url-${index}`}
                    value={repo.url}
                    onChange={event =>
                      patch({
                        repos: setAt(state.repos, index, { ...repo, url: event.target.value }),
                      })
                    }
                    placeholder='https://github.com/acme/web.git'
                    className={mono}
                  />
                </Row>
                <Row label='Branch' required>
                  <Input
                    id={`env-request-repo-branch-${index}`}
                    value={repo.branch}
                    onChange={event =>
                      patch({
                        repos: setAt(state.repos, index, { ...repo, branch: event.target.value }),
                      })
                    }
                    className={mono}
                  />
                </Row>
                <Row label='Folder'>
                  <Input
                    value={repo.folder}
                    onChange={event =>
                      patch({
                        repos: setAt(state.repos, index, { ...repo, folder: event.target.value }),
                      })
                    }
                    placeholder='repository name'
                    className={mono}
                  />
                </Row>
                <Row label='Access'>
                  <Choice
                    id={`env-request-repo-access-${index}`}
                    value={repo.access}
                    onChange={access =>
                      patch({
                        repos: setAt(state.repos, index, {
                          ...repo,
                          access: access as SandboxRepoAccess,
                          // a read only repository is never pushed to: its list goes with the switch
                          push: access === 'rw' ? repo.push : [],
                        }),
                      })
                    }
                    options={SANDBOX_REPO_ACCESS_OPTIONS}
                  />
                </Row>
                {state.repos.length > 1 ? (
                  <RemoveButton
                    what={`repository ${index + 1}`}
                    onClick={() => patch({ repos: without(state.repos, index) })}
                  />
                ) : (
                  <span />
                )}
                {repo.access === 'rw' && (
                  <div className='md:col-span-5'>
                    <Row label='Branches its sandboxes may push' hint={PUSH_BRANCHES_HINT}>
                      <WordList
                        id={`env-request-repo-push-${index}`}
                        label={`Branches to push, repository ${index + 1}`}
                        value={repo.push}
                        onChange={push =>
                          patch({ repos: setAt(state.repos, index, { ...repo, push }) })
                        }
                        placeholder='claw/* (default)'
                      />
                    </Row>
                  </div>
                )}
                <PushBranchReasons
                  className='md:col-span-5'
                  what={`Repository ${index + 1}`}
                  reasons={pushBranchReasons(repo.access, repo.push, repo.branch)}
                />
              </div>
            ))}
            <RepositoryNotes
              urls={state.repos.map(repo => repo.url)}
              gitOrgs={gitOrgs}
              prebuildDisk={state.prebuildDisk}
            />
            <AddButton
              what='repository'
              onClick={() => patch({ repos: [...state.repos, NEW_SANDBOX_REPO] })}
            />
            <OrgTokenFields
              gitOrgs={gitOrgs}
              tokens={tokens}
              onChange={(org, value) => setTokens(current => ({ ...current, [org]: value }))}
            />
          </Section>

          <Section
            title='Build'
            hint={
              state.prebuildDisk
                ? 'A builder clones the public GitHub repositories, with no login, runs the standard install for each lock file it finds (npm, pnpm, yarn, bundler, cargo), and the result is saved as the disk every sandbox starts from. It has no git key and no token, so it clones no private or Bitbucket repository.'
                : 'No disk is built. Each sandbox starts empty, clones every repository when it starts, through the git gateway, and runs the boot steps there.'
            }
          >
            <div className='flex flex-col gap-1'>
              <Checkbox
                id='env-request-prebuild-disk'
                checked={state.prebuildDisk}
                onChange={prebuildDisk => patch({ prebuildDisk })}
                label='Pre-build a disk'
                data-track-category={TRACK}
                data-track-name='Environment request: pre-build a disk'
              />
              <span className='text-xs text-muted-foreground'>{PREBUILD_DISK_HINT}</span>
            </div>
            <div className='grid grid-cols-1 gap-4 md:grid-cols-2'>
              <Row label='Base image'>
                <Choice
                  id='env-request-image'
                  value={state.image}
                  onChange={image => patch({ image })}
                  options={Object.entries(lists.images).map(([value, image]) => ({
                    value,
                    label: image.label,
                  }))}
                />
              </Row>
              {state.prebuildDisk && (
                <Row label='Disk size'>
                  <Choice
                    id='env-request-disk'
                    value={state.diskSize}
                    onChange={diskSize => patch({ diskSize })}
                    options={lists.diskSizes.map(value => ({ value, label: value }))}
                  />
                </Row>
              )}
              <Row label='CPU and memory'>
                <Choice
                  id='env-request-resources'
                  value={state.resources}
                  onChange={resources => patch({ resources })}
                  options={Object.entries(lists.resourceSizes).map(([value, size]) => ({
                    value,
                    label: size.label,
                  }))}
                />
              </Row>
              <Row
                label='Warm count'
                hint={`Sandboxes kept ready, from ${lists.warmCount.min} to ${lists.warmCount.max}.`}
              >
                <Input
                  id='env-request-warm-count'
                  type='number'
                  min={lists.warmCount.min}
                  max={lists.warmCount.max}
                  value={state.warmCount}
                  onChange={event => patch({ warmCount: event.target.value })}
                />
              </Row>
              {/* shown with no disk only while it holds text, so that it can be cleared */}
              {(state.prebuildDisk || state.extraBuildCommands.trim() !== '') && (
                <Row
                  wide
                  label='Extra build commands'
                  hint='Optional. Runs once in the builder after the standard install, in the main repository, so only when that one is on the disk (a public GitHub repository). Only npm packages can be downloaded there: a command that fails stops the build. The reviewer reads this before approving.'
                >
                  <Textarea
                    value={state.extraBuildCommands}
                    onChange={event => patch({ extraBuildCommands: event.target.value })}
                    placeholder='npm run build'
                    spellCheck={false}
                    rows={Math.min(
                      12,
                      Math.max(3, state.extraBuildCommands.split('\n').length + 1),
                    )}
                    className={cn('resize-y leading-5', mono)}
                  />
                </Row>
              )}
            </div>
          </Section>

          <Section title='Boot steps' hint='Run at every sandbox start, in this order.'>
            {state.steps.map((step, index) => (
              <StepEditor
                // eslint-disable-next-line react/no-array-index-key
                key={index}
                index={index}
                step={step}
                onChange={next => patch({ steps: setAt(state.steps, index, next) })}
                onRemove={() => patch({ steps: without(state.steps, index) })}
              />
            ))}
            <AddButton
              what='boot step'
              onClick={() => patch({ steps: [...state.steps, EMPTY_STEP.run] })}
            />
          </Section>

          <Section
            title='Ports'
            hint='The ports your app listens on. Listing them doesn’t open or block anything.'
          >
            {state.ports.map((row, index) => (
              <div
                // eslint-disable-next-line react/no-array-index-key
                key={index}
                className='grid grid-cols-[1fr_1fr_auto] items-end gap-3'
              >
                <Row label='Name' required>
                  <Input
                    id={`env-request-port-${index}`}
                    value={row.name}
                    onChange={event =>
                      patch({
                        ports: setAt(state.ports, index, { ...row, name: event.target.value }),
                      })
                    }
                    placeholder='web'
                  />
                </Row>
                <Row label='Port' required>
                  <Input
                    type='number'
                    min={1024}
                    max={65535}
                    value={row.port}
                    onChange={event =>
                      patch({
                        ports: setAt(state.ports, index, { ...row, port: event.target.value }),
                      })
                    }
                    placeholder='3000'
                  />
                </Row>
                <RemoveButton
                  what={`port ${index + 1}`}
                  onClick={() => patch({ ports: without(state.ports, index) })}
                />
              </div>
            ))}
            <AddButton
              what='port'
              onClick={() => patch({ ports: [...state.ports, { name: '', port: '' }] })}
            />
          </Section>

          <Section
            title='Time limits'
            hint='Optional. Left empty, the platform’s own limits apply.'
          >
            <div className='grid grid-cols-1 gap-4 md:grid-cols-2'>
              <Row label='Longest session (minutes)'>
                <Input
                  type='number'
                  min={1}
                  value={state.sessionMinutes}
                  onChange={event => patch({ sessionMinutes: event.target.value })}
                />
              </Row>
              <Row label='Stop when idle for (minutes)'>
                <Input
                  type='number'
                  min={1}
                  value={state.idleMinutes}
                  onChange={event => patch({ idleMinutes: event.target.value })}
                />
              </Row>
            </div>
          </Section>

          <Section
            title='Variables'
            hint='Plain names and values, visible to everything in the sandbox. Never a secret: a value that looks like one is refused.'
          >
            {state.env.map((row, index) => (
              <div
                // eslint-disable-next-line react/no-array-index-key
                key={index}
                className='grid grid-cols-[1fr_2fr_auto] items-end gap-3'
              >
                <Row label='Name' required>
                  <Input
                    id={`env-request-env-${index}`}
                    value={row.name}
                    onChange={event =>
                      patch({
                        env: setAt(state.env, index, {
                          ...row,
                          name: event.target.value.toUpperCase(),
                        }),
                      })
                    }
                    placeholder='APP_MODE'
                    className={mono}
                  />
                </Row>
                <Row label='Value'>
                  <Input
                    value={row.value}
                    onChange={event =>
                      patch({ env: setAt(state.env, index, { ...row, value: event.target.value }) })
                    }
                    placeholder='development'
                    className={mono}
                  />
                </Row>
                <RemoveButton
                  what={`variable ${index + 1}`}
                  onClick={() => patch({ env: without(state.env, index) })}
                />
              </div>
            ))}
            <AddButton
              what='variable'
              onClick={() => patch({ env: [...state.env, { name: '', value: '' }] })}
            />
          </Section>

          <Section
            title='Network'
            hint='Git works either way, through the platform’s git gateway. Nothing else can be opened here: which sites count as package sites is the platform’s setting, the same for every workspace.'
          >
            <div className='flex items-start gap-3 text-sm'>
              <Switch
                id='env-request-package-sites'
                checked={state.network === 'package-sites'}
                onCheckedChange={on => patch({ network: on ? 'package-sites' : 'none' })}
                aria-label='Package sites'
              />
              <span>
                <span className='font-medium'>Package sites</span>
                <span className='block text-xs text-muted-foreground'>
                  On: its sandboxes can download packages from the platform’s package sites. Off:
                  they reach no site at all.
                </span>
              </span>
            </div>
            <p className='text-xs text-muted-foreground'>
              {state.prebuildDisk ? DISK_PACKAGES_TEXT : NO_DISK_PACKAGES_TEXT}
            </p>
          </Section>
        </div>
      </div>

      <div className='shrink-0 border-t border-border bg-background'>
        <div className='max-w-ai-content mx-auto flex items-center gap-3 px-8 py-3'>
          <div role='alert' className='min-w-0 flex-1 text-sm text-destructive'>
            {problems.length === 1 && problems[0]}
            {problems.length > 1 && (
              <ul className='max-h-24 list-disc overflow-y-auto pl-5'>
                {problems.map(problem => (
                  <li key={problem}>{problem}</li>
                ))}
              </ul>
            )}
          </div>
          <Button
            variant='outline'
            onClick={onDone}
            disabled={submit.isPending}
            data-track-category={TRACK}
            data-track-name='Environment request: cancel'
          >
            Cancel
          </Button>
          <Button
            onClick={send}
            disabled={submit.isPending || workspaces.length === 0}
            data-track-category={TRACK}
            data-track-name='Environment request: send for review'
          >
            {submit.isPending ? 'Sending…' : 'Send for review'}
          </Button>
        </div>
      </div>
    </div>
  );
}

/**
 * Route: /ai/admin/sandbox/request/new (org admins). Sent or cancelled, it goes back to the Admin
 * Panel's Sandbox tab.
 */
export function SandboxEnvironmentRequestPage(): ReactElement {
  const { workspaceId } = useParams<{ workspaceId?: string }>();
  const navigate = useNavigate();
  const userId = useClawUserId();
  const options = useQuery({
    queryKey: sandboxEnvironmentOptionsKey(),
    queryFn: () => getSandboxEnvironmentOptions(userId ?? ''),
    enabled: Boolean(userId),
  });
  const choices = useSandboxWorkspaces();
  const done = (): void => void navigate(adminSandboxTabUrl(workspaceId));

  if (options.isError) {
    return (
      <div className='flex flex-col items-start gap-3 p-8 text-sm'>
        <p className='text-destructive'>
          {clawErrorText(options.error, 'Could not load the form for a sandbox environment')}
        </p>
        <Button
          variant='outline'
          onClick={() => void options.refetch()}
          data-track-category={TRACK}
          data-track-name='Environment request: retry loading'
        >
          Try again
        </Button>
      </div>
    );
  }
  if (!userId || options.isPending) {
    return <div className='p-8 text-sm text-muted-foreground'>Loading the form…</div>;
  }
  if (!options.data.lists) {
    return (
      <div className='flex max-w-2xl flex-col gap-2 p-8 text-sm'>
        <p className='font-medium'>Sandbox environment requests are not set up here yet.</p>
        <p className='text-muted-foreground'>
          The platform file that lists the images and sizes a request can pick is missing or
          incomplete. Whoever runs this deployment has to fix these:
        </p>
        <ul className='list-disc pl-5 text-muted-foreground'>
          {options.data.listProblems.map(problem => (
            <li key={problem}>{problem}</li>
          ))}
        </ul>
      </div>
    );
  }
  if (choices.error) {
    return (
      <div className='flex flex-col items-start gap-3 p-8 text-sm'>
        <p className='text-destructive'>
          Could not load the workspaces a sandbox environment can be asked for.
        </p>
        <Button
          variant='outline'
          onClick={choices.retry}
          data-track-category={TRACK}
          data-track-name='Environment request: retry loading workspaces'
        >
          Try again
        </Button>
      </div>
    );
  }
  if (!choices.workspaces) {
    return <div className='p-8 text-sm text-muted-foreground'>Loading the form…</div>;
  }
  return (
    <RequestForm
      lists={options.data.lists}
      canGenerate={options.data.canGenerate}
      userId={userId}
      workspaces={choices.workspaces}
      currentWorkspaceId={workspaceId ?? ''}
      onDone={done}
    />
  );
}
