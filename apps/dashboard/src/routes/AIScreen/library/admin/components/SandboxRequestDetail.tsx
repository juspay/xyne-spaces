import { useEffect, type ReactElement, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { TriangleAlert } from 'lucide-react';
import { Badge } from '@/components/ui/Badge';
import { clawErrorText } from '@/services/claw/clawRequest';
import {
  getSandboxEnvironmentRequest,
  isStoredProfile,
  NEW_GIT_ORG_TEXT,
  personLabel,
  replacedTokenHash,
  sandboxOrgLabel,
  shownOrgs,
  type SandboxApprovalWarnings,
  type SandboxEnvironmentFields,
  type SandboxEnvironmentPreview,
  type SandboxEnvironmentRequestDetail,
  type SandboxOrgState,
  type SandboxRepoAccess,
} from '@/services/claw/sandboxEnvironmentRequestsService';
import { sandboxEnvironmentRequestKey } from '../hooks/adminQueryKeys';
import { shownDetail, type ShownSandboxRequest } from '../sandboxApproval';
import {
  commandWarnings,
  type CommandWarning,
} from '../../../../../../../../packages/xyne-claw-shared/src/sandbox-env/command-warnings';
import { environmentFieldProblems } from '../../../../../../../../packages/xyne-claw-shared/src/sandbox-env/environment-approval';
import { visible } from '../../../../../../../../packages/xyne-claw-shared/src/sandbox-env/hidden-characters';
import {
  addedRepos,
  isBroughtStep,
  profileChanges,
  type ProfileChange,
} from '../../../../../../../../packages/xyne-claw-shared/src/sandbox-env/profile-changes';

// Everything an approval covers is drawn here, and what the browser can work out itself is never taken from claw-auth's
// word: the git orgs, the commands to look at twice, whether "Now" is the stored profile. A text goes through visible()
// first, so a character nobody would see is written as its number. What can't be drawn in full says so, and the service
// (approveSandboxEnvironmentRequest) then refuses to approve it. Each repository's access is drawn with it, and one its
// sandboxes may push to (read and write) is marked, so the approver sees which ones those are.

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

/** What a sandbox may do with a repository. Read and write stands out: its sandboxes can push to it. */
function AccessMark({ access }: { access: SandboxRepoAccess }): ReactElement {
  return (
    <>
      {' '}
      {access === 'rw' ? (
        <span className='rounded border border-warning/50 bg-warning/5 px-1 font-sans font-medium text-warning'>
          Read and write: its sandboxes can push to it
        </span>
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
/* eslint-enable @typescript-eslint/naming-convention */

function GitOrgs({
  orgs,
  orgTokens,
  warnings,
  canPush,
}: {
  /** null: an address of the request can't be read, so its orgs are not known. */
  orgs: SandboxOrgState[] | null;
  orgTokens: SandboxEnvironmentRequestDetail['orgTokens'];
  warnings: SandboxApprovalWarnings | null;
  /** Whether one of the repositories is read and write: its sandboxes can push to it. */
  canPush: boolean;
}): ReactElement | null {
  if (!orgs) return <Problems problems={['The git orgs of its repositories cannot be read.']} />;
  if (orgs.length === 0) return null;
  // new by claw-auth's word, or by what this browser sees itself: their first token comes with the request
  const isNew = (entry: SandboxOrgState): boolean =>
    entry.state === 'new-token' || warnings?.isNew?.orgs.includes(entry.org) === true;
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
                {ORG_STATE_TEXT[state] ?? ORG_STATE_TEXT.unknown}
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
  return (
    <>
      {warnings && (
        <span className='text-xs text-muted-foreground'>
          {warnings.isNew
            ? 'New marks what your organization has not used yet.'
            : 'Could not compare this request with the approved environments: what is new is not marked.'}
        </span>
      )}
      <div className='grid grid-cols-1 gap-3 md:grid-cols-2'>
        <Entry label='Profile id (names its template and files)'>
          <span className='font-mono'>{fields.name}</span>
        </Entry>
        <Entry label='Profile name'>{fields.displayName}</Entry>
        <Workspace id={fields.workspaceId} warnings={warnings} />
        {fields.description && <Entry label='Description'>{fields.description}</Entry>}
        <Entry label='Image, disk, size, warm count'>
          {fields.image}
          {warnings?.isNew?.image && <NewMark />} · {fields.diskSize} · {fields.resources} ·{' '}
          {fields.warmCount} kept ready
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
      <Entry label='Repositories (the only code on the disk and on a run’s list)'>
        {fields.repos.map((repo, index) => (
          <span key={index} className='block font-mono'>
            {repo.url} @ {repo.branch}
            {repo.folder ? ` → ${repo.folder}` : ''}
            <AccessMark access={repo.access} />
          </span>
        ))}
      </Entry>
      <GitOrgs
        orgs={orgs}
        orgTokens={orgTokens}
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
      <div className='flex flex-col gap-0.5 rounded-lg border border-border bg-background p-2'>
        <span className='text-xs font-medium text-foreground'>
          Extra build commands · read these before approving
        </span>
        <span className='text-xs text-muted-foreground'>
          The only free text that runs in the builder. It runs after the clone, in a step that has
          no git key.
        </span>
        <pre className={`mt-1 ${code}`}>
          {fields.extraBuildCommands?.trim()
            ? fields.extraBuildCommands
            : fields.extraBuildCommands
              ? 'Only spaces and line breaks.'
              : 'None.'}
        </pre>
      </div>
    </>
  );
}

function Problems({ problems }: { problems: string[] }): ReactElement | null {
  if (problems.length === 0) return null;
  return (
    <div role='alert' className='flex flex-col gap-1'>
      <span className='text-xs font-medium text-destructive'>
        This request cannot be approved as it stands
      </span>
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

/** A profile's repositories, one a line, each with its access mark when it has one. */
function RepoLines({ entries }: { entries: readonly unknown[] }): ReactElement {
  if (entries.length === 0) return <pre className={`mt-1 ${code}`}>None</pre>;
  return (
    <div className='mt-1 flex flex-col'>
      {entries.map((entry, index) => {
        const { text, access } = listedRepo(entry);
        return (
          // entries have no id of their own, and are drawn as they are
          // eslint-disable-next-line react/no-array-index-key
          <span key={index} className={`block ${code}`}>
            {text}
            {access && <AccessMark access={access} />}
          </span>
        );
      })}
    </div>
  );
}

/** A profile field's value, all of it, as the reviewer reads it. */
function valueText(field: string, value: unknown): string {
  if (field.endsWith('TimeoutMs')) return timeoutText(value);
  if (value === undefined) return 'None';
  if (field === 'steps' && Array.isArray(value)) return stepsText(value) || 'None';
  if (typeof value === 'string') return value || 'Empty';
  return JSON.stringify(value, null, 2);
}

function Change({ change }: { change: ProfileChange }): ReactElement {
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
              <RepoLines entries={value} />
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
          means its sandboxes can push to it. The ones the profile has keep the access they were
          approved with.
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
  const steps = Array.isArray(after['steps']) ? (after['steps'] as unknown[]) : [];
  // a step the profile has already is not checked again, unless it isn't sure that it has it
  const isBrought = isStored ? isBroughtStep(before['steps']) : (): boolean => true;
  const commands = commandWarnings(
    {
      steps: steps.map(step =>
        isRecord(step) ? { ...step, type: String(step['type']) } : { type: String(step) },
      ),
      env: [],
    },
    index => isBrought(steps[index]),
  );
  return (
    <>
      <span className='text-xs text-muted-foreground'>
        Only what is shown here changes of the profile{' '}
        <span className='font-mono text-foreground'>{visible(name)}</span>.
      </span>
      {changes.map(change => (
        <Change key={change.field} change={change} />
      ))}
      {workspaceId && <Workspace id={visible(workspaceId)} warnings={warnings} />}
      <GitOrgs
        orgs={shownOrgs(
          added.map(repo => repo.url),
          detail,
        )}
        orgTokens={orgTokens}
        warnings={warnings}
        canPush={added.some(repo => repo.access === 'rw')}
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
          <Requester
            request={visible(detail.data)}
            warnings={detail.data.warnings ? visible(detail.data.warnings) : null}
          />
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
