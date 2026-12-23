import {
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from 'react';
import { useQuery } from '@tanstack/react-query';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { toast } from 'sonner';
import {
  ArrowUpRight,
  Check,
  ChevronRight,
  Copy,
  GitBranch,
  HelpCircle,
  Pencil,
  Plus,
  Search,
  Server,
  X,
} from 'lucide-react';
import {
  ChannelType,
  type SandboxProfileConfig,
  type SdlcEnvironmentRow,
  type SdlcSandboxProfile,
} from '@xyne/shared';
import { Button } from '@/components/ui/Button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import Input from '@/components/ui/Input';
import { Panel, ResizableGroup, Separator } from '@/components/ui/Resizable/Resizable';
import { Tabs } from '@/components/ui/Tabs';
import { Tooltip } from '@/components/ui/Tooltip/Tooltip';
import { Switch } from '@/components/ui/Switch';
import { apiInstance } from '@/services/clients/apiClient';
import { useAllVisibleChannels } from '@/hooks/useChannels';
import { cn } from '@/utils/classNames';
import { ProviderIcon } from './ProviderIcon';
import { repoUrlKey } from './repoUrlKey';
import { SandboxEnvironmentRequestsPanel } from './SandboxEnvironmentRequestsPanel';
import { sandboxProfileEditUrl } from './sandboxPaths';
import { useAuth } from '@/hooks/useAuth';
import { useClawAdminAccessQuery } from '@/hooks/useClawAdminAccess';
import { useClawUserId, useIsAgentAdmin } from '@/hooks/useIsAgentAdmin';
import { clawErrorText } from '@/services/claw/clawRequest';
import {
  getSandboxProfileToEdit,
  pushText,
} from '@/services/claw/sandboxEnvironmentRequestsService';
import { sandboxProfileAccessKey } from '../library/admin/hooks/adminQueryKeys';
import {
  profileSwitchErrorText,
  useSandboxProfiles,
  useSetSandboxProfileEnabled,
} from './useSandboxProfiles';
import { channelIcon } from '../library/shared/components/channelIcon';
import { LibraryFilterMenu } from '../library/shared/components/LibraryFilterMenu';

type ProfileConfig = SandboxProfileConfig;

function shortUrl(url: string): string {
  return url.replace(/^https?:\/\//, '').replace(/\.git$/, '');
}

function webUrl(url: string): string {
  return url.includes('://') ? url : `https://${url}`;
}

function duration(ms: number | undefined): string | null {
  if (!ms) return null;
  if (ms < 60_000) return `${Math.round(ms / 1000)}s`;
  const minutes = Math.round(ms / 60_000);
  return minutes >= 60 && minutes % 60 === 0 ? `${minutes / 60}h` : `${minutes}m`;
}

function stepTitle(step: ProfileConfig['steps'][number]): string {
  switch (step.type) {
    case 'install':
      return 'Install packages';
    case 'services':
      return 'Start services';
    case 'devserver':
      return `Launch ${step.name}`;
    default:
      return step.label;
  }
}

function Field({
  label,
  info,
  children,
}: {
  label: string;
  info?: ReactNode;
  children: ReactNode;
}): ReactElement {
  return (
    <div className='grid grid-cols-[120px_minmax(0,1fr)] gap-4 py-1.5 text-sm'>
      <span className='flex items-center gap-1 text-muted-foreground'>
        {label}
        {info && (
          <Tooltip side='right' content={info} className='max-w-xs p-3'>
            <HelpCircle className='size-3.5 shrink-0' aria-label={`About ${label}`} />
          </Tooltip>
        )}
      </span>
      <span className='min-w-0 wrap-break-word'>{children}</span>
    </div>
  );
}

/** Text clamped to 3 lines, with Show more only when it actually overflows. */
function ClampText({
  text,
  className,
  trackName,
}: {
  text: string;
  className?: string;
  trackName: string;
}): ReactElement {
  const ref = useRef<HTMLSpanElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [overflows, setOverflows] = useState(false);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || expanded) return;
    const measure = (): void =>
      setOverflows(el.scrollHeight > el.clientHeight || el.scrollWidth > el.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return (): void => observer.disconnect();
  }, [text, expanded]);
  return (
    <span className='block min-w-0'>
      <span
        ref={ref}
        className={cn(
          className,
          // line-clamp needs its own display (-webkit-box), so `block` only when unclamped.
          expanded ? 'block' : 'line-clamp-3',
        )}
      >
        {text}
      </span>
      {(overflows || expanded) && (
        <button
          type='button'
          onClick={() => setExpanded(value => !value)}
          className='mt-0.5 text-xs font-medium text-primary hover:underline'
          data-track-category='Environments'
          data-track-name={trackName}
        >
          {expanded ? 'Show less' : 'Show more'}
        </button>
      )}
    </span>
  );
}

function Mono({ children }: { children: ReactNode }): ReactElement {
  return <code className='font-mono text-[13px]'>{children}</code>;
}

function Card({ title, children }: { title: string; children: ReactNode }): ReactElement {
  return (
    <section className='rounded-xl border border-border'>
      <h4 className='border-b border-border px-4 py-2.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground'>
        {title}
      </h4>
      <div className='px-4 py-2'>{children}</div>
    </section>
  );
}

function Overview({ config }: { config: ProfileConfig }): ReactElement {
  const session = duration(config.sessionTimeoutMs);
  const idle = duration(config.idleTimeoutMs);
  const writeSession = duration(config.writeSessionTimeoutMs);
  const writeIdle = duration(config.writeIdleTimeoutMs);
  const flags = [
    config.readFirst && 'Read first',
    config.skipBakedCloneWait && 'Clone at start',
  ].filter(Boolean);
  const ports = Object.entries(config.ports ?? {});
  return (
    <div className='flex flex-col gap-4'>
      <Card title='Sandbox'>
        <Field label='Repository'>
          <Mono>{config.repoUrl ?? 'No repository (sandbox only)'}</Mono>
        </Field>
        {config.defaultBranch && (
          <Field label='Branch'>
            <Mono>{config.defaultBranch}</Mono>
            {config.cloneDepth ? (
              <span className='text-muted-foreground'> · clone depth {config.cloneDepth}</span>
            ) : null}
          </Field>
        )}
        {config.workDir && (
          <Field label='Work dir'>
            <Mono>{config.workDir}</Mono>
          </Field>
        )}
        {config.template && (
          <Field label='Template'>
            <Mono>{config.template}</Mono>
          </Field>
        )}
        {(session || idle) && (
          <Field
            label='Lifetime'
            info={
              <div className='flex flex-col gap-1.5 text-xs leading-5'>
                <p>
                  <strong>Session</strong>: the sandbox is destroyed this long after it starts.
                </p>
                <p>
                  <strong>Idle</strong>: destroyed sooner if no command runs for this long.
                </p>
                <p className='opacity-70'>
                  Used by sandbox-repo-setup. sandbox-create ignores these and defaults to 1h
                  session, 10 min idle.
                </p>
              </div>
            }
          >
            {[session && `${session} session`, idle && `${idle} idle`].filter(Boolean).join(' · ')}
          </Field>
        )}
        {(writeSession || writeIdle) && (
          <Field label='Write lifetime'>
            {[writeSession && `${writeSession} session`, writeIdle && `${writeIdle} idle`]
              .filter(Boolean)
              .join(' · ')}
          </Field>
        )}
        {flags.length > 0 && (
          <Field label='Behaviour'>
            <span className='flex flex-wrap gap-1.5'>
              {flags.map(flag => (
                <Chip key={String(flag)}>{flag}</Chip>
              ))}
            </span>
          </Field>
        )}
        {ports.length > 0 && (
          <Field label='Ports'>
            <span className='flex flex-wrap gap-1.5'>
              {ports.map(([name, port]) => (
                <code
                  key={name}
                  className='rounded bg-muted px-1.5 py-0.5 font-mono text-xs text-muted-foreground'
                >
                  {name} :{port}
                </code>
              ))}
            </span>
          </Field>
        )}
      </Card>
      {config.steps.length > 0 && (
        <Card title='Boot sequence'>
          <ol className='py-2'>
            {config.steps.map((step, index) => (
              <li key={index} className='relative flex gap-3 pb-5 last:pb-1'>
                {index < config.steps.length - 1 && (
                  <span className='absolute bottom-0 left-3 top-7 w-px bg-border' aria-hidden />
                )}
                <span className='flex size-6 shrink-0 items-center justify-center rounded-full bg-primary/10 text-xs font-semibold text-primary'>
                  {index + 1}
                </span>
                <div className='min-w-0 flex-1 pt-0.5'>
                  <div className='flex flex-wrap items-center gap-2'>
                    <span className='text-sm font-medium'>{stepTitle(step)}</span>
                    <Chip>{step.type}</Chip>
                  </div>
                  {(('cwd' in step && step.cwd) || ('markerPath' in step && step.markerPath)) && (
                    <div className='mt-1 flex flex-wrap gap-x-4 gap-y-0.5 font-mono text-xs text-muted-foreground'>
                      {'cwd' in step && step.cwd && <span>in {step.cwd}</span>}
                      {'markerPath' in step && step.markerPath && (
                        <span>skips if {step.markerPath}</span>
                      )}
                    </div>
                  )}
                  {(step.type === 'install' ? step.packages.length > 0 : step.cmd) && (
                    <pre className='mt-2 whitespace-pre-wrap wrap-break-word rounded-lg bg-muted px-3 py-2.5 font-mono text-xs leading-5'>
                      {step.type === 'install' ? step.packages.join(' ') : step.cmd}
                    </pre>
                  )}
                  {step.type === 'services' && step.healthCheck && (
                    <div className='mt-2 rounded-lg border border-dashed border-border px-3 py-2'>
                      <div className='text-xs text-muted-foreground'>
                        Health check · every {duration(step.healthCheck.intervalMs) ?? '—'} · up to{' '}
                        {duration(step.healthCheck.timeoutMs) ?? '—'} · passes when{' '}
                        {step.healthCheck.successCondition === 'all-up'
                          ? 'it prints all-up'
                          : 'every line is Up / healthy'}
                      </div>
                      <pre className='mt-1.5 whitespace-pre-wrap wrap-break-word font-mono text-xs leading-5'>
                        {step.healthCheck.cmd}
                      </pre>
                    </div>
                  )}
                </div>
              </li>
            ))}
          </ol>
        </Card>
      )}
      {config.auxRepos && config.auxRepos.length > 0 && (
        <Card title='Extra repositories'>
          {config.auxRepos.map(aux => (
            <Field key={aux.name} label={aux.name}>
              <Mono>{aux.url}</Mono>
              <span className='block text-xs text-muted-foreground'>
                {aux.defaultBranch} · {aux.workDir}
              </span>
            </Field>
          ))}
        </Card>
      )}
    </div>
  );
}

function RawConfig({ config }: { config: ProfileConfig }): ReactElement {
  const [copied, setCopied] = useState(false);
  const json = JSON.stringify(config, null, 2);
  return (
    <div className='relative'>
      <Button
        variant='ghost'
        size='sm'
        className='absolute right-3 top-3 text-zinc-300 hover:bg-white/10 hover:text-white'
        onClick={() => {
          void navigator.clipboard.writeText(json);
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        }}
      >
        {copied ? <Check className='size-3.5' /> : <Copy className='size-3.5' />}
        {copied ? 'Copied' : 'Copy'}
      </Button>
      <pre className='whitespace-pre-wrap wrap-break-word rounded-xl bg-zinc-950 p-5 pr-24 font-mono text-xs leading-6 text-zinc-100'>
        {json}
      </pre>
    </div>
  );
}

/**
 * What each repository of an environment's sandboxes may do: read only, or read and write with the branches they may
 * push (claw/* when none are named). Read from claw-auth, which works it out from the vault's settings and the approved
 * changes since; the Admin Panel shows it to an org admin, and the SDLC hub does not.
 */
export function RepoAccessCard({ profileKey }: { profileKey: string }): ReactElement {
  const userId = useClawUserId();
  const profile = useQuery({
    queryKey: sandboxProfileAccessKey(profileKey),
    queryFn: () => getSandboxProfileToEdit(userId ?? '', profileKey),
    enabled: Boolean(userId),
  });
  const repos = profile.data?.repos;
  return (
    <Card title='Repository access'>
      {profile.isError ? (
        <p role='alert' className='py-1.5 text-sm text-destructive'>
          {clawErrorText(profile.error, 'Could not load what its sandboxes may do')}
        </p>
      ) : !profile.data ? (
        <p className='py-1.5 text-sm text-muted-foreground'>Loading…</p>
      ) : !repos ? (
        <p role='alert' className='py-1.5 text-sm text-destructive'>
          What its sandboxes may do with its repositories could not be read.
        </p>
      ) : (
        repos.map(repo => (
          <Field key={repo.repo} label={repo.folder || repo.repo}>
            <Mono>{repo.repo}</Mono>
            <span className='text-muted-foreground'>
              {' · '}
              {repo.access === 'rw'
                ? 'Read and write'
                : repo.access === 'r'
                  ? 'Read only'
                  : 'Access not known'}
            </span>
            {repo.access === 'rw' && (
              <span className='block text-muted-foreground'>
                Branches its sandboxes may push: <Mono>{pushText(repo.push)}</Mono>
              </span>
            )}
          </Field>
        ))
      )}
      <p className='py-1.5 text-xs text-muted-foreground'>
        The git gateway never lets a sandbox push main, master, a release* branch or a tag.
      </p>
    </Card>
  );
}

/**
 * Whether a profile's panel shows what each repository's sandboxes may do (RepoAccessCard): in the Admin Panel, to an
 * org admin, for a profile that is not built in (a built-in can only read, and names no branches). The SDLC hub's view
 * stays as it is.
 */
export const showsRepoAccess = (
  inAdmin: boolean,
  isOrgAdmin: boolean,
  profile: Pick<SdlcSandboxProfile, 'builtIn'>,
): boolean => inAdmin && isOrgAdmin && !profile.builtIn;

function SandboxPanel({
  url,
  profile,
  onClose,
  onEdit,
  showAccess = false,
}: {
  url: string | undefined;
  profile: SdlcSandboxProfile;
  onClose: () => void;
  /** Set when the viewer may ask for a change of it. */
  onEdit?: (() => void) | undefined;
  /** Shows what each repository's sandboxes may do (RepoAccessCard): the Admin Panel's view, for an org admin. */
  showAccess?: boolean;
}): ReactElement {
  const [tab, setTab] = useState('overview');
  const setEnabled = useSetSandboxProfileEnabled();
  const { user } = useAuth();
  // asked before the passkey prompt: claw-auth takes "on" and "off" from an org admin only, each with their
  // passkey, and Spaces offers the switch (canEdit) to an org admin only
  const { isOrgAdmin: maySwitch } = useClawAdminAccessQuery(user?.id);
  // Setup commands come back only for people who can edit the profile.
  const { config } = profile;

  return (
    <div className='h-full overflow-y-auto bg-background scrollbar-gutter-stable'>
      <header className='flex items-start gap-3 px-6 pb-4 pt-5'>
        <span className='flex size-10 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary'>
          <Server className='size-5' />
        </span>
        <div className='min-w-0 flex-1'>
          <h2 className='truncate text-lg font-semibold'>{config.name}</h2>
          <div className='mt-1 flex flex-wrap items-center gap-1.5'>
            <code className='rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground'>
              {profile.key}
            </code>
            {profile.builtIn && <Chip>Built-in</Chip>}
          </div>
          {url ? (
            <a
              href={webUrl(url)}
              target='_blank'
              rel='noreferrer'
              className='mt-1.5 inline-flex max-w-full items-center gap-1 text-sm text-primary hover:underline'
            >
              <span className='truncate'>{shortUrl(url)}</span>
              <ArrowUpRight className='size-3.5 shrink-0' />
            </a>
          ) : (
            <p className='mt-1.5 text-sm text-muted-foreground'>No repository (sandbox only)</p>
          )}
        </div>
        <div className='flex shrink-0 items-center gap-2'>
          {profile.canEdit && (
            <Tooltip
              side='bottom'
              content={
                profile.enabled
                  ? maySwitch
                    ? 'Enabled: agents can pick this profile. Turning it off asks for your passkey.'
                    : 'Enabled: agents can pick this profile. Only an admin of your organization can turn it off.'
                  : maySwitch
                    ? 'Disabled: hidden from agents. Turning it on asks for your passkey.'
                    : 'Disabled: hidden from agents. Only an admin of your organization can turn it on again.'
              }
              className='p-2 text-xs'
            >
              <span className='flex items-center'>
                <Switch
                  checked={profile.enabled}
                  disabled={setEnabled.isPending || !maySwitch}
                  aria-label={profile.enabled ? 'Disable profile' : 'Enable profile'}
                  onCheckedChange={enabled =>
                    setEnabled.mutate(
                      { key: profile.key, enabled },
                      {
                        onSuccess: () =>
                          toast.success(enabled ? 'Profile enabled' : 'Profile disabled'),
                        onError: err =>
                          toast.error(profileSwitchErrorText(err, 'Could not update the profile')),
                      },
                    )
                  }
                />
              </span>
            </Tooltip>
          )}
          {onEdit && (
            <Button
              variant='outline'
              size='sm'
              onClick={onEdit}
              data-track-category='Environments'
              data-track-name='Edit sandbox profile'
            >
              <Pencil className='size-3.5' />
              Edit
            </Button>
          )}
          <Button variant='ghost' size='sm' aria-label='Close' onClick={onClose}>
            <X className='size-4' />
          </Button>
        </div>
      </header>
      {config.description && (
        <div className='px-6'>
          <ClampText
            text={config.description}
            className='text-sm leading-6 text-muted-foreground'
            trackName='Toggle sandbox description'
          />
        </div>
      )}
      <div className='sticky top-0 z-10 mt-3 bg-background px-6 py-2'>
        <Tabs
          items={[
            { id: 'overview', label: 'Overview' },
            { id: 'raw', label: 'Raw config' },
          ]}
          activeId={tab}
          onSelect={setTab}
          trackCategory='Environments'
        />
      </div>
      <div className='px-6 pb-8 pt-3'>
        {tab === 'overview' ? (
          <div className='flex flex-col gap-4'>
            <Overview config={config} />
            {showAccess && <RepoAccessCard profileKey={profile.key} />}
          </div>
        ) : profile.canEdit ? (
          <RawConfig config={config} />
        ) : (
          <p className='text-sm text-muted-foreground'>
            Only people who can edit this profile can view its raw config.
          </p>
        )}
      </div>
    </div>
  );
}

function Chip({ children, className }: { children: ReactNode; className?: string }): ReactElement {
  return (
    <span
      className={cn(
        'shrink-0 rounded-full bg-muted px-2 py-0.5 text-xs text-muted-foreground',
        className,
      )}
    >
      {children}
    </span>
  );
}

function SandboxRow({
  profile,
  active,
  onSelect,
}: {
  profile: SdlcSandboxProfile;
  active: boolean;
  onSelect: () => void;
}): ReactElement {
  return (
    <button
      type='button'
      onClick={onSelect}
      className={cn(
        'flex w-full items-center gap-3 rounded-lg border px-3 py-2 text-left transition-colors',
        active
          ? 'border-primary/50 bg-primary/5 ring-1 ring-primary/20'
          : 'border-border bg-background hover:bg-muted/40',
      )}
      data-track-category='Environments'
      data-track-name='Select sandbox'
    >
      <Server
        className={cn('size-4 shrink-0', active ? 'text-primary' : 'text-muted-foreground')}
      />
      <span className='min-w-0 flex-1'>
        <span className='block truncate text-sm font-medium'>{profile.config.name}</span>
        <span className='flex items-center gap-1 truncate font-mono text-xs text-muted-foreground'>
          {/* Names can repeat across a repo's profiles; the key is what agents pick. */}
          <span className='truncate'>{profile.key}</span>
          {profile.config.defaultBranch && (
            <>
              <span aria-hidden>·</span>
              <GitBranch className='size-3 shrink-0' />
              {profile.config.defaultBranch}
            </>
          )}
        </span>
      </span>
      <span className='flex shrink-0 items-center gap-1.5'>
        {profile.builtIn && <Chip>Built-in</Chip>}
        {profile.enabled ? (
          <Chip className='bg-emerald-500/15 text-emerald-500'>Active</Chip>
        ) : (
          <Chip>Disabled</Chip>
        )}
      </span>
      <ChevronRight className='size-4 shrink-0 text-muted-foreground' />
    </button>
  );
}

function RepoGroup({
  row,
  linked,
  selectedKey,
  onSelect,
}: {
  row: SdlcEnvironmentRow;
  linked: SdlcSandboxProfile[];
  selectedKey: string | null;
  onSelect: (key: string) => void;
}): ReactElement {
  return (
    <section>
      <header className='flex items-center gap-3 rounded-xl border border-border bg-muted/30 px-4 py-3'>
        <span className='flex size-9 shrink-0 items-center justify-center rounded-lg border border-border bg-background'>
          <ProviderIcon url={row.url} />
        </span>
        <div className='min-w-0 flex-1'>
          <div className='flex min-w-0 items-center gap-2'>
            <span className='truncate text-sm font-semibold'>{row.name}</span>
            <span className='shrink-0 rounded-full bg-muted px-2 py-0.5 text-xs text-muted-foreground'>
              {linked.length} {linked.length === 1 ? 'sandbox' : 'sandboxes'}
            </span>
          </div>
          <a
            href={webUrl(row.url)}
            target='_blank'
            rel='noreferrer'
            className='inline-flex max-w-full items-center gap-1 font-mono text-xs text-primary hover:underline'
          >
            <span className='truncate'>{shortUrl(row.url)}</span>
            <ArrowUpRight className='size-3 shrink-0' />
          </a>
        </div>
      </header>
      <ul className='ml-7'>
        {linked.length === 0 ? (
          <li className='relative pl-6 pt-2'>
            <span className='absolute left-0 top-0 h-[30px] w-px bg-border' aria-hidden />
            <span className='absolute left-0 top-[30px] h-px w-6 bg-border' aria-hidden />
            <span className='block rounded-xl border border-dashed border-border px-4 py-3 text-sm text-muted-foreground'>
              No sandbox profile clones this repository
            </span>
          </li>
        ) : (
          linked.map((profile, index) => {
            const active = profile.key === selectedKey;
            // The path from the repo down to the selected sandbox is highlighted.
            const activeIndex = linked.findIndex(p => p.key === selectedKey);
            return (
              <li key={profile.key} className='relative pl-6 pt-2'>
                <span
                  className={cn(
                    'absolute left-0 top-0 h-[34px] w-px',
                    index <= activeIndex ? 'bg-primary' : 'bg-border',
                  )}
                  aria-hidden
                />
                {/* The trunk stops at the last child's elbow. */}
                {index < linked.length - 1 && (
                  <span
                    className={cn(
                      'absolute bottom-0 left-0 top-[34px] w-px',
                      index < activeIndex ? 'bg-primary' : 'bg-border',
                    )}
                    aria-hidden
                  />
                )}
                <span
                  className={cn(
                    'absolute left-0 top-[34px] h-px w-6',
                    active ? 'bg-primary' : 'bg-border',
                  )}
                  aria-hidden
                />
                <SandboxRow
                  profile={profile}
                  active={active}
                  onSelect={() => onSelect(profile.key)}
                />
              </li>
            );
          })
        )}
      </ul>
    </section>
  );
}

/** A hub splits list and detail side by side; Admin's narrow column opens the detail in a drawer. */
function EnvironmentsLayout({
  inAdmin,
  detail,
  title,
  onClose,
  children,
}: {
  inAdmin: boolean;
  detail: ReactNode;
  title: string;
  onClose: () => void;
  children: ReactNode;
}): ReactElement {
  if (!inAdmin) {
    return (
      <ResizableGroup orientation='horizontal' className='flex h-full w-full bg-background'>
        {children}
        {detail && (
          <>
            <Separator className='w-px cursor-col-resize bg-border transition-colors hover:bg-primary active:bg-primary' />
            <Panel id='environments-detail' defaultSize='50%' minSize='30%'>
              {detail}
            </Panel>
          </>
        )}
      </ResizableGroup>
    );
  }
  return (
    <>
      {children}
      <DialogPrimitive.Root open={Boolean(detail)} onOpenChange={open => !open && onClose()}>
        <DialogPrimitive.Portal>
          <DialogPrimitive.Overlay className='fixed inset-0 z-50 bg-black/40' />
          <DialogPrimitive.Content
            className='fixed inset-y-0 right-0 z-50 flex w-full max-w-2xl flex-col border-l border-border bg-background shadow-xl focus:outline-hidden'
            aria-describedby={undefined}
          >
            <DialogPrimitive.Title className='sr-only'>{title}</DialogPrimitive.Title>
            {detail}
          </DialogPrimitive.Content>
        </DialogPrimitive.Portal>
      </DialogPrimitive.Root>
    </>
  );
}

const ListPane = ({
  inAdmin,
  children,
}: {
  inAdmin: boolean;
  children: ReactNode;
}): ReactElement =>
  inAdmin ? (
    <>{children}</>
  ) : (
    <Panel id='environments-list' minSize='35%'>
      {children}
    </Panel>
  );

/**
 * Repository → Sandbox Profile links. `channelId` is the SDLC hub the view opens filtered to;
 * `inAdmin` is Admin's Sandbox tab, which owns the page title.
 */
export function EnvironmentsView({
  channelId,
  hubRepoIds,
  onAddRepository,
  inAdmin = false,
}: {
  channelId?: string | undefined;
  inAdmin?: boolean;
  /** The hub's live repository ids; a change refetches the list. */
  hubRepoIds?: string[];
  onAddRepository?: (() => void) | undefined;
}): ReactElement {
  const [selection, setSelection] = useState<{ repoId: string | null; key: string } | null>(null);
  const [query, setQuery] = useState('');
  // Inside an SDLC hub the filter starts on that hub; it can be changed or cleared.
  const [hubFilter, setHubFilter] = useState<string | null>(channelId ?? null);
  const { data: rows, isPending } = useQuery({
    queryKey: ['sdlc-environments', hubRepoIds?.join(',') ?? null],
    queryFn: async () =>
      (await apiInstance.get<{ environments: SdlcEnvironmentRow[] }>('/sdlc/environments')).data
        .environments,
    staleTime: 0,
    refetchOnWindowFocus: true,
  });
  const visibleChannels = useAllVisibleChannels();
  const { data: profileList } = useSandboxProfiles(hubRepoIds?.join(','));
  const linkedByUrl = useMemo(() => {
    const byUrl = new Map<string, SdlcSandboxProfile[]>();
    for (const profile of profileList?.profiles ?? []) {
      // A disabled profile is hidden from agents; only its editors still see it here.
      if (!profile.config.repoUrl || (!profile.enabled && !profile.canEdit)) continue;
      const key = repoUrlKey(profile.config.repoUrl);
      byUrl.set(key, [...(byUrl.get(key) ?? []), profile]);
    }
    return byUrl;
  }, [profileList]);
  const linkedFor = (row: SdlcEnvironmentRow): SdlcSandboxProfile[] =>
    linkedByUrl.get(repoUrlKey(row.url)) ?? [];
  // Built-ins, repo-less profiles and repos outside your hubs have no repository card.
  const otherProfiles = useMemo(() => {
    const repoKeys = new Set((rows ?? []).map(row => repoUrlKey(row.url)));
    return (profileList?.profiles ?? []).filter(
      profile =>
        (profile.enabled || profile.canEdit) &&
        !(profile.config.repoUrl && repoKeys.has(repoUrlKey(profile.config.repoUrl))),
    );
  }, [profileList, rows]);
  const navigate = useNavigate();
  const { data: isAgentAdmin } = useIsAgentAdmin();
  const { user } = useAuth();
  // sandbox environments, their changes and the git tokens are an org admin's
  const { isOrgAdmin } = useClawAdminAccessQuery(user?.id);
  const { workspaceId } = useParams<{ workspaceId?: string }>();

  const hubOptions = useMemo(
    () =>
      visibleChannels
        .filter(item => item.type === ChannelType.SDLC && !item.isArchived)
        .sort((left, right) => left.name.localeCompare(right.name)),
    [visibleChannels],
  );
  const hubLabel = hubOptions.find(option => option.id === hubFilter)?.name ?? 'All hubs';
  // Repositories belong to a hub, so off a hub this opens the hub's Add repository dialog.
  const addToHub = (hubId: string): void =>
    void navigate(`${workspaceId ? `/${workspaceId}` : ''}/sdlc/${hubId}/environments`, {
      state: { addRepository: true },
    });
  const pickedHub = hubFilter ?? (hubOptions.length === 1 ? hubOptions[0]?.id : undefined);
  const addRepository =
    onAddRepository ??
    (pickedHub
      ? (): void => addToHub(pickedHub)
      : hubOptions.length === 0
        ? (): void => void navigate(`${workspaceId ? `/${workspaceId}` : ''}/sdlc`)
        : null);

  const q = query.trim().toLowerCase();
  const visible = (rows ?? []).filter(
    row =>
      (!hubFilter || row.hubChannelIds.includes(hubFilter)) &&
      (!q ||
        [row.name, row.url, ...linkedFor(row).flatMap(p => [p.key, p.config.name])].some(value =>
          value.toLowerCase().includes(q),
        )),
  );
  const selectedRow = rows?.find(row => row.repoId === selection?.repoId);
  const selectedProfile =
    selection?.repoId === null
      ? otherProfiles.find(profile => profile.key === selection.key)
      : selectedRow
        ? linkedFor(selectedRow).find(profile => profile.key === selection?.key)
        : undefined;
  const showOthers = !hubFilter && !q && otherProfiles.length > 0;

  return (
    <EnvironmentsLayout
      inAdmin={inAdmin}
      title={selectedProfile?.config.name ?? 'Sandbox'}
      onClose={() => setSelection(null)}
      detail={
        selectedProfile && (
          <SandboxPanel
            key={`${selection?.repoId ?? ''}:${selectedProfile.key}`}
            url={selectedRow?.url ?? selectedProfile.config.repoUrl}
            profile={selectedProfile}
            onClose={() => setSelection(null)}
            onEdit={
              // a built-in changes in code; any other by a request that a second admin of the org approves
              isOrgAdmin && !selectedProfile.builtIn
                ? (): void => void navigate(sandboxProfileEditUrl(workspaceId, selectedProfile.key))
                : undefined
            }
            showAccess={showsRepoAccess(inAdmin, isOrgAdmin, selectedProfile)}
          />
        )
      }
    >
      <ListPane inAdmin={inAdmin}>
        <div className='h-full overflow-y-auto scrollbar-gutter-stable'>
          {/* Inside an SDLC hub it takes the hub pages' width; Admin's column is already set. */}
          <div
            className={cn(
              'mx-auto flex min-h-full w-full flex-col pb-8',
              !inAdmin && 'max-w-6xl px-8 pt-8',
            )}
          >
            {!inAdmin && <h1 className='text-2xl font-semibold tracking-tight'>Environments</h1>}
            <p className={cn('text-sm leading-6 text-muted-foreground', !inAdmin && 'mt-1.5')}>
              The sandboxes each repository&apos;s agents can boot into: source, boot steps and
              timeouts. Add a repository to a hub, then give it a sandbox profile.
              {isAgentAdmin && !inAdmin && (
                <>
                  {' '}
                  Admins also see the other agent controls in{' '}
                  <Link
                    to={`${workspaceId ? `/${workspaceId}` : ''}/ai/admin`}
                    className='text-primary hover:underline'
                    data-track-category='Environments'
                    data-track-name='Open Admin'
                  >
                    Admin
                  </Link>
                  .
                </>
              )}
            </p>

            {/* a new environment is asked for in the Admin Panel only, not in an SDLC hub */}
            {inAdmin && isOrgAdmin && <SandboxEnvironmentRequestsPanel />}

            <div className='sticky top-0 z-10 -mx-1 flex items-center gap-3 bg-background px-1 pb-4 pt-5'>
              <div className='relative flex-1'>
                <Search className='pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground' />
                <Input
                  value={query}
                  onChange={event => setQuery(event.target.value)}
                  placeholder='Search repositories or sandboxes'
                  className='h-10 pl-9'
                />
              </div>
              <LibraryFilterMenu
                title='Hub'
                options={[
                  { id: 'all', label: 'All hubs' },
                  ...hubOptions.map(hub => ({
                    id: hub.id,
                    label: hub.name,
                    icon: channelIcon(hub.visibility),
                  })),
                ]}
                activeId={hubFilter}
                onSelect={setHubFilter}
                trackName='Filter environments by hub'
                searchable
              />
              {(channelId ? onAddRepository && hubFilter === channelId : true) && (
                <>
                  <span className='h-6 w-px bg-border' aria-hidden />
                  {addRepository ? (
                    <Button
                      onClick={addRepository}
                      className='h-10'
                      data-track-category='Environments'
                      data-track-name='Add repository'
                    >
                      <Plus className='size-4' />
                      Add repository
                    </Button>
                  ) : (
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button
                          className='h-10'
                          data-track-category='Environments'
                          data-track-name='Add repository: pick hub'
                        >
                          <Plus className='size-4' />
                          Add repository
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align='end' className='max-h-80 overflow-y-auto'>
                        <DropdownMenuLabel>Add to which hub?</DropdownMenuLabel>
                        {hubOptions.map(hub => (
                          <DropdownMenuItem
                            key={hub.id}
                            onSelect={() => addToHub(hub.id)}
                            data-track-category='Environments'
                            data-track-name='Add repository: hub chosen'
                          >
                            {channelIcon(hub.visibility)}
                            {hub.name}
                          </DropdownMenuItem>
                        ))}
                      </DropdownMenuContent>
                    </DropdownMenu>
                  )}
                </>
              )}
            </div>

            <div className='flex flex-1 flex-col gap-5'>
              {isPending &&
                Array.from({ length: 3 }, (_, i) => (
                  <div key={i} className='h-32 animate-pulse rounded-xl bg-muted/30' />
                ))}
              {!isPending && visible.length === 0 && (
                <div className='rounded-xl border border-dashed border-border p-8 text-center text-sm text-muted-foreground'>
                  {rows?.length ? (
                    'No repositories match.'
                  ) : (
                    <>
                      <p>
                        Repositories from your SDLC hubs show up here with the sandbox their agents
                        boot into.
                      </p>
                      <p className='mt-1'>
                        Choose Add repository to bring the first one in from a hub.
                      </p>
                      <Button
                        variant='outline'
                        size='sm'
                        className='mt-4'
                        onClick={() =>
                          void navigate(`${workspaceId ? `/${workspaceId}` : ''}/sdlc`)
                        }
                        data-track-category='Environments'
                        data-track-name='Open SDLC hubs'
                      >
                        Open SDLC hubs
                      </Button>
                    </>
                  )}
                </div>
              )}
              {visible.map(row => (
                <RepoGroup
                  key={row.repoId}
                  row={row}
                  linked={linkedFor(row)}
                  selectedKey={selection?.repoId === row.repoId ? selection.key : null}
                  onSelect={key =>
                    setSelection(current =>
                      current?.repoId === row.repoId && current.key === key
                        ? null
                        : { repoId: row.repoId, key },
                    )
                  }
                />
              ))}
              {showOthers && (
                <section>
                  <h2 className='text-sm font-semibold'>Other sandboxes</h2>
                  <p className='mb-2 text-xs text-muted-foreground'>
                    Built-in and repository-less profiles, and profiles for repositories outside
                    your hubs.
                  </p>
                  <ul className='flex flex-col gap-2'>
                    {otherProfiles.map(profile => (
                      <li key={profile.key}>
                        <SandboxRow
                          profile={profile}
                          active={selection?.repoId === null && selection.key === profile.key}
                          onSelect={() =>
                            setSelection(current =>
                              current?.repoId === null && current.key === profile.key
                                ? null
                                : { repoId: null, key: profile.key },
                            )
                          }
                        />
                      </li>
                    ))}
                  </ul>
                </section>
              )}
              <p className='pt-1 text-xs text-muted-foreground'>
                {visible.length} {visible.length === 1 ? 'repository' : 'repositories'}
                {hubFilter ? ` in ${hubLabel}` : ''}
              </p>
            </div>
          </div>
        </div>
      </ListPane>
    </EnvironmentsLayout>
  );
}
