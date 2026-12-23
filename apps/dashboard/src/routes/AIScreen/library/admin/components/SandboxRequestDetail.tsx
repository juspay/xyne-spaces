import { useEffect, type ReactElement, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { KeyRound, TriangleAlert } from 'lucide-react';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { clawErrorText } from '@/services/claw/clawRequest';
import {
  getSandboxEnvironmentRequest,
  isPasskeyCancelled,
  isStoredProfile,
  NEW_GIT_ORG_TEXT,
  orgTokensToRead,
  personLabel,
  pushText,
  readSandboxRequestOrgTokens,
  replacedTokenHash,
  sandboxAdminActionErrorText,
  sandboxOrgLabel,
  shownOrgs,
  type SandboxApprovalWarnings,
  type SandboxEnvironmentFields,
  type SandboxEnvironmentPreview,
  type SandboxEnvironmentRequestDetail,
  type SandboxOffDiskRepo,
  type SandboxOrgState,
  type SandboxRepoAccess,
} from '@/services/claw/sandboxEnvironmentRequestsService';
import { sandboxEnvironmentRequestKey } from '../hooks/adminQueryKeys';
import { shownDetail, type ShownSandboxRequest } from '../sandboxApproval';
import {
  commandWarnings,
  type CommandWarning,
} from '../../../../../../../../packages/xyne-claw-shared/src/sandbox-env/command-warnings';
import {
  environmentFieldProblems,
  prebuildsDisk,
} from '../../../../../../../../packages/xyne-claw-shared/src/sandbox-env/environment-approval';
import {
  holdsHiddenCharacter,
  visible,
} from '../../../../../../../../packages/xyne-claw-shared/src/sandbox-env/hidden-characters';
import {
  accessChanges,
  addedRepos,
  isBroughtStep,
  profileChanges,
  REPO_ACCESS_FIELD,
  type AccessChange,
  type EnvironmentRepoAccess,
  type ProfileChange,
} from '../../../../../../../../packages/xyne-claw-shared/src/sandbox-env/profile-changes';

// Everything an approval covers is drawn here, and what the browser can work out itself is never taken from claw-auth's
// word: the git orgs, the commands to look at twice, whether "Now" is the stored profile. A text goes through visible()
// first, so a character nobody would see is written as its number. What can't be drawn in full says so, and the service
// (approveSandboxEnvironmentRequest) then refuses to approve it. Each repository's access is drawn with it, and one its
// sandboxes may push to (read and write) is marked, with the branches they may push there (claw/* when none are named),
// so the approver sees which ones those are and where. A yellow box on top lists
// every warning of the request in one place (warningsOf), worked out the same way as what is drawn below: it only
// informs, and the marks below stay as they are.

function Entry({ label, children }: { label: string; children: ReactNode }): ReactElement {
  return (
    <div className='flex flex-col gap-0.5'>
      <span className='text-xs font-medium text-foreground'>{label}</span>
      <span className='whitespace-pre-wrap wrap-break-word text-xs text-muted-foreground'>
        {children}
      </span>
    </div>
  );
}

/** Never in a box that scrolls: a line below its edge could be missed, and the approval covers it all the same. */
const code = 'whitespace-pre-wrap wrap-break-word font-mono text-xs text-muted-foreground';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

/** One text as it is. A further line of it is marked with "|", so that no line of a value can pass for another field. */
const marked = (text: string): string =>
  text === '' ? '(empty)' : text.split('\n').join('\n     | ');

const plainWords = (value: unknown): value is string[] =>
  Array.isArray(value) &&
  value.length > 0 &&
  value.every(word => typeof word === 'string' && /^[^\s,]+$/.test(word));

/** Every field of a step, so the reviewer sees all of what runs at each start. Anything odd in it is drawn as JSON. */
function stepText(step: unknown): string {
  if (!isRecord(step)) return JSON.stringify(step) ?? 'nothing';
  const { type, ...rest } = step;
  const parts = Object.entries(rest).map(([field, value]) => {
    if (typeof value === 'string') return `${field}: ${marked(value)}`;
    return `${field}: ${plainWords(value) ? value.join(' ') : JSON.stringify(value)}`;
  });
  return [typeof type === 'string' ? type : `type: ${JSON.stringify(type)}`, ...parts].join(
    '\n     ',
  );
}

const stepsText = (steps: readonly unknown[]): string =>
  steps.map((step, index) => `${index + 1}. ${stepText(step)}`).join('\n');

function timeoutText(value: unknown): string {
  if (value === undefined) return 'Platform default';
  if (typeof value !== 'number') return JSON.stringify(value);
  const minutes = value / 60_000;
  if (!Number.isInteger(minutes)) return `${value} ms`;
  return `${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`;
}

/** Marks what the org has not used yet. Only a hint: it changes nothing about the request. */
function NewMark(): ReactElement {
  return (
    <Badge variant='outline' className='ml-1 border-warning/50 px-1.5 py-0 text-warning'>
      New
    </Badge>
  );
}

/**
 * What a sandbox may do with a repository. Read and write stands out: its sandboxes can push to it, to the branches
 * named (`push`), or claw/* when none are.
 */
function AccessMark({
  access,
  push,
}: {
  access: SandboxRepoAccess;
  push?: readonly string[] | undefined;
}): ReactElement {
  return (
    <>
      {' '}
      {access === 'rw' ? (
        <>
          <span className='rounded border border-warning/50 bg-warning/5 px-1 font-sans font-medium text-warning'>
            Read and write: its sandboxes can push to it
          </span>
          <span className='font-sans text-muted-foreground'> · branches: </span>
          <span className='font-mono text-foreground'>{pushText(push)}</span>
        </>
      ) : (
        <span className='font-sans text-muted-foreground'>· Read only</span>
      )}
    </>
  );
}

/** Something to look at before approving. It never stops the approval. */
function Notice({ title, children }: { title: string; children: ReactNode }): ReactElement {
  return (
    <div className='flex flex-col gap-1 rounded-lg border border-warning/50 bg-warning/5 p-2'>
      <span className='flex items-center gap-1.5 text-xs font-medium text-foreground'>
        <TriangleAlert className='size-3.5 shrink-0 text-warning' aria-hidden />
        {title}
      </span>
      {children}
    </div>
  );
}

/** Why a repository is not on the disk; one on another git host names that host (the start of its place on the list). */
function offDiskReason({ repo, reason }: SandboxOffDiskRepo): string {
  switch (reason) {
    case 'not-github':
      return `on ${repo.split('/')[0]}, not on GitHub`;
    case 'private':
      return 'private on GitHub, or no repository of that name';
    case 'unknown':
      return 'GitHub did not say whether it is public';
  }
}

/** The repositories the builder leaves off the disk: it clones public GitHub repositories only, with no login. */
function OffDisk({ repos }: { repos: SandboxOffDiskRepo[] }): ReactElement | null {
  if (repos.length === 0) return null;
  return (
    <Notice title='Not on the disk: each sandbox clones these when it starts'>
      <span className='text-xs text-muted-foreground'>
        The builder has no git key and no token: it clones only public GitHub repositories, with no
        login. These are cloned by each sandbox through the git gateway, with your organization’s
        own token there, and no packages are installed for them in advance.
      </span>
      <span className='text-xs text-muted-foreground'>
        When the list of repositories mixes public and private ones, the git gateway gives its
        sandboxes no git at all, so keep all of them public or all of them private.
      </span>
      {repos.map(repo => (
        <span key={repo.repo} className='block font-mono text-xs'>
          {repo.repo} → {repo.folder}{' '}
          <span className='font-sans text-muted-foreground'>· {offDiskReason(repo)}</span>
        </span>
      ))}
    </Notice>
  );
}

const ROLE_TEXT = {
  OWNER: 'an owner',
  ADMIN: 'an admin',
  MEMBER: 'a member',
  COMMUNITY_MEMBER: 'a community member',
} as const;

function placeText(place: SandboxApprovalWarnings['requester']['place']): string {
  if (!place) return 'role not known';
  const { member, role } = place;
  const inOrg = role ? `${ROLE_TEXT[role]} of its organization` : 'not in its organization';
  return `${member ? 'in this workspace' : 'not in this workspace'}, ${inOrg}`;
}

const counted = (count: number | null, one: string, many: string): string =>
  count === null ? `${many}: could not count` : `${count} ${count === 1 ? one : many}`;

function Requester({
  request: { id, kind, requestedBy },
  warnings,
}: {
  request: SandboxEnvironmentRequestDetail;
  warnings: SandboxApprovalWarnings | null;
}): ReactElement {
  return (
    <>
      <Entry label='Asked by'>
        {[
          personLabel(requestedBy),
          ...(warnings
            ? [
                // a git org's new token belongs to no workspace
                ...(kind !== 'org-token' ? [placeText(warnings.requester.place)] : []),
                counted(
                  warnings.requester.otherPending,
                  'other request waiting',
                  'other requests waiting',
                ),
                counted(
                  warnings.requester.approvedBefore,
                  'environment of theirs approved',
                  'environments of theirs approved',
                ),
              ]
            : []),
        ].join(' · ')}
        <span className='block font-mono'>
          user {requestedBy.id} · request {id}
        </span>
      </Entry>
      {!warnings && (
        <Notice title='Some hints are missing'>
          <span className='text-xs text-muted-foreground'>
            Claw did not say who this person is in the workspace, or what is new in this request.
            Read it without those hints.
          </span>
        </Notice>
      )}
    </>
  );
}

/* eslint-disable @typescript-eslint/naming-convention -- keyed by claw-auth's states */
const ORG_STATE_TEXT: Record<SandboxOrgState['state'], string> = {
  'has-token': 'your organization has a token',
  'new-token': 'a new token comes with this request',
  missing: 'your organization has no token, and none came with this request',
  taken: 'another request already added its token',
  unknown: 'could not see whether your organization has a token',
};
/** An org's state while the list is not read: not a failure, a step still to take. */
const UNREAD_ORG_TEXT = 'not shown yet: confirm with your passkey above';
/* eslint-enable @typescript-eslint/naming-convention */

/** New by claw-auth's word, or by what this browser sees itself: their first token comes with the request. */
const isNewOrg = (entry: SandboxOrgState, warnings: SandboxApprovalWarnings | null): boolean =>
  entry.state === 'new-token' || warnings?.isNew?.orgs.includes(entry.org) === true;

function GitOrgs({
  orgs,
  orgTokens,
  unread,
  warnings,
  canPush,
}: {
  /** null: an address of the request can't be read, so its orgs are not known. */
  orgs: SandboxOrgState[] | null;
  orgTokens: SandboxEnvironmentRequestDetail['orgTokens'];
  /** The org's list of git tokens is not read yet (OrgTokensStep). */
  unread: boolean;
  warnings: SandboxApprovalWarnings | null;
  /** Whether one of the repositories is read and write: its sandboxes can push to it. */
  canPush: boolean;
}): ReactElement | null {
  if (!orgs) return <Problems problems={['The git orgs of its repositories cannot be read.']} />;
  if (orgs.length === 0) return null;
  const isNew = (entry: SandboxOrgState): boolean => isNewOrg(entry, warnings);
  const added = orgs.filter(isNew).map(({ org }) => org);
  return (
    <>
      {added.length > 0 && (
        <Notice title={`New for your organization: ${added.join(', ')}`}>
          <span className='text-xs text-muted-foreground'>
            {added.length === 1 ? 'This git org may' : 'These git orgs may'} belong to somebody
            else. Approve only if your organization means to use its code. {NEW_GIT_ORG_TEXT}
          </span>
        </Notice>
      )}
      <Entry label='Git orgs (the gateway uses your organization’s own token for each)'>
        {orgs.map(entry => {
          const { org, state } = entry;
          return (
            <span key={org} className='block'>
              <span className='font-mono'>{org}</span>
              {isNew(entry) && <NewMark />} ·{' '}
              <span
                className={
                  state === 'missing' || state === 'taken' ? 'text-destructive' : 'text-foreground'
                }
              >
                {unread && state === 'unknown'
                  ? UNREAD_ORG_TEXT
                  : (ORG_STATE_TEXT[state] ?? ORG_STATE_TEXT.unknown)}
              </span>
              {state === 'new-token' && (
                <span className='block font-mono'>hash of its box: {String(orgTokens[org])}</span>
              )}
            </span>
          );
        })}
      </Entry>
      {orgs.length > 1 && (
        <Notice title={`The repositories are in ${orgs.length} git orgs`}>
          <span className='text-xs text-muted-foreground'>
            One sandbox can read the code of all of them
            {canPush ? ', and push to those marked read and write' : ''}. Check that this is meant.
          </span>
        </Notice>
      )}
    </>
  );
}

/** Found in this browser, in the text that is drawn: nobody on the way can leave one out. */
function LinesToCheck({ commands }: { commands: CommandWarning[] }): ReactElement | null {
  if (commands.length === 0) return null;
  return (
    <Notice
      title={commands.length === 1 ? 'Check this line' : `Check these ${commands.length} lines`}
    >
      <ul className='flex flex-col gap-2'>
        {visible(commands).map(({ where, line, reasons }, index) => (
          <li key={index} className='flex flex-col gap-0.5'>
            <span className='text-xs text-foreground'>
              {where}: {reasons.join('; ')}
            </span>
            <code className={code}>{line}</code>
          </li>
        ))}
      </ul>
    </Notice>
  );
}

function Workspace({
  id,
  warnings,
}: {
  id: string;
  warnings: SandboxApprovalWarnings | null;
}): ReactElement {
  const known = warnings?.workspace;
  return (
    <Entry label='Workspace'>
      {warnings && !known && <span className='text-warning'>Unknown workspace </span>}
      {known && `${known.name ?? 'No name'} `}
      <span className='font-mono'>{known ? `(${id})` : id}</span>
    </Entry>
  );
}

const NOT_COMPARED_TEXT =
  'Could not compare this request with the approved environments: what is new is not marked.';

/** The settings of a new environment, all of them. Any that are missing, odd or unknown are drawn as they came. */
function Settings({ detail }: { detail: SandboxEnvironmentRequestDetail }): ReactElement {
  const { warnings, orgTokens } = detail;
  const problems = environmentFieldProblems(detail.fields);
  if (problems.length > 0) {
    return (
      <>
        <pre className={code}>{JSON.stringify(visible(detail.fields), null, 2)}</pre>
        <Problems problems={visible(problems)} />
      </>
    );
  }
  const fields: SandboxEnvironmentFields = visible(detail.fields);
  const orgs = shownOrgs(
    detail.fields.repos.map(repo => repo.url),
    detail,
  );
  const ports = Object.entries(fields.ports);
  const withDisk = prebuildsDisk(fields);
  return (
    <>
      {warnings && (
        <span className='text-xs text-muted-foreground'>
          {warnings.isNew
            ? 'New marks what your organization has not used yet.'
            : NOT_COMPARED_TEXT}
        </span>
      )}
      <div className='grid grid-cols-1 gap-3 md:grid-cols-2'>
        <Entry label='Profile id (names its template and files)'>
          <span className='font-mono'>{fields.name}</span>
        </Entry>
        <Entry label='Profile name'>{fields.displayName}</Entry>
        <Workspace id={fields.workspaceId} warnings={warnings} />
        {fields.description && <Entry label='Description'>{fields.description}</Entry>}
        <Entry label='Image, size, warm count'>
          {fields.image}
          {warnings?.isNew?.image && <NewMark />} · {fields.resources} · {fields.warmCount} kept
          ready
        </Entry>
        <Entry label='Pre-built disk'>
          {withDisk
            ? `Yes, ${fields.diskSize ?? 'no size given'}: a builder clones the public GitHub repositories onto it, and every sandbox starts from a copy of it`
            : 'No: no disk and no builder; each sandbox clones every repository when it starts, through the git gateway, and its install steps run there'}
        </Entry>
        <Entry label='Ports'>
          {ports.length > 0 ? ports.map(([name, port]) => `${name} ${port}`).join(', ') : 'None'}
        </Entry>
        <Entry label='Network'>
          {fields.network === 'package-sites'
            ? 'Package sites: its sandboxes can download from the platform’s package sites'
            : 'No websites: its sandboxes reach git only, through the git gateway'}
        </Entry>
        <Entry label='Session timeout (longest a sandbox runs)'>
          {timeoutText(fields.sessionTimeoutMs)}
        </Entry>
        <Entry label='Idle timeout (how long it stays unused)'>
          {timeoutText(fields.idleTimeoutMs)}
        </Entry>
      </div>
      <Entry
        label={
          withDisk
            ? 'Repositories (a run’s list; the disk holds the public GitHub ones)'
            : 'Repositories (a run’s list; each sandbox clones all of them)'
        }
      >
        {fields.repos.map((repo, index) => (
          <span key={index} className='block font-mono'>
            {repo.url} @ {repo.branch}
            {repo.folder ? ` → ${repo.folder}` : ''}
            <AccessMark access={repo.access} push={repo.push} />
          </span>
        ))}
      </Entry>
      {withDisk && detail.preview?.ok && detail.preview.emptyDisk && (
        <Notice title='The disk holds no repository'>
          <span className='text-xs text-muted-foreground'>{detail.preview.emptyDisk}</span>
        </Notice>
      )}
      {withDisk && detail.preview?.ok && <OffDisk repos={detail.preview.offDisk} />}
      <GitOrgs
        orgs={orgs}
        orgTokens={orgTokens}
        unread={detail.orgTokensUnread}
        warnings={warnings}
        canPush={fields.repos.some(repo => repo.access === 'rw')}
      />
      <LinesToCheck commands={commandWarnings(detail.fields)} />
      {fields.env.length > 0 && (
        <Entry label='Variables (plain, visible in the sandbox)'>
          {fields.env.map((variable, index) => (
            <span key={index} className='block font-mono'>
              {variable.name}={variable.value && marked(variable.value)}
            </span>
          ))}
        </Entry>
      )}
      {fields.steps.length > 0 && (
        <div className='flex flex-col gap-0.5'>
          <span className='text-xs font-medium text-foreground'>
            Boot steps (run at every start)
          </span>
          <pre className={code}>{stepsText(fields.steps)}</pre>
        </div>
      )}
      {/* no builder, so none: claw-auth refuses them for a request with no disk; shown should one be there all the same */}
      {(withDisk || fields.extraBuildCommands !== undefined) && (
        <div className='flex flex-col gap-0.5 rounded-lg border border-border bg-background p-2'>
          <span className='text-xs font-medium text-foreground'>
            Extra build commands · read these before approving
          </span>
          <span className='text-xs text-muted-foreground'>
            The only free text that runs in the builder. It runs after the clone, in the main
            repository, in a step that has no git.
          </span>
          <pre className={`mt-1 ${code}`}>
            {fields.extraBuildCommands?.trim()
              ? fields.extraBuildCommands
              : fields.extraBuildCommands
                ? 'Only spaces and line breaks.'
                : 'None.'}
          </pre>
        </div>
      )}
    </>
  );
}

/** The red heading of what stops an approval; the box on top names it with the same words. */
const CANNOT_APPROVE_TEXT = 'This request cannot be approved as it stands';

function Problems({ problems }: { problems: string[] }): ReactElement | null {
  if (problems.length === 0) return null;
  return (
    <div role='alert' className='flex flex-col gap-1'>
      <span className='text-xs font-medium text-destructive'>{CANNOT_APPROVE_TEXT}</span>
      <ul className='list-disc pl-5 text-xs text-destructive'>
        {problems.map((problem, index) => (
          <li key={index}>{problem}</li>
        ))}
      </ul>
    </div>
  );
}

const FIELD_TEXT: Record<string, string> = {
  name: 'Profile name',
  description: 'Description',
  sessionTimeoutMs: 'Session timeout',
  idleTimeoutMs: 'Idle timeout',
  steps: 'Boot steps (run at every start)',
  auxRepos: 'Repositories',
  [REPO_ACCESS_FIELD]: 'Access and branches to push',
};

const isAccess = (value: unknown): value is SandboxRepoAccess => value === 'r' || value === 'rw';

/**
 * A repository of a profile in one line, with the access an added one has (one approved with the environment has its
 * access in the approval, not here); one that is not exactly that (an odd member) as JSON.
 */
function listedRepo(entry: unknown): { text: string; access?: SandboxRepoAccess } {
  if (!isRecord(entry)) return { text: JSON.stringify(entry) };
  const { name, url, defaultBranch, workDir, access, ...other } = entry;
  const plain =
    Object.keys(other).length === 0 &&
    [name, url, defaultBranch].every(text => typeof text === 'string' && !/\s/.test(text)) &&
    workDir === `/workspace/${String(name)}` &&
    (access === undefined || isAccess(access));
  if (!plain) return { text: JSON.stringify(entry) };
  const text = `${String(url)} @ ${String(defaultBranch)} → ${String(workDir)}`;
  return isAccess(access) ? { text, access } : { text };
}

/**
 * A profile's repositories, one a line, each with its access mark when it has one. `branchesOf`: the branches an added
 * one's sandboxes may push, which a change sets apart from its entry (`repoAccess`).
 */
function RepoLines({
  entries,
  branchesOf,
}: {
  entries: readonly unknown[];
  branchesOf?: (url: string) => readonly string[] | undefined;
}): ReactElement {
  if (entries.length === 0) return <pre className={`mt-1 ${code}`}>None</pre>;
  return (
    <div className='mt-1 flex flex-col'>
      {entries.map((entry, index) => {
        const { text, access } = listedRepo(entry);
        const url = isRecord(entry) && typeof entry['url'] === 'string' ? entry['url'] : '';
        return (
          // entries have no id of their own, and are drawn as they are
          // eslint-disable-next-line react/no-array-index-key
          <span key={index} className={`block ${code}`}>
            {text}
            {access && <AccessMark access={access} push={branchesOf?.(url)} />}
          </span>
        );
      })}
    </div>
  );
}

/** A repository's access and branches on one side of a change. */
function AccessSide({ entry }: { entry: EnvironmentRepoAccess | undefined }): ReactElement {
  if (!entry) return <span className='font-sans text-muted-foreground'>Not on this profile</span>;
  if (!entry.access) return <span className='font-sans text-destructive'>Access not known</span>;
  return <AccessMark access={entry.access} push={entry.push} />;
}

/**
 * The repositories whose access or branches a change changes, each as it is now and as it will be: worked out here from
 * the stored profile and the new one (accessChanges), never taken from claw-auth's word.
 */
function AccessChanges({ changes }: { changes: readonly AccessChange[] }): ReactElement {
  return (
    <div className='flex flex-col gap-1'>
      <span className='text-xs font-medium text-foreground'>{FIELD_TEXT[REPO_ACCESS_FIELD]}</span>
      {changes.map(({ repo, before, after }) => (
        <div key={repo} className='grid grid-cols-1 gap-2 md:grid-cols-2'>
          {(
            [
              ['Now', before],
              ['After approval', after],
            ] as const
          ).map(([label, entry]) => (
            <div key={label} className='min-w-0 rounded-lg border border-border bg-background p-2'>
              <span className='text-xs text-muted-foreground'>{label}</span>
              <span className={`mt-1 block ${code}`}>
                {repo}
                <AccessSide entry={entry} />
              </span>
            </div>
          ))}
        </div>
      ))}
      <span className='text-xs text-muted-foreground'>
        A list of branches replaces claw/*. The git gateway never lets a sandbox push main, master,
        a release* branch or a tag, whatever a list says.
      </span>
    </div>
  );
}

/**
 * What a change does to its repositories' access and branches, worked out in this browser; null when it can't be (the
 * stored profile has no record of its approval, or a repository or `repoAccess` doesn't read). The service refuses to
 * approve such a change (editOfShown).
 */
function accessChangesOf(profiles: {
  before: Record<string, unknown>;
  after: Record<string, unknown>;
}): AccessChange[] | null {
  try {
    return accessChanges(profiles.before, profiles.after);
  } catch {
    return null;
  }
}

/** The branches an added repository's sandboxes may push after a change, by its address; nothing when they don't read. */
function branchesByUrl(
  changes: readonly AccessChange[] | null,
): (url: string) => readonly string[] | undefined {
  const known = new Map(
    (changes ?? []).flatMap(({ after }) => (after ? [[after.url, after.push] as const] : [])),
  );
  return url => known.get(url);
}

/** A profile field's value, all of it, as the reviewer reads it. */
function valueText(field: string, value: unknown): string {
  if (field.endsWith('TimeoutMs')) return timeoutText(value);
  if (value === undefined) return 'None';
  if (field === 'steps' && Array.isArray(value)) return stepsText(value) || 'None';
  if (typeof value === 'string') return value || 'Empty';
  return JSON.stringify(value, null, 2);
}

function Change({
  change,
  branchesOf,
}: {
  change: ProfileChange;
  branchesOf?: (url: string) => readonly string[] | undefined;
}): ReactElement {
  const { field, before, after } = visible(change);
  const sides: Array<[string, unknown]> = [
    ['Now', before],
    ['After approval', after],
  ];
  return (
    <div className='flex flex-col gap-1'>
      <span className='text-xs font-medium text-foreground'>{FIELD_TEXT[field] ?? field}</span>
      <div className='grid grid-cols-1 gap-2 md:grid-cols-2'>
        {sides.map(([label, value]) => (
          <div key={label} className='min-w-0 rounded-lg border border-border bg-background p-2'>
            <span className='text-xs text-muted-foreground'>{label}</span>
            {field === 'auxRepos' && Array.isArray(value) ? (
              <RepoLines entries={value} {...(label === 'Now' ? {} : { branchesOf })} />
            ) : (
              <pre className={`mt-1 ${code}`}>{valueText(field, value)}</pre>
            )}
          </div>
        ))}
      </div>
      {field === 'auxRepos' && (
        <span className='text-xs text-muted-foreground'>
          An added repository is not on the disk: a sandbox clones it when it starts, through the
          git gateway. Each added one is read only or read and write, as marked; read and write
          means its sandboxes can push to it, to the branches named (claw/* when none are). A change
          of the access of the ones the profile has is shown under Access and branches to push.
        </span>
      )}
    </div>
  );
}

/** The two profiles a change is between, when the request has both. */
function editedProfiles(
  edit: SandboxEnvironmentRequestDetail['edit'],
): { before: Record<string, unknown>; after: Record<string, unknown> } | null {
  const before: unknown = edit?.before;
  const after: unknown = edit?.proposal?.config;
  return isRecord(before) && isRecord(after) ? { before, after } : null;
}

/**
 * The lines of a change's boot steps to check. A step the profile has already is not checked again, unless it isn't
 * sure that it has it (`isStored` false).
 */
function editCommandWarnings(
  { before, after }: { before: Record<string, unknown>; after: Record<string, unknown> },
  isStored: boolean,
): CommandWarning[] {
  const steps = Array.isArray(after['steps']) ? (after['steps'] as unknown[]) : [];
  const isBrought = isStored ? isBroughtStep(before['steps']) : (): boolean => true;
  return commandWarnings(
    {
      steps: steps.map(step =>
        isRecord(step) ? { ...step, type: String(step['type']) } : { type: String(step) },
      ),
      env: [],
    },
    index => isBrought(steps[index]),
  );
}

/**
 * A change of an existing profile: each field it changes, as it is now and as it will be. `isStored`: whether "Now" was
 * found to be the stored profile the approval names; when not, the whole new profile is drawn.
 */
function ProfileEdit({
  detail,
  isStored,
}: {
  detail: SandboxEnvironmentRequestDetail;
  isStored: boolean;
}): ReactElement | null {
  const { name, edit, orgTokens, warnings, alreadyApproved } = detail;
  if (alreadyApproved) return null;
  const profiles = editedProfiles(edit);
  if (!edit?.proposal || !profiles) {
    const problems = edit?.problems ?? [];
    return (
      <Problems
        problems={
          problems.length > 0
            ? visible(problems)
            : ['What it changes cannot be shown, so it cannot be approved. Load it again.']
        }
      />
    );
  }
  const { before, after } = profiles;
  const { workspaceId } = edit;
  const changes = profileChanges(before, after);
  const added = addedRepos(before['auxRepos'], after['auxRepos']) ?? [];
  const commands = editCommandWarnings(profiles, isStored);
  const access = accessChangesOf(profiles);
  const branchesOf = branchesByUrl(access);
  const changesAccess = changes.some(change => change.field === REPO_ACCESS_FIELD);
  return (
    <>
      <span className='text-xs text-muted-foreground'>
        Only what is shown here changes of the profile{' '}
        <span className='font-mono text-foreground'>{visible(name)}</span>.
      </span>
      {changes.map(change =>
        change.field === REPO_ACCESS_FIELD ? null : (
          <Change key={change.field} change={change} branchesOf={branchesOf} />
        ),
      )}
      {access && access.length > 0 && <AccessChanges changes={visible(access)} />}
      {changesAccess && !access && (
        <Problems
          problems={[
            'What this change does to the access of its repositories cannot be worked out here, so it cannot be approved.',
          ]}
        />
      )}
      {workspaceId && <Workspace id={visible(workspaceId)} warnings={warnings} />}
      <GitOrgs
        orgs={shownOrgs(
          added.map(repo => repo.url),
          detail,
        )}
        orgTokens={orgTokens}
        unread={detail.orgTokensUnread}
        warnings={warnings}
        canPush={
          added.some(repo => repo.access === 'rw') ||
          (access ?? []).some(({ after: entry }) => entry?.access === 'rw')
        }
      />
      <LinesToCheck commands={commands} />
      {!isStored && (
        <Notice title='The values under "Now" are not exactly the stored profile'>
          <span className='text-xs text-muted-foreground'>
            Something else can change than what is shown above. Read all of it: this is the whole
            profile after approval.
          </span>
          <pre className={code}>{JSON.stringify(visible(after), null, 2)}</pre>
        </Notice>
      )}
      <Problems problems={visible(edit.problems)} />
    </>
  );
}

function Files({ preview }: { preview: SandboxEnvironmentPreview }): ReactElement {
  if (!preview.ok) return <Problems problems={visible(preview.problems)} />;
  return (
    <div className='flex flex-col gap-1'>
      <span className='text-xs font-medium text-foreground'>
        Files approval will generate ({preview.files.length}) · fingerprint of the settings{' '}
        <span className='font-mono'>{preview.fingerprint.slice(0, 12)}</span>
      </span>
      <span className='text-xs text-muted-foreground'>
        Shown to read; nothing is saved until you approve. Approval generates them again from the
        saved request.
      </span>
      {visible(preview.files).map((file, index) => (
        <details key={index} open className='rounded-lg border border-border bg-background'>
          <summary className='cursor-pointer px-2 py-1.5 font-mono text-xs'>{file.path}</summary>
          <pre className={`border-t border-border p-2 ${code}`}>{file.content}</pre>
        </details>
      ))}
    </div>
  );
}

/** A request that only replaces one git org's token: there are no settings and no files to read. */
function NewToken({ detail }: { detail: SandboxEnvironmentRequestDetail }): ReactElement | null {
  const org = visible(detail.name);
  const boxHash = replacedTokenHash(detail);
  if (detail.alreadyApproved) return null;
  if (!boxHash) {
    return (
      <Problems
        problems={[
          `It is not only a new token for ${org}, so what it does cannot be shown. Load it again.`,
        ]}
      />
    );
  }
  return (
    <Entry label={`New git token for ${sandboxOrgLabel(org)} ${org}`}>
      Approving it replaces the token the vault keeps for this org. The git gateway keeps the old
      one until the new one is copied to it (Sandbox tab, Copy for gateway). Then the person who
      asked should revoke the old token.
      <span className='block font-mono'>hash of its box: {boxHash}</span>
    </Entry>
  );
}

/**
 * What of a request's settings is drawn below, for the box on top: a new environment's, when they all read; a change's,
 * when it can be shown. Null when none are drawn: a git org's new token, a change approved already, or settings that are
 * drawn as a problem (in red) instead.
 */
function drawnSettings(
  detail: SandboxEnvironmentRequestDetail,
  isStored: boolean,
): {
  workspaceId: string | null;
  /**
   * The repositories the git orgs come from: all of an environment's, the ones a change adds. `push`: the branches named
   * for a read and write one of a new environment; a change names them under `access`.
   */
  repos: Array<{ url: string; access: SandboxRepoAccess; push?: string[] | undefined }>;
  commands: CommandWarning[];
  /** Whether what is new matters: always for an environment, for a change only when it adds a repository. */
  compares: boolean;
  /** A change's repositories whose access or branches it changes; null when they can't be worked out. */
  access: AccessChange[] | null;
  newImage: string | null;
  notStored: boolean;
} | null {
  if (detail.kind === 'environment') {
    if (environmentFieldProblems(detail.fields).length > 0) return null;
    const { fields, warnings } = detail;
    return {
      workspaceId: fields.workspaceId,
      repos: fields.repos,
      commands: commandWarnings(fields),
      compares: true,
      access: [],
      newImage: warnings?.isNew?.image ? fields.image : null,
      notStored: false,
    };
  }
  if (detail.kind !== 'profile-edit' || detail.alreadyApproved) return null;
  const profiles = editedProfiles(detail.edit);
  if (!detail.edit?.proposal || !profiles) return null;
  const added = addedRepos(profiles.before['auxRepos'], profiles.after['auxRepos']) ?? [];
  return {
    workspaceId: detail.edit.workspaceId,
    repos: added,
    commands: editCommandWarnings(profiles, isStored),
    compares: added.length > 0,
    access: accessChangesOf(profiles),
    newImage: null,
    notStored: !isStored,
  };
}

/**
 * Every warning of a request, in the order they are drawn below, each in one line. The same facts as the marks below,
 * worked out the same way: only to read; nothing here stops an approval.
 */
function warningsOf(detail: SandboxEnvironmentRequestDetail, isStored: boolean): string[] {
  const { kind, warnings } = detail;
  const list: string[] = [];
  if (!warnings) {
    list.push(
      'Some hints are missing: Claw did not say who this person is in the workspace, or what is new in this request.',
    );
  } else {
    const { place, otherPending } = warnings.requester;
    // a git org's new token belongs to no workspace
    if (kind !== 'org-token') {
      if (!place) list.push('The role of the person who asked is not known.');
      if (place && !place.member) list.push('The person who asked is not in this workspace.');
      if (place && !place.role) list.push('The person who asked is not in its organization.');
    }
    if (otherPending === null) {
      list.push('Could not count the other requests of the person who asked.');
    } else if (otherPending > 0) {
      list.push(
        `The person who asked has ${counted(otherPending, 'other request waiting', 'other requests waiting')}.`,
      );
    }
  }
  const settings = drawnSettings(detail, isStored);
  if (settings) {
    const { workspaceId, repos, commands, compares, newImage, notStored, access } = settings;
    if (warnings && workspaceId && !warnings.workspace) {
      list.push(`Unknown workspace: ${workspaceId}`);
    }
    if (warnings && compares && !warnings.isNew) list.push(NOT_COMPARED_TEXT);
    if (orgTokensToRead(detail)) {
      list.push(
        'Which git orgs already have a token is not shown yet: confirm with your passkey below.',
      );
    }
    // null: an address can't be read, which is drawn below as a problem
    const orgs = shownOrgs(
      repos.map(repo => repo.url),
      detail,
    );
    const added = (orgs ?? []).filter(entry => isNewOrg(entry, warnings)).map(({ org }) => org);
    if (added.length > 0) list.push(`New for your organization: ${added.join(', ')}`);
    if (newImage) list.push(`New image for your organization: ${newImage}`);
    if (orgs && orgs.length > 1) {
      list.push(
        `The repositories are in ${orgs.length} git orgs: ${orgs.map(({ org }) => org).join(', ')}`,
      );
    }
    const pushed = repos.filter(repo => repo.access === 'rw').map(repo => repo.url);
    if (pushed.length > 0) {
      list.push(
        `Read and write, so its sandboxes can push to ${pushed.length === 1 ? 'it' : 'them'}: ${pushed.join(', ')}`,
      );
    }
    const named = repos.flatMap(repo =>
      repo.access === 'rw' && repo.push && repo.push.length > 0
        ? [`${repo.url}: ${repo.push.join(', ')}`]
        : [],
    );
    if (named.length > 0) {
      list.push(`Branches named in place of claw/*: ${named.join('; ')}`);
    }
    const sideText = (entry: EnvironmentRepoAccess | undefined): string =>
      !entry
        ? 'not on this profile'
        : entry.access === 'rw'
          ? `read and write, branches ${pushText(entry.push)}`
          : entry.access === 'r'
            ? 'read only'
            : 'access not known';
    if (access && access.length > 0) {
      list.push(
        `Changes what its sandboxes may push: ${access.map(({ repo, before, after }) => `${repo} (${sideText(before)} → ${sideText(after)})`).join('; ')}`,
      );
    }
    if (commands.length > 0) {
      list.push(
        commands.length === 1
          ? 'One line of its commands to check: it is listed below with why.'
          : `${commands.length} lines of its commands to check: they are listed below with why.`,
      );
    }
    if (notStored) {
      list.push(
        'The values under "Now" are not exactly the stored profile: read the whole profile after approval, drawn below.',
      );
    }
  }
  if (holdsHiddenCharacter(detail)) {
    list.push(
      'Some text of this request holds a character nobody would see. Each one is written as its number, in the form [U+XXXX].',
    );
  }
  return list;
}

/** All of a request's warnings in one place, at the top. It only informs: what stops an approval is decided elsewhere. */
function WarningsBox({ warnings }: { warnings: string[] }): ReactElement {
  if (warnings.length === 0) {
    return (
      <span role='status' className='text-xs text-muted-foreground'>
        No warnings for this request.
      </span>
    );
  }
  return (
    <Notice
      title={
        warnings.length === 1
          ? 'One warning, before you approve'
          : `${warnings.length} warnings, before you approve`
      }
    >
      <ul className='list-disc pl-5 text-xs text-muted-foreground'>
        {/* each kind of warning comes once, so no text comes twice */}
        {warnings.map(warning => (
          <li key={warning} className='whitespace-pre-wrap wrap-break-word'>
            {warning}
          </li>
        ))}
      </ul>
      {/* a hidden character in the request's fields is in red below too; a person who left the workspace is refused at approval */}
      <span className='text-xs text-muted-foreground'>
        {`This box only lists warnings. What stops an approval is listed below in red, under "${CANNOT_APPROVE_TEXT}", or in the message you get when you approve.`}
      </span>
    </Notice>
  );
}

/**
 * The step that reads which of a request's git orgs already have a token: the org's list of git tokens, with the
 * admin's passkey, from this click. The answer is the request again, with them.
 */
function OrgTokensStep({ userId, requestId }: { userId: string; requestId: string }): ReactElement {
  const queryClient = useQueryClient();
  const read = useMutation({
    mutationFn: () => readSandboxRequestOrgTokens(userId, requestId),
    onSuccess: detail => queryClient.setQueryData(sandboxEnvironmentRequestKey(requestId), detail),
  });
  return (
    <div className='flex flex-col gap-2 rounded-lg border border-border bg-background p-3 text-xs'>
      <span className='flex items-center gap-2 font-medium text-foreground'>
        <KeyRound className='size-4' aria-hidden />
        Confirm with your passkey to see which git orgs already have a token
      </span>
      <span className='text-muted-foreground'>
        Approve works after that: a git org that is new for your organization is marked here first.
      </span>
      {read.isError && (
        <span role='alert' className='text-destructive'>
          {isPasskeyCancelled(read.error)
            ? 'Passkey prompt cancelled, so the git orgs were not shown. Nothing was changed.'
            : sandboxAdminActionErrorText(read.error, 'Could not see which git orgs have a token')}
        </span>
      )}
      <div>
        <Button
          variant='outline'
          size='sm'
          disabled={read.isPending || !userId}
          onClick={() => read.mutate()}
          data-track-category='Claw Admin'
          data-track-name='Sandbox request: show git org tokens'
        >
          {read.isPending ? 'Checking…' : 'Confirm with passkey'}
        </Button>
      </div>
    </div>
  );
}

/**
 * What a reviewer reads before approving a sandbox environment request. Loaded when the row is opened. `onShown` gets
 * the request as it is drawn here, and null while it is read, when that fails and when the row closes: an approval is
 * for that and for nothing else (sandboxApproval.ts).
 */
export function SandboxRequestDetail({
  userId,
  requestId,
  onShown,
}: {
  userId: string;
  requestId: string;
  onShown: (shown: ShownSandboxRequest) => void;
}): ReactElement {
  const detail = useQuery({
    queryKey: sandboxEnvironmentRequestKey(requestId),
    queryFn: () => getSandboxEnvironmentRequest(userId, requestId),
    enabled: Boolean(userId),
  });
  const edit = detail.data?.kind === 'profile-edit' ? detail.data.edit : null;
  const profiles = editedProfiles(edit);
  // the values under "Now" are checked here against the hash of the stored profile the approval names
  const stored = useQuery({
    queryKey: [
      ...sandboxEnvironmentRequestKey(requestId),
      'stored',
      edit?.proposal?.baseHash,
      profiles?.before,
    ],
    queryFn: () =>
      profiles && edit?.proposal ? isStoredProfile(profiles.before, edit.proposal) : false,
    enabled: profiles !== null,
  });
  // nothing counts as shown before that check is done: the whole profile may still have to be drawn
  const shown = profiles && !stored.isFetched ? null : shownDetail(detail);
  useEffect(() => {
    onShown(shown);
    return (): void => onShown(null);
  }, [shown, onShown]);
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
          {/* drawn when all below is: a change's stored profile is checked first */}
          {!(profiles && !stored.isFetched) && (
            <WarningsBox warnings={visible(warningsOf(detail.data, stored.data === true))} />
          )}
          <Requester
            request={visible(detail.data)}
            warnings={detail.data.warnings ? visible(detail.data.warnings) : null}
          />
          {orgTokensToRead(detail.data) && <OrgTokensStep userId={userId} requestId={requestId} />}
          {detail.data.alreadyApproved && (
            <span role='status' className='text-xs text-foreground'>
              This was approved already, but the request stayed here. Approve takes it off the list;
              nothing else happens.
            </span>
          )}
          {detail.data.kind === 'org-token' && <NewToken detail={detail.data} />}
          {detail.data.kind === 'profile-edit' &&
            (profiles && !stored.isFetched ? (
              <span className='text-xs text-muted-foreground'>Checking the stored profile…</span>
            ) : (
              <ProfileEdit detail={detail.data} isStored={stored.data === true} />
            ))}
          {detail.data.kind === 'environment' && <Settings detail={detail.data} />}
          {detail.data.preview && !detail.data.alreadyApproved && (
            <Files preview={detail.data.preview} />
          )}
        </>
      )}
    </div>
  );
}
