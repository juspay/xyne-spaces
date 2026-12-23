/**
 *
 * Human explanation of this file :
 *
 * the form that asks for a change of an existing sandbox profile (org admins only). It sends only what can change
 * without new machine files: the name, the description, the timeouts, the boot steps, repositories to add, each
 * read only unless the person asking picks read and write for it, and for a repository the profile has, its access
 * (read only or read and write) and the branches its sandboxes may push. A list is for read and write only, and
 * replaces claw/*; a switch to read only leaves no list.
 * Nothing is changed here: another admin of the org approves the request, with the values before and after in front of
 * them. Everything else of a profile needs a new environment; a built-in profile
 * changes in code. Whether it has a pre-built disk is shown, never asked: the vault keeps it with the approved request,
 * which no change touches. claw-auth checks all of it again (sandbox-environment/profile-edits.ts).
 */
import { useState, type ReactElement, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate, useParams } from 'react-router-dom';
import { ArrowDown, ArrowUp, Plus, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import type { SandboxSetupStep } from '@xyne/shared';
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
import { TagChipInput } from '@/components/ui/TagChipInput/TagChipInput';
import Textarea from '@/components/ui/Textarea';
import { useClawUserId } from '@/hooks/useIsAgentAdmin';
import { clawErrorText } from '@/services/claw/clawRequest';
import {
  CHECK_REPOSITORIES_TEXT,
  getSandboxProfileToEdit,
  NEW_SANDBOX_REPO,
  PUSH_BRANCHES_HINT,
  repoAccessForm,
  SANDBOX_REPO_ACCESS_OPTIONS,
  sandboxAdminActionErrorText,
  sandboxOrgTokenProblem,
  sandboxProfileChanges,
  submitSandboxProfileEdit,
  type SandboxProfileForm,
  type SandboxProfileToEdit,
  type SandboxRepoAccess,
} from '@/services/claw/sandboxEnvironmentRequestsService';
import { pushBranchReasons } from '@/services/claw/sandboxPushBranches';
import { approvedWithDisk } from '../../../../../../packages/xyne-claw-shared/src/sandbox-env/environment-approval';
import { cn } from '@/utils/classNames';
import {
  sandboxEnvironmentRequestsPrefix,
  sandboxProfileToEditKey,
} from '../library/admin/hooks/adminQueryKeys';
import {
  CHECK_REPOSITORIES_ID,
  orgTokenFieldId,
  OrgTokenFields,
  useSandboxOrgs,
} from './SandboxOrgTokens';
import { PushBranchReasons, WordList } from './SandboxEnvironmentRequestForm';
import { adminSandboxTabUrl } from './sandboxPaths';

const TRACK = 'Environments';

type Step = SandboxSetupStep;

const EMPTY_STEP: Record<Step['type'], Step> = {
  install: { type: 'install', packages: [] },
  services: { type: 'services', cmd: '' },
  devserver: { type: 'devserver', name: '', cmd: '', cwd: '' },
  run: { type: 'run', label: '', cmd: '' },
};

const STEP_LABEL: Record<Step['type'], string> = {
  install: 'Install packages',
  services: 'Start services',
  devserver: 'Dev server',
  run: 'Run command',
};

function omit<T extends object, K extends keyof T>(value: T, key: K): Omit<T, K> {
  const { [key]: _omitted, ...rest } = value;
  return rest;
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
  /** Spans both columns of the grid it sits in. */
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

function Text({
  id,
  value,
  onChange,
  placeholder,
  mono,
}: {
  id?: string;
  value: string | undefined;
  onChange: (value: string) => void;
  placeholder?: string;
  mono?: boolean;
}): ReactElement {
  return (
    <Input
      {...(id ? { id } : {})}
      value={value ?? ''}
      onChange={event => onChange(event.target.value)}
      placeholder={placeholder}
      className={cn(mono && 'font-mono text-[13px]')}
    />
  );
}

/** Shell commands run long (nix run …, multi-line scripts); grows with its content. */
function CommandBox({
  value,
  onChange,
  placeholder,
}: {
  value: string | undefined;
  onChange: (value: string) => void;
  placeholder?: string;
}): ReactElement {
  return (
    <Textarea
      value={value ?? ''}
      onChange={event => onChange(event.target.value)}
      placeholder={placeholder}
      spellCheck={false}
      rows={Math.min(12, Math.max(3, (value ?? '').split('\n').length + 1))}
      className='resize-y font-mono text-[13px] leading-5'
    />
  );
}

/** A number field; `scale` converts what is shown (e.g. minutes) to what is stored (ms). */
function NumberField({
  value,
  onChange,
  scale = 1,
  placeholder,
}: {
  value: number | undefined;
  onChange: (value: number | undefined) => void;
  scale?: number;
  placeholder?: string;
}): ReactElement {
  return (
    <Input
      type='number'
      min={0}
      value={value === undefined ? '' : value / scale}
      placeholder={placeholder}
      onChange={event =>
        onChange(
          event.target.value === '' ? undefined : Math.round(Number(event.target.value) * scale),
        )
      }
    />
  );
}

function StepEditor({
  step,
  index,
  count,
  onChange,
  onMove,
  onRemove,
}: {
  step: Step;
  index: number;
  count: number;
  onChange: (step: Step) => void;
  onMove: (to: number) => void;
  onRemove: () => void;
}): ReactElement {
  return (
    <li className='rounded-lg border border-border bg-muted/20 p-4'>
      <div className='mb-3 flex items-center gap-2'>
        <span className='flex size-6 shrink-0 items-center justify-center rounded-full bg-primary/10 text-xs font-semibold text-primary'>
          {index + 1}
        </span>
        <Select
          value={step.type}
          onValueChange={type => onChange(EMPTY_STEP[type as Step['type']])}
        >
          <SelectTrigger size='sm' className='w-44'>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {(Object.keys(STEP_LABEL) as Step['type'][]).map(type => (
              <SelectItem key={type} value={type}>
                {STEP_LABEL[type]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <span className='flex-1' />
        <Button
          variant='ghost'
          size='sm'
          aria-label='Move up'
          disabled={index === 0}
          onClick={() => onMove(index - 1)}
        >
          <ArrowUp className='size-4' />
        </Button>
        <Button
          variant='ghost'
          size='sm'
          aria-label='Move down'
          disabled={index === count - 1}
          onClick={() => onMove(index + 1)}
        >
          <ArrowDown className='size-4' />
        </Button>
        <Button variant='ghost' size='sm' aria-label='Remove step' onClick={onRemove}>
          <Trash2 className='size-4' />
        </Button>
      </div>
      <div className='grid grid-cols-1 gap-3 md:grid-cols-2'>
        {step.type === 'install' && (
          <>
            <Row wide label='Packages'>
              <TagChipInput
                value={step.packages}
                onChange={packages => onChange({ ...step, packages })}
                placeholder='Type a package, press Enter'
              />
            </Row>
            <Row wide label='Command' hint='Optional; replaces the default install command.'>
              <CommandBox value={step.cmd} onChange={cmd => onChange({ ...step, cmd })} />
            </Row>
          </>
        )}
        {step.type === 'services' && (
          <>
            <Row
              wide
              required
              label='Command'
              hint='Starts the background services (databases, queues).'
            >
              <CommandBox
                value={step.cmd}
                placeholder='cd /workspace/my-repo && nix run .#services -- --tui=false'
                onChange={cmd => onChange({ ...step, cmd })}
              />
            </Row>
            <Row
              wide
              label='Marker path'
              hint='If the template prebake already started this and dropped this file, the launch is skipped and only the health check runs.'
            >
              <Text
                mono
                value={step.markerPath}
                placeholder='/tmp/services-up'
                onChange={markerPath => onChange({ ...step, markerPath })}
              />
            </Row>
            <Row
              wide
              label='Health check command'
              hint='Optional. Repeated until it passes or times out.'
            >
              <CommandBox
                value={step.healthCheck?.cmd}
                placeholder='for p in 5432 6379; do nc -z 127.0.0.1 $p || { echo MISSING:$p; exit 0; }; done; echo all-up'
                onChange={cmd =>
                  onChange(
                    cmd
                      ? {
                          ...step,
                          healthCheck: {
                            successCondition: 'all-up',
                            intervalMs: 5_000,
                            timeoutMs: 5 * 60_000,
                            ...step.healthCheck,
                            cmd,
                          },
                        }
                      : omit(step, 'healthCheck'),
                  )
                }
              />
            </Row>
            {step.healthCheck && (
              <>
                <Row
                  wide
                  label='Passes when'
                  hint={
                    step.healthCheck.successCondition === 'all-up'
                      ? 'The command prints exactly all-up.'
                      : 'Every output line starts with Up or contains healthy (docker ps style).'
                  }
                >
                  <Select
                    value={step.healthCheck.successCondition}
                    onValueChange={successCondition =>
                      onChange({
                        ...step,
                        healthCheck: {
                          ...step.healthCheck!,
                          successCondition: successCondition as 'all-healthy' | 'all-up',
                        },
                      })
                    }
                  >
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value='all-up'>Output is all-up</SelectItem>
                      <SelectItem value='all-healthy'>Every line is Up / healthy</SelectItem>
                    </SelectContent>
                  </Select>
                </Row>
                <Row label='Check every (seconds)'>
                  <NumberField
                    scale={1000}
                    value={step.healthCheck.intervalMs}
                    onChange={intervalMs =>
                      onChange({
                        ...step,
                        healthCheck: { ...step.healthCheck!, intervalMs: intervalMs ?? 5_000 },
                      })
                    }
                  />
                </Row>
                <Row label='Give up after (seconds)'>
                  <NumberField
                    scale={1000}
                    value={step.healthCheck.timeoutMs}
                    onChange={timeoutMs =>
                      onChange({
                        ...step,
                        healthCheck: { ...step.healthCheck!, timeoutMs: timeoutMs ?? 5 * 60_000 },
                      })
                    }
                  />
                </Row>
              </>
            )}
          </>
        )}
        {step.type === 'devserver' && (
          <>
            <Row required label='Name' hint='Shown to agents, e.g. backend.'>
              <Text value={step.name} onChange={name => onChange({ ...step, name })} />
            </Row>
            <Row required label='Working directory'>
              <Text
                mono
                value={step.cwd}
                placeholder='/workspace/my-repo/apps/backend'
                onChange={cwd => onChange({ ...step, cwd })}
              />
            </Row>
            <Row wide required label='Command' hint='Runs in the background for the whole session.'>
              <CommandBox
                value={step.cmd}
                placeholder='npm run dev'
                onChange={cmd => onChange({ ...step, cmd })}
              />
            </Row>
            <Row
              wide
              label='Marker path'
              hint='If the prebake already started it and dropped this file, the launch is skipped (avoids a port clash).'
            >
              <Text
                mono
                value={step.markerPath}
                placeholder='/tmp/backend-up'
                onChange={markerPath => onChange({ ...step, markerPath })}
              />
            </Row>
          </>
        )}
        {step.type === 'run' && (
          <>
            <Row required label='Label' hint='What the step does, shown in the boot log.'>
              <Text
                value={step.label}
                placeholder='sync DB schema (prisma db push)'
                onChange={label => onChange({ ...step, label })}
              />
            </Row>
            <Row label='Working directory'>
              <Text mono value={step.cwd} onChange={cwd => onChange({ ...step, cwd })} />
            </Row>
            <Row
              wide
              required
              label='Command'
              hint='Runs on every sandbox claim and must finish before the next step.'
            >
              <CommandBox value={step.cmd} onChange={cmd => onChange({ ...step, cmd })} />
            </Row>
            <Row label='Timeout (seconds)'>
              <NumberField
                scale={1000}
                value={step.timeoutMs}
                onChange={timeoutMs =>
                  onChange(
                    timeoutMs === undefined ? omit(step, 'timeoutMs') : { ...step, timeoutMs },
                  )
                }
              />
            </Row>
          </>
        )}
      </div>
    </li>
  );
}

/**
 * The first required field that is empty, or the first branch list that would be refused, and the field to go to.
 * Everything else claw-auth checks. `repos`: the repositories the profile has, each with its own branch.
 */
function firstProblem(
  form: SandboxProfileForm,
  repos: SandboxProfileToEdit['repos'],
): { message: string; field?: string } | null {
  if (!form.name.trim()) return { message: 'Profile name: required', field: 'profile-edit-name' };
  for (const [index, step] of form.steps.entries()) {
    const missing =
      step.type === 'install'
        ? null
        : step.type === 'services'
          ? !step.cmd && 'command'
          : step.type === 'devserver'
            ? (!step.name && 'name') ||
              (!step.cwd && 'working directory') ||
              (!step.cmd && 'command')
            : (!step.label && 'label') || (!step.cmd && 'command');
    if (missing) return { message: `Boot step ${index + 1}: ${missing} is required` };
  }
  for (const repo of repos ?? []) {
    const set = form.repoAccess[repo.repo];
    const [reason] = set ? pushBranchReasons(set.access, set.push, repo.branch) : [];
    if (reason) {
      return {
        message: `${repo.repo}, branches to push: ${reason}`,
        // a read only repository has no list to go to: its access does
        field:
          set?.access === 'rw'
            ? `profile-edit-push-${repo.repo}`
            : `profile-edit-access-${repo.repo}`,
      };
    }
  }
  for (const [index, repo] of form.addRepos.entries()) {
    const field = `profile-edit-repo-url-${index}`;
    if (!repo.url.trim())
      return { message: `Added repository ${index + 1}: clone address is required`, field };
    if (!repo.branch.trim())
      return { message: `Added repository ${index + 1}: branch is required`, field };
    const [reason] = pushBranchReasons(repo.access, repo.push, repo.branch);
    if (reason) {
      return {
        message: `Added repository ${index + 1}, branches to push: ${reason}`,
        field:
          repo.access === 'rw'
            ? `profile-edit-repo-push-${index}`
            : `profile-edit-repo-access-${index}`,
      };
    }
  }
  return null;
}

const FIELD_LABELS: Array<[RegExp, string]> = [
  [/^steps\.(\d+)\.?/, 'Boot step #: '],
  [/^(?:changes\.)?addRepos\.(\d+)\.push(?:\.\d+)?: /, 'Added repository #, branches to push: '],
  [/^(?:changes\.)?addRepos\.(\d+)\.?/, 'Added repository #: '],
  // a repository the profile has is named by its place on the signed list (host/path)
  [/^(?:changes\.)?repoAccess\.([^:]+?)\.push(?:\.\d+)?: /, '$1, branches to push: '],
  [/^(?:changes\.)?repoAccess\.([^:]+?): /, '$1: '],
  [/^(?:changes\.)?name: /, 'Profile name: '],
  [/^(?:changes\.)?description: /, 'Description: '],
  [/^(?:changes\.)?sessionTimeoutMs: /, 'Session: '],
  [/^(?:changes\.)?idleTimeoutMs: /, 'Idle: '],
];

/** claw-auth's answer with the form's own names for the fields. */
function problemText(problem: string): string {
  for (const [path, label] of FIELD_LABELS) {
    const found = path.exec(problem);
    if (found) {
      const named = label.includes('$1')
        ? label.replace('$1', found[1] ?? '')
        : label.replace('#', String(Number(found[1] ?? 0) + 1));
      return named + problem.slice(found[0].length);
    }
  }
  return problem;
}

/** A repository's access, and on read and write its branches to push, as both kinds of rows of the form show them. */
function AccessFields({
  id,
  pushId,
  label,
  what,
  branch,
  access,
  push,
  onChange,
}: {
  id: string;
  /** The id of the field its branches are typed in. */
  pushId: string;
  label: string;
  /** The repository, as the form names it in a problem. */
  what: string;
  /** The repository's own branch, which its list may not cover. */
  branch: string;
  access: SandboxRepoAccess;
  push: string[];
  onChange: (next: { access: SandboxRepoAccess; push: string[] }) => void;
}): ReactElement {
  return (
    <>
      <Row label='Access'>
        <Select
          value={access}
          onValueChange={next =>
            // a read only repository is never pushed to: its list goes with the switch
            onChange({ access: next as SandboxRepoAccess, push: next === 'rw' ? push : [] })
          }
        >
          <SelectTrigger id={id}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {SANDBOX_REPO_ACCESS_OPTIONS.map(option => (
              <SelectItem key={option.value} value={option.value}>
                {option.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Row>
      {access === 'rw' && (
        <Row wide label='Branches its sandboxes may push' hint={PUSH_BRANCHES_HINT}>
          <WordList
            id={pushId}
            label={label}
            value={push}
            onChange={next => onChange({ access, push: next })}
            placeholder='claw/* (default)'
          />
        </Row>
      )}
      <PushBranchReasons
        className='md:col-span-2'
        what={what}
        reasons={pushBranchReasons(access, push, branch)}
      />
    </>
  );
}

function EditForm({
  profile,
  userId,
  onDone,
}: {
  profile: SandboxProfileToEdit;
  userId: string;
  onDone: () => void;
}): ReactElement {
  const queryClient = useQueryClient();
  const { config } = profile;
  const [form, setForm] = useState<SandboxProfileForm>(() => ({
    name: config.name,
    description: config.description,
    sessionTimeoutMs: config.sessionTimeoutMs,
    idleTimeoutMs: config.idleTimeoutMs,
    steps: config.steps,
    addRepos: [],
    repoAccess: repoAccessForm(profile.repos),
  }));
  const [problems, setProblems] = useState<string[]>([]);
  // git org tokens as typed, by org: only here, and each is encrypted before it is sent
  const [tokens, setTokens] = useState<Record<string, string>>({});
  const gitOrgs = useSandboxOrgs(
    userId,
    form.addRepos.map(repo => repo.url),
    true,
  );
  const patch = (next: Partial<SandboxProfileForm>): void =>
    setForm(current => ({ ...current, ...next }));
  const { steps, addRepos } = form;
  const setRepo = (index: number, next: Partial<(typeof addRepos)[number]>): void =>
    patch({ addRepos: addRepos.map((repo, at) => (at === index ? { ...repo, ...next } : repo)) });

  const changes = sandboxProfileChanges(profile, form);
  const changed = Object.keys(changes).length > 0;

  const submit = useMutation({
    mutationFn: () => submitSandboxProfileEdit(userId, profile, changes, tokens, gitOrgs.checked),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: sandboxEnvironmentRequestsPrefix() });
      toast.success(`The change of "${profile.key}" was sent for review`);
      onDone();
    },
    // the form stays as typed; claw-auth's answer names each field that has to change
    onError: error =>
      setProblems(
        (error instanceof TypeError
          ? 'No answer from the server. Check your connection and try again.'
          : sandboxAdminActionErrorText(error, 'Could not send the change')
        )
          .split('\n')
          .filter(Boolean)
          .map(problemText),
      ),
  });

  const send = (): void => {
    const problem = firstProblem(form, profile.repos);
    if (problem) {
      setProblems([problem.message]);
      if (problem.field) document.getElementById(problem.field)?.focus();
      return;
    }
    if (gitOrgs.needsCheck) {
      setProblems([CHECK_REPOSITORIES_TEXT]);
      document.getElementById(CHECK_REPOSITORIES_ID)?.focus();
      return;
    }
    for (const [index, repo] of addRepos.entries()) {
      const refusal = gitOrgs.refusalOf(repo.url);
      if (!refusal) continue;
      setProblems([`Added repository ${index + 1}: ${refusal}`]);
      document.getElementById(`profile-edit-repo-url-${index}`)?.focus();
      return;
    }
    for (const { org, state } of gitOrgs.orgs) {
      const tokenProblem =
        state === 'missing' ? sandboxOrgTokenProblem(org, tokens[org] ?? '') : null;
      if (!tokenProblem) continue;
      setProblems([tokenProblem]);
      document.getElementById(orgTokenFieldId(org))?.focus();
      return;
    }
    setProblems([]);
    submit.mutate();
  };

  const existing = [
    ...(config.repoUrl
      ? [{ url: config.repoUrl, branch: config.defaultBranch, workDir: config.workDir }]
      : []),
    ...(config.auxRepos ?? []).map(aux => ({
      url: aux.url,
      branch: aux.defaultBranch,
      workDir: aux.workDir,
    })),
  ];
  // the repositories the profile has, as their sandboxes get them now; null when claw-auth could not read them
  const { repos } = profile;

  return (
    <div className='flex h-full flex-col'>
      <div className='min-h-0 flex-1 overflow-y-auto scrollbar-gutter-stable'>
        <div className='max-w-ai-content mx-auto flex min-h-full flex-col gap-5 px-8 pb-8 pt-8'>
          <div>
            <h1 className='text-2xl font-semibold tracking-tight'>
              Change {config.name || profile.key}
            </h1>
            <p className='mt-1.5 text-sm text-muted-foreground'>
              Another admin of your organization approves the change before anything happens. The
              template, the ports, the branch and the repositories{' '}
              <span className='font-mono'>{profile.key}</span> already has can&apos;t be changed or
              removed: request a new environment for that. What its sandboxes may do with each of
              those repositories can be changed: read only or read and write, and the branches they
              may push.
            </p>
            {profile.waitingRequestId && (
              <p
                role='status'
                className='mt-2 rounded-lg border border-border bg-muted/50 p-3 text-xs text-foreground'
              >
                A change of this profile is already waiting for review. It must be approved or
                rejected before you can send another one.
              </p>
            )}
          </div>

          <Section title='Basics'>
            <Row required label='Profile name'>
              <Text id='profile-edit-name' value={form.name} onChange={name => patch({ name })} />
            </Row>
            <Row label='Description' hint='Shown to agents when they pick a profile.'>
              <Textarea
                value={form.description}
                onChange={event => patch({ description: event.target.value })}
                rows={3}
              />
            </Row>
          </Section>

          <Section title='Lifetime' hint='Minutes. Empty uses the platform default.'>
            <div className='grid grid-cols-1 gap-4 md:grid-cols-2'>
              <Row label='Session'>
                <NumberField
                  scale={60_000}
                  value={form.sessionTimeoutMs}
                  onChange={sessionTimeoutMs => patch({ sessionTimeoutMs })}
                />
              </Row>
              <Row label='Idle'>
                <NumberField
                  scale={60_000}
                  value={form.idleTimeoutMs}
                  onChange={idleTimeoutMs => patch({ idleTimeoutMs })}
                />
              </Row>
            </div>
          </Section>

          <Section
            title='Disk'
            hint='Chosen when the environment was approved. It can’t be changed here: make a new environment to change it.'
          >
            <div className='flex flex-col gap-1'>
              <Checkbox
                id='profile-edit-prebuild-disk'
                checked={approvedWithDisk(profile.stored)}
                onChange={() => undefined}
                disabled
                label='Pre-build a disk'
              />
              <span className='text-xs text-muted-foreground'>
                {approvedWithDisk(profile.stored)
                  ? 'Its sandboxes start from the disk its builder made, with the public GitHub repositories it was approved with on it. A new install step may install packages only in one of those.'
                  : 'No disk: each sandbox clones every repository when it starts, through the git gateway, and its install steps run there, for any repository.'}
              </span>
            </div>
          </Section>

          <Section title='Boot steps' hint='Run in order when the sandbox starts.'>
            {steps.length > 0 && (
              <ol className='flex flex-col gap-3'>
                {steps.map((step, index) => (
                  <StepEditor
                    // steps have no id of their own
                    // eslint-disable-next-line react/no-array-index-key
                    key={index}
                    step={step}
                    index={index}
                    count={steps.length}
                    onChange={next =>
                      patch({ steps: steps.map((s, at) => (at === index ? next : s)) })
                    }
                    onRemove={() => patch({ steps: steps.filter((_, at) => at !== index) })}
                    onMove={to => {
                      const next = [...steps];
                      [next[index], next[to]] = [next[to]!, next[index]!];
                      patch({ steps: next });
                    }}
                  />
                ))}
              </ol>
            )}
            <Button
              variant='outline'
              size='sm'
              className='self-start'
              onClick={() => patch({ steps: [...steps, EMPTY_STEP.run] })}
              data-track-category={TRACK}
              data-track-name='Profile change: add step'
            >
              <Plus className='size-4' />
              Add step
            </Button>
          </Section>

          <Section
            title='Repositories'
            hint='You can switch a repository the profile has between read only and read and write, and name the branches its sandboxes may push. You can add repositories. An added one is not on the disk: a sandbox clones it when it starts, through the git gateway. Each one is read only: its sandboxes can fetch it, never push. Choose Read and write for one they should push their branches to.'
          >
            {repos ? (
              repos.map(repo => {
                const set = form.repoAccess[repo.repo];
                return (
                  <div
                    key={repo.repo}
                    className='grid grid-cols-1 gap-3 rounded-lg border border-border p-4 md:grid-cols-2'
                  >
                    <span className='wrap-break-word font-mono text-xs text-muted-foreground md:col-span-2'>
                      {repo.url} @ {repo.branch} → /workspace/{repo.folder}
                    </span>
                    {set ? (
                      <AccessFields
                        id={`profile-edit-access-${repo.repo}`}
                        pushId={`profile-edit-push-${repo.repo}`}
                        label={`Branches to push, ${repo.repo}`}
                        what={repo.repo}
                        branch={repo.branch}
                        access={set.access}
                        push={set.push}
                        onChange={next =>
                          patch({ repoAccess: { ...form.repoAccess, [repo.repo]: next } })
                        }
                      />
                    ) : (
                      <p role='alert' className='text-sm text-destructive md:col-span-2'>
                        Its access is not known, so it can&apos;t be changed here.
                      </p>
                    )}
                  </div>
                );
              })
            ) : (
              <>
                {existing.length > 0 && (
                  <ul className='flex flex-col gap-1 text-xs text-muted-foreground'>
                    {existing.map(repo => (
                      <li key={repo.workDir} className='wrap-break-word font-mono'>
                        {repo.url} @ {repo.branch} → {repo.workDir}
                      </li>
                    ))}
                  </ul>
                )}
                <p role='alert' className='text-sm text-destructive'>
                  The access of these repositories could not be read, so it can&apos;t be changed
                  here.
                </p>
              </>
            )}
            {addRepos.map((repo, index) => {
              const refusal = gitOrgs.refusalOf(repo.url);
              return (
                <div
                  // rows have no id of their own
                  // eslint-disable-next-line react/no-array-index-key
                  key={index}
                  className='grid grid-cols-1 gap-3 rounded-lg border border-border bg-muted/20 p-4 md:grid-cols-2'
                >
                  <Row wide required label='Clone address'>
                    <Text
                      id={`profile-edit-repo-url-${index}`}
                      mono
                      value={repo.url}
                      placeholder='https://github.com/acme/docs.git'
                      onChange={url => setRepo(index, { url })}
                    />
                  </Row>
                  <Row required label='Branch'>
                    <Text
                      mono
                      value={repo.branch}
                      onChange={branch => setRepo(index, { branch })}
                    />
                  </Row>
                  <Row label='Folder'>
                    <Text
                      mono
                      value={repo.folder}
                      placeholder='repository name'
                      onChange={folder => setRepo(index, { folder })}
                    />
                  </Row>
                  <AccessFields
                    id={`profile-edit-repo-access-${index}`}
                    pushId={`profile-edit-repo-push-${index}`}
                    label={`Branches to push, added repository ${index + 1}`}
                    what={`Added repository ${index + 1}`}
                    branch={repo.branch}
                    access={repo.access}
                    push={repo.push}
                    onChange={next => setRepo(index, next)}
                  />
                  {refusal && (
                    <p role='alert' className='text-sm text-destructive md:col-span-2'>
                      {refusal}
                    </p>
                  )}
                  <Button
                    variant='ghost'
                    size='sm'
                    className='justify-self-start'
                    aria-label={`Remove added repository ${index + 1}`}
                    onClick={() => patch({ addRepos: addRepos.filter((_, at) => at !== index) })}
                    data-track-category={TRACK}
                    data-track-name='Profile change: remove repository'
                  >
                    <Trash2 className='size-4' />
                    Remove
                  </Button>
                </div>
              );
            })}
            <Button
              variant='outline'
              size='sm'
              className='self-start'
              onClick={() => patch({ addRepos: [...addRepos, NEW_SANDBOX_REPO] })}
              data-track-category={TRACK}
              data-track-name='Profile change: add repository'
            >
              <Plus className='size-4' />
              Add repository
            </Button>
            <OrgTokenFields
              gitOrgs={gitOrgs}
              tokens={tokens}
              onChange={(org, value) => setTokens(current => ({ ...current, [org]: value }))}
            />
          </Section>
        </div>
      </div>

      <div className='shrink-0 border-t border-border bg-background'>
        <div className='max-w-ai-content mx-auto flex items-center gap-3 px-8 py-3'>
          <div className='min-w-0 flex-1 text-sm'>
            {problems.length > 0 && (
              <ul role='alert' className='max-h-28 overflow-auto text-destructive'>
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
            data-track-name='Cancel profile change'
          >
            Cancel
          </Button>
          <Button
            onClick={send}
            disabled={submit.isPending || !changed || profile.waitingRequestId !== null}
            data-track-category={TRACK}
            data-track-name='Send profile change for review'
          >
            {submit.isPending ? 'Sending…' : 'Send for review'}
          </Button>
        </div>
      </div>
    </div>
  );
}

/**
 * Route: /ai/admin/sandbox/profile/:key/edit (org admins). Sent or cancelled, it goes back to the
 * Admin Panel's Sandbox tab.
 */
export function SandboxProfileFormPage(): ReactElement {
  const { workspaceId, key = '' } = useParams<{ workspaceId?: string; key?: string }>();
  const navigate = useNavigate();
  const userId = useClawUserId();
  const profile = useQuery({
    queryKey: sandboxProfileToEditKey(key),
    queryFn: () => getSandboxProfileToEdit(userId ?? '', key),
    enabled: Boolean(userId && key),
    // the form starts from the profile as it is now, and keeps what is typed while it is open
    staleTime: 0,
    gcTime: 0,
    refetchOnWindowFocus: false,
  });
  const done = (): void => void navigate(adminSandboxTabUrl(workspaceId));

  if (profile.isError) {
    return (
      <div className='flex flex-col items-start gap-3 p-8 text-sm'>
        <p role='alert' className='text-destructive'>
          {clawErrorText(profile.error, 'Could not load this sandbox profile')}
        </p>
        <Button
          variant='outline'
          onClick={done}
          data-track-category={TRACK}
          data-track-name='Profile change: back'
        >
          Back
        </Button>
      </div>
    );
  }
  if (!userId || profile.isPending) {
    return <div className='p-8 text-sm text-muted-foreground'>Loading the profile…</div>;
  }
  return <EditForm profile={profile.data} userId={userId} onDone={done} />;
}
